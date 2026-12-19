// Мелкие помощники: DOM, иконки, время, всплывающие сообщения, события.
import { t as T, plural } from './i18n.js';
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) sk.startsWith('--') ? el.style.setProperty(sk, sv) : (el.style[sk] = sv);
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
  vinyl: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="5.6" opacity=".5"/><circle cx="12" cy="12" r="1.7"/>',
  square: '<rect x="5" y="5" width="14" height="14" rx=".8"/>', squircle: '<rect x="5" y="5" width="14" height="14" rx="4.6"/>',
  drop: '<path d="M12 3.5s-6 6.6-6 10.6a6 6 0 0012 0C18 10.1 12 3.5 12 3.5z"/>',
  sparkle: '<path d="M12 3.5l1.9 5.6 5.6 1.9-5.6 1.9L12 18.5l-1.9-5.6L4.5 11l5.6-1.9z"/>',
  type: '<path d="M5 7.5V5h14v2.5M12 5v14M9 19h6"/>', zoom: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  corner: '<path d="M5 19v-7a7 7 0 017-7h7"/>',
  rows: '<rect x="4" y="4.5" width="16" height="5" rx="1.5"/><rect x="4" y="12" width="16" height="5" rx="1.5"/><path d="M6 20.5h12" opacity=".5"/>',
  grain: '<path d="M6 6h.01M12 6h.01M18 6h.01M9 10h.01M15 10h.01M6 14h.01M12 14h.01M18 14h.01M9 18h.01M15 18h.01"/>',
  shapes: '<circle cx="8" cy="8" r="3.5"/><rect x="13" y="13" width="7" height="7" rx="1.6"/><path d="M16 3.8l3.8 6.4h-7.6z"/><path d="M5 15.5l3 4.5 3-4.5z"/>',
  blur: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="6.3" opacity=".55"/><circle cx="12" cy="12" r="9.3" opacity=".25"/>',
  glass: '<rect x="3.5" y="5" width="17" height="14" rx="4.5"/><path d="M7.5 10.5l3.5-3.5M7.5 14.5l7.5-7.5" opacity=".6"/>',
  layers: '<path d="M12 4l8.5 4.5L12 13 3.5 8.5z"/><path d="M3.5 12.5L12 17l8.5-4.5M3.5 16.5L12 21l8.5-4.5" opacity=".55"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5"/>',
  film: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M3.5 9.5h17M3.5 14.5h17M8 5v4.5M12 5v4.5M16 5v4.5M8 14.5V19M12 14.5V19M16 14.5V19"/>',
  sphere: '<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="8.5" ry="3.4"/><ellipse cx="12" cy="12" rx="3.4" ry="8.5"/>',
  dotwave: '<path d="M3 13h.01M6 10.5h.01M9 9h.01M12 9.5h.01M15 11.5h.01M18 13.5h.01M21 12.5h.01M4.5 17.5h.01M7.5 15.5h.01M10.5 14.5h.01M13.5 15h.01M16.5 16.5h.01M19.5 17.5h.01"/>',
  aurora: '<path d="M3 15c3-6 6-8 9-6s6 0 9-4"/><path d="M3 19c3-4 6-5 9-3.5s6 0 9-3" opacity=".5"/>',
  gradient: '<rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="M4.5 14.5l10-10M7 19.5L19.5 7M12 20l8-8" opacity=".5"/>',
  cursor: '<path d="M6 4l12.5 7-5.6 1.6L10.2 18z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  island: '<rect x="4" y="8.5" width="16" height="7" rx="3.5"/><circle cx="16.5" cy="12" r="1.2"/>',
  tap: '<path d="M9.5 11.5V6a1.5 1.5 0 013 0v5M12.5 10V9a1.5 1.5 0 013 0v2M15.5 11a1.5 1.5 0 013 0v4a5 5 0 01-5 5h-1a5 5 0 01-4.2-2.3L6 14.3a1.5 1.5 0 012.4-1.8l1.1 1.5"/>',
  download: '<path d="M12 4v11M8 11l4 4 4-4M5 19.5h14"/>',
  thumbdown: '<path d="M7.5 13.5V4.5H5.2a1 1 0 00-1 1v7a1 1 0 001 1zM7.5 13.5l3.3 6a2 2 0 002.2-2.4l-.6-3.1h5.4a2 2 0 002-2.3l-1-6a2 2 0 00-2-1.7H7.5"/>',
  user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20a7.5 7.5 0 0115 0"/>',
  radio: '<circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 000 7M15.5 8.5a5 5 0 010 7M5.6 5.6a9 9 0 000 12.8M18.4 5.6a9 9 0 010 12.8"/>',
  alignl: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>', alignc: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  headphones: '<path d="M4 17v-4a8 8 0 0116 0v4"/><rect x="3.5" y="14" width="4" height="6" rx="1.5"/><rect x="16.5" y="14" width="4" height="6" rx="1.5"/>',
  scope: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M5.5 12h3l2-4 3 8 2-4h3"/>',
  off: '<circle cx="12" cy="12" r="8.5"/><path d="M6 18L18 6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  player: '<rect x="3" y="13.5" width="18" height="6.5" rx="3"/><path d="M7 16.75h5" /><path d="M5 4.5h14M5 8.5h9" opacity=".5"/>',
  seekbar: '<path d="M3 12h18" opacity=".35"/><path d="M3 12h10"/><circle cx="13" cy="12" r="2.3"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5s1-5.9 3.5-8.5z"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  leaf: '<path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14zM5 19l7-7"/>',
  chip: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/><path d="M9.5 3.5v3M14.5 3.5v3M9.5 17.5v3M14.5 17.5v3M3.5 9.5h3M3.5 14.5h3M17.5 9.5h3M17.5 14.5h3"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  power: '<path d="M12 3.5v8M7 6.5a7.5 7.5 0 1010 0"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="14" rx="2.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  stats: '<path d="M5 19.5v-6M10 19.5V5M15 19.5v-9M20 19.5v-4"/>',
  line: '<rect x="3" y="8" width="18" height="8" rx="4"/><path d="M7 12h7"/>',
  alignr: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
  hd: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M7.5 9.5v5M7.5 12h3M10.5 9.5v5M13.5 9.5h1.6a2.5 2.5 0 010 5h-1.6z"/>',
  fade: '<path d="M4 18c4 0 5-12 8-12s4 12 8 12"/>',
  hash: '<path d="M9 4l-2 16M17 4l-2 16M4.5 9h16M3.5 15h16"/>',
  wifi: '<path d="M12 18.5h.01M9 15.2a4.5 4.5 0 016 0M6 12a8.5 8.5 0 0112 0M3 8.8a12.7 12.7 0 0118 0"/>',
  battery: '<rect x="2.5" y="7" width="17" height="10" rx="2.5"/><path d="M22 10.5v3M5.5 10v4M8.5 10v4M11.5 10v4"/>',
  mirror: '<path d="M5 9v6M9 6v12M13 8v8M17 5v14M21 10v4" /><path d="M2 12h20" opacity=".35"/>',
  area: '<path d="M3 19c3-1 3-9 6-9s3 5 6 5 3-8 6-10v14z"/>',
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
  if (m < 60) return T('{m} мин', { m });
  return T('{h} ч {m} мин', { h: Math.floor(m / 60), m: m % 60 });
}
// число и слово в нужной форме: plural(5, 'трек', 'трека', 'треков') — на выбранном языке
export { plural };
// Форма слова рядом с fmtCount: после «3 тыс.» всегда «подписчиков», какой бы ни была последняя цифра
export const pluralCount = (n, one, few, many) => plural(n >= 1000 ? 0 : n, one, few, many);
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

