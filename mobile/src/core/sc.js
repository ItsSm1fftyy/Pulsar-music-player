// Лёгкий клиент SoundCloud (как pulsar/sc.py).
//
// Работает так же, как веб-плеер: берёт публичный client_id со страницы сайта, ходит в api-v2
// и скачивает поток: mp3, а если его нет (сейчас так у многих треков) — AAC, собранный в .m4a. Запросы идут через нативный HTTP телефона, поэтому ограничения браузера
// (CORS, свой User-Agent) не мешают.
import { P, HttpError, NetError, sleep } from './platform.js';
import { config, CID_FILE } from './config.js';
import { Cancelled } from './jobs.js';
import { buildId3 } from './tags.js';
import { M4aWriter, Mp4Error } from './fmp4.js';
import { T } from '../i18n/index.js';

export class SCError extends Error {
  constructor(msg) { super(msg); this.expected = true; }
}

const headers = () => ({ 'User-Agent': config.UA, 'Accept-Language': 'en-US,en;q=0.9' });
const cid = { v: null, pending: null };

export const USER_SUB = { tracks: 'tracks', likes: 'likes', 'popular-tracks': 'toptracks', reposts: 'reposts' };

// Запрос, который ведёт себя как urllib.request.urlopen: 4xx и 5xx — исключение HttpError
async function open(url, extra, type = 'text', timeout = 25000, post = {}) {
  const r = await P.http.request({ url, headers: { ...headers(), ...(extra || {}) }, type, timeout, ...post });
  if (r.status >= 400) throw new HttpError(r.status, url);
  return r;
}

// Сетевую ошибку помечаем: очередь задач сама повторит такую загрузку чуть позже
export const netError = (msg) => { const e = new SCError(msg); e.net = true; return e; };

async function retry(fn, name = 'SoundCloud', tries = 4) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError) {
        last = e;
        if ([401, 403, 404, 400].includes(e.status)) throw e;
      } else if (e instanceof NetError) last = e;
      else throw e;
    }
    if (i < tries - 1) await sleep(last instanceof NetError ? 1000 * 2 ** i : 600 * (i + 1));   // сеть: 1, 2, 4 с
  }
  const msg = T('Нет связи с {0}: {1}', name, last && last.message);
  throw last instanceof NetError ? netError(msg) : new SCError(msg);
}

export const fetchText = (url, extra, name) => retry(async () => (await open(url, extra, 'text')).data, name);
// POST с JSON в теле, ответ тоже JSON
export const fetchPost = (url, json, extra, name) => retry(async () => (await open(url, { 'Content-Type': 'application/json', ...extra }, 'json', 25000, { method: 'POST', json })).data, name);
// Куда ведёт короткая ссылка
export const finalUrl = async (url) => (await open(url, null, 'text')).url || url;
export const fetchBytes = (url) => retry(async () => (await open(url, null, 'bytes')).data);

// ---------------------------------------------------------------- client_id
async function discoverClientId() {
  const html = await fetchText(config.SC_SITE + '/');
  const srcs = [...html.matchAll(/<script[^>]+src="([^"]+\.js[^"]*)"/g)].map((m) => m[1]);
  for (const src of srcs.reverse()) {
    let js;
    try { js = await fetchText(new URL(src, config.SC_SITE + '/').href); } catch (e) {
      if (e instanceof SCError || e instanceof HttpError) continue;
      throw e;
    }
    const m = js.match(/client_id\s*:\s*"([0-9a-zA-Z]{32})"/);
    if (m) return m[1];
  }
  throw new SCError(T('Не удалось получить доступ к SoundCloud (client_id). Возможно, SoundCloud изменил сайт: нужно обновить Velvet Needle.'));
}

export async function clientId(force = false) {
  if (!force && cid.v) return cid.v;
  if (cid.pending) return cid.pending;   // один поиск ключа на все одновременные запросы
  cid.pending = (async () => {
    if (!force) {
      try {
        const v = ((await P.fs.readText(CID_FILE)) || '').trim();
        if (/^[0-9a-zA-Z]{32}$/.test(v)) { cid.v = v; return v; }
      } catch (e) { /* нет файла */ }
    }
    const v = await discoverClientId();
    cid.v = v;
    try { await P.fs.write(CID_FILE, v); } catch (e) { /* не страшно */ }
    return v;
  })();
  try { return await cid.pending; } finally { cid.pending = null; }
}

