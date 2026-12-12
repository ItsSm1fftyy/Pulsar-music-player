// Библиотека: треки и плейлисты. На ПК это SQLite, здесь — один JSON-файл.
// Библиотека небольшая (тысячи треков — это сотни килобайт), интерфейс и так получает её целиком,
// поэтому она живёт в памяти и сохраняется на диск с небольшой задержкой после изменений.
import { P } from './platform.js';
import { DB_FILE } from './config.js';

const DEFAULTS = {
  title: '', artist: '', album: '', duration: 0, file: '', cover: 0, // 0 нет, 1 оригинал (нужно ужать), 2 готово (маленькая копия 96–100 px), 3 готово (маленькая копия 300 px)
  source: 'local', sc_id: null, sc_url: null, added: 0, plays: 0, fav: 0,
  lyrics: '',      // '' не искали, synced, plain, none
  lyr_off: 0,
  lyr_scale: 1,    // во сколько раз растянуты таймкоды текста (speed up / slowed версии)
  lyr_match: '',   // какой трек из LRCLIB подошёл, «Артист – Название»
  lyr_dur: 0,      // длительность той записи в LRCLIB
  fx: null,        // скорость, тон, реверберация, свой эквалайзер и пространство только для этого трека
  vol: null,       // своя громкость трека (0…1); null — общая громкость
};
const TRACK_COLS = Object.keys(DEFAULTS);
const PUBLIC = ['id', 'title', 'artist', 'album', 'duration', 'cover', 'source', 'sc_url', 'added', 'plays', 'fav', 'lyrics',
  'lyr_off', 'lyr_scale', 'lyr_match', 'lyr_dur', 'fx', 'vol'];

const now = () => Math.floor(Date.now() / 1000);
const r = (x, n) => { const k = 10 ** n; return Math.round(x * k) / k; };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const num = (v) => { const x = typeof v === 'boolean' ? NaN : Number(v); return Number.isFinite(x) ? x : NaN; };

// Настройки эффектов трека к допустимым значениям. null, если это обычное воспроизведение.
export function normalizeFx(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const rate0 = num(d.rate ?? 1), reverb0 = num(d.reverb ?? 0);
  if (Number.isNaN(rate0) || Number.isNaN(reverb0)) return null;
  const rate = r(clamp(rate0, 0.5, 2), 3), reverb = r(clamp(reverb0, 0, 1), 2);
  const eq = normalizeEq(d.eq), space = normalizeSpace(d.space);
  if (Math.abs(rate - 1) < 0.005 && reverb < 0.01 && !eq && !space) return null;
  const out = { rate, pitch: d.pitch === undefined ? true : !!d.pitch, reverb };
  if (eq) out.eq = eq;
  if (space) out.space = space;
  return out;
}

// Пространство трека: ширина стерео, эхо, звук по кругу (8D). null, если всё выключено.
export function normalizeSpace(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const f = (k, lo, hi, def) => { const x = num(s[k] ?? def); return Number.isNaN(x) ? def : r(clamp(x, lo, hi), 3); };
  const out = { width: f('width', 0, 1, 0), echo: f('echo', 0, 1, 0), echoTime: f('echoTime', 0.05, 1, 0.32),
    orbit: f('orbit', 0, 1, 0), orbitSec: f('orbitSec', 2, 30, 8) };
  return out.width > 0.005 || out.echo > 0.005 || out.orbit > 0.005 ? out : null;
}

// Свой эквалайзер трека: 10 полос в дБ, предусилитель, включён ли, имя пресета. null, если его нет.
function normalizeEq(e) {
  if (!e || typeof e !== 'object' || !Array.isArray(e.gains) || e.gains.length !== 10) return null;
  const gains = e.gains.map(num), pre = num(e.pre || 0), bass = num(e.bass || 0);
  if (gains.some(Number.isNaN) || Number.isNaN(pre) || Number.isNaN(bass)) return null;
  return { on: e.on === undefined ? true : !!e.on, gains: gains.map((v) => r(clamp(v, -12, 12), 2)),
    pre: r(clamp(pre, -12, 12), 2), bass: r(clamp(bass, 0, 30), 1), preset: String(e.preset || 'custom').slice(0, 24) };
}

export class DB {
  constructor() {
    this.tracks = new Map();
    this.pls = new Map();   // id → { id, name, sc_url, created, items: [{ t, pos }] }
    this.nextTrack = 1;
    this.nextPl = 1;
    this.rev = 1;
    this._timer = null;
    this._saving = Promise.resolve();
  }

