// «Сервер» внутри приложения: те же адреса /api/…, что у Python-сервера на ПК, но вызываются
// прямо из интерфейса, без сети. Так интерфейс почти не пришлось менять (см. ui/js/api.js).
import { P } from './platform.js';
import { VERSION, AUDIO_EXT, COVERS, MUSIC, TMP, LYRICS, splitPath } from './config.js';
import { DB, normalizeFx } from './db.js';
import { Settings } from './settings.js';
import { Jobs } from './jobs.js';
import { Library, UserError, sanitize, uniquePath } from './library.js';
import * as sc from './sc.js';
import * as lyrics from './lyrics.js';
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
  bgExt: null,
};

export function init() {
  if (!app.ready) {
    app.ready = (async () => {
      for (const d of [MUSIC, COVERS, LYRICS, TMP]) await P.fs.mkdir(d);
      app.settings = new Settings();
      await app.settings.load();
      app.db = new DB();
      await app.db.load();
      app.jobs = new Jobs(() => Math.max(1, Math.min(4, Math.trunc(Number(app.settings.get('concurrency', 2)) || 2))));
      app.lib = new Library(app.db, app.settings, app.jobs);
      await app.lib.cleanupLeftovers();
      app.bgExt = null;
      for (const ext of ['gif', 'png', 'jpg', 'webp']) if (await P.fs.exists('background.' + ext)) { app.bgExt = ext; break; }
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
  return t ? P.mediaUrl(`${MUSIC}/${t.file}`) : '';
}
export const coverUrl = (t, small = false) => P.mediaUrl(`${COVERS}/${t.id}${small && t.cover >= 2 ? '_s' : ''}.jpg`) + `?v=${t.cover}`;
export const rawCoverUrl = (t) => P.mediaUrl(`${COVERS}/${t.id}.jpg`) + `?v=${t.cover}`;
export const backgroundUrl = (ver) => (app.bgExt ? P.mediaUrl(`background.${app.bgExt}`) + `?v=${ver}` : '');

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

route('PUT', '/api/background', async ({ body }) => {
  const data = await toBytes(body);
  if (data.length > 40000000) throw new ApiError(T('Слишком большой запрос'), 413);
  const h = String.fromCharCode(...data.subarray(0, 12));
  let ext;
  if (h.startsWith('GIF8')) ext = 'gif';
  else if (h.startsWith('\x89PNG')) ext = 'png';
  else if (h.startsWith('RIFF') && h.slice(8, 12) === 'WEBP') ext = 'webp';
  else if (h.startsWith('\xff\xd8\xff')) ext = 'jpg';
  else throw new ApiError(T('Нужна картинка: GIF, PNG, JPG или WebP'));
  if (app.bgExt) await P.fs.remove('background.' + app.bgExt);
  await P.fs.write('background.' + ext, data);
  app.bgExt = ext;
  return { ok: true, type: ext, size: data.length };
});

route('DELETE', '/api/background', async () => {
  if (app.bgExt) await P.fs.remove('background.' + app.bgExt);
  app.bgExt = null;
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
  const bytes = await toBytes(file);
  if (!bytes.length) throw new ApiError(T('Пустой файл'));
  const dest = await uniquePath(MUSIC, sanitize(stem, 140) + ext);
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
  const [tr] = await app.lib.importBytes(dest, bytes);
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

// ================================================================ тексты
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
  return { results: await app.lib.scSearch(s, limit, offset) };
});

route('GET', '/api/sc/lookup', async ({ q }) => {
  const url = (q.url || '').trim();
  if (!url) throw new ApiError(T('Вставьте ссылку'));
  const res = await app.lib.scExpand(url);
  const items = res.tracks.map((n) => {
    const v = sc.publicView(n);
    const d = app.db.findDupe({ scId: n.sc_id || null, scUrl: n.url || null });
    v.lib = d ? d.id : null;
    return v;
  });
  return { kind: res.kind, title: res.title, cover: (res.cover || '').replace('-large.', '-t200x200.'), count: items.length,
    known: items.filter((i) => i.lib).length, tracks: items.slice(0, 200) };
});

route('POST', '/api/sc/add', ({ body }) => {
  const d = json(body);
  const scId = String(d.sc_id || ''), url = d.url || '';
  if (!scId && !url) throw new ApiError(T('Не указан трек'));
  const info = { sc_id: scId, title: d.title || T('Без названия'), artist: d.artist || '', album: '', duration: Number(d.duration || 0),
    cover_url: d.cover || '', url, policy: d.snip ? 'SNIP' : '', auth: '', transcodings: [] };
  if (d.cover) info.cover_url = d.cover.replace('-t200x200.', '-large.');
  return { job: app.lib.enqueueSc(info).id };
});

route('POST', '/api/sc/quickadd', async ({ body }) => {
  const s = (json(body).q || '').trim();
  if (!s) throw new ApiError(T('Пустой запрос'));
  const rows = await app.lib.searchRaw(s, 5);
  if (!rows.length) throw new ApiError(T('На SoundCloud ничего не найдено по запросу «{0}»', s), 404);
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
