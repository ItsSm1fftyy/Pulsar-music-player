// Новая музыка без скачивания (перенос pulsar/discover.py): прослушивание и «Моя волна».
//
// На ПК трек отдаётся плееру, пока докачивается. На телефоне сервера нет, файлы отдаёт Android и только целиком,
// поэтому трек сначала загружается в папку preview (куски параллельно, обычно пара секунд), а следующий в очереди
// загружается заранее. Если потом нажать «Скачать», файл берётся отсюда же, второй раз сеть не нужна.
import { P } from './platform.js';
import { PREVIEW } from './config.js';
import * as sc from './sc.js';
import * as ext from './ext.js';
import { T } from '../i18n/index.js';

const KEEP_FILES = 40, KEEP_BYTES = 300 << 20;
const EXTS = ['.m4a', '.mp3'];

// ---------------------------------------------------------------- треки «на пробу»
export class Previews {
  constructor() {
    this.files = new Map();    // sc_id → { ext, size }, порядок — от давно слушанных к недавним
    this.active = new Map();   // sc_id → обещание текущей загрузки
  }

  rel(scId, ext) { return `${PREVIEW}/${scId}${ext}`; }

  async load() {
    this.files.clear();
    for (const n of await P.fs.list(PREVIEW)) {
      const m = /^(\d+|(?:yt|sp)\.[\w-]+)(\.\w+)$/.exec(n);
      if (m && m[2] === '.jpg') continue;
      if (m && EXTS.includes(m[2])) this.files.set(m[1], { ext: m[2], size: await P.fs.size(`${PREVIEW}/${n}`) });
      else if (n.endsWith('.part')) await P.fs.remove(`${PREVIEW}/${n}`);
    }
  }

  // Путь к готовому файлу или null. Заодно отмечает, что трек слушали только что.
  ready(scId) {
    const f = this.files.get(String(scId));
    if (!f) return null;
    this.files.delete(String(scId)); this.files.set(String(scId), f);
    return this.rel(scId, f.ext);
  }

  // Загружает трек (если его ещё нет) и возвращает путь. Одновременные просьбы ждут одну загрузку.
  get(scId) {
    scId = String(scId);
    const ok = this.ready(scId);
    if (ok) return Promise.resolve(ok);
    if (!this.active.has(scId)) this.active.set(scId, this._fetch(scId).finally(() => this.active.delete(scId)));
    return this.active.get(scId);
  }

  async _fetch(scId) {
    let info;
    if (ext.isKey(scId)) {   // трек из YouTube Music или Spotify: играет то, что нашлось на SoundCloud
      const n = await ext.meta(scId);
      info = await sc.fresh((await ext.resolve(n)).sc_id);
      Object.assign(info, { title: n.title, artist: n.artist, album: n.album || info.album, cover_url: n.cover_url || info.cover_url });
    } else info = await sc.fresh(scId);
    if (info.policy === 'BLOCK') throw new sc.SCError(T('Трек недоступен для прослушивания'));
    const part = this.rel(scId, '.part');
    const art = this._art(scId, info.cover_url);
    let suffix;
    try { suffix = await sc.download(info, part, { title: info.title, artist: info.artist, album: info.album }); } catch (e) { await P.fs.remove(part); throw e; }
    const rel = this.rel(scId, suffix);
    await P.fs.rename(part, rel);
    this.files.set(scId, { ext: suffix, size: await P.fs.size(rel) });
    await art;
    await this.prune();
    return rel;
  }

  // Обложка для уведомления и экрана блокировки. Не скачалась — не страшно.
  async _art(scId, url) {
    const [big] = sc.coverVariants(url);
    if (!big) return;
    try { await P.fs.write(this.rel(scId, '.jpg'), await sc.fetchBytes(big)); } catch (e) { /* без картинки */ }
  }

  async _remove(id, f) { await P.fs.remove(this.rel(id, f.ext)); await P.fs.remove(this.rel(id, '.jpg')); }

  // Последние 40 треков и не больше 300 МБ
  async prune() {
    let total = 0, n = 0;
    for (const [id, f] of [...this.files].reverse()) {
      total += Math.max(0, f.size); n += 1;
      if (n > 1 && (n > KEEP_FILES || total > KEEP_BYTES)) { this.files.delete(id); await this._remove(id, f); }
    }
  }

