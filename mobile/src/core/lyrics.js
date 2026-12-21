// Поиск текстов песен в LRCLIB (бесплатная база с синхронизированными строками). Перенос pulsar/lyrics.py.
//
// Главное правило: лучше не найти текст, чем показать чужой. Кандидат принимается, только если
// совпадает название, совпадает исполнитель (или название совпадает почти дословно и длительность та же)
// и длительность записи не слишком отличается от трека. Всё остальное можно выбрать вручную через candidates().
//
// Регулярные выражения Python понимают \w и \b для любых букв, а в JavaScript только для латиницы.
// Поэтому \b здесь заменён на W_B (граница слова с учётом кириллицы), а \w на [\p{L}\p{N}_].
import { P, NetError, sleep } from './platform.js';
import { config } from './config.js';
import { ratio as seqRatio } from './difflib.js';
import { T } from '../i18n/index.js';

export class LyricsError extends Error {
  constructor(msg) { super(msg); this.expected = true; }
}

// Ссылку нельзя использовать: чужой сайт, непонятный адрес, в записи нет текста
export class LinkError extends Error {
  constructor(msg) { super(msg); this.expected = true; this.code = 400; }
}

const W = '[\\p{L}\\p{N}_]';
const B = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;
const rx = (src, flags = '') => new RegExp(src.replace(/\\b/g, B).replace(/\\w/g, W), flags + 'u');

const NOISE = rx('\\b(official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|free\\s*(?:dl|download)|download|out now|' +
  'prod\\.?|prod by|produced by|remaster(?:ed)?|slowed|reverb|sped up|speed up|nightcore|bass boosted|' +
  'explicit|премьера|клип|текст)\\b', 'i');
const FEAT = rx('\\b(?:feat|ft|featuring|prod|prod by)\\b\\.?', 'i');

// Метки ускоренных и замедленных версий. Слово «slow» само по себе не считаем: оно бывает в названиях.
const SPEED_UP = '(?:sped[\\s\\-]*up|speed[\\s\\-]*up|spedup|nightcore|ускорен\\w*)';
const SPEED_DOWN = '(?:slowed(?:[\\s\\-]*down)?|slow[\\s\\-]*(?:\\+|&|and|n)[\\s\\-]*reverb|замедлен\\w*)';
const REVERB = '(?:\\s*(?:\\+|&|and|n)\\s*reverb(?:ed)?)?';
const SPEED_TAIL = rx(`(?:\\s*[-–—|/•]\\s*)?\\b(?:${SPEED_UP}|${SPEED_DOWN})\\b${REVERB}(?:\\s+(?:version|ver\\.?|edit|remix|mix))?`, 'gi');
const SPEED_UP_RX = rx(`\\b${SPEED_UP}\\b`, 'i');
const SPEED_DOWN_RX = rx(`\\b${SPEED_DOWN}\\b`, 'i');

// 'up' для sped up / nightcore, 'down' для slowed, иначе null
export function speedKind(title) {
  const s = title || '';
  if (SPEED_UP_RX.test(s)) return 'up';
  if (SPEED_DOWN_RX.test(s)) return 'down';
  return null;
}

function strip(s, chars) {
  let a = 0, b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

const BRACKETS = /[([{][^)\]}]*[)\]}]/gu;
const FEAT_TAIL = rx('\\s+(?:feat|ft|featuring|prod)\\b\\.?\\s.*$', 'i');
const PROD_TAIL = rx('\\s*\\b(?:prod\\.?|prod by)\\b.*$', 'i');

// Убирает мусор из названия: (Official Video), [Free DL], feat. …, prod. …, метки sped up / slowed
export function clean(s) {
  s = s || '';
  s = s.replace(BRACKETS, (g) => (NOISE.test(g) || FEAT.test(g) ? '' : g));
  s = s.replace(SPEED_TAIL, ' ');
  s = s.replace(FEAT_TAIL, '');
  s = s.replace(PROD_TAIL, '');
  return strip(s.replace(/\s+/gu, ' '), ' -–—|/•*');
}

