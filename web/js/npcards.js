// Экран «Сейчас играет» в виде карточек. Три вида:
//  classic — обложка, название и визуализатор, как раньше;
//  cards   — карточка с картинкой и отдельная карточка плеера (над картинкой или под ней);
//  solid   — одна сплошная карточка: картинка сверху или снизу, под ней название, полоса и кнопки.
// Картинка — обложка трека или своё фото/GIF из галереи обоев (в режиме экономии у GIF первый кадр).
// Полоса и время обновляются не чаще 4 раз в секунду: каждое изменение — перерисовка окна.
import { S, artistOf, updateTrack } from './store.js';
import { coverUrl } from './api.js';
import * as player from './player.js';
import * as remote from './remote.js';
import { current, isLow } from './theme.js';
import { $, h, icon, bus, fmtTime, clamp, hashColor, initials, stillFrame, toast } from './util.js';
import { t as T } from './i18n.js';

let root = null, media = null, mediaKey = '', lastUrl = '', E = {}, menuFn = () => {};
let seekAt = 0, shownP = -1, shownS = -1, dragging = false, eqBars = [];

export function init(o) {
  menuFn = o.menu || menuFn;
  const left = $('.np-left'); if (!left) return;
  const btn = (cls, label, html, fn) => h('button', { class: 'icon-btn ' + cls, type: 'button', title: label, 'aria-label': label, html, onclick: fn });
  E.title = h('b', { class: 'npc-title' });
  E.eq = h('span', { class: 'npc-eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'));
  E.artist = h('span', { class: 'npc-artist' });
  E.fav = btn('npc-fav', T('В избранное'), icon('heart'), () => {
    const t = S.cur; if (!t) return;
    if (t.remote) { if (remote.libFor(t)) toast(T('Этот трек уже в библиотеке')); else remote.download(t); return; }
    updateTrack(t.id, { fav: t.fav ? 0 : 1 }); paintTrack();
  });
  E.more = btn('npc-more', T('Ещё'), icon('more'), (e) => { const t = S.cur; if (!t || t.remote) return; const r = e.currentTarget.getBoundingClientRect(); menuFn(t, r.left - 170, r.bottom + 4); });
  E.seek = h('input', { type: 'range', min: 0, max: 1000, value: 0, class: 'npc-seek', 'aria-label': T('Перемотка') });
  E.cur = h('span', {}, '0:00'); E.left = h('span', {}, '−0:00');
  E.prev = btn('npc-prev', T('Предыдущий'), icon('prev'), () => player.prev());
  E.play = h('button', { class: 'npc-play', type: 'button', 'aria-label': T('Играть или пауза'), html: icon('play', 'ic-play') + icon('pause', 'ic-pause'), onclick: () => player.toggle() });
  E.next = btn('npc-next', T('Следующий'), icon('next'), () => player.next());
  E.chip = h('span', { class: 'npc-chip' }, h('span', { class: 'npc-eq sm', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), T('Сейчас играет'));
  media = h('div', { class: 'npc-media' });
  const pcard = h('div', { class: 'npc-player' },
    h('div', { class: 'npc-head' }, h('div', { class: 'npc-names' }, h('div', { class: 'npc-trow' }, E.title, E.eq), E.artist), h('div', { class: 'npc-acts' }, E.fav, E.more)),
    h('div', { class: 'npc-ctrls' }, E.prev, E.play, E.next),
    h('div', { class: 'npc-bar' }, E.seek, h('div', { class: 'npc-times' }, E.cur, E.left)));
  root = h('div', { class: 'np-cards', id: 'np-cards' }, h('div', { class: 'npc-mcard' }, media, E.chip), pcard);
  left.prepend(root);
  eqBars = [...root.querySelectorAll('.npc-eq i')];
  bus.on('state', () => { if (player.audio.paused) eqBars.forEach((i) => { i.style.transform = ''; }); });
  E.seek.addEventListener('input', () => { dragging = true; const d = player.durationNow(); E.cur.textContent = fmtTime(E.seek.value / 1000 * d); E.seek.style.setProperty('--p', E.seek.value / 10 + '%'); });
  E.seek.addEventListener('change', () => { player.seek(E.seek.value / 1000 * player.durationNow()); dragging = false; });
  bus.on('track', () => { paintTrack(); paintMedia(); });
  bus.on('track-updated', (t) => { if (S.cur && t.id === S.cur.id) paintTrack(); });
  bus.on('frame', paintTime);
  bus.on('np', (open) => { if (open) { paintMedia(); shownP = shownS = -1; paintTime(); } });
  bus.on('remote-state', paintTrack);
  sync();
}

// настройки поменялись
export function sync() {
  if (!root) return;
  const c = current();
  root.dataset.pos = c.npLayout === 'solid' ? (c.npMediaPos === 'bottom' ? 'after' : 'before') : (c.npCardPos === 'above' ? 'after' : 'before');
  E.chip.hidden = !c.npChip;
  paintTrack(); paintMedia();
}

function paintTrack() {
  if (!root) return;
  const t = S.cur;
  E.title.textContent = t ? t.title : T('Ничего не играет');
  E.artist.textContent = t ? artistOf(t) : '';
  const fav = !!(t && (t.remote ? remote.libFor(t) : t.fav));
  E.fav.classList.toggle('on', fav);
  E.fav.innerHTML = icon(t && t.remote ? (fav ? 'check' : 'download') : 'heart');
  E.fav.title = t && t.remote ? (fav ? T('Уже в библиотеке') : T('Скачать в библиотеку')) : T('В избранное');
  E.more.hidden = !!(t && t.remote);
}

// картинка: обложка трека или своё фото/GIF из галереи; на обложке и в карточках одна и та же
async function paintMedia() {
  if (!root) return;
  const c = current(), t = S.cur, low = isLow();
  const own = c.npArt === 'image' && c.npArtId;
  const src = own ? `/api/wallpapers/${c.npArtId}` : t && t.cover >= 2 ? coverUrl(t) : '';
  const key = [src, low, own ? '' : t && t.id].join('|');
  root.classList.toggle('own', !!own);
  document.body.classList.toggle('np-own-art', !!own);
  const fill = (el, url) => {
    el.style.setProperty('--cv', hashColor(t ? (t.sc_id || t.id) : 0));
    el.replaceChildren(url ? h('img', { alt: '', decoding: 'async', src: url, referrerpolicy: 'no-referrer', onload: (e) => e.target.classList.add('ready') })
      : h('span', { class: 'ph' }, t ? initials(t.title) : ''));
  };
  const nc = $('#np-cover');
  if (key !== mediaKey) {
    mediaKey = key;
    let url = src;
    if (own && low && c.npArtId.startsWith('gif')) { try { url = await stillFrame(src); } catch (e) { url = src; } }
    if (mediaKey !== key) return;
    lastUrl = url;
    fill(media, url);
  }
  // классический вид: своя картинка встаёт на место обложки (обложку при смене трека перерисовывает app.js — ставим снова)
  const img = nc && nc.querySelector('img');
  if (nc && own) { if (!nc.classList.contains('own-art') || !img || img.getAttribute('src') !== lastUrl) { nc.classList.add('own-art'); fill(nc, lastUrl); } }
  else if (nc && nc.classList.contains('own-art')) { nc.classList.remove('own-art'); bus.emit('np-cover-reset'); }
}

function paintTime() {
  if (!root || current().npLayout === 'classic' || !document.body.classList.contains('np-open')) return;
  const now = performance.now(), t = player.audio.currentTime, d = player.durationNow();
  // Полоса, время и эквалайзер у названия меняются вместе, три раза в секунду: один кадр перерисовки вместо трёх разных.
  if (now - seekAt < 330) return;
  seekAt = now;
  if (!player.audio.paused) for (const i of eqBars) i.style.transform = `scaleY(${(0.25 + Math.random() * 0.75).toFixed(2)})`;
  const s = Math.floor(t);
  if (s !== shownS) { shownS = s; E.cur.textContent = fmtTime(t); E.left.textContent = '−' + fmtTime(Math.max(0, d - t)); }
  if (!dragging) {
    const p = d ? clamp(t / d, 0, 1) : 0, k = Math.round(p * 1000);
    if (k !== shownP) { shownP = k; E.seek.value = String(k); E.seek.style.setProperty('--p', (p * 100).toFixed(2) + '%'); }
  }
}

export const probe = () => ({ layout: current().npLayout, visible: !!(root && root.offsetParent), pos: root ? root.dataset.pos : '', title: E.title ? E.title.textContent : '',
  img: media && media.querySelector('img') ? media.querySelector('img').getAttribute('src') : '', time: E.cur ? E.cur.textContent : '', left: E.left ? E.left.textContent : '' });
