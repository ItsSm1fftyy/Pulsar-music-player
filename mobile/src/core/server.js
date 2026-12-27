// «Сервер» внутри приложения: те же адреса /api/…, что у Python-сервера на ПК, но вызываются
// прямо из интерфейса, без сети. Так интерфейс почти не пришлось менять (см. ui/js/api.js).
import { P } from './platform.js';
import { VERSION, AUDIO_EXT, COVERS, MUSIC, TMP, LYRICS, PREVIEW, WALLPAPERS, THUMBS, splitPath } from './config.js';
import { DB, normalizeFx } from './db.js';
import { Settings } from './settings.js';
import { Jobs } from './jobs.js';
import { Library, UserError, sanitize, uniquePath } from './library.js';
import * as sc from './sc.js';
import * as ext from './ext.js';
import * as lyrics from './lyrics.js';
import * as stats from './stats.js';
import * as discover from './discover.js';
import * as tags from './tags.js';
import { T } from '../i18n/index.js';

export class ApiError extends Error {
  constructor(msg, code = 400) { super(msg); this.code = code; }
}

const ROUTES = [];
const route = (method, pattern, fn) => ROUTES.push([method, new RegExp('^' + pattern + '$'), fn]);

// ---------------------------------------------------------------- состояние приложения
export const app = {
  ready: null,
  db: null,
  settings: null,
  jobs: null,
  lib: null,
  wps: new Map(),   // обои: номер → { id, kind, ext, size, thumb }
};

export function init() {
  if (!app.ready) {
    app.ready = (async () => {
      for (const d of [MUSIC, COVERS, LYRICS, TMP, PREVIEW, WALLPAPERS, THUMBS]) await P.fs.mkdir(d);
      app.settings = new Settings();
      await app.settings.load();
      app.db = new DB();
      await app.db.load();
      app.jobs = new Jobs(() => Math.max(1, Math.min(4, Math.trunc(Number(app.settings.get('concurrency', 2)) || 2))));
      app.lib = new Library(app.db, app.settings, app.jobs);
      await app.lib.cleanupLeftovers();
      await loadWallpapers();
    })();
  }
  return app.ready;
}

// Сохранить несохранённое сразу (приложение уходит в фон: Android может его закрыть)
export function flush() { return app.db ? app.db.flush() : Promise.resolve(); }

// Для проверок: начать с чистого листа (после смены папки данных)
export function reset() { app.ready = null; }

// ---------------------------------------------------------------- адреса файлов для <audio>, <img>, CSS
export function audioUrl(id) {
  const t = app.db && app.db.tracks.get(Number(id));
  if (t) app.lib.lyricsOnPlay(t.id);
  return t ? P.mediaUrl(`${MUSIC}/${t.file}`) : '';
}
export const coverUrl = (t, small = false) => P.mediaUrl(`${COVERS}/${t.id}${small && t.cover >= 2 ? '_s' : ''}.jpg`) + `?v=${t.cover}`;
export const rawCoverUrl = (t) => P.mediaUrl(`${COVERS}/${t.id}.jpg`) + `?v=${t.cover}`;
export function wallpaperUrl(id, thumb = false) {
  const w = app.wps.get(id);
  return !w ? '' : P.mediaUrl(thumb ? `${THUMBS}/${id}.jpg` : `${WALLPAPERS}/${id}.${w.ext}`);
}
// Трек «на пробу»: адрес, если он уже загружен, иначе пустая строка (загружает /api/sc/preview)
export function previewUrl(scId) {
  const rel = app.lib && app.lib.previews.ready(scId);
  return rel ? P.mediaUrl(rel) : '';
}

// ---------------------------------------------------------------- вызов
async function toBytes(body) {
  if (!body) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (typeof body.arrayBuffer === 'function') return new Uint8Array(await body.arrayBuffer());
  throw new ApiError(T('Неверные данные'));
}