// Python round(): половинки к чётному, как в оригинале
function pyRound(x, n = 0) {
  const k = 10 ** n, v = x * k, f = Math.floor(v), d = v - f;
  let r = d > 0.5 + 1e-9 ? f + 1 : d < 0.5 - 1e-9 ? f : (f % 2 === 0 ? f : f + 1);
  return r / k;
}

// Во сколько раз надо сжать таймкоды: у ускоренной версии трек короче, чем запись в базе.
// Растягиваем сами только когда название прямо говорит об ускорении или замедлении.
export function autoScale(title, trackDur, recDur) {
  trackDur = Number(trackDur || 0); recDur = Number(recDur || 0);
  if (!(trackDur > 0 && recDur > 0) || !speedKind(title)) return 1;
  const r = trackDur / recDur;
  if (r >= 0.5 && r <= 2 && Math.abs(r - 1) > 0.02) return pyRound(r, 4);
  return 1;
}

const norm = (s) => (s || '').toLowerCase().replace(/[^\p{L}\p{N}_\s]/gu, ' ').replace(/\s+/gu, ' ').trim();

function ratio(a, b) {
  a = norm(a); b = norm(b);
  return a && b ? seqRatio(a, b) : 0;
}

// Исполнители: учитываем списки «A, B & C» и частичные совпадения
function artistSim(x, y) {
  const nx = norm(x), ny = norm(y);
  if (!nx || !ny) return 0;
  if (nx === ny) return 1;
  if (Math.min(nx.length, ny.length) >= 3 && (ny.includes(nx) || nx.includes(ny))) return 0.9;
  const sx = new Set(nx.split(' ')), sy = new Set(ny.split(' '));
  const inter = [...sx].filter((w) => sy.has(w)).length, union = new Set([...sx, ...sy]).size;
  return Math.max(seqRatio(nx, ny), inter / union);
}

// Алфавит названия: кириллица и латиница в именах одного исполнителя часто пишутся по-разному (Кино и Kino)
function script(s) {
  if (/[Ѐ-ӿ]/.test(s || '')) return 'cyr';
  return /[A-Za-z]/.test(s || '') ? 'lat' : 'other';
}

function qs(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) q.set(k, String(v));
  return q.toString();
}

async function get(path, params) {
  const url = `${config.LRC_BASE}${path}?${qs(params)}`;
  let r;
  try {
    r = await P.http.request({ url, headers: { 'User-Agent': config.UA_LRC, Accept: 'application/json' }, type: 'text', timeout: 8000 });
  } catch (e) {
    if (e instanceof NetError) throw new LyricsError(T('Нет связи с LRCLIB: {0}', e.message));
    throw e;
  }
  if (r.status === 400 || r.status === 404) return null;
  if (r.status >= 400) throw new LyricsError(T('LRCLIB ответил ошибкой {0}', r.status));
  try { return JSON.parse(r.data); } catch (e) { return null; }
}

function splitOnce(s, sep) {
  const i = s.indexOf(sep);
  return i < 0 ? null : [s.slice(0, i), s.slice(i + sep.length)];
}

// Варианты [артист, название]: на SoundCloud они часто перепутаны или «грязные»
function pairs(title, artist, uploader) {
  const out = [];
  const add = (a, t) => {
    a = (a || '').trim(); t = (t || '').trim();
    if (t && !out.some(([x, y]) => x === a && y === t)) out.push([a, t]);
  };
  const ct = clean(title);
  add(artist, ct);
  add(artist, title);
  for (const sep of [' - ', ' – ', ' — ']) {
    const sp = splitOnce(title, sep);
    if (sp) { add(clean(sp[0]), clean(sp[1])); add(clean(sp[1]), clean(sp[0])); }
  }
  if (uploader && uploader !== artist) add(uploader, ct);
  add('', ct);
  return out.slice(0, 6);
}

function context(title, artist, duration, uploader) {
  return { pairs: pairs(title || '', artist || '', uploader || ''), speed: speedKind(title),
    duration: Number(duration || 0), known_artist: !!(artist || '').trim() };
}