  async load() {
    let raw = await P.fs.readText(DB_FILE);
    if (!raw) raw = await P.fs.readText(DB_FILE + '.tmp');  // сохранение прервалось между записью и переименованием
    if (!raw) return;
    const d = JSON.parse(raw);
    for (const t of d.tracks || []) this.tracks.set(t.id, { ...DEFAULTS, ...t });
    for (const p of d.playlists || []) this.pls.set(p.id, { sc_url: null, created: 0, items: [], ...p });
    this.nextTrack = Math.max(d.nextTrack || 1, ...[...this.tracks.keys()].map((x) => x + 1), 1);
    this.nextPl = Math.max(d.nextPl || 1, ...[...this.pls.keys()].map((x) => x + 1), 1);
  }

  _changed() {
    this.rev += 1;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => { this.flush(); }, 400);
  }

  // Записать на диск сейчас (при сворачивании приложения и в проверках)
  flush() {
    clearTimeout(this._timer);
    this._timer = null;
    const snapshot = JSON.stringify({ v: 1, nextTrack: this.nextTrack, nextPl: this.nextPl,
      tracks: [...this.tracks.values()], playlists: [...this.pls.values()] });
    this._saving = this._saving.then(async () => {
      await P.fs.write(DB_FILE + '.tmp', snapshot);
      await P.fs.rename(DB_FILE + '.tmp', DB_FILE);
    }).catch((e) => { console.error('Не удалось сохранить библиотеку', e); });
    return this._saving;
  }

  // ---- треки
  addTrack(f) {
    const id = this.nextTrack++;
    const t = { ...DEFAULTS, added: now() };
    for (const k of TRACK_COLS) if (f[k] !== undefined) t[k] = f[k];
    t.id = id;
    this.tracks.set(id, t);
    this._changed();
    return id;
  }

  updateTrack(id, f) {
    const t = this.tracks.get(id);
    if (!t) return;
    let any = false;
    for (const k of TRACK_COLS) if (f[k] !== undefined) { t[k] = f[k]; any = true; }
    if (any) this._changed();
  }

  track(id) { const t = this.tracks.get(Number(id)); return t ? { ...t } : null; }

  findDupe({ scId = null, scUrl = null, file = null } = {}) {
    if (scId) for (const t of this.tracks.values()) if (t.sc_id === String(scId)) return { ...t };
    if (scUrl) for (const t of this.tracks.values()) if (t.sc_url === scUrl) return { ...t };
    if (file) for (const t of this.tracks.values()) if (t.file === file) return { ...t };
    return null;
  }

  static pub(t) {
    if (!t) return null;
    const o = {};
    for (const k of PUBLIC) o[k] = t[k];
    o.fx = t.fx ? normalizeFx(t.fx) : null;
    return o;
  }

  publicTracks() {
    return [...this.tracks.values()].sort((a, b) => (b.added - a.added) || (b.id - a.id)).map(DB.pub);
  }

  publicTrack(id) { return DB.pub(this.tracks.get(Number(id))); }

  trackIds(pred) { return [...this.tracks.values()].filter(pred).map((t) => t.id); }

  deleteTrack(id) {
    for (const p of this.pls.values()) p.items = p.items.filter((x) => x.t !== id);
    this.tracks.delete(id);
    this._changed();
  }

  // ---- плейлисты
  playlists() {
    return [...this.pls.values()].sort((a, b) => (a.created - b.created) || (a.id - b.id))
      .map((p) => ({ id: p.id, name: p.name, sc_url: p.sc_url, tracks: [...p.items].sort((a, b) => a.pos - b.pos).map((x) => x.t) }));
  }

  playlist(id) { const p = this.pls.get(Number(id)); return p ? { id: p.id, name: p.name, sc_url: p.sc_url } : null; }

  addPlaylist(name, scUrl = null) {
    const id = this.nextPl++;
    this.pls.set(id, { id, name, sc_url: scUrl, created: now(), items: [] });
    this._changed();
    return id;
  }

  renamePlaylist(id, name) { const p = this.pls.get(id); if (p) { p.name = name; this._changed(); } }

  deletePlaylist(id) { this.pls.delete(id); this._changed(); }

  // Как INSERT OR IGNORE: трек уже в плейлисте — ничего не меняется
  playlistAdd(pid, tid, pos = null) {
    const p = this.pls.get(pid);
    if (!p || p.items.some((x) => x.t === tid)) return;
    if (pos === null || pos === undefined) pos = p.items.reduce((m, x) => Math.max(m, x.pos), -1) + 1;
    p.items.push({ t: tid, pos });
    this._changed();
  }

  playlistRemove(pid, tid) {
    const p = this.pls.get(pid);
    if (!p) return;
    p.items = p.items.filter((x) => x.t !== tid);
    this._changed();
  }

  playlistReorder(pid, ids) {
    const p = this.pls.get(pid);
    if (!p) return;
    ids.forEach((tid, i) => { const it = p.items.find((x) => x.t === tid); if (it) it.pos = i; });
    this._changed();
  }
}