// method, path ('/api/…?…'), body (объект или Blob) → ответ как у Python-сервера.
// Ошибка — исключение с текстом для пользователя и кодом (code), как HTTP-статус на ПК.
export async function handle(method, path, body) {
  await init();
  const u = new URL(path, 'http://app');
  const q = Object.fromEntries(u.searchParams);
  for (const [m, re, fn] of ROUTES) {
    if (m !== method) continue;
    const mt = re.exec(u.pathname);
    if (mt) {
      try {
        return await fn({ q, body, args: mt.slice(1) });
      } catch (e) {
        if (e instanceof sc.SCError || e instanceof lyrics.LyricsError) e.code = 502;
        else if (!e.code) {
          console.error('Ошибка в', method, path, e);
          const err = new ApiError(`${e.name || 'Error'}: ${e.message}`, 500);
          throw err;
        }
        throw e;
      }
    }
  }
  throw new ApiError(T('Не найдено'), 404);
}

const json = (body) => (body && typeof body === 'object' && !Array.isArray(body) && !(body instanceof Blob) ? body : {});
const int = (v, def) => {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new ApiError(`invalid literal for int(): '${v}'`);
  return n;
};
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

function trackOr404(tid) {
  const tr = app.db.track(Number(tid));
  if (!tr) throw new ApiError(T('Трек не найден'), 404);
  return tr;
}

// ================================================================ состояние
route('GET', '/api/ping', () => ({ app: 'pulsar', version: VERSION }));

route('GET', '/api/state', () => ({ tracks: app.db.publicTracks(), playlists: app.db.playlists(), settings: app.settings.all(), rev: app.db.rev }));

route('GET', '/api/jobs', () => ({ jobs: app.jobs.views(), rev: app.db.rev, active: app.jobs.active() }));

route('POST', '/api/jobs/cancel', ({ body }) => {
  const d = json(body);
  app.jobs.cancel(d.id ?? null);
  return { ok: true };
});

route('POST', '/api/jobs/retry', ({ body }) => ({ ok: app.jobs.retry(json(body).id) }));

route('POST', '/api/jobs/clear', () => { app.jobs.clearFinished(); return { ok: true }; });

route('GET', '/api/status', () => ({
  version: VERSION, platform: 'android', tracks: app.db.tracks.size, jobs: app.jobs.active(),
  data: T('память приложения (Android/data/app.pulsar.player)'), ytdlp: null, python: null, rss_mb: null,
  browsers: { found: [], pref: 'auto', active: null },
}));

route('POST', '/api/settings', async ({ body }) => { await app.settings.replace(json(body)); return { ok: true }; });

route('POST', '/api/shutdown', () => ({ ok: true }));

route('POST', '/api/open-folder', () => { throw new ApiError(T('На телефоне музыка хранится внутри приложения')); });

// ================================================================ файлы
route('PUT', '/api/cover/(\\d+)', async ({ args: [tid], q, body }) => {
  // интерфейс присылает ужатые обложки: сначала маленькую (?s=1), затем крупную с ?final=1.
  // Для старых обложек (cover = 2) переделывается только маленькая копия: ?s=1&final=1.
  trackOr404(tid);
  const data = await toBytes(body);
  if (data.length > 8000000) throw new ApiError(T('Слишком большой запрос'), 413);
  if (data.length < 100) throw new ApiError(T('Пустая обложка'));
  await P.fs.write(`${COVERS}/${q.s === '1' ? `${tid}_s` : tid}.jpg`, data);
  if (q.final === '1') app.db.updateTrack(Number(tid), { cover: 3 });
  return { ok: true };
});

// Галерея обоев: wallpapers/<вид>-<номер>.<расширение>, вид (photo или gif) определяется по самому файлу.
// Миниатюры (первый кадр 320 px) делает интерфейс: без них большой GIF в галерее раскодировался бы целиком.
const WP_EXT = ['gif', 'png', 'jpg', 'webp'];
const WP_FILE = /^((photo|gif)-[a-z0-9]{1,24})\.(gif|png|jpg|webp)$/;