// Оценка кандидата: { score, ok, t, a, dd }. ok = можно подставлять без вопросов.
function evaluate(c, ctx) {
  const cname = c.trackName || '', cart = c.artistName || '';
  let best = null;
  for (const [a, t] of ctx.pairs) {
    const tSim = Math.max(ratio(cname, t), ratio(clean(cname), t));
    const aSim = a ? artistSim(cart, a) : null;
    const comb = tSim * 0.6 + (aSim !== null ? aSim : 0.45) * 0.3;
    if (best === null || comb > best[0]) best = [comb, tSim, aSim];
  }
  if (best === null) return { score: 0, ok: false, t: 0, a: null, dd: null };
  let [score, tSim, aSim] = best;
  const dur = ctx.duration, cd = Number(c.duration || 0);
  const dd = dur && cd ? Math.abs(cd - dur) : null;
  if (dd !== null) {
    if (ctx.speed) score += dur / cd >= 0.5 && dur / cd <= 2 ? 0.05 : -0.25;
    else score += dd <= 2 ? 0.2 : dd <= 5 ? 0.12 : dd <= 10 ? 0 : dd <= 25 ? -0.12 : -0.3;
  }
  if (c.syncedLyrics) score += 0.08;
  let ok = tSim >= 0.62;
  if (ok && ctx.known_artist) {
    // исполнитель обязан совпасть; исключение — почти дословное название и та же длительность
    // (так находится «Кино» при записи в базе «Kino»)
    ok = (aSim !== null && aSim >= 0.5) ||
      (tSim >= 0.95 && dd !== null && dd <= 2 && script(cart) !== script(ctx.pairs.filter(([a]) => a).map(([a]) => a).join(' ')));
  } else if (ok) ok = tSim >= 0.85 && (dd === null || dd <= 6 || !!ctx.speed);
  if (ok && dd !== null && !ctx.speed && dd > 25) ok = tSim >= 0.95 && aSim !== null && aSim >= 0.8;
  return { score, ok: !!(ok && score >= 0.7), t: tSim, a: aSim, dd };
}

const hasText = (c) => !!c && typeof c === 'object' && !Array.isArray(c) && !c.instrumental && !!(c.syncedLyrics || c.plainLyrics);

// Возвращает { kind: synced|plain|none, text, match, id, duration }.
// more: если в LRCLIB нет текста с таймингами, искать и на других сайтах (findMore).
export async function find(title, artist = '', album = '', duration = 0, uploader = '', more = false, budget = 6000) {
  const t0 = Date.now();
  const ctx = context(title, artist, duration, uploader);
  const prs = ctx.pairs;
  let best = null, bestEv = null, answered = 0, lastErr = null;
  const seen = new Set();

  const consider = (items) => {
    for (const c of Array.isArray(items) ? items : []) {
      if (!hasText(c) || seen.has(c.id)) continue;
      seen.add(c.id);
      const ev = evaluate(c, ctx);
      if (ev.ok && (best === null || ev.score > bestEv.score)) { best = c; bestEv = ev; }
    }
  };
  const call = async (path, params) => {
    try { const r = await get(path, params); answered += 1; return r; } catch (e) {
      if (e instanceof LyricsError) { lastErr = e; return null; }
      throw e;
    }
  };
  const done = () => best !== null && !!best.syncedLyrics && bestEv.score >= 1;

  // Все запросы к LRCLIB уходят сразу, ответы разбираются по порядку: от точных к общим
  const jobs = [];
  for (const [a, t] of prs.slice(0, 3)) {
    if (!a) continue;
    const p = { track_name: t, artist_name: a };
    if (album) p.album_name = album;
    if (duration && !ctx.speed) p.duration = pyRound(Number(duration));  // у ускоренной версии длительность другая
    jobs.push(['get', call('/api/get', p)]);
  }
  for (const [a, t] of prs) jobs.push(['search', call('/api/search', a ? { track_name: t, artist_name: a } : { track_name: t })]);
  if (prs.length) jobs.push(['q', call('/api/search', { q: prs[0].join(' ').trim() })]);
  // другие сайты тоже стартуют сразу, но нужны, только если в LRCLIB нет текста с таймингами
  const extraP = more ? findMore(title, artist, duration, false).catch(() => null) : null;
  for (const [, p] of jobs) p.catch(() => {});

  for (const [kind, p] of jobs) {
    const r = await p;
    if (kind === 'get') { if (r && typeof r === 'object' && !Array.isArray(r)) consider([r]); } else if (kind === 'search' || best === null) consider(r);
    if (done()) break;   // хороший текст с таймингами есть: остальные ответы не ждём
  }
  if (extraP && (best === null || !best.syncedLyrics)) {   // ждём не дольше budget с начала поиска
    const extra = await Promise.race([extraP, sleep(Math.max(200, budget - (Date.now() - t0))).then(() => null)]);
    if (extra && (best === null || extra.kind === 'synced')) return extra;
  }
  if (!answered && lastErr) throw lastErr;
  if (best === null) return { kind: 'none', text: '', match: '', id: null, duration: 0 };
  return result(best);
}