// action: { label, run } — кнопка в уведомлении (например, «Скачать заново»)
export function toast(msg, kind = '', ms = 3600, action = null) {
  const root = $('#toasts');
  while (root.children.length > 3) root.firstChild.remove();
  const el = h('div', { class: 'toast ' + kind, role: 'status' }, h('i', { class: 'dot' }), h('span', {}, msg));
  if (action) {
    const b = h('button', { class: 'toast-act', type: 'button' }, action.label);
    b.addEventListener('click', () => { action.run(); el.classList.add('out'); setTimeout(() => el.remove(), 320); });
    el.append(b); ms = Math.max(ms, 8000);
  }
  root.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, ms);
}

export function initials(t) {
  const w = (t || '?').replace(/[^\p{L}\p{N} ]/gu, '').trim().split(/\s+/);
  return ((w[0] || '?')[0] + (w[1] ? w[1][0] : '')).toUpperCase();
}
// знак Velvet Needle: три кольца пластинки одним цветом
export const MARK = '<svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="5.5"/><circle cx="12" cy="12" r="1.5"/></svg>';

export function hashColor(id) {
  const hue = (Math.abs(Number(id) || 0) * 137.5) % 360;
  return `hsl(${hue} 22% 30%)`;  // трек без обложки: спокойный цвет, свой у каждого
}

// Свой фон. Анимированный GIF в режиме экономии заменяется первым кадром: браузер не перерисовывает его постоянно.
const stillCache = new Map();
export async function stillFrame(url) {
  if (stillCache.has(url)) return stillCache.get(url);
  const img = new Image(); img.src = url;
  await img.decode();
  const k = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const still = await new Promise((r) => c.toBlob((b) => r(URL.createObjectURL(b)), 'image/jpeg', 0.88));
  stillCache.set(url, still);
  return still;
}