  // Файл негодный (плеер его не открыл): в следующий раз загрузится заново
  async drop(scId) {
    const f = this.files.get(String(scId));
    if (f) { this.files.delete(String(scId)); await this._remove(scId, f); }
  }
}

// ---------------------------------------------------------------- «Моя волна»
const GENERIC = ['chill', 'lofi hip hop', 'indie', 'electronic', 'phonk'];
const pick = (n) => Math.floor(Math.random() * n);
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = pick(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function weighted(ws) {
  let x = Math.random() * ws.reduce((a, b) => a + b, 0);
  for (let i = 0; i < ws.length; i++) { x -= ws[i]; if (x < 0) return i; }
  return ws.length - 1;
}
// Ошибка одного запроса не мешает остальным, но если не ответил ни один, её нужно показать
async function gather(tasks) {
  const errs = [];
  const parts = await Promise.all(tasks.map(([fn, why]) => fn().then((xs) => xs.map((x) => [x, why])).catch((e) => { if (!(e instanceof sc.SCError)) throw e; errs.push(e); return []; })));
  return { rows: parts.flat(), errs };
}

// Похожие треки, которых нет в библиотеке и которые ещё не слушали. Порядок случайный, не больше двух треков одного автора.
export async function wave(db, n = 20) {
  const lib = [...db.tracks.values()], now = Date.now() / 1000;
  const banned = new Set([...db.heard.values()].filter((h) => h.verdict < 0 && h.artist).map((h) => h.artist.toLowerCase()));
  const have = new Set(lib.map((t) => t.sc_id).filter(Boolean));
  const seeds = lib.filter((t) => t.sc_id);
  const ws = seeds.map((t) => 1 + (t.fav ? 4 : 0) + Math.min(t.plays || 0, 20) + (now - (t.added || 0) < 14 * 86400 ? 3 : 0));
  const picked = [];
  while (seeds.length && picked.length < 4) { const i = weighted(ws); picked.push(seeds.splice(i, 1)[0]); ws.splice(i, 1); }

  let { rows: pool, errs } = await gather(picked.map((s) => [() => sc.related(s.sc_id, 25), T('Похоже на «{0}»', s.title)]));
  if (pool.length < n) {
    const count = new Map();
    for (const t of lib) if (t.artist) count.set(t.artist, (count.get(t.artist) || 0) + 1 + (t.fav ? 2 : 0) + Math.min(t.plays || 0, 10));
    const artists = shuffle([...count].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([a]) => a)).slice(0, 3);
    const r = await gather(artists.map((a) => [() => sc.search(a, 15), T('Для тех, кто слушает {0}', a)]));
    pool = pool.concat(r.rows); errs = errs.concat(r.errs);
  }
  if (!pool.length) {
    const r = await gather(shuffle(GENERIC.slice()).slice(0, 2).map((q) => [() => sc.search(q, 15), T('Популярное')]));
    pool = r.rows; errs = errs.concat(r.errs);
  }
  if (!pool.length && errs.length) throw errs[0];

  const out = [], seen = new Set(), per = new Map();
  for (const [x, why] of shuffle(pool)) {
    const id = x.sc_id, art = (x.artist || '').toLowerCase();
    if (!id || seen.has(id) || have.has(id) || db.heard.has(id) || banned.has(art) || !sc.streamable(x) || (per.get(art) || 0) >= 2) continue;
    seen.add(id); per.set(art, (per.get(art) || 0) + 1);
    out.push({ ...sc.publicView(x), reason: why });
    if (out.length >= n) break;
  }
  return out;
}

// Треки профиля или плейлиста: без недоступных, с отметкой «уже в библиотеке»
export function tracksView(db, rows) {
  return rows.filter((n) => n.policy !== 'BLOCK' && (n.policy === 'SNIP' || sc.streamable(n))).map((n) => {
    const d = db.findDupe({ scId: n.sc_id || null, scUrl: n.url || null });
    return { ...sc.publicView(n), lib: d ? d.id : null };
  });
}