function result(c) {
  let match = `${c.artistName || ''} – ${c.trackName || ''}`;
  if (c.source) match += ` (${c.source})`;
  return { kind: c.syncedLyrics ? 'synced' : 'plain', text: c.syncedLyrics || c.plainLyrics || '', match,
    id: c.id ?? null, duration: Number(c.duration || 0) };
}

// Список вариантов из LRCLIB для ручного выбора, лучшие первыми.
// Без query показываем только похожие на трек, с query (ручной запрос) всё, что нашлось.
export async function candidates(title, artist = '', album = '', duration = 0, uploader = '', query = null, limit = 14, more = false) {
  const ctx = context(title, artist, duration, uploader);
  const found = [], seen = new Set();
  let answered = 0, lastErr = null;
  const add = (items) => {
    for (const c of Array.isArray(items) ? items : []) if (hasText(c) && !seen.has(c.id)) { seen.add(c.id); found.push(c); }
  };
  const call = async (path, params) => {
    try { const r = await get(path, params); answered += 1; return r; } catch (e) {
      if (e instanceof LyricsError) { lastErr = e; return null; }
      throw e;
    }
  };
  query = (query || '').trim();
  // NetEase отвечает около секунды: спрашиваем одновременно с LRCLIB
  const neP = more ? neCandidates(query || (ctx.pairs.length ? `${ctx.pairs[0][0]} ${ctx.pairs[0][1]}` : title).trim(), ctx, !query) : null;
  if (neP) neP.catch(() => {});
  if (query) {
    add(await call('/api/search', { q: query }));
    add(await call('/api/search', { track_name: query }));
  } else {
    for (const [a, t] of ctx.pairs.slice(0, 4)) {
      const p = { track_name: t };
      if (a) p.artist_name = a;
      add(await call('/api/search', p));
    }
    const [a, t] = ctx.pairs.length ? ctx.pairs[0] : ['', title];
    add(await call('/api/search', { q: `${a} ${t}`.trim() }));
  }
  if (neP) for (const c of await neP) if (!seen.has(c.id)) { seen.add(c.id); found.push(c); }
  if (!answered && lastErr && !found.length) throw lastErr;
  return describe(found, ctx, !query).slice(0, limit);
}

// Записи LRCLIB → строки списка выбора, лучшие по совпадению с треком первыми
export function describe(records, ctx, hideUnlike = false) {
  const out = [];
  for (const c of records) {
    const ev = evaluate(c, ctx);
    if (hideUnlike && ev.t < 0.4) continue;
    out.push({ id: c.id ?? null, artist: c.artistName || '', title: c.trackName || '', album: c.albumName || '',
      duration: Number(c.duration || 0), synced: c.source === 'NetEase' && !hasText(c) ? null : !!c.syncedLyrics, source: c.source || 'LRCLIB',
      score: pyRound(ev.score, 3), ok: ev.ok, dd: ev.dd === null ? null : pyRound(ev.dd, 1) });
  }
  // при равной оценке сначала LRCLIB; номера NetEase — строки, порядок у них как в поиске
  const idKey = (x) => (typeof x.id === 'number' ? x.id : 0), other = (x) => (typeof x.id === 'string' ? 1 : 0);
  out.sort((x, y) => (y.score - x.score) || (other(x) - other(y)) || (idKey(x) - idKey(y)));
  return out;
}

