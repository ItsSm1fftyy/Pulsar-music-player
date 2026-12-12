// Мелкие помощники: DOM, иконки, время, всплывающие сообщения, события.
import { T, tp } from '../../i18n/index.js';
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}

const P = {
  play: '<path class="f" d="M8 5.5v13l11-6.5z"/>', pause: '<path class="f" d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>',
  next: '<path class="f" d="M6 6l9 6-9 6z"/><path class="f" d="M17 6h2v12h-2z"/>', prev: '<path class="f" d="M18 6l-9 6 9 6z"/><path class="f" d="M5 6h2v12H5z"/>',
  shuffle: '<path d="M3 7h3.5c2 0 3.2 1 4.5 3l2 3c1.3 2 2.5 3 4.5 3H21M3 17h3.5c1.4 0 2.4-.5 3.3-1.5M13.5 8c.9-1 1.9-1.5 3.3-1.5H21M18.5 4L21 6.5 18.5 9M18.5 14.5L21 17l-2.5 2.5"/>',
  repeat: '<path d="M4 11V9a3 3 0 013-3h12M16 3l3 3-3 3M20 13v2a3 3 0 01-3 3H5M8 21l-3-3 3-3"/>',
  repeat1: '<path d="M4 11V9a3 3 0 013-3h12M16 3l3 3-3 3M20 13v2a3 3 0 01-3 3H5M8 21l-3-3 3-3"/><path d="M11.2 10.6l1.3-.8v5.4"/>',
  vol: '<path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4z"/><path d="M15.5 9a4 4 0 010 6M18 6.5a8 8 0 010 11"/>',
  vol0: '<path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  mic: '<path d="M12 3a3 3 0 00-3 3v5a3 3 0 006 0V6a3 3 0 00-3-3zM6 11a6 6 0 0012 0M12 17v4"/>',
  queue: '<path d="M4 6h12M4 11h12M4 16h6M16 14.5v6l5-3z"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.5 4.5 0 0112 7.5 4.5 4.5 0 0119.5 10c0 5.4-7.5 10-7.5 10z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>', down: '<path d="M6 9l6 6 6-6"/>', up: '<path d="M6 15l6-6 6 6"/>',
  trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 01-.5-9A6 6 0 0118 10a4 4 0 010 8M12 11v7M9 15.5l3 3 3-3"/>',
  folder: '<path d="M3 7a2 2 0 012-2h4l2 2.5h8a2 2 0 012 2V17a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>',
  wave: '<path d="M4 12h.01M8 8v8M12 4.5v15M16 8.5v7M20 11v2"/>',
  upload: '<path d="M12 16V5M8 9l4-4 4 4M5 19h14"/>', edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  refresh: '<path d="M20 11a8 8 0 10-2.3 5.7M20 5v6h-6"/>', more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>', star: '<path d="M12 4l2.4 5 5.4.7-4 3.8 1 5.4-4.8-2.7-4.8 2.7 1-5.4-4-3.8 5.4-.7z"/>',
  ring: '<circle cx="12" cy="12" r="8.5" opacity=".25"/><path d="M12 3.5a8.5 8.5 0 018.5 8.5"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  eq: '<path d="M6 4v5M6 13v7M12 4v9M12 17v3M18 4v3M18 11v9"/><circle cx="6" cy="11" r="2"/><circle cx="12" cy="15" r="2"/><circle cx="18" cy="9" r="2"/>',
  orbit: '<circle cx="12" cy="12" r="2.6"/><ellipse cx="12" cy="12" rx="9.5" ry="4.2" transform="rotate(-28 12 12)"/><circle cx="19.6" cy="7.6" r="1.1"/>',
  home: '<path d="M4 11l8-6.5L20 11"/><path d="M6 9.5V19.5h4.5v-5h3v5H18V9.5"/>',
  palette: '<path d="M12 3.5a8.5 8.5 0 100 17c1.2 0 1.8-.8 1.8-1.7 0-1.3-1.1-1.6-1.1-2.8 0-1 .8-1.6 1.9-1.6h2.1a3.8 3.8 0 003.8-3.8c0-4-3.8-7.1-8.5-7.1z"/><circle cx="7.6" cy="11" r="1.1"/><circle cx="10.4" cy="7.3" r="1.1"/><circle cx="15" cy="7.6" r="1.1"/>',
  motion: '<path d="M4 15c2.5 0 2.5-6 5-6s2.5 6 5 6 2.5-6 5-6"/><path d="M4 19h16" opacity=".4"/>',
  lyrics: '<path d="M5 6h14M5 10.5h10M5 15h14M5 19.5h7"/>',
  disc: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.4"/>',
  monitor: '<rect x="3.5" y="4.5" width="17" height="11.5" rx="2"/><path d="M9 20h6M12 16v4"/>',
  keyboard: '<rect x="3" y="6.5" width="18" height="11" rx="2"/><path d="M7 10.5h.01M10.3 10.5h.01M13.7 10.5h.01M17 10.5h.01M8 14h8"/>',
  chevron: '<path d="M9.5 6l6 6-6 6"/>',
  speed: '<path d="M4.5 17a8 8 0 1115 0"/><path d="M12 17l4-5"/><circle cx="12" cy="17" r="1"/>',
  swap: '<path d="M7 7h11M15 4l3 3-3 3M17 17H6M9 14l-3 3 3 3"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>', bolt: '<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>',
};
export function icon(name, cls = '') {
  const filled = /class="f"/.test(P[name] || '');
  return `<svg class="i ${filled ? 'fill' : ''} ${cls}" viewBox="0 0 24 24" aria-hidden="true">${(P[name] || '').replace(/ class="f"/g, '')}</svg>`;
}

export function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  const m = Math.floor(s / 60), r = s % 60;
  if (m >= 60) return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}
export function fmtTotal(sec) {
  const m = Math.round(sec / 60);
  if (m < 60) return T('{0} мин', m);
  return T('{0} ч {1} мин', Math.floor(m / 60), m % 60);
}
// формы — русские (один, два, пять); перевод и правила склонения языка — в i18n
export function plural(n, one, few, many) { return tp(n, one, few, many); }
export function fmtCount(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace('.0', '') + T(' млн');
  if (n >= 1e3) return Math.round(n / 1e3) + T(' тыс.');
  return String(n);
}
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// Мини-шина событий
const subs = new Map();
export const bus = {
  on(ev, fn) { (subs.get(ev) || subs.set(ev, new Set()).get(ev)).add(fn); return () => subs.get(ev).delete(fn); },
  emit(ev, ...a) { (subs.get(ev) || []).forEach(fn => fn(...a)); },
};

export function toast(msg, kind = '', ms = 3600) {
  const root = $('#toasts');
  while (root.children.length > 3) root.firstChild.remove();
  const el = h('div', { class: 'toast ' + kind, role: 'status' }, h('i', { class: 'dot' }), h('span', {}, msg));
  root.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, ms);
}

export function initials(t) {
  const w = (t || '?').replace(/[^\p{L}\p{N} ]/gu, '').trim().split(/\s+/);
  return ((w[0] || '?')[0] + (w[1] ? w[1][0] : '')).toUpperCase();
}
export function hashColor(id) {
  const hue = (Math.abs(Number(id) || 0) * 137.5) % 360;
  return `linear-gradient(135deg, hsl(${hue} 62% 46%), hsl(${(hue + 48) % 360} 66% 36%))`;
}