async function loadWallpapers() {
  // фон прежней версии был один и лежал в корне: переносим в галерею
  for (const ext of WP_EXT) {
    const id = ext === 'gif' ? 'gif-legacy' : 'photo-legacy', to = `${WALLPAPERS}/${id}.${ext}`;
    if (await P.fs.exists('background.' + ext) && !(await P.fs.exists(to))) await P.fs.rename('background.' + ext, to);
  }
  const thumbs = new Set(await P.fs.list(THUMBS));
  app.wps.clear();
  for (const n of await P.fs.list(WALLPAPERS)) {
    const m = WP_FILE.exec(n);
    if (m) app.wps.set(m[1], { id: m[1], kind: m[2], ext: m[3], size: await P.fs.size(`${WALLPAPERS}/${n}`), thumb: thumbs.has(m[1] + '.jpg') });
  }
}

function sniffImage(b) {
  const s = (a, z) => String.fromCharCode(...b.subarray(a, z));
  if (s(0, 4) === 'GIF8') return ['gif', 'gif'];
  if (s(0, 4) === '\x89PNG') return ['png', 'photo'];
  if (s(0, 3) === '\xff\xd8\xff') return ['jpg', 'photo'];
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return ['webp', s(12, 4096).includes('ANIM') ? 'gif' : 'photo'];
  return null;
}

function wpOr404(id) {
  const w = app.wps.get(id);
  if (!w) throw new ApiError(T('Нет таких обоев'), 404);
  return w;
}
// время загрузки зашито в номер (миллисекунды); у перенесённых из старой версии его нет, они в конце
const wpTime = (id) => { const tail = id.split('-')[1]; return tail === 'legacy' || tail.length < 5 ? 0 : parseInt(tail.slice(0, -4), 16); };

route('GET', '/api/wallpapers', () => ({ items: [...app.wps.values()].sort((a, b) => wpTime(b.id) - wpTime(a.id)) }));

route('PUT', '/api/wallpapers', async ({ body }) => {
  const data = await toBytes(body);
  if (data.length > 40000000) throw new ApiError(T('Слишком большой запрос'), 413);
  const t = sniffImage(data);
  if (!t) throw new ApiError(T('Нужна картинка: GIF, PNG, JPG или WebP'));
  const [ext, kind] = t;
  const id = `${kind}-${Date.now().toString(16)}${Math.floor(Math.random() * 65536).toString(16).padStart(4, '0')}`;
  await P.fs.write(`${WALLPAPERS}/${id}.${ext}`, data);
  const w = { id, kind, ext, size: data.length, thumb: false };
  app.wps.set(id, w);
  return w;
});

route('DELETE', '/api/wallpapers/([a-z0-9-]+)', async ({ args: [id] }) => {
  const w = wpOr404(id);
  app.wps.delete(id);
  await P.fs.remove(`${WALLPAPERS}/${id}.${w.ext}`);
  await P.fs.remove(`${THUMBS}/${id}.jpg`);
  return { ok: true };
});

route('PUT', '/api/wallpapers/([a-z0-9-]+)/thumb', async ({ args: [id], body }) => {
  const w = wpOr404(id), data = await toBytes(body);
  if (data.length > 600000 || String.fromCharCode(...data.subarray(0, 3)) !== '\xff\xd8\xff') throw new ApiError(T('Нужен JPEG'));
  await P.fs.write(`${THUMBS}/${id}.jpg`, data);
  w.thumb = true;
  return { ok: true };
});

route('POST', '/api/scan', () => {
  throw new ApiError(T('На телефоне папку подключить нельзя: добавьте файлы кнопкой «Добавить файлы»'));
});