// Запись по номеру: число — LRCLIB, «ne:число» — NetEase (meta: исполнитель, название, длительность из списка).
// Возвращает { kind, text, match, id, duration } или null.
export async function fetchRecord(rid, meta = null) {
  if (typeof rid === 'string' && rid.startsWith('ne:')) {
    const m = meta || {};
    const full = await neFull({ id: rid, trackName: m.title || '', artistName: m.artist || '', duration: Number(m.duration || 0), source: 'NetEase' });
    return full ? result(full) : null;
  }
  const r = await get(`/api/get/${Math.trunc(Number(rid))}`, {});
  return hasText(r) ? result(r) : null;
}

// ---------------------------------------------------------------- загрузка по ссылке
const LINK_START = /^\s*(?:https?:\/\/|(?:www\.)?lrclib\.net(?![\p{L}\p{N}_]))/iu;
const LINK_PARAMS = ['q', 'track_name', 'artist_name', 'album_name', 'duration'];

// Строка похожа на адрес (в поле поиска это ссылка, а не название песни)
export const looksLikeLink = (s) => LINK_START.test(s || '');

function allowedHost(host) {
  host = (host || '').toLowerCase().replace(/\.+$/, '');
  let own = '';
  try { own = new URL(config.LRC_BASE).hostname.toLowerCase(); } catch (e) { /* */ }
  return !!host && (host === 'lrclib.net' || host === 'www.lrclib.net' || host === own);
}