export function forgetClientId() { cid.v = null; }

// GET к api-v2. При 401/403 один раз обновляет client_id.
export async function api(path, params = {}) {
  for (const attempt of [0, 1]) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) q.set(k, String(v));
    q.set('client_id', await clientId(attempt === 1));
    let url = path.startsWith('http') ? path : config.SC_API + path;
    url = url.replace(/([?&])client_id=[^&]*&?/g, '$1').replace(/[?&]+$/, '');
    url += (url.includes('?') ? '&' : '?') + q.toString();
    try {
      const text = await retry(async () => (await open(url, { Accept: 'application/json', Referer: config.SC_SITE + '/' }, 'text')).data);
      try { return JSON.parse(text); } catch (e) { throw new SCError(T('SoundCloud вернул неожиданный ответ')); }
    } catch (e) {
      if (e instanceof HttpError) {
        if ([401, 403].includes(e.status) && attempt === 0) continue;
        if (e.status === 404) throw new SCError(T('Не найдено на SoundCloud (404)'));
        throw new SCError(T('SoundCloud вернул ошибку {0}', e.status));
      }
      throw e;
    }
  }
  throw new SCError(T('SoundCloud недоступен'));
}

// ---------------------------------------------------------------- модель трека
// «Артист - Трек» из названия, иначе артист из метаданных или автор загрузки
export function splitTitle(title, uploader, metaArtist = '') {
  for (const sep of [' - ', ' – ', ' — ']) {
    const i = title.indexOf(sep);
    if (i >= 0) {
      const a = title.slice(0, i), b = title.slice(i + sep.length);
      if (a.trim() && b.trim() && a.length <= 60) return [a.trim(), b.trim()];
    }
  }
  return [(metaArtist || uploader || '').trim(), title];
}

export function normTrack(t) {
  const user = t.user || {}, pm = t.publisher_metadata || {};
  const uploader = user.username || '';
  const rawTitle = (t.title || '').trim() || T('Без названия');
  const [artist, title] = splitTitle(rawTitle, uploader, pm.artist || '');
  const tcs = ((t.media || {}).transcodings || []).map((tc) => {
    const fmt = tc.format || {};
    return { url: tc.url, protocol: fmt.protocol, mime: fmt.mime_type || '', preset: tc.preset || '' };
  });
  return {
    sc_id: t.id !== null && t.id !== undefined ? String(t.id) : null,
    title, artist, uploader,
    album: pm.album_title || '',
    duration: (t.full_duration || t.duration || 0) / 1000,
    cover_url: t.artwork_url || user.avatar_url || '',
    url: t.permalink_url || '',
    plays: t.playback_count || 0,
    policy: t.policy || '',
    auth: t.track_authorization || '',
    transcodings: tcs,
  };
}

// Что отдаём интерфейсу: без служебных ссылок на потоки
export function publicView(n) {
  let cover = n.cover_url || '';
  if (cover) cover = cover.replace('-large.', '-t200x200.').replace('=w544-h544', '=w226-h226');
  return { sc_id: n.sc_id, title: n.title, artist: n.artist || '', duration: n.duration || 0, cover, url: n.url || '',
    plays: n.plays || 0, snip: n.policy === 'SNIP' };
}

const isTrack = (t) => t && typeof t === 'object' && (t.kind || 'track') === 'track' && t.policy !== 'BLOCK' && !!t.title;

export async function search(q, limit = 24, offset = 0) {
  const d = await api('/search/tracks', { q, limit, offset, linked_partitioning: 1 });
  return (d.collection || []).filter(isTrack).map(normTrack);
}

