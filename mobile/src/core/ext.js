// Другие каталоги: YouTube Music и Spotify (перенос pulsar/ext.py).
//
// Отсюда берутся названия, исполнители, длина и состав плейлистов. Звук плеер находит сам: тот же трек на SoundCloud.
// На ПК, если трека там нет, его скачивает с YouTube программа yt-dlp; на телефоне её нет, такие треки отмечаются.
// Поток Spotify защищён, его не трогаем.
//
// У такого трека вместо номера SoundCloud свой ключ: «yt.<видео>» или «sp.<трек>». Аккаунт и ключи доступа не нужны:
// YouTube Music отвечает как своему сайту, а Spotify отдаёт состав плейлиста во встраиваемом виджете.
import { HttpError, NetError } from './platform.js';
import { config } from './config.js';
import * as sc from './sc.js';
import { SCError } from './sc.js';
import { T } from '../i18n/index.js';

const NAMES = { yt: 'YouTube Music', sp: 'Spotify' };
const SP_LIMIT = 100;   // больше виджет Spotify не показывает

// Трека нет там, откуда плеер берёт звук
export class Missing extends SCError {}

export const isKey = (k) => /^(yt|sp)\.[\w-]{6,40}$/.test(String(k || ''));
const parse = (url) => { try { return new URL(url.includes('://') ? url : 'https://' + url); } catch (e) { return null; } };
const hostOf = (url) => { const u = parse(url); return u ? u.hostname.toLowerCase() : ''; };

// Чья это ссылка: 'yt', 'sp' или null
export function sourceOf(url) {
  url = (url || '').trim();
  if (/^spotify:(track|album|playlist):/.test(url)) return 'sp';
  const host = hostOf(url);
  if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) return 'yt';
  if (['spotify.com', 'spotify.link', 'spotify.app.link'].includes(host) || host.endsWith('.spotify.com')) return 'sp';
  return null;
}

const xidOf = (key) => key.slice(3);
export const pageUrl = (key) => (key.startsWith('yt.') ? 'https://music.youtube.com/watch?v=' : 'https://open.spotify.com/track/') + xidOf(key);

// Ключ трека по его адресу (так он записан в библиотеке) или null
export function keyOf(url) {
  let m = /music\.youtube\.com\/watch\?v=([\w-]{6,})$/.exec(url || '');
  if (m) return 'yt.' + m[1];
  m = /open\.spotify\.com\/track\/(\w{6,})$/.exec(url || '');
  return m ? 'sp.' + m[1] : null;
}

function item(key, title, artist, duration, cover = '', album = '') {
  artist = artist.trim();
  return { sc_id: key, title: title.trim() || T('Без названия'), artist, uploader: artist, album: album.trim(), duration: Number(duration || 0), cover_url: cover || '',
    url: pageUrl(key), plays: 0, policy: '', auth: '', transcodings: [] };
}

// что известно о показанных треках: плеер потом просит звук только по ключу
const known = new Map();
function remember(rows) {
  for (const n of rows) { known.delete(n.sc_id); known.set(n.sc_id, n); }
  while (known.size > 6000) known.delete(known.keys().next().value);
  return rows;
}
export async function meta(key) {
  const n = known.get(key);
  if (n) return n;
  // приложение перезапускали, а трек остался в очереди или в истории
  return remember([key.startsWith('yt.') ? await ytVideo(xidOf(key)) : (await spExpand('track', xidOf(key))).tracks[0]])[0];
}

async function guard(name, fn) {
  try { return await fn(); } catch (e) {
    if (e instanceof SCError) throw e;
    if (e instanceof HttpError) throw new SCError(e.status === 404 ? T('Не найдено: проверьте ссылку') : T('{0} вернул ошибку {1}', name, e.status));
    if (e instanceof NetError) throw sc.netError(T('Нет связи с {0}: {1}', name, e.message));
    throw new SCError(T('{0} вернул неожиданный ответ', name));   // сайт изменился, разобрать ответ не вышло
  }
}

// ---------------------------------------------------------------- YouTube Music
const SONGS = 'EgWKAQIIAWoKEAkQBRAKEAMQBA==';       // фильтр сайта «Композиции»
const LISTS = 'EgeKAQQoAEABagoQCRAFEAoQAxAE';       // «Плейлисты сообщества»

