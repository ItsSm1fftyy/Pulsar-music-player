// Пластинка и полоса по громкости. Обе рисуют одно и то же: настоящую громкость играющего трека.
// Громкость считается один раз на трек (файл декодируется в низкой частоте), хранится в IndexedDB
// и потом берётся оттуда. Пока её нет, дорожка ровная. Перерисовка не чаще 4 раз в секунду:
// серая дорожка нарисована заранее, к ней дорисовывается только сыгранный кусочек.
import { S } from './store.js';
import { audioUrl, coverUrl } from './api.js';
import { audio, durationNow } from './player.js';
import { bus, h } from './util.js';
import { isLow } from './theme.js';

const N = 3000;             // точек громкости на трек, какой бы длины он ни был
const TURNS = 30, PER = N / TURNS;
const FLAT = new Uint8Array(N).fill(38);
const IS_PHONE = /Android/i.test(navigator.userAgent);
const MAX_SEC = IS_PHONE ? 9 * 60 : 16 * 60;  // длинные миксы не декодируем: в памяти это сотни мегабайт

// ============================================================ громкость
const mem = new Map();
let dbp = null;
const db = () => dbp || (dbp = new Promise((ok) => {
  try {
    const r = indexedDB.open('pulsar-loud', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('env');
    r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
  } catch (e) { ok(null); }
}));
const idb = async (mode, fn) => {
  const d = await db(); if (!d) return null;
  return new Promise((ok) => {
    try { const r = fn(d.transaction('env', mode).objectStore('env')); r.onsuccess = () => ok(r.result || null); r.onerror = () => ok(null); } catch (e) { ok(null); }
  });
};
const keyOf = (t) => t.id + ':' + Math.round(t.duration || 0);

async function measure(url) {
  const r = await fetch(url, { headers: { 'X-Pulsar': '1' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const buf = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await r.arrayBuffer());
  const x = buf.getChannelData(0), y = buf.numberOfChannels > 1 ? buf.getChannelData(1) : x;
  const v = new Float32Array(N), step = x.length / N;
  for (let i = 0; i < N; i++) {
    let s = 0, n = 0;
    for (let k = Math.floor(i * step), e = Math.min(x.length, Math.floor((i + 1) * step)); k < e; k += 2) { const m = (x[k] + y[k]) / 2; s += m * m; n++; }
    v[i] = n ? Math.sqrt(s / n) : 0;
  }
  const top = Float32Array.from(v).sort()[Math.floor(N * .98)] || 1;
  return Uint8Array.from(v, (a) => Math.min(99, Math.round(a / top * 99)));
}

let cur = { key: '', env: FLAT, ready: false }, busyKey = '', timer = 0;
async function load() {
  const t = S.cur;
  if (!t) { cur = { key: '', env: FLAT, ready: false }; repaint(); return; }
  const key = keyOf(t);
  if (cur.key === key && cur.ready) return;
  if (cur.key !== key) { cur = { key, env: mem.get(key) || FLAT, ready: mem.has(key) }; repaint(); if (cur.ready) return; }
  const take = (env) => { mem.set(key, env); if (mem.size > 40) mem.delete(mem.keys().next().value); if (S.cur && keyOf(S.cur) === key) { cur = { key, env, ready: true }; repaint(); } };
  const saved = await idb('readonly', (s) => s.get(key));
  if (saved && saved.length === N) { take(saved); return; }
  const url = audioUrl(t.id);
  if (!url || busyKey === key || (t.duration || 0) > (isLow() ? 300 : MAX_SEC)) return;
  // трек листают дальше через секунду-другую: не считаем то, что не слушают
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (!S.cur || keyOf(S.cur) !== key || (t.remote && audio.readyState < 3)) return;
    busyKey = key;
    try { const env = await measure(url); take(env); idb('readwrite', (s) => s.put(env, key)); } catch (e) { /* дорожка останется ровной */ }
    if (busyKey === key) busyKey = '';
  }, 900);
}

// ============================================================ общее
const views = new Set();
const probe = h('span', { style: { display: 'none' } });
const color = (name) => { if (!probe.isConnected) document.body.append(probe); probe.style.color = `var(${name})`; return getComputedStyle(probe).color; };
const share = () => { const d = durationNow() || (S.cur && S.cur.duration) || 0; return d > 0 ? Math.max(0, Math.min(1, audio.currentTime / d)) : 0; };
const light = () => document.documentElement.dataset.light === '1';  // на светлой теме дорожка темнее, иначе её не видно
const dpr = () => Math.min(window.devicePixelRatio || 1, isLow() ? 1 : 2);
function sweep(full) {
  if (document.hidden && !full) return;
  for (const v of views) { if (!v.el.isConnected) { if (v.seen) { v.off(); views.delete(v); } continue; } v.seen = true; v.draw(full); }
}
const repaint = () => sweep(true);
let last = 0, lastT = 0;
bus.on('frame', (t) => {
  const now = performance.now();
  if (now - last < 240 && Math.abs((t || 0) - lastT) < 1) return;
  last = now; lastT = t || 0; sweep(false);
});
bus.on('track', load);
bus.on('remote-ready', load);
bus.on('cover-ready', repaint);
bus.on('track-updated', (t) => { if (S.cur && t && t.id === S.cur.id) load(); });
audio.addEventListener('canplay', load);
// цвет акцента переходит плавно, поэтому перерисовываем сразу и в конце перехода
let late = 0;
const recolor = () => { repaint(); clearTimeout(late); late = setTimeout(repaint, 1600); };
bus.on('settings-applied', recolor);
bus.on('accent', recolor);
function sized(canvas, w, hh) {
  const k = dpr(), W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(hh * k));
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const x = canvas.getContext('2d'); x.setTransform(k, 0, 0, k, 0, 0); return x;
}

