// Общее состояние интерфейса.
import { get, patch } from './api.js';
import { bus } from './util.js';
import { t as T } from './i18n.js';

export const S = {
  tracks: [], byId: new Map(), playlists: [], settings: {}, rev: 0,
  jobs: [], jobsActive: 0, cur: null,
  overlay: false,  // умеет ли система островок поверх всех окон (пока только Windows)
  remote: new Map(),  // треки с SoundCloud, которые слушают без скачивания (id вида «sc:123»)
};

export async function refresh() {
  const d = await get('/api/state');
  S.tracks = d.tracks;
  S.byId = new Map(d.tracks.map((t) => [t.id, t]));
  for (const [k, v] of S.remote) S.byId.set(k, v);
  S.playlists = d.playlists;
  S.rev = d.rev;
  S.settings = d.settings || {};
  S.overlay = !!d.overlay;
  if (S.cur) S.cur = S.byId.get(S.cur.id) || S.cur;
  bus.emit('library');
  return d;
}

export function updateTrack(id, fields, remote = true) {
  const t = S.byId.get(id);
  if (!t) return;
  Object.assign(t, fields);
  if (remote && !t.remote) patch('/api/tracks/' + id, fields).catch(() => {});
  bus.emit('track-updated', t);
}

export const artistOf = (t) => t.artist || T('Неизвестный исполнитель');