function yt(endpoint, body) {
  const d = new Date(), day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const data = { ...body, context: { client: { clientName: 'WEB_REMIX', clientVersion: `1.${day}.01.00`, hl: 'en' } } };
  const base = config.YTM;
  return guard(NAMES.yt, async () => {
    const r = await sc.fetchPost(`${base}/youtubei/v1/${endpoint}?prettyPrint=false`, data, { Origin: base, Referer: base + '/' }, NAMES.yt);
    if (!r || typeof r !== 'object') throw new TypeError('not json');
    return r;
  });
}

// Все блоки с этим именем, в порядке появления
function* find(o, name) {
  if (Array.isArray(o)) for (const v of o) yield* find(v, name);
  else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === name) yield v; else yield* find(v, name); }
}
const first = (o, name) => find(o, name).next().value;
const text = (o) => ((o && o.runs) || []).map((r) => r.text || '').join('');
const colText = (c) => (Object.values(c)[0] || {}).text;

function seconds(s) {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d\d)$/.exec((s || '').trim());
  return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}
function thumb(o) {
  let best = null;
  for (const block of find(o, 'thumbnails')) for (const t of block) if (t && t.url && (!best || (t.width || 0) > (best.width || 0))) best = t;
  return best ? best.url.replace(/=w\d+-h\d+/, '=w544-h544') : '';
}

// Строка поиска или плейлиста. Без номера видео (трек удалён или закрыт) вернёт null.
function ytRow(r, { album = '', artist = '', cover = '' } = {}) {
  const cols = (r.flexColumns || []).map(colText);
  const vid = (r.playlistItemData || {}).videoId || first(r.overlay, 'videoId') || first(cols, 'videoId');
  const name = cols.length ? text(cols[0]) : '';
  if (!vid || !name) return null;
  const parts = cols.slice(1).flatMap((c) => text(c).split(' • ')).map((p) => p.trim());
  const fixed = (r.fixedColumns || []).map((c) => text(colText(c)));
  const dur = [...fixed, ...parts].map(seconds).find(Boolean) || 0;
  const words = parts.filter((p) => p && !seconds(p) && !/^([\d.,]+[KMB]? (plays|views)|Song|Video)$/.test(p));
  let who = words.length ? words[0] : artist, title = name;
  const kind = first(cols.slice(0, 1), 'musicVideoType');
  if (kind && kind !== 'MUSIC_VIDEO_TYPE_ATV') [who, title] = sc.splitTitle(title, who);   // обычное видео: исполнитель чаще всего в названии, а не в имени канала
  return item('yt.' + vid, title, who, dur, thumb(r.thumbnail) || cover, album || words[1] || '');
}
const ytRows = (o, kw) => [...find(o, 'musicResponsiveListItemRenderer')].map((r) => ytRow(r, kw)).filter(Boolean);

function ytNext(o) {
  for (const t of find(o, 'continuationCommand')) if (t.token) return t.token;
  return (first(o, 'nextContinuationData') || {}).continuation || null;
}

const pages = new Map();   // запрос → найденное и метка следующей страницы

// { rows, more }: треки и есть ли ещё
export async function ytSearch(q, limit = 24, offset = 0) {
  let st = offset ? pages.get(q) : null;
  if (!st) {
    const d = await yt('search', { query: q, params: SONGS });
    st = { rows: ytRows(d), next: ytNext(d) };
    pages.set(q, st);
    while (pages.size > 8) pages.delete(pages.keys().next().value);
  }
  while (st.rows.length < offset + limit && st.next) {
    const d = await yt('search', { continuation: st.next }), more = ytRows(d), have = new Set(st.rows.map((n) => n.sc_id));
    st.next = more.length ? ytNext(d) : null;
    st.rows.push(...more.filter((n) => !have.has(n.sc_id)));
  }
  return { rows: remember(st.rows.slice(offset, offset + limit)), more: !!st.next || st.rows.length > offset + limit };
}

export async function ytPlaylists(q) {
  const out = [];
  for (const r of find(await yt('search', { query: q, params: LISTS }), 'musicResponsiveListItemRenderer')) {
    const pid = [...find(r, 'browseId')].find((b) => b.startsWith('VL')), cols = (r.flexColumns || []).map((c) => text(colText(c)));
    if (pid && cols[0]) out.push({ title: cols[0], sub: cols[1] || '', cover: smallCover(thumb(r.thumbnail)), url: 'https://music.youtube.com/playlist?list=' + pid.slice(2) });
  }
  return out;
}