// Свой аудиофайл. file — File/Blob с именем, onProgress(доля) — по мере записи.
export async function upload(file, onProgress) {
  await init();
  const name = String(file.name || 'track.mp3').split(/[\\/]/).pop();
  const { stem, ext } = splitPath(name);
  if (!AUDIO_EXT.has(ext)) throw new ApiError(T('Формат {0} не поддерживается', ext || T('без расширения')), 415);
  let bytes = await toBytes(file);
  if (!bytes.length) throw new ApiError(T('Пустой файл'));
  const info = tags.readTags(bytes, name);
  const wrong = ext === '.mp3' ? tags.foreignBehindId3(bytes) : null;   // за mp3-тегом спрятан AAC: такой файл не играет
  if (wrong) bytes = bytes.subarray(wrong.skip);
  const dest = await uniquePath(MUSIC, sanitize(stem, 140) + (wrong ? wrong.ext : ext));
  const part = dest + '.part';
  const CH = 2 << 20;
  try {
    for (let o = 0; o < bytes.length; o += CH) {
      const piece = bytes.subarray(o, o + CH);
      if (o === 0) await P.fs.write(part, piece); else await P.fs.append(part, piece);
      if (onProgress) onProgress(Math.min(1, (o + piece.length) / bytes.length));
    }
    await P.fs.rename(part, dest);
  } catch (e) {
    await P.fs.remove(part);
    throw e;
  }
  const [tr] = await app.lib.importBytes(dest, bytes, wrong ? info : null);
  if (app.settings.get('auto_lyrics', true)) app.lib.queueLyrics(tr.id);
  return { track: app.db.publicTrack(tr.id) };
}

// ================================================================ треки
async function trackPatch({ args: [tid], body }) {
  const tr = trackOr404(tid);
  const d = json(body);
  const f = {};
  for (const k of ['title', 'artist', 'album']) if (typeof d[k] === 'string') f[k] = d[k].trim();
  if ('title' in f && !f.title) delete f.title;
  if ('fav' in d) f.fav = d.fav ? 1 : 0;
  if (isNum(d.lyr_off)) f.lyr_off = clamp(d.lyr_off, -30, 30);
  if (isNum(d.duration) && d.duration > 0) f.duration = d.duration;
  if (isNum(d.lyr_scale)) f.lyr_scale = Math.round(clamp(d.lyr_scale, 0.5, 2) * 10000) / 10000;
  if ('fx' in d) f.fx = normalizeFx(d.fx);   // скорость и реверберация хранятся у каждого трека отдельно
  if ('vol' in d) f.vol = isNum(d.vol) ? Math.round(clamp(d.vol, 0, 1) * 10000) / 10000 : null;  // null — вернуть общую
  if (d.played) f.plays = tr.plays + 1;
  app.db.updateTrack(tr.id, f);
  return { ok: true };
}
route('PATCH', '/api/tracks/(\\d+)', trackPatch);
route('POST', '/api/tracks/(\\d+)', trackPatch);

route('DELETE', '/api/tracks/(\\d+)', async ({ args: [tid], q }) => {
  trackOr404(tid);
  await app.lib.deleteTrack(Number(tid), (q.files ?? '1') === '1');
  return { ok: true };
});

// ================================================================ воспроизведение, история и статистика
route('GET', '/api/audio/(\\d+)/check', async ({ args: [tid] }) => {
  // плеер не смог открыть трек: что с файлом. Чужой формат под видом mp3 сразу чиним.
  const tr = trackOr404(tid), rel = `${MUSIC}/${tr.file}`, size = await P.fs.size(rel);
  const again = !!(tr.sc_id || ext.keyOf(tr.sc_url));   // можно скачать заново
  if (size < 0) return { exists: false, sc: again };
  if (await app.lib.repairFormat(tr.id)) return { exists: true, fixed: true };
  const b = size ? await P.fs.read(rel) : null, real = b && tags.sniffExt(b);
  return { exists: true, fixed: false, size, ext: splitPath(tr.file).ext.slice(1), real: real ? real.slice(1) : null, sc: again };
});

route('POST', '/api/tracks/(\\d+)/redownload', ({ args: [tid] }) => { trackOr404(tid); return { job: app.lib.redownload(Number(tid)).id }; });

route('POST', '/api/log/playback', ({ body }) => { console.warn('Воспроизведение:', JSON.stringify(json(body)).slice(0, 400)); return { ok: true }; });