// Плейлисты содержат «заглушки» только с id: добираем метаданные пачками по 50
export async function hydrate(items) {
  const need = items.filter((i) => i && typeof i === 'object' && !i.title && i.id !== null && i.id !== undefined).map((i) => String(i.id));
  const got = {};
  for (let k = 0; k < need.length; k += 50) {
    try {
      for (const t of (await api('/tracks', { ids: need.slice(k, k + 50).join(',') })) || []) got[String(t.id)] = t;
    } catch (e) { if (!(e instanceof SCError)) throw e; }
  }
  const res = [];
  for (let i of items) {
    if (!i || typeof i !== 'object') continue;
    if (!i.title) i = got[String(i.id)];
    if (i && i.title) res.push(i);
  }
  return res;
}

export async function followShort(url) {
  let host = '';
  try { host = new URL(url).host.toLowerCase(); } catch (e) { return url; }
  if (['on.soundcloud.com', 'soundcloud.app.goo.gl'].includes(host)) {
    try { url = (await open(url, null, 'text')).url || url; } catch (e) { return url; }
  }
  // ссылка из мобильной версии сайта: те же страницы, но API знает только основной адрес
  return url.replace(/^(https?:\/\/)m\.soundcloud\.com(?=[/?#]|$)/i, '$1soundcloud.com');
}

async function paged(path) {
  const items = [];
  let next = null, n = 0, first = true;
  while (n < 40) {
    n += 1;
    const d = first ? await api(path, { limit: 200, linked_partitioning: 1 }) : await api(next);
    first = false;
    for (const it of d.collection || []) {
      if (!it || typeof it !== 'object') continue;
      const t = it.kind === 'track' ? it : (it.track && typeof it.track === 'object' ? it.track : null);
      if (t) items.push(t);
    }
    next = d.next_href;
    if (!next || items.length >= 1500) break;
  }
  return items;
}

const cache = new Map();

// Ссылка на трек, плейлист или профиль → { kind, title, cover, tracks: [norm] }
export async function expand(url) {
  url = url.trim();
  if (!url.includes('://')) url = 'https://' + url;
  url = await followShort(url);
  const hit = cache.get(url);
  if (hit && Date.now() - hit[0] < 600000) return hit[1];
  let pu;
  try { pu = new URL(url); } catch (e) { throw new SCError(T('Это не ссылка на SoundCloud')); }
  const siteHost = new URL(config.SC_SITE).host;
  if (!(pu.host.endsWith('soundcloud.com') || pu.host === siteHost)) throw new SCError(T('Это не ссылка на SoundCloud'));
  const parts = pu.pathname.split('/').filter(Boolean);
  let sub = null, target = url;
  if (parts.length === 2 && USER_SUB[parts[1]]) {
    sub = parts[1];
    target = `${pu.protocol}//${pu.host}/${parts[0]}`;
  }
  const obj = await api('/resolve', { url: target });
  const kind = obj.kind;
  let tracks, res;
  if (kind === 'track') {
    tracks = [obj];
    res = { kind: 'track', title: obj.title || '', cover: obj.artwork_url || '' };
  } else if (kind === 'playlist' || kind === 'system-playlist') {
    tracks = await hydrate(obj.tracks || []);
    res = { kind: 'playlist', title: obj.title || T('Плейлист'), cover: obj.artwork_url || (tracks.length ? tracks[0].artwork_url : '') || '' };
  } else if (kind === 'user') {
    const ep = USER_SUB[sub || 'tracks'];
    tracks = await hydrate(await paged(`/users/${obj.id}/${ep}`));
    const label = { tracks: T('треки'), likes: T('понравившиеся'), toptracks: T('популярное'), reposts: T('репосты') }[ep];
    res = { kind: 'user', title: `${obj.username || 'SoundCloud'}: ${label}`, cover: obj.avatar_url || '' };
  } else throw new SCError(T('Эта ссылка не похожа на трек или плейлист SoundCloud'));
  res.tracks = tracks.filter(isTrack).map(normTrack);
  cache.set(url, [Date.now(), res]);
  while (cache.size > 3) cache.delete(cache.keys().next().value);
  return res;
}

// Свежие данные трека: токены потоков живут недолго
export async function fresh(scId) { return normTrack(await api(`/tracks/${scId}`)); }

// ---------------------------------------------------------------- открытие новой музыки: похожее, профили, альбомы
const coll = async (path, params = {}) => ((await api(path, { limit: 40, linked_partitioning: 1, ...params })).collection || []).filter((x) => x && typeof x === 'object');
const sized = (url, size) => (url || '').replace(/-(large|t200x200)\./, `-${size}.`);
const small = (url) => sized(url, 't200x200'), big = (url) => sized(url, 't500x500');

// Похожие треки, как в блоке «Related tracks» на сайте
export async function related(scId, limit = 20) { return (await coll(`/tracks/${scId}/related`, { limit, linked_partitioning: null })).filter(isTrack).map(normTrack); }

// Есть ли у трека поток, который умеет проиграть телефон
export const streamable = (n) => plan(n.transcodings || []).length > 0 && n.policy !== 'SNIP' && n.policy !== 'BLOCK';

export const normUser = (u) => ({ id: String(u.id), name: u.username || u.full_name || 'SoundCloud', avatar: small(u.avatar_url), followers: u.followers_count || 0,
  tracks: u.track_count || 0, url: u.permalink_url || '', city: u.city || '' });
const hasId = (u) => u.id !== null && u.id !== undefined;

export async function searchUsers(q, limit = 12) { return (await coll('/search/users', { q, limit, linked_partitioning: null })).filter(hasId).map(normUser); }

// Профиль целиком: шапка-баннер, описание, счётчики
export async function userFull(uid) {
  const u = await api(`/users/${uid}`);
  const vis = (u.visuals && u.visuals.visuals) || [], badges = u.badges || {};
  return { ...normUser(u), username: u.username || '', full_name: (u.full_name || '').trim(), avatar_big: big(u.avatar_url), banner: vis.length ? vis[0].visual_url || '' : '',
    bio: (u.description || '').trim().slice(0, 4000), country: u.country_code || '', followings: u.followings_count || 0, playlists: u.playlist_count || 0,
    likes: u.likes_count || u.public_favorites_count || 0, reposts: u.reposts_count || 0, verified: !!(u.verified || badges.verified),
    pro: !!(badges.pro || badges.pro_unlimited), since: (u.created_at || '').slice(0, 4) };
}

const SET_TYPE = { album: 'Альбом', ep: 'EP', single: 'Сингл', compilation: 'Сборник' };

// Альбом или плейлист SoundCloud: для полок и страницы плейлиста
export function normSet(p) {
  const user = p.user || {}, tracks = p.tracks || [];
  const st = String(p.set_type || (p.is_album ? 'album' : '')).toLowerCase();
  const date = p.release_date || p.published_at || p.display_date || p.created_at || '';
  const art = p.artwork_url || (tracks.find((t) => t && t.artwork_url) || {}).artwork_url || user.avatar_url || '';
  return { id: String(p.id), title: (p.title || T('Без названия')).trim(), cover: small(art), cover_big: big(art), count: p.track_count || tracks.length,
    duration: (p.duration || 0) / 1000, year: date.slice(0, 4), likes: p.likes_count || 0, url: p.permalink_url || '', type: T(SET_TYPE[st] || 'Плейлист'),
    album: st in SET_TYPE, artist: user.username || '', artist_id: String(user.id || ''), desc: (p.description || '').trim().slice(0, 2000) };
}

// Альбомы (albums) или плейлисты без альбомов (playlists)
export async function userSets(uid, kind) { return (await coll(`/users/${uid}/${kind === 'albums' ? 'albums' : 'playlists_without_albums'}`)).filter(hasId).map(normSet); }

// Репосты или лайки: вперемешку треки и плейлисты
export async function userMixed(uid, kind) {
  const tracks = [], sets = [];
  for (const it of await coll(kind === 'reposts' ? `/stream/users/${uid}/reposts` : `/users/${uid}/likes`, { limit: 60 })) {
    if (isTrack(it.track)) tracks.push(normTrack(it.track));
    else if (it.playlist && hasId(it.playlist)) sets.push(normSet(it.playlist));
  }
  return { tracks, sets };
}

export async function relatedUsers(uid) {
  try { return (await coll(`/users/${uid}/relatedartists`, { limit: 20 })).filter(hasId).map(normUser); } catch (e) { if (e instanceof SCError) return []; throw e; }
}

// Плейлист или альбом целиком, с треками
export async function playlist(pid) {
  const p = await api(`/playlists/${pid}`, { representation: 'full' });
  return { info: normSet(p), tracks: (await hydrate(p.tracks || [])).filter(isTrack).map(normTrack) };
}

// Треки исполнителя: популярные (toptracks) или все по дате (tracks)
export async function userTracks(uid, kind = 'toptracks', limit = 50) {
  return (await coll(`/users/${uid}/${kind}`, { limit })).map((it) => ((it.kind || 'track') === 'track' ? it : it.track)).filter(isTrack).map(normTrack);
}

// ---------------------------------------------------------------- скачивание
// (крупная, маленькая) — у SoundCloud размер задаётся суффиксом в имени
// Крупная 500×500 и маленькая 300×300: на экране телефона точки в 2–3 раза плотнее, и прежняя 100×100 расплывалась
const SIZE_RE = /-(large|t\d+x\d+)\.(jpg|jpeg|png)/i;
export function coverVariants(coverUrl) {
  if (!coverUrl) return [null, null];
  if (SIZE_RE.test(coverUrl)) return [coverUrl.replace(SIZE_RE, '-t500x500.$2'), coverUrl.replace(SIZE_RE, '-t300x300.$2')];
  if (/=w\d+-h\d+/.test(coverUrl)) return [544, 300].map((n) => coverUrl.replace(/=w\d+-h\d+/, `=w${n}-h${n}`));   // обложки YouTube Music
  return [coverUrl, coverUrl];
}

async function streamUrl(tc, auth) {
  const d = await api(tc.url, { track_authorization: auth || null });
  if (!d.url) throw new SCError(T('Пустая ссылка на поток'));
  return d.url;
}

// Порядок попыток: mp3 напрямую, mp3 кусками HLS, затем AAC (лучшее качество первым).
// «audio/mpegurl» — адаптивный плейлист, а не mp3: его не берём.
const isMp3 = (t) => /^audio\/mpeg\s*(;|$)/i.test(t.mime || '');
const isAac = (t) => /^audio\/mp4/i.test(t.mime || '') && !/opus|flac/i.test(t.mime || '');
const kbps = (t) => Number((/(\d+)k/.exec(t.preset || '') || [0, 0])[1]);

export function plan(tcs) {
  const prog = tcs.filter((t) => t.protocol === 'progressive' && isMp3(t)).map((t) => ({ ...t, kind: 'mp3' }));
  const hls = tcs.filter((t) => t.protocol === 'hls' && isMp3(t)).map((t) => ({ ...t, kind: 'mp3' }));
  const aac = tcs.filter((t) => t.protocol === 'hls' && isAac(t)).sort((a, b) => kbps(b) - kbps(a)).map((t) => ({ ...t, kind: 'aac' }));
  return [...prog, ...hls, ...aac];
}

// Скачивает трек в файл rel и возвращает его расширение: '.mp3' или '.m4a'.
// meta = { title, artist, album, cover } — теги внутри файла (ID3 у mp3, iTunes-теги у m4a).
// mp3: прямой поток или HLS-сегменты, которые склеиваются байтами. AAC: фрагменты fMP4 → обычный .m4a.
export async function download(info, rel, meta = {}, progress = null, cancelled = null) {
  const steps = plan(info.transcodings || []);
  if (!steps.length) throw new SCError(T('У трека нет доступного потока (возможно, он только по подписке)'));
  let last = null;
  for (const tc of steps) {
    try {
      const url = await streamUrl(tc, info.auth);
      if (tc.kind === 'aac') {
        await copyHlsMp4(url, rel, meta, progress, cancelled);
        return '.m4a';
      }
      await P.fs.write(rel, buildId3(meta.title || '', meta.artist || '', meta.album || '', meta.cover || null));
      if (tc.protocol === 'progressive') await copyProgressive(url, rel, progress, cancelled);
      else await copyHls(url, rel, progress, cancelled);
      return '.mp3';
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      if (e instanceof Mp4Error) { last = new SCError(T('поток AAC не разобрать: ') + e.message); continue; }
      if (e instanceof SCError || e instanceof HttpError || e instanceof NetError) { last = e; continue; }
      throw e;
    }
  }
  if (last && (last.net || last instanceof NetError)) throw netError(last.net ? last.message : T('Нет связи с {0}: {1}', 'SoundCloud', last.message));
  throw new SCError(T('Не удалось скачать поток: {0}', last && last.message));
}

const CHUNK = 1 << 20;

// Прямой поток кусками по мегабайту: прогресс, отмена и меньше памяти на телефоне.
// Если сервер не умеет докачку (Range), он отдаёт файл целиком одним ответом.
async function copyProgressive(url, rel, progress, cancelled) {
  let got = 0, total = 0;
  for (;;) {
    if (cancelled && cancelled()) throw new Cancelled();
    const r = await retry(() => P.http.request({ url, headers: { ...headers(), Range: `bytes=${got}-${got + CHUNK - 1}` }, type: 'bytes', timeout: 30000 })
      .then((x) => { if (x.status >= 400 && x.status !== 416) throw new HttpError(x.status, url); return x; }));
    if (r.status === 416) break;
    const data = r.data;
    if (r.status !== 206) {   // весь файл сразу
      if (got > 0) throw new SCError(T('Сервер перестал отдавать файл по частям'));
      await P.fs.append(rel, data);
      got = data.length;
      break;
    }
    const m = /\/(\d+)\s*$/.exec(r.headers['content-range'] || '');
    total = m ? Number(m[1]) : 0;
    if (data.length) await P.fs.append(rel, data);
    got += data.length;
    if (progress && total) progress(Math.min(0.99, got / total));
    if (!data.length || (total ? got >= total : data.length < CHUNK)) break;
  }
  if (got < 1024) throw new SCError(T('Слишком короткий файл'));
  if (total && got < total) throw new SCError(T('Загрузка оборвалась'));  // без этого в библиотеку попал бы трек без хвоста
}

// Куски потока: качаются по несколько сразу, а записываются строго по порядку
const AHEAD = 5;
async function eachSegment(segs, write, progress, cancelled) {
  const q = [];
  let next = 0;
  const fill = () => { while (q.length < AHEAD && next < segs.length) { const p = fetchBytes(segs[next++]); p.catch(() => {}); q.push(p); } };
  for (let i = 0; i < segs.length; i++) {
    if (cancelled && cancelled()) throw new Cancelled();
    fill();
    await write(await q.shift());
    if (progress) progress(Math.min(0.99, (i + 1) / segs.length));
  }
}

async function copyHls(url, rel, progress, cancelled) {
  const pl = await fetchText(url);
  if (pl.includes('#EXT-X-KEY') && !pl.includes('METHOD=NONE')) throw new SCError(T('Поток зашифрован'));
  const segs = pl.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => new URL(l, url).href);
  if (!segs.length) throw new SCError(T('Пустой плейлист HLS'));
  await eachSegment(segs, (b) => P.fs.append(rel, b), progress, cancelled);
}

// AAC во фрагментах fMP4: заголовок #EXT-X-MAP и куски .m4s. Собираем обычный .m4a (см. fmp4.js).
async function copyHlsMp4(url, rel, meta, progress, cancelled) {
  const pl = await fetchText(url);
  if (pl.includes('#EXT-X-KEY') && !pl.includes('METHOD=NONE')) throw new SCError(T('Поток зашифрован'));
  const map = /#EXT-X-MAP:[^\n]*URI="([^"]+)"/.exec(pl);
  if (!map) throw new SCError(T('В потоке AAC нет заголовка'));
  const segs = pl.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => new URL(l, url).href);
  if (!segs.length) throw new SCError(T('Пустой плейлист HLS'));
  const w = new M4aWriter(await fetchBytes(new URL(map[1], url).href));
  await P.fs.write(rel, w.header());
  await eachSegment(segs, (b) => P.fs.append(rel, w.segment(b)), progress, cancelled);
  await P.fs.append(rel, w.finish(meta));
}