async function ytList(browseId) {
  let d = await yt('browse', { browseId });
  if (browseId.includes('OLAK5uy_')) {   // так выглядит ссылка «Поделиться» у альбома: название и обложка есть только на его странице
    const page = [...find(d, 'browseId')].find((b) => typeof b === 'string' && b.startsWith('MPRE'));
    if (page) { browseId = page; d = await yt('browse', { browseId }); }
  }
  const head = first(d, 'musicResponsiveHeaderRenderer') || first(d, 'musicDetailHeaderRenderer') || {};
  const title = text(head.title) || T('Плейлист'), cover = thumb(head);
  const kw = browseId.startsWith('MPRE') ? { album: title, artist: text(head.straplineTextOne), cover } : {};
  const shelf = first(d, 'musicPlaylistShelfRenderer') || first(d, 'musicShelfRenderer') || {};
  const rows = new Map();
  const put = (list) => { for (const n of list) if (!rows.has(n.sc_id)) rows.set(n.sc_id, n); return list.length; };
  put(ytRows(shelf, kw));
  let token = ytNext(shelf);
  while (token && rows.size < 3000) {
    const page = await yt('browse', { continuation: token });
    token = put(ytRows(page, kw)) ? ytNext(page) : null;
  }
  if (!rows.size) throw new SCError(T('Плейлист пуст, закрыт или удалён'));
  const tracks = [...rows.values()];
  return { kind: 'playlist', title, cover: cover || tracks[0].cover_url, tracks };
}

async function ytVideo(vid) {
  const d = await yt('next', { videoId: vid, isAudioOnly: true });
  const r = [...find(d, 'playlistPanelVideoRenderer')].find((x) => x.videoId === vid);
  if (!r) throw new SCError(T('Не найдено: проверьте ссылку'));
  const parts = text(r.longBylineText).split(' • '), kind = first(r.navigationEndpoint, 'musicVideoType');
  const song = !kind || kind === 'MUSIC_VIDEO_TYPE_ATV';
  let title = text(r.title), who = parts[0];
  if (!song) [who, title] = sc.splitTitle(title, who);
  return item('yt.' + vid, title, who, seconds(text(r.lengthText)), thumb(r.thumbnail), song && parts.length > 2 ? parts[1] : '');
}

async function ytExpand(url) {
  const u = parse(url), parts = u.pathname.split('/').filter(Boolean), lst = u.searchParams.get('list') || '';
  let vid = u.searchParams.get('v') || '';
  if (u.hostname.toLowerCase() === 'youtu.be' && parts.length) vid = parts[0];
  else if (parts.length === 2 && ['shorts', 'embed', 'live'].includes(parts[0])) vid = parts[1];
  else if (parts.length === 2 && parts[0] === 'browse' && /^(VL|MPRE)/.test(parts[1])) return ytList(parts[1]);
  const own = ['LM', 'LL', 'WL'].includes(lst);
  if (own && !vid) throw new SCError(T('Это личный плейлист, его видно только из аккаунта. Откройте к нему доступ по ссылке'));
  // в адресе открытого трека часто есть и плейлист; «RD…» — бесконечное радио от этого трека, а не плейлист
  if (/^[\w-]+$/.test(lst) && !(vid && (own || /^RD(?!CLAK)/.test(lst)))) return ytList('VL' + lst);
  if (/^[\w-]{11}$/.test(vid)) {
    const n = await ytVideo(vid);
    return { kind: 'track', title: n.title, cover: n.cover_url, tracks: [n] };
  }
  throw new SCError(T('Эта ссылка не похожа на трек или плейлист YouTube Music'));
}