// Плеер сообщает, что трек отзвучал: сколько секунд и откуда его включили
route('POST', '/api/history', ({ body }) => {
  const d = json(body), n = (v) => Math.max(0, Number(v) || 0), str = (v, max) => String(v || '').slice(0, max);
  const secs = Math.min(6 * 3600, n(d.secs)), nowTs = Math.floor(Date.now() / 1000);
  if (secs < 5) return { ok: false };
  app.db.addHistory({ ts: Math.min(Math.trunc(n(d.ts)) || nowTs, nowTs), tid: isNum(d.tid) && app.db.track(d.tid) ? d.tid : null, sc_id: str(d.sc_id, 40) || null,
    title: str(d.title, 300), artist: str(d.artist, 200), cover: str(d.cover, 500), secs: Math.round(secs * 10) / 10, dur: Math.round(n(d.dur) * 10) / 10, ctx: str(d.ctx, 40) });
  return { ok: true };
});

route('GET', '/api/stats', ({ q }) => stats.compute(app.db, q.range in stats.RANGES ? q.range : 'month'));

// ================================================================ тексты
// Текст для трека, которого нет в библиотеке
const lookups = new Map();
route('GET', '/api/lyrics/lookup', async ({ q }) => {
  const title = (q.title || '').trim(), artist = (q.artist || '').trim(), dur = Number(q.duration) || 0;
  if (!title) throw new ApiError(T('Нет названия'));
  const key = `${title}|${artist}|${Math.round(dur)}`.toLowerCase();
  if (!lookups.has(key)) {
    const res = await lyrics.find(title, artist, '', dur, '', !!app.settings.get('lyrics_more', true));
    lookups.set(key, { kind: res.kind, text: res.text || '', match: res.match || '', rec_dur: res.duration || 0,
      scale: res.kind === 'none' ? 1 : lyrics.autoScale(title, dur, res.duration) });
    while (lookups.size > 40) lookups.delete(lookups.keys().next().value);
  }
  return lookups.get(key);
});

route('GET', '/api/lyrics/(\\d+)', ({ args: [tid] }) => { trackOr404(tid); return app.lib.readLyrics(Number(tid)); });

route('PUT', '/api/lyrics/(\\d+)', async ({ args: [tid], body }) => {
  trackOr404(tid);
  return { kind: await app.lib.saveLyrics(Number(tid), json(body).text || '') };
});

route('POST', '/api/lyrics/(\\d+)/find', ({ args: [tid] }) => app.lib.findLyrics(Number(tid), true));

route('GET', '/api/lyrics/(\\d+)/candidates', async ({ args: [tid], q }) => {
  const tr = trackOr404(tid);
  const items = await lyrics.candidates(tr.title, tr.artist, tr.album, tr.duration, '', q.q ?? null, 14, !!app.settings.get('lyrics_more', true));
  return { items, current: tr.lyr_match };
});

route('POST', '/api/lyrics/(\\d+)/use', async ({ args: [tid], body }) => {
  trackOr404(tid);
  const d = json(body);
  let rid;
  if (typeof d.id === 'string' && /^ne:\d{1,15}$/.test(d.id)) rid = d.id;
  else {
    rid = typeof d.id === 'boolean' ? NaN : Number(d.id);
    if (d.id === null || d.id === undefined || d.id === '' || !Number.isFinite(rid)) throw new ApiError(T('Не указан текст'));
    rid = Math.trunc(rid);
  }
  const meta = {};
  for (const k of ['artist', 'title', 'duration']) if (typeof d[k] === 'string' || isNum(d[k])) meta[k] = d[k];
  const res = await app.lib.useLyrics(Number(tid), rid, meta);
  return { kind: res.kind, match: res.match };
});

route('POST', '/api/lyrics/(\\d+)/link', ({ args: [tid], body }) => { trackOr404(tid); return app.lib.linkLyrics(Number(tid), json(body).url || ''); });

route('POST', '/api/lyrics/find-missing', ({ body }) => {
  const states = json(body).retry ? ['', 'none'] : [''];
  const ids = app.db.trackIds((t) => states.includes(t.lyrics));
  for (const id of ids) app.lib.queueLyrics(id);
  return { queued: ids.length };
});

