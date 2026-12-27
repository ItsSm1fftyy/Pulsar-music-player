// Треки без скачивания: «Моя волна», поиск, страницы исполнителей, плейлисты Spotify и YouTube Music.
// Такой трек живёт только в памяти (S.remote), играет потоком через сервер и скачивается по кнопке.
import { get, post, YT_SOUND } from './api.js';
import { S } from './store.js';
import { bus, toast } from './util.js';
import { t as T } from './i18n.js';
import { isForeign } from './sources.js';

export const rid = (scId) => 'sc:' + scId;

export function toTrack(r) {
  const id = rid(r.sc_id);
  let t = S.remote.get(id);
  if (!t) {
    t = { id, remote: true, sc_id: String(r.sc_id), title: r.title, artist: r.artist || '', album: '', duration: r.snip ? 30 : r.duration || 0,
      cover: r.cover ? 2 : 0, coverRemote: r.cover || '', sc_url: r.url || '', snip: !!r.snip, reason: r.reason || '',
      fav: 0, plays: 0, lyrics: '', lyr_off: 0, lyr_scale: 1, fx: null, vol: null, added: 0 };
    S.remote.set(id, t);
    if (S.remote.size > 400) { const old = S.remote.keys().next().value; if (!S.cur || S.cur.id !== old) { S.remote.delete(old); S.byId.delete(old); } }
  }
  S.byId.set(id, t);
  return t;
}

// трек уже скачан? У трека из Spotify или YouTube Music в библиотеке записан его адрес, а номер — того трека SoundCloud,
// который под него подошёл (real, его сообщает проверка ниже)
export function libFor(t) {
  if (!t || !t.remote || !t.sc_id) return null;
  if (!isForeign(t.sc_id)) return S.tracks.find((x) => x.sc_id === t.sc_id) || null;
  return S.tracks.find((x) => (t.sc_url && x.sc_url === t.sc_url) || (t.real && x.sc_id === t.real)) || null;
}

// Есть ли звук у треков Spotify и YouTube Music. Спрашиваем пачками; t.found: true, false или ещё не известно.
// alive() — список ещё на экране; step(ответ, сколько треков из rows уже проверено)
export async function check(rows, alive = () => true, step = null) {
  const list = rows.map(toTrack).filter((t) => isForeign(t.sc_id));
  const todo = list.filter((t) => t.found == null);
  if (!list.length) return;
  if (!todo.length) { if (step) step({ ytdlp: true }, rows.length); return; }
  for (let i = 0; i < todo.length; i += 20) {
    const part = todo.slice(i, i + 20);
    let d;
    try { d = await post('/api/sc/check', { ids: part.map((t) => t.sc_id) }); } catch (e) { return; }
    for (const t of part) { const r = d.items[t.sc_id]; if (r) { t.found = !r.none; t.real = r.sc; if (r.cover && !t.coverRemote) { t.coverRemote = r.cover; t.cover = 2; } } }
    if (!alive()) return;
    bus.emit('remote-state');
    if (step) step(d, rows.length - Math.max(0, todo.length - i - part.length));
  }
}

// какие треки сейчас скачиваются (по задачам загрузки)
export function busy(scId) {
  return S.jobs.some((j) => j.kind === 'download' && String(j.sc_id) === String(scId) && (j.state === 'queued' || j.state === 'running'));
}

let poll = null;
export const setPoller = (fn) => { poll = fn; };

export const noSound = (t) => (YT_SOUND ? T('«{title}» нигде не нашёлся', { title: t.title }) : T('«{title}»: этого трека нет на SoundCloud', { title: t.title }));

export async function download(t) {
  if (!t || libFor(t) || busy(t.sc_id)) return;
  if (t.found === false) { toast(noSound(t), 'err'); return; }
  try {
    await post('/api/sc/add', { sc_id: t.sc_id, title: t.title, artist: t.artist, duration: t.duration, cover: t.coverRemote, url: t.sc_url, snip: t.snip });
    toast(T('«{title}» скачивается в библиотеку', { title: t.title }), 'ok');
    if (poll) poll();
    bus.emit('remote-state');
  } catch (e) { toast(e.message, 'err'); }
}

// ---- «Моя волна»
export const WAVE = { list: [], ts: 0, loading: null, error: '' };
const heard = new Set();
export const isHeard = (t) => heard.has(t.sc_id);

export function markHeard(t, dislike = false) {
  if (!t || !t.remote) return;
  if (!dislike && heard.has(t.sc_id)) return;
  heard.add(t.sc_id);
  if (isForeign(t.sc_id)) return;  // волна подбирается по SoundCloud
  post('/api/wave/heard', { sc_id: t.sc_id, artist: t.artist, dislike }).catch(() => {});
  if (dislike) { WAVE.list = WAVE.list.filter((x) => x.sc_id !== t.sc_id && (x.artist || '').toLowerCase() !== (t.artist || '').toLowerCase()); bus.emit('wave'); }
}

// подборка: кэш на 10 минут, чтобы главная не ходила в сеть при каждом показе
export function loadWave(force = false, n = 20) {
  if (!force && WAVE.list.length && Date.now() - WAVE.ts < 600000) return Promise.resolve(WAVE.list);
  if (WAVE.loading) return WAVE.loading;
  WAVE.loading = get('/api/wave?n=' + n).then((d) => {
    WAVE.list = d.tracks.map(toTrack); WAVE.ts = Date.now(); WAVE.error = ''; bus.emit('wave'); return WAVE.list;
  }).catch((e) => { WAVE.error = e.message; bus.emit('wave'); return []; }).finally(() => { WAVE.loading = null; });
  return WAVE.loading;
}

// следующая порция для бесконечной волны: без тех, что уже в очереди
export async function moreWave(exclude, n = 20) {
  const d = await get('/api/wave?n=' + n);
  const skip = new Set(exclude);
  return d.tracks.map(toTrack).filter((t) => !skip.has(t.id) && !heard.has(t.sc_id));
}