// ---------------------------------------------------------------- Spotify
async function spExpand(kind, xid) {
  const e = await guard(NAMES.sp, async () => {
    const page = await sc.fetchText(`${config.SPOTIFY}/embed/${kind}/${xid}`, null, NAMES.sp);
    const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(page);
    return m ? ((JSON.parse(m[1]).props.pageProps.state || {}).data || {}).entity : null;
  });
  if (!e) throw new SCError(T('Не найдено: проверьте ссылку'));
  let images = ((e.visualIdentity || {}).image || []).filter((i) => i.url);
  if (!images.length) images = (e.coverArt || {}).sources || [];
  const size = (i) => i.maxWidth || i.width || 0;
  const cover = (images.reduce((a, b) => (a && size(a) >= size(b) ? a : b), null) || {}).url || '';
  const title = e.name || e.title || T('Без названия');
  if (kind === 'track') {
    const who = (e.artists || []).map((a) => a.name || '').join(', ');
    return { kind: 'track', title, cover, tracks: [item('sp.' + xid, title, who, (e.duration || 0) / 1000, cover)] };
  }
  const list = e.trackList || [], rows = new Map(), album = kind === 'album';
  for (const t of list) {
    const id = (t.uri || '').split(':');
    if (id.length !== 3 || id[1] !== 'track' || rows.has(id[2])) continue;   // подкасты и файлы с компьютера
    rows.set(id[2], item('sp.' + id[2], t.title || '', (t.subtitle || '').replace(/\u00a0/g, ' '), (t.duration || 0) / 1000, album ? cover : '', album ? title : ''));
  }
  const res = { kind: 'playlist', title, cover, tracks: [...rows.values()] };
  if (kind === 'playlist' && list.length >= SP_LIMIT) res.note = T('Spotify показывает без входа только первые 100 треков плейлиста.');
  return res;
}

async function spLink(url) {
  let m = /^spotify:(track|album|playlist):(\w+)/.exec(url);
  if (m) return [m[1], m[2]];
  if (['spotify.link', 'spotify.app.link'].includes(hostOf(url))) url = await guard(NAMES.sp, () => sc.finalUrl(parse(url).href));
  m = /\/(track|album|playlist)\/(\w+)/.exec((parse(url) || {}).pathname || '');
  if (!m) throw new SCError(T('Эта ссылка не похожа на трек, альбом или плейлист Spotify'));
  return [m[1], m[2]];
}

// Ссылка на трек, альбом или плейлист → { kind, title, cover, tracks, note? }
export async function expand(url) {
  url = url.trim();
  const res = sourceOf(url) === 'yt' ? await ytExpand(url) : await spExpand(...await spLink(url));
  remember(res.tracks);
  return res;
}

// ---------------------------------------------------------------- тот же трек на SoundCloud
// Границы слов с учётом русских букв: обычная \b знает только латиницу
const L = '[\\p{L}\\p{N}_]', rx = (body, flags = 'u') => new RegExp(`(?<!${L})(?:${body})(?!${L})`, flags);
// пометки, которые не делают трек другим, и слова, после которых это уже другая версия
const JUNK = rx('official|audio|video|lyrics?|visuali[sz]er|remaster(?:ed)?|explicit|clean|hd|hq|4k|prod|produced|radio edit|(?:single|album|original) version|original mix|mono|stereo|bonus track|from|клип|премьера|текст');
const GUEST = rx('feat|ft|featuring|with|при уч(?:астии)?');
const VERSION = 'remix|rmx|cover|slowed|sped up|speed up|nightcore|karaoke|instrumental|live|8d|reverb|mashup|bootleg|acapella|acoustic|orchestral|extended|flip|edit|demo|ремикс|кавер|минус|караоке|концерт';
const VERSION_ONE = rx(VERSION);
const SMALL = 'the a an and feat ft featuring x vs и mp3 m4a wav'.split(' ');

const fold = (s) => (s || '').toLowerCase().replace(/ё/g, 'е').replace(/й/g, 'и').normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’]/g, '');
const split = (s) => s.match(/[\p{L}\p{N}_]+/gu) || [];
const words = (s) => split(fold(s));
const VERSION_ALL = rx(VERSION, 'gu'), FEAT = rx('feat|ft|featuring');
const AND = new RegExp(`,|&|(?<!${L})(?:feat|ft)(?!${L})\\.?|(?<!${L})x(?!${L})| и `, 'iu');
const isJunk = (s) => JUNK.test(s) && !VERSION_ONE.test(s.replace('radio edit', ''));

// Название без «[Official Video]», «(prod. …)», «- Remastered 2011»; guests = false убирает и «(feat. …)»
function clean(title, guests = true) {
  let s = fold(title).replace(/[([]([^)\]]*)[)\]]/g, (m, x) => (isJunk(x) || (!guests && GUEST.test(x) && !VERSION_ONE.test(x)) ? ' ' : ` ${x} `));
  const i = s.lastIndexOf(' - ');
  if (i >= 0 && s.slice(0, i).trim() && isJunk(s.slice(i + 3))) s = s.slice(0, i);
  return guests ? s : s.split(FEAT)[0];
}
// Слова, которые обязаны быть в названии того же трека
const core = (title) => { const w = split(clean(title, false)); return w.length ? w : words(title); };
const versions = (title) => [...new Set(words(title).join(' ').replace('radio edit', '').match(VERSION_ALL) || [])].sort().join();
const artists = (s) => (s || '').split(AND).map((a) => a.trim()).filter(Boolean);