// ================================================================ SoundCloud
route('GET', '/api/sc/search', async ({ q }) => {
  const s = (q.q || '').trim();
  if (!s) throw new ApiError(T('Пустой запрос'));
  const limit = clamp(int(q.limit, 24), 1, 50), offset = Math.max(0, int(q.offset, 0));
  if (q.src === 'yt') { const { rows, more } = await ext.ytSearch(s, limit, offset); return { results: app.lib.viewAll(rows), more }; }
  const results = await app.lib.scSearch(s, limit, offset);
  return { results, more: results.length >= limit };
});

route('GET', '/api/yt/playlists', async ({ q }) => {
  const s = (q.q || '').trim();
  if (!s) throw new ApiError(T('Пустой запрос'));
  return { results: await ext.ytPlaylists(s) };
});

// Для треков YouTube Music и Spotify: есть ли они на SoundCloud. Интерфейс спрашивает пачками, пока показывает список.
route('POST', '/api/sc/check', async ({ body }) => {
  const keys = json(body).ids;
  return { items: await app.lib.extCheck((Array.isArray(keys) ? keys : []).filter(ext.isKey).slice(0, 25)), ytdlp: false };
});

route('GET', '/api/sc/lookup', async ({ q }) => {
  const url = (q.url || '').trim();
  if (!url) throw new ApiError(T('Вставьте ссылку'));
  const res = await app.lib.scExpand(url);
  const items = app.lib.viewAll(res.tracks);
  return { kind: res.kind, src: ext.sourceOf(url) || 'sc', note: res.note || '', title: res.title, cover: ext.smallCover((res.cover || '').replace('-large.', '-t200x200.')), count: items.length,
    known: items.filter((i) => i.lib).length, tracks: items.slice(0, 200) };
});

route('POST', '/api/sc/add', ({ body }) => {
  const d = json(body);
  const scId = String(d.sc_id || ''), url = d.url || '';
  if (!scId && !url) throw new ApiError(T('Не указан трек'));
  const info = { sc_id: scId, title: d.title || T('Без названия'), artist: d.artist || '', album: '', duration: Number(d.duration || 0),
    cover_url: d.cover || '', url, policy: d.snip ? 'SNIP' : '', auth: '', transcodings: [] };
  if (d.cover) info.cover_url = ext.bigCover(d.cover.replace('-t200x200.', '-large.'));
  return { job: app.lib.enqueueSc(info).id };
});

route('POST', '/api/sc/quickadd', async ({ body }) => {
  const d = json(body), s = (d.q || '').trim(), yt = d.src === 'yt';
  if (!s) throw new ApiError(T('Пустой запрос'));
  const rows = yt ? (await ext.ytSearch(s, 5)).rows : await app.lib.searchRaw(s, 5);
  if (!rows.length) throw new ApiError(yt ? T('В YouTube Music ничего не найдено по запросу «{0}»', s) : T('На SoundCloud ничего не найдено по запросу «{0}»', s), 404);
  const n = rows[0];
  return { job: app.lib.enqueueSc(n).id, title: n.title, artist: n.artist };
});

route('POST', '/api/sc/import', ({ body }) => {
  const d = json(body);
  const url = (d.url || '').trim();
  if (!url) throw new ApiError(T('Вставьте ссылку на плейлист'));
  const pid = d.playlist_id;
  return { job: app.lib.enqueueImport(url, d.name || null, pid !== null && pid !== undefined ? int(pid) : null).id };
});

// ---- слушать без скачивания, «Моя волна», профили
route('POST', '/api/sc/preview', async ({ body }) => {
  const d = json(body), id = String(d.sc_id || '');
  if (!/^\d+$/.test(id) && !ext.isKey(id)) throw new ApiError(T('Не указан трек'));
  if (d.again) await app.lib.previews.drop(id);
  await app.lib.previews.get(id);
  return { ok: true };
});

route('GET', '/api/wave', async ({ q }) => ({ tracks: await discover.wave(app.db, clamp(int(q.n, 20), 1, 40)) }));

