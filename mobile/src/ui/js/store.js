// Общее состояние интерфейса.
import { get, patch } from './api.js';
import { bus } from './util.js';
import { T } from '../../i18n/index.js';

export const S = {
  tracks: [], byId: new Map(), playlists: [], settings: {}, rev: 0,
  jobs: [], jobsActive: 0, cur: null,
};

export async function refresh() {
  const d = await get('/api/state');
  S.tracks = d.tracks;
  S.byId = new Map(d.tracks.map((t) => [t.id, t]));
  S.playlists = d.playlists;
  S.rev = d.rev;
  S.settings = d.settings || {};
  if (S.cur) S.cur = S.byId.get(S.cur.id) || S.cur;
  bus.emit('library');
  return d;
}

export function updateTrack(id, fields, remote = true) {
  const t = S.byId.get(id);
  if (!t) return;
  Object.assign(t, fields);
  if (remote) patch('/api/tracks/' + id, fields).catch(() => {});
  bus.emit('track-updated', t);
}

export const artistOf = (t) => t.artist || T('Неизвестный исполнитель');