// ============================================================ полоса по громкости
// input — ползунок поверх полосы: пока его тянут, полоса идёт за пальцем
export function mountWave(canvas, { input = null, step = 4, bar = 2 } = {}) {
  let drag = null, shown = '';
  const v = { el: canvas, seen: false, off() { ro.disconnect(); }, draw(full) {
    const w = canvas.clientWidth, hh = canvas.clientHeight; if (!w || !hh) return;
    const n = Math.floor((w + step - bar) / step), p = drag == null ? share() : drag, cut = p * n;
    const tag = Math.floor(cut) + '/' + n; if (!full && tag === shown) return; shown = tag;
    const x = sized(canvas, w, hh), E = cur.env;
    x.clearRect(0, 0, w, hh);
    const on = color('--a'), offc = color('--groove');
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * N / n), b = Math.max(a + 1, Math.floor((i + 1) * N / n)); let s = 0;
      for (let k = a; k < b; k++) s += E[k];
      const e = s / (b - a) / 99, H = cur.ready ? Math.min(hh, Math.max(2, e * e * 1.5 * hh)) : 2;
      x.fillStyle = i < cut ? on : offc;
      x.beginPath(); x.roundRect(i * step, (hh - H) / 2, bar, H, bar / 2); x.fill();
    }
  } };
  const ro = new ResizeObserver(() => v.draw(true)); ro.observe(canvas);
  if (input) {
    input.addEventListener('input', () => { drag = input.value / (input.max || 1000); v.draw(false); });
    input.addEventListener('change', () => { drag = null; requestAnimationFrame(() => v.draw(false)); });
  }
  views.add(v);
  return v;
}

