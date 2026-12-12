// Треки с SoundCloud без скачивания: «Моя волна», поиск, страницы исполнителей.
// Такой трек живёт только в памяти (S.remote), играет потоком через сервер и скачивается по кнопке.
import { get, post } from './api.js';
import { S } from './store.js';
import { bus, toast } from './util.js';
import { t as T } from './i18n.js';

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

// трек уже скачан? (в библиотеке есть трек с тем же sc_id)
export function libFor(t) {
  if (!t) return null;
  const sid = t.remote ? t.sc_id : null;
  return sid ? S.tracks.find((x) => x.sc_id === sid) || null : null;
}

// какие треки сейчас скачиваются (по задачам загрузки)
export function busy(scId) {
  return S.jobs.some((j) => j.kind === 'download' && String(j.sc_id) === String(scId) && (j.state === 'queued' || j.state === 'running'));
}

let poll = null;
export const setPoller = (fn) => { poll = fn; };

export async function download(t) {
  if (!t || libFor(t) || busy(t.sc_id)) return;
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