function unquote(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

// Ссылка (или просто номер записи) → что запрашивать у LRCLIB:
// { kind: 'id', id } | { kind: 'get', params } | { kind: 'search', params }.
// Саму ссылку мы не открываем: из неё берутся только номер или параметры поиска, а запрос идёт на адрес LRCLIB
// из настроек. Поэтому через неё нельзя заставить плеер обратиться к другому серверу.
export function parseLink(text) {
  let s = strip(strip((text || '').trim(), '"\'<>'), ' \t\n\r');
  if (!s) throw new LinkError(T('Вставьте ссылку на текст из LRCLIB'));
  const m = /^#?(\d{1,12})$/.exec(s);
  if (m) return { kind: 'id', id: Number(m[1]) };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch (e) { throw new LinkError(T('Не получилось разобрать ссылку')); }
  const scheme = u.protocol.replace(':', '').toLowerCase();
  if (!['http', 'https'].includes(scheme) || !allowedHost(u.hostname)) throw new LinkError(T('Это не ссылка на LRCLIB (lrclib.net)'));
  const segs = u.pathname.split('/').filter(Boolean).map(unquote);
  const query = {};
  for (const [k, v] of u.searchParams) if (!(k in query) && v.trim()) query[k] = v.trim();
  const params = {};
  for (const k of LINK_PARAMS) if (k in query) params[k] = query[k].slice(0, 200);
  const digits = (x) => /^\d+$/.test(x || '');
  if (segs[0] === 'api' && segs[1] === 'get') {
    if (segs.length > 2 && digits(segs[2])) return { kind: 'id', id: Number(segs[2]) };
    if (params.track_name && params.artist_name) { const p = { ...params }; delete p.q; return { kind: 'get', params: p }; }
    throw new LinkError(T('В ссылке /api/get нужны track_name и artist_name'));
  }
  if ((segs[0] === 'api' && segs[1] === 'search') || segs[0] === 'search') {
    if (segs[0] === 'search' && segs.length > 1 && !('q' in params)) params.q = segs.slice(1).join(' ').slice(0, 200);
    if (Object.keys(params).length) return { kind: 'search', params };
    throw new LinkError(T('В ссылке поиска нет запроса'));
  }
  if ('q' in params) return { kind: 'search', params: { q: params.q } };
  if (segs.length && digits(segs[segs.length - 1])) return { kind: 'id', id: Number(segs[segs.length - 1]) };  // страница записи
  throw new LinkError(T('Не получилось найти в ссылке номер записи или поисковый запрос'));
}

// Загружает текст по ссылке LRCLIB.
// Ссылка на одну запись → { mode: 'one', res }, её можно сразу применять.
// Ссылка поиска → { mode: 'list', items } для выбора. Ошибки: LinkError, LyricsError.
export async function fromLink(text, title = '', artist = '', duration = 0) {
  const spec = parseLink(text);
  if (spec.kind === 'search') {
    const found = await get('/api/search', spec.params);
    const recs = (Array.isArray(found) ? found : []).filter(hasText);
    if (!recs.length) throw new LinkError(T('По этой ссылке в LRCLIB ничего не нашлось'));
    return { mode: 'list', items: describe(recs, context(title, artist, duration, '')).slice(0, 20) };
  }
  const r = spec.kind === 'id' ? await get(`/api/get/${spec.id}`, {}) : await get('/api/get', spec.params);
  if (!r || typeof r !== 'object' || !r.id) throw new LinkError(T('Такой записи в LRCLIB нет'));
  if (r.instrumental) throw new LinkError(T('Это инструментал: в записи нет слов'));
  if (!hasText(r)) throw new LinkError(T('В этой записи нет текста'));
  return { mode: 'one', res: result(r) };
}

// ---------------------------------------------------------------- другие сайты
// Если в LRCLIB не нашлось текста с таймингами, ищем в NetEase Cloud Music (большая база LRC, в том числе
// зарубежной и русской музыки), а если и там нет — простой текст в lyrics.ovh. К найденному применяются те же
// правила совпадения, что и к LRCLIB. Сбой этих сайтов не мешает основному поиску: просто нет результата.
const neHead = () => ({ 'User-Agent': config.UA, Referer: 'https://music.163.com/', Accept: 'application/json' });
const CREDIT = rx('(作词|作曲|编曲|制作|混音|母带|和声|吉他|贝斯|鼓手?|录音|监制|出品|发行|统筹|企划|词|曲)\\s*[:：]|^\\s*(lyrics|music|composer|producer|arranged)\\s*by\\b', 'i');

// Вместо текста NetEase иногда пишет «инструментальная музыка, приятного прослушивания» или «текста пока нет»
const NO_WORDS = /^(此歌曲为)?(没有填词的)?纯音乐\s*([，,]\s*请您?欣赏)?[\s。.！!…]*$|^暂无歌词[\s。.！!…]*$/u;

async function getAny(url, headers, timeout = 7000) {
  try {
    const r = await P.http.request({ url, headers, type: 'text', timeout });
    if (r.status >= 400) return null;
    return JSON.parse(r.data);
  } catch (e) { return null; }
}

// Песни NetEase по запросу: записи в том же виде, что у LRCLIB, но без текста (его даёт neText)
export async function neSearch(q, limit = 8) {
  const d = await getAny(`${config.NETEASE_BASE}/api/search/get?${qs({ s: q, type: 1, limit, offset: 0 })}`, neHead());
  const songs = d && typeof d === 'object' ? ((d.result || {}).songs || []) : [];
  const out = [];
  for (const s of songs.slice(0, limit)) {
    if (!s || typeof s !== 'object' || !s.id) continue;
    out.push({ id: `ne:${Math.trunc(Number(s.id))}`, trackName: s.name || '',
      artistName: (s.artists || []).filter((a) => a && typeof a === 'object').map((a) => a.name || '').join(', '),
      albumName: s.album && typeof s.album === 'object' ? s.album.name || '' : '',
      duration: Number(s.duration || 0) / 1000, source: 'NetEase' });
  }
  return out;
}

// Убирает служебные строки NetEase («作词 : …», «作曲 : …», «纯音乐，请欣赏») и пустые заголовки
function cleanLrc(text) {
  const keep = [];
  for (const line of (text || '').split(/\r\n|\r|\n/)) {
    const body = line.replace(/\[[^\]]*\]/g, '').trim();
    if (body && (CREDIT.test(body) || NO_WORDS.test(body))) continue;
    keep.push(line);
  }
  return keep.join('\n').trim();
}

// последние ответы NetEase: текст для списка вариантов не загружается второй раз при выборе
const neKnown = new Map();