// ============================================================ пластинка
// Дорожка идёт от края к центру, отклонение линии — громкость в этот момент. Сыграно — цвета обложки, дальше серое.
export function mountRecord(host) {
  const canvas = h('canvas', { class: 'rec', 'aria-hidden': 'true' });
  host.append(canvas);
  let geo = null, base = null, done = null, upto = 0, pal = null, art = null, artKey = null, trim = 0;

  const paintArt = async () => {
    const t = S.cur, url = t ? coverUrl(t, false) : '', key = t ? [t.id, url, t.cover || 0, light()].join('|') : '';
    if (key === artKey) return;
    artKey = key; art = null; pal = null;
    if (!t || !url || (!t.remote && !(t.cover >= 2))) { v.draw(true); return; }
    const img = new Image();
    if (/^https?:/.test(url) && !url.startsWith(location.origin)) { img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer'; }
    img.src = url;
    try { await img.decode(); } catch (e) { return; }
    if (artKey !== key) return;
    frame(img); art = img; pal = palette(img); v.draw(true);
  };
  // цвет дорожки под каждым углом: усреднённый цвет обложки в эту сторону от центра, без случайных пятен
  const palette = (img) => {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const q = c.getContext('2d', { willReadFrequently: true }); crop(q, img, 0, 0, 64);
      const px = q.getImageData(0, 0, 64, 64).data, out = [];
      for (let s = 0; s < PER; s++) {
        const a = -Math.PI / 2 + s / PER * 2 * Math.PI; let r = 0, g = 0, b = 0;
        for (let o = -.7; o <= .71; o += .1) for (let k = 4; k < 31; k += 2) {
          const i = (Math.floor(32 + Math.sin(a + o) * k) * 64 + Math.floor(32 + Math.cos(a + o) * k)) * 4;
          const hi = Math.max(px[i], px[i + 1], px[i + 2]), lo = Math.min(px[i], px[i + 1], px[i + 2]);
          const u = Math.pow((px[i] + px[i + 1] + px[i + 2]) / 765, 2) * (.04 + (hi - lo) / (hi + 1)) + 1e-5;  // яркие и цветные точки весомее белых
          r += px[i] * u; g += px[i + 1] * u; b += px[i + 2] * u;
        }
        const l = (light() ? 165 : 235) / Math.max(r, g, b, 1e-6), f = (z) => Math.min(255, Math.round(z * l));
        out.push(`rgb(${f(r)} ${f(g)} ${f(b)})`);
      }
      return out;
    } catch (e) { return null; }  // чужая картинка без права на чтение: дорожка будет цвета акцента
  };
  const crop = (x, img, dx, dy, size) => { const m = Math.min(img.naturalWidth, img.naturalHeight), z = m * trim; x.drawImage(img, (img.naturalWidth - m) / 2 + z, (img.naturalHeight - m) / 2 + z, m - 2 * z, m - 2 * z, dx, dy, size, size); };
  // у части обложек сплошная рамка: её срезаем, чтобы в круг попала сама картинка
  const frame = (img) => {
    trim = 0;
    try {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const q = c.getContext('2d', { willReadFrequently: true }); crop(q, img, 0, 0, 64);
      const px = q.getImageData(0, 0, 64, 64).data, at = (a, b) => (a * 64 + b) * 4;
      let k = 0;
      for (; k < 14; k++) {
        const ring = []; for (let i = k; i < 64 - k; i++) ring.push(at(k, i), at(63 - k, i), at(i, k), at(i, 63 - k));
        const lum = ring.map((i) => (px[i] + px[i + 1] + px[i + 2]) / 3).sort((a, b) => a - b), mid = lum[lum.length >> 1];
        if (lum.filter((v) => Math.abs(v - mid) < 22).length / lum.length < .68) break;
      }
      if (k > 1 && k < 14) trim = (k + 1.5) / 64;
    } catch (e) { /* чужая картинка: оставляем как есть */ }
  };

  const setup = (w, hh) => {
    const R = Math.min(w, hh) / 2 / 1.05, r0 = R * .367, gap = (R - r0) / TURNS, E = cur.env, P = new Float32Array(N * 2);
    const cx = w / 2, cy = hh / 2;
    for (let i = 0; i < N; i++) {
      const e = (E[Math.max(0, i - 1)] + 2 * E[i] + E[Math.min(N - 1, i + 1)]) / 396;
      const a = -Math.PI / 2 + i / PER * 2 * Math.PI, r = R - R / 30 - i / PER * gap * .985 + (e * e * 1.15 - .3) * gap;
      P[i * 2] = cx + Math.cos(a) * r; P[i * 2 + 1] = cy + Math.sin(a) * r;
    }
    return { w, hh, R, r0, gap, cx, cy, P, env: E, k: R / 240 };
  };
  const line = (x, i) => {
    const P = geo.P, j = i * 2, m = (a, b) => (a + b) / 2;
    x.moveTo(m(P[j - 2], P[j]), m(P[j - 1], P[j + 1]));
    x.quadraticCurveTo(P[j], P[j + 1], m(P[j], P[j + 2]), m(P[j + 1], P[j + 3]));
  };
  const layer = (old) => { const c = old || document.createElement('canvas'); const x = sized(c, geo.w, geo.hh); x.clearRect(0, 0, geo.w, geo.hh); x.lineCap = 'round'; return c; };

  const v = { el: canvas, seen: false, off() { ro.disconnect(); }, draw(full) {
    const w = host.clientWidth, hh = host.clientHeight; if (!w || !hh) return;
    // экран «Сейчас играет» закрывает пластинку целиком: рисовать под ним незачем
    if (!full && document.body.classList.contains('np-open') && !host.closest('#np')) return;
    if (full) {
      paintArt();
      geo = geo && geo.w === w && geo.hh === hh && geo.env === cur.env ? geo : setup(w, hh);
      base = layer(base); done = layer(done); upto = 1;
      const x = base.getContext('2d'), { cx, cy, R, r0, gap, k } = geo;
      x.fillStyle = color('--deep'); x.beginPath(); x.arc(cx, cy, R + gap * .9, 0, 7); x.fill();
      x.strokeStyle = color('--line'); x.lineWidth = 1; x.stroke();
      x.strokeStyle = color('--groove'); x.lineWidth = Math.max(.8, 1.2 * k); x.beginPath();
      for (let i = 1; i < N - 1; i++) line(x, i);
      x.stroke();
      const rl = r0 - 10 * k;
      x.save(); x.beginPath(); x.arc(cx, cy, rl, 0, 7);
      if (art) { x.clip(); crop(x, art, cx - rl, cy - rl, rl * 2); } else {
        x.fillStyle = color('--up'); x.fill(); x.strokeStyle = color('--faint'); x.lineWidth = 1.5;
        for (const q of [.5, .28]) { x.beginPath(); x.arc(cx, cy, rl * q, 0, 7); x.stroke(); }
        x.fillStyle = color('--faint'); x.beginPath(); x.arc(cx, cy, rl * .07, 0, 7); x.fill();
      }
      x.restore();
    }
    if (!geo) return;
    const cut = S.cur ? Math.max(1, Math.min(N - 2, Math.round(share() * (N - 2)))) : 0;
    if (!full && cut === v.cut) return;
    v.cut = cut;
    const d = done.getContext('2d');
    if (cut < upto) { d.clearRect(0, 0, geo.w, geo.hh); upto = 1; }
    d.lineWidth = Math.max(1.2, 1.8 * geo.k); const plain = pal ? '' : color('--a');
    for (; upto < cut; upto++) { d.strokeStyle = pal ? pal[upto % PER] : plain; d.beginPath(); line(d, upto); d.stroke(); }
    const x = sized(canvas, w, hh); x.clearRect(0, 0, w, hh);
    x.drawImage(base, 0, 0, w, hh); x.drawImage(done, 0, 0, w, hh);
    if (S.cur) {
      const px = geo.P[cut * 2], py = geo.P[cut * 2 + 1];
      x.fillStyle = color('--bg'); x.beginPath(); x.arc(px, py, 9 * Math.max(.75, geo.k), 0, 7); x.fill();
      x.fillStyle = color('--fg'); x.beginPath(); x.arc(px, py, 5 * Math.max(.75, geo.k), 0, 7); x.fill();
    }
  } };
  const ro = new ResizeObserver(() => v.draw(true)); ro.observe(host);
  views.add(v);
  return v;
}

export function init() { load(); }
export const debug = () => ({ key: cur.key, ready: cur.ready, views: views.size });