// Насколько got похож на want: число (больше — лучше) или null, если это другой трек или другая его версия.
// На SoundCloud под тем же названием лежат каверы и ремиксы, поэтому лишних слов быть не должно.
export function score(want, got) {
  const title = new Set([...words(got.title), ...words(got.artist)]), need = core(want.title);
  if (!need.every((w) => title.has(w)) || versions(want.title) !== versions(got.title)) return null;
  const names = artists(want.artist).map(words).filter((n) => n.length);
  const own = new Set(words(got.uploader)), who = new Set([...own, ...words(got.artist)]);
  const named = (set) => names.some((n) => n.every((w) => set.has(w)));
  let points = named(who) ? 20 : named(title) ? 10 : 0;
  if (!points) return null;
  const official = named(own), usual = new Set([...need, ...words(want.title), ...words(want.artist), ...SMALL]);
  if ([...split(clean(got.title)), ...words(got.artist)].some((w) => !usual.has(w) && !/^(19|20)\d\d$/.test(w))) return null;
  if (want.duration && got.duration) {
    const diff = Math.abs(want.duration - got.duration);
    if (diff > (official ? Math.max(5, want.duration * 0.03) : 3)) return null;
    points -= diff;
  }
  return points + (official ? 10 : 0);
}

const hits = new Map();   // ключ → [когда, трек SoundCloud или null]

// Тот же трек на SoundCloud. Missing, если его там нет.
export async function resolve(n) {
  let hit = hits.get(n.sc_id);
  if (!hit || Date.now() - hit[0] > 1800000) {
    const q = [...artists(n.artist).slice(0, 1), ...core(n.title)].join(' ');
    let best = null, top = null;
    for (const r of await sc.search(q, 30)) {
      if (!sc.streamable(r)) continue;
      const p = score(n, r);
      if (p !== null && (top === null || p > top)) { top = p; best = r; }
    }
    hit = [Date.now(), best];
    hits.set(n.sc_id, hit);
    while (hits.size > 4000) hits.delete(hits.keys().next().value);
  }
  if (!hit[1]) throw new Missing(T('Трека нет на SoundCloud'));
  return hit[1];
}

// Ищет звук для многих треков сразу: Map ключ → трек SoundCloud или null. Ошибка сети — ещё не «нет»: такого ключа в ответе не будет.
export async function resolveAll(rows, step = null, stop = null) {
  const out = new Map(), queue = [...rows];
  let done = 0;
  const worker = async () => {
    while (queue.length && !(stop && stop())) {
      const n = queue.shift();
      try { out.set(n.sc_id, await resolve(n)); } catch (e) {
        if (e instanceof Missing) out.set(n.sc_id, null);
        else if (!(e instanceof SCError)) throw e;
      }
      done += 1;
      if (step) step(done);
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  return out;
}

export const smallCover = (url) => (url || '').replace('=w544-h544', '=w226-h226');
export const bigCover = (url) => (url || '').replace('=w226-h226', '=w544-h544');

// Данные для загрузки: название и обложка из каталога, поток с SoundCloud
export async function audioInfo(info) {
  const key = info.sc_id;
  const n = { ...(known.get(key) || (info.duration ? info : await meta(key))) };
  const f = await resolve(n);
  if (!n.cover_url && key.startsWith('sp.')) {   // в плейлисте Spotify обложек треков нет, только на странице трека
    try { n.cover_url = (await spExpand('track', xidOf(key))).cover; } catch (e) { if (!(e instanceof SCError)) throw e; }
  }
  return { ...n, title: info.title || n.title, artist: info.artist || n.artist, url: pageUrl(key), sc_id: f.sc_id, auth: f.auth, policy: f.policy,
    transcodings: f.transcodings, duration: f.duration, cover_url: n.cover_url || f.cover_url };
}

// Для проверок: забыть найденное
export function forget() { hits.clear(); known.clear(); pages.clear(); }