// Текст песни NetEase: [synced|plain, текст] или [null, ''], если текста нет. LyricsError — сайт не ответил.
export async function neText(nid, timeout = 7000) {
  nid = Math.trunc(Number(nid));
  if (neKnown.has(nid)) return neKnown.get(nid);
  const d = await getAny(`${config.NETEASE_BASE}/api/song/lyric?${qs({ id: nid, lv: -1, kv: -1, tv: -1 })}`, neHead(), timeout);
  if (!d || typeof d !== 'object' || (d.code ?? 200) !== 200) throw new LyricsError(T('NetEase не отвечает, попробуйте позже'));
  const res = neParse(d);
  neKnown.set(nid, res);
  if (neKnown.size > 100) neKnown.delete(neKnown.keys().next().value);
  return res;
}

function neParse(d) {
  if (d.nolyric || d.uncollected) return [null, ''];
  const raw = cleanLrc(d.lrc && typeof d.lrc === 'object' ? d.lrc.lyric || '' : '');
  const lines = raw.split(/\r\n|\r|\n/);
  const timed = lines.filter((l) => /^\s*\[\d+:\d+(?:[.:]\d+)?\]\s*\S/.test(l));
  if (timed.length >= 2) return ['synced', raw];
  const plain = lines.map((l) => l.replace(/\[[^\]]*\]/g, '').trim()).join('\n').trim();
  return plain ? ['plain', plain] : [null, ''];
}

// quote(s, safe="") из Python: экранирует всё, кроме букв, цифр и _.-~
const pyQuote = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

// Простой текст из lyrics.ovh по точным исполнителю и названию
export async function ovhText(artist, title) {
  if (!(artist || '').trim() || !(title || '').trim()) return '';
  const d = await getAny(`${config.OVH_BASE}/v1/${pyQuote(artist.trim())}/${pyQuote(title.trim())}`, { 'User-Agent': config.UA_LRC, Accept: 'application/json' }, 6000);
  let text = d && typeof d === 'object' ? d.lyrics || '' : '';
  text = text.replace(/\r\n/g, '\n').trim();
  text = text.replace(/^Paroles de la chanson[^\n]*\n/, '').trim();  // lyrics.ovh иногда добавляет такую строку
  return text.length > 10 ? text : '';
}

async function neFull(c, timeout = 7000) {
  const [kind, text] = await neText(String(c.id).split(':')[1], timeout);
  if (!kind) return null;
  return { ...c, syncedLyrics: kind === 'synced' ? text : null, plainLyrics: kind === 'synced' ? null : text };
}

// Варианты NetEase для списка. Песня там есть почти всегда, а текст к ней далеко не всегда (часто только имена
// авторов), поэтому тексты загружаются сразу и пустые записи в список не попадают.
async function neCandidates(q, ctx, hideUnlike) {
  const rows = (await neSearch(q, 6)).filter((c) => !hideUnlike || evaluate(c, ctx).t >= 0.4);
  const full = await Promise.all(rows.map((c) => neFull(c, 4000).catch((e) => {
    if (e instanceof LyricsError) return c;   // сайт не ответил: есть ли текст, неизвестно, оставляем вариант
    throw e;
  })));
  return full.filter(Boolean);
}

// Поиск на других сайтах, когда в LRCLIB нет текста с таймингами. Результат как у find() или null.
export async function findMore(title, artist = '', duration = 0, havePlain = false) {
  const ctx = context(title, artist, duration, '');
  const seen = new Set();
  let ranked = [];
  for (const [a, t] of ctx.pairs.slice(0, 2)) {
    for (const c of await neSearch(`${a} ${t}`.trim())) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      const ev = evaluate(c, ctx);
      if (ev.ok) ranked.push([ev.score, c]);
    }
    if (ranked.length) break;
  }
  ranked = ranked.sort((x, y) => y[0] - x[0]);
  let plain = null;
  for (const [, c] of ranked.slice(0, 3)) {
    const full = await neFull(c).catch(() => null);
    if (full && full.syncedLyrics) return result(full);
    if (full && plain === null) plain = full;
  }
  if (plain !== null) return result(plain);
  if (!havePlain && ctx.known_artist) {
    const text = await ovhText(artist, clean(title));
    if (text) return { kind: 'plain', text, match: `${artist} – ${clean(title)} (lyrics.ovh)`, id: 'ovh', duration: 0 };
  }
  return null;
}