route('POST', '/api/wave/heard', ({ body }) => {
  const d = json(body), id = String(d.sc_id || '');
  if (!/^\d+$/.test(id)) throw new ApiError(T('Не указан трек'));
  app.db.markHeard(id, String(d.artist || ''), d.dislike ? -1 : 0);
  return { ok: true };
});

route('POST', '/api/wave/reset', ({ body }) => ({ cleared: app.db.resetHeard(!!json(body).dislikes) }));

route('GET', '/api/sc/users', async ({ q }) => {
  const s = (q.q || '').trim();
  if (!s) throw new ApiError(T('Пустой запрос'));
  return { results: await sc.searchUsers(s, clamp(int(q.limit, 12), 1, 30)) };
});

route('GET', '/api/sc/user/(\\d+)', async ({ args: [uid] }) => {
  const [user, top] = await Promise.all([sc.userFull(uid), sc.userTracks(uid, 'toptracks')]);
  return { user, tracks: discover.tracksView(app.db, top.length ? top : await sc.userTracks(uid, 'tracks')) };
});

// Вкладки профиля. Ошибка одной вкладки (например, скрытые лайки) не ломает страницу.
route('GET', '/api/sc/user/(\\d+)/(tracks|popular|albums|playlists|reposts|likes|related)', async ({ args: [uid, tab] }) => {
  const out = { tracks: [], sets: [], users: [], error: '' };
  try {
    if (tab === 'tracks' || tab === 'popular') out.tracks = discover.tracksView(app.db, await sc.userTracks(uid, tab === 'popular' ? 'toptracks' : 'tracks'));
    else if (tab === 'albums' || tab === 'playlists') out.sets = await sc.userSets(uid, tab);
    else if (tab === 'related') out.users = await sc.relatedUsers(uid);
    else { const r = await sc.userMixed(uid, tab); out.tracks = discover.tracksView(app.db, r.tracks); out.sets = r.sets; }
  } catch (e) { if (!(e instanceof sc.SCError)) throw e; out.error = e.message; }
  return out;
});

route('GET', '/api/sc/playlist/(\\d+)', async ({ args: [pid] }) => {
  const { info, tracks } = await sc.playlist(pid);
  return { set: info, tracks: discover.tracksView(app.db, tracks) };
});

// ================================================================ плейлисты
function plOr404(pid) {
  const p = app.db.playlist(Number(pid));
  if (!p) throw new ApiError(T('Плейлист не найден'), 404);
  return p;
}
const ids = (body) => (Array.isArray(json(body).ids) ? json(body).ids : []).map((x) => int(x));

route('POST', '/api/playlists', ({ body }) => {
  const d = json(body);
  const name = (d.name || '').trim() || T('Новый плейлист');
  const pid = app.db.addPlaylist(name);
  ids(body).forEach((tid, i) => app.db.playlistAdd(pid, tid, i));
  return { id: pid };
});

route('PATCH', '/api/playlists/(\\d+)', ({ args: [pid], body }) => {
  plOr404(pid);
  const name = (json(body).name || '').trim();
  if (!name) throw new ApiError(T('Пустое название'));
  app.db.renamePlaylist(Number(pid), name);
  return { ok: true };
});

route('DELETE', '/api/playlists/(\\d+)', ({ args: [pid] }) => { plOr404(pid); app.db.deletePlaylist(Number(pid)); return { ok: true }; });

route('POST', '/api/playlists/(\\d+)/add', ({ args: [pid], body }) => {
  plOr404(pid);
  for (const tid of ids(body)) app.db.playlistAdd(Number(pid), tid);
  return { ok: true };
});

route('POST', '/api/playlists/(\\d+)/remove', ({ args: [pid], body }) => {
  plOr404(pid);
  for (const tid of ids(body)) app.db.playlistRemove(Number(pid), tid);
  return { ok: true };
});

route('POST', '/api/playlists/(\\d+)/order', ({ args: [pid], body }) => {
  plOr404(pid);
  app.db.playlistReorder(Number(pid), ids(body));
  return { ok: true };
});

export { UserError };
