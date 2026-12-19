// Клип трека на фоне экрана «Сейчас играет»: без звука, идёт в такт с треком.
// Ищется один раз (через yt-dlp на сервере) и хранится у трека. Выключено по умолчанию.
import { get, post, del } from './api.js';
import { S } from './store.js';
import { audio } from './player.js';
import { current, isLow } from './theme.js';
import { startPolling } from './jobs.js';
import { $, h, icon, bus, toast } from './util.js';
import { t as T } from './i18n.js';

let box = null, video = null, tools = null;
let curId = null, state = 'off', asked = new Set(), ready = false;

const npOpen = () => document.body.classList.contains('np-open');
const wanted = () => { const c = current(); return !!(c.clipOn && !isLow() && S.cur && !S.cur.remote); };

export function init() {
  const np = $('#np'); if (!np) return;
  video = h('video', { muted: true, playsinline: true, preload: 'auto', disablepictureinpicture: true, 'aria-hidden': 'true' });
  video.muted = true;
  box = h('div', { id: 'np-clip' }, video);
  np.prepend(box);
  tools = h('span', { class: 'clip-tools', hidden: true },
    h('button', { class: 'icon-btn', type: 'button', title: T('Другой клип'), 'aria-label': T('Другой клип'), html: icon('swap'), onclick: () => find(true) }),
    h('button', { class: 'icon-btn', type: 'button', title: T('Убрать клип у этого трека'), 'aria-label': T('Убрать клип'), html: icon('film'), onclick: removeClip }));
  $('#np-tools').prepend(tools);
  video.addEventListener('loadeddata', () => { ready = true; follow(true); });
  video.addEventListener('playing', () => box.classList.add('on'));
  bus.on('track', () => sync());
  bus.on('np', () => sync());
  bus.on('state', () => follow(true));
  bus.on('frame', () => follow(false));
  bus.on('jobs', onJobs);
  audio.addEventListener('seeked', () => follow(true));
  audio.addEventListener('ratechange', () => { if (video) video.playbackRate = audio.playbackRate || 1; });
}

function reset() {
  ready = false; box.classList.remove('on');
  video.pause(); video.removeAttribute('src'); video.load();
  tools.hidden = true;
}

export async function sync() {
  if (!video) return;
  if (!wanted()) { if (curId !== null) { curId = null; state = 'off'; reset(); } return; }
  const t = S.cur;
  if (t.id !== curId) { curId = t.id; state = 'off'; reset(); }
  if (!npOpen()) { video.pause(); return; }
  if (state === 'ready') { follow(true); return; }
  if (state === 'loading') return;
  state = 'loading';
  let d;
  try { d = await get(`/api/clip/${t.id}/info`); } catch (e) { state = 'off'; return; }
  if (curId !== t.id) return;
  if (d.state === 'ready') { state = 'ready'; load(t.id, d.index); return; }
  if (d.state === 'busy') { state = 'busy'; return; }
  if (d.state === 'none') { state = 'none'; return; }
  if (!d.ytdlp) { state = 'none'; toast(T('Для клипов нужен yt-dlp: его можно поставить в «Настройки → Сейчас играет»')); return; }
  if (asked.has(t.id)) { state = 'none'; return; }
  asked.add(t.id);
  find(false);
}

function load(id, index) {
  ready = false;
  video.src = `/api/clip/${id}?v=${index || 1}`;
  tools.hidden = false;
}

async function find(next) {
  const t = S.cur; if (!t || t.remote) return;
  try {
    await post(`/api/clip/${t.id}/find`, { next, quality: current().clipQuality });
    state = 'busy'; startPolling();
    if (next) toast(T('Ищу другой клип…'));
  } catch (e) { state = 'none'; toast(e.message, 'err'); }
}

async function removeClip() {
  const t = S.cur; if (!t) return;
  await del(`/api/clip/${t.id}`).catch(() => {});
  state = 'none'; reset(); toast(T('Клип убран. Velvet Needle не будет искать его для этого трека'));
}

function onJobs() {
  if (!curId || (state !== 'busy' && state !== 'loading')) return;
  const j = [...S.jobs].reverse().find((x) => x.kind === 'clip' && x.title && x.track === curId);
  const any = S.jobs.find((x) => x.kind === 'clip' && (x.state === 'queued' || x.state === 'running'));
  if (j && j.state === 'done') { state = 'off'; sync(); }
  else if (!any && state === 'busy') { state = 'off'; asked.add(curId); sync(); }
}

// клип идёт за треком: та же позиция, та же скорость, пауза вместе с музыкой
function follow(hard) {
  if (!video || !ready || state !== 'ready') return;
  if (!npOpen() || audio.paused) { if (!video.paused) video.pause(); return; }
  const dur = video.duration || 0, at = audio.currentTime;
  if (dur && at > dur - 0.05) { video.pause(); box.classList.remove('on'); return; }
  if (Math.abs(video.currentTime - at) > (hard ? 0.12 : 0.35)) video.currentTime = at;
  if (video.playbackRate !== (audio.playbackRate || 1)) video.playbackRate = audio.playbackRate || 1;
  if (video.paused) video.play().catch(() => {});
}

export const probe = () => ({ state, ready, src: video ? video.getAttribute('src') : null, t: video ? video.currentTime : 0, playing: video ? !video.paused : false, on: box ? box.classList.contains('on') : false });
