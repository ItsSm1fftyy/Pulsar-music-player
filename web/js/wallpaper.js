// 3D обои из точек: шар или волна. Качаются под ритм трека, точки расходятся от курсора и плавно возвращаются.
// Рисуется на одном холсте: тысяча-другая квадратиков, сгруппированных по яркости (несколько заливок на кадр).
// В режиме экономии — один неподвижный кадр, без анализа звука и без реакции на курсор.
import * as fx from './audiofx.js';
import { audio } from './player.js';
import { current, isLow } from './theme.js';

const COUNT = { sphere: { low: 650, mid: 1250, high: 2200 }, wave: { low: [44, 22], mid: [62, 30], high: [84, 40] } };
const BUCKETS = 8;

let cv = null, g = null, W = 0, H = 0, dpr = 1;
let kind = '', dens = '', n = 0;
let base = null, bin = null, phase = null, ox = null, oy = null, sx = null, sy = null, ss = null, sd = null;
let order = null, counts = new Int32Array(BUCKETS);
let running = false, last = 0, t0 = performance.now(), rot = 0, raf = 0, wait = 0, settled = false;
let mx = -1e5, my = -1e5, mouseAt = 0;
let freq = null, lvl = 0, slow = 0, pulse = 0;
let colA = [255, 255, 255], colB = [160, 160, 170], colF = [240, 240, 240];

const active = () => { const s = current().bgStyle; return s === 'sphere' || s === 'wave'; };

export function init() {
  const amb = document.getElementById('ambient'); if (!amb) return;
  cv = document.createElement('canvas'); cv.id = 'wp-cv';
  amb.insertBefore(cv, amb.querySelector('.wash'));
  g = cv.getContext('2d', { alpha: true });
  window.addEventListener('resize', () => { if (active()) { size(); if (isLow()) frame(performance.now(), true); } });
  window.addEventListener('pointermove', (e) => { mx = e.clientX; my = e.clientY; mouseAt = performance.now(); }, { passive: true });
  document.addEventListener('pointerleave', () => { mx = my = -1e5; });
  window.addEventListener('blur', () => { mx = my = -1e5; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
}

// Цвет в любом виде (#hex, rgb(), color(srgb …), oklab(…)) переводим в RGB через сам холст: раньше разбор вытаскивал
// числа из строки, и цвет вида color(srgb 0.2 0.9 0.8) превращался в почти чёрный — точки пропадали на тёмном фоне.
let probeCtx = null;
function rgb(s) {
  s = (s || '').trim(); if (!s) return null;
  probeCtx = probeCtx || Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  probeCtx.clearRect(0, 0, 1, 1); probeCtx.fillStyle = '#000'; probeCtx.fillStyle = s; probeCtx.fillRect(0, 0, 1, 1);
  const d = probeCtx.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2]];
}
const luma = (c) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;

// настройки поменялись: пересобрать точки, взять цвета темы, запустить или остановить
export function sync() {
  if (!cv) return;
  const on = active();
  cv.style.display = on ? 'block' : 'none';
  fx.want('wall', on && !isLow() && current().wpBeat > 0);
  if (!on) { stop(); return; }
  readColors();
  const k = current().bgStyle, d = current().wpDensity;
  if (k !== kind || d !== dens) { kind = k; dens = d; build(); }
  size();
  if (isLow()) { stop(); frame(performance.now(), true); return; }
  if (!audio.paused && current().wpBeat > 0) fx.ensure();
  start();
}

// цвета темы плавно перетекают (CSS-переход), поэтому перечитываем их пару раз в секунду, а не один раз
let colorsAt = 0;
function readColors() {
  const st = getComputedStyle(document.documentElement);
  colA = rgb(st.getPropertyValue('--a')) || colA; colB = rgb(st.getPropertyValue('--b')) || colB; colF = rgb(st.getPropertyValue('--fg')) || colF;
  // акцент почти как фон (тёмный акцент на тёмной теме) — точки берут цвет текста, иначе их не видно
  const bg = rgb(st.getPropertyValue('--bg')) || [0, 0, 0];
  if (Math.abs(luma(colA) - luma(bg)) < 0.18) colA = colF;
  if (Math.abs(luma(colB) - luma(bg)) < 0.18) colB = colF;
  colorsAt = performance.now();
}

function build() {
  if (kind === 'sphere') {
    n = COUNT.sphere[dens] || COUNT.sphere.mid;
    base = new Float32Array(n * 3);
    const ga = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {  // точки ровно по сфере (спираль Фибоначчи)
      const y = 1 - (i / (n - 1)) * 2, r = Math.sqrt(1 - y * y), a = i * ga;
      base[i * 3] = Math.cos(a) * r; base[i * 3 + 1] = y; base[i * 3 + 2] = Math.sin(a) * r;
    }
  } else {
    const [cx, cz] = COUNT.wave[dens] || COUNT.wave.mid;
    n = cx * cz; base = new Float32Array(n * 3);
    for (let j = 0, i = 0; j < cz; j++) for (let q = 0; q < cx; q++, i++) {
      base[i * 3] = (q / (cx - 1)) * 2 - 1; base[i * 3 + 1] = 0; base[i * 3 + 2] = (j / (cz - 1)) * 2 - 1;
    }
  }
  bin = new Uint8Array(n); phase = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // каждая точка слушает свою полосу частот: у шара по высоте, у волны по ширине
    const u = kind === 'sphere' ? (base[i * 3 + 1] + 1) / 2 : (base[i * 3] + 1) / 2;
    bin[i] = 2 + Math.floor(Math.pow(u, 1.6) * 90);
    phase[i] = Math.random() * Math.PI * 2;
  }
  ox = new Float32Array(n); oy = new Float32Array(n);
  sx = new Float32Array(n); sy = new Float32Array(n); ss = new Float32Array(n); sd = new Float32Array(n);
  order = new Int32Array(n * BUCKETS);
}

function size() {
  dpr = Math.min(1, window.devicePixelRatio || 1);  // точки мелкие: чёткость сверх обычной не видна, а холст вдвое легче
  W = window.innerWidth; H = window.innerHeight;
  const w = Math.round(W * dpr), hh = Math.round(H * dpr);
  if (cv.width !== w || cv.height !== hh) { cv.width = w; cv.height = hh; }
}

function start() { if (running) return; running = true; raf = requestAnimationFrame(loop); }
function stop() { running = false; clearTimeout(wait); cancelAnimationFrame(raf); }

function loop(now) {
  if (!running) return;
  const next = () => { raf = requestAnimationFrame(loop); };
  if (document.hidden) return next();
  // кадров столько, сколько нужно: 30, пока играет музыка или двигается курсор; 15 в паузе; 10 под караоке.
  // Если ничего не движется (пауза, вращение выключено, курсор далеко, точки на местах) — не рисуем вовсе.
  const np = document.body.classList.contains('np-open'), playing = !audio.paused, mouse = now - mouseAt < 1500;
  const fps = np ? 10 : mouse ? 30 : playing ? 24 : 15;
  if (now - last < 1000 / fps - 2) return next();
  wait = setTimeout(next, 1000 / fps - 4);  // до следующего кадра браузер спит, а не просыпается на каждом обновлении экрана
  const spin = (current().wpSpin ?? 100) > 0;
  if (!playing && !spin && !mouse && settled && pulse < 0.01) { last = now; return; }
  frame(now, false, (now - last) / 1000);
  last = now;
}

// уровень музыки: общий (плавный) и «удар» (бас резко выше своего среднего)
function listen(dt) {
  let bass = 0, ok = false;
  if (!audio.paused && fx.FX.state === 'ready' && fx.FX.an) {
    if (!freq || freq.length !== fx.FX.an.frequencyBinCount) freq = new Uint8Array(fx.FX.an.frequencyBinCount);
    fx.FX.an.getByteFrequencyData(freq);
    for (let i = 1; i < 7; i++) bass += freq[i];
    bass /= 6 * 255; ok = true;
  } else if (!audio.paused && current().wpBeat > 0) fx.ensure();
  const k = Math.min(1, dt * 8);
  lvl += ((ok ? bass : 0) - lvl) * k;
  slow += ((ok ? bass : 0) - slow) * Math.min(1, dt * 0.8);
  const kick = ok ? Math.max(0, bass - slow * 1.12) * 3.2 : 0;
  pulse = Math.max(pulse * Math.exp(-dt * 6), Math.min(1, kick));
  if (!ok && freq) freq.fill(0, 0, Math.min(freq.length, 96));
  return ok;
}

function frame(now, still, dt = 1 / 60) {
  if (!g || !n) return;
  dt = Math.min(0.1, Math.max(0.001, dt));
  if (now - colorsAt > 500) readColors();
  const cfg = current(), t = (now - t0) / 1000;
  const live = !still && listen(dt);
  const beat = (cfg.wpBeat || 0) / 100;
  if (!still) rot += dt * 0.16 * ((cfg.wpSpin ?? 100) / 100);
  const R = Math.min(W, H) * (kind === 'sphere' ? 0.33 : 0.62);
  const cxs = W / 2, cys = H * (kind === 'sphere' ? 0.5 : 0.62);
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const tilt = kind === 'sphere' ? 0.38 + Math.sin(t * 0.13) * 0.06 : 1.05;
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const cam = 3.1, f = cam * 0.92;
  const dotBase = (kind === 'sphere' ? 2.1 : 2.3) * ((cfg.wpSize || 100) / 100);
  const mouse = !still && cfg.wpMouse && performance.now() - mouseAt < 8000;
  const force = (cfg.wpForce || 100) / 100, rad = Math.min(W, H) * 0.16 * Math.sqrt(force), push = 42 * force;
  const ease = Math.min(1, dt * 7);
  counts.fill(0);
  let maxOff = 0;
  for (let i = 0; i < n; i++) {
    let x = base[i * 3], y = base[i * 3 + 1], z = base[i * 3 + 2];
    const e = freq && live ? freq[bin[i]] / 255 : 0;
    if (kind === 'sphere') {
      const wob = 0.55 + 0.45 * Math.sin(t * 2.2 + phase[i]);
      const r = 1 + (still ? 0 : 0.016 * Math.sin(t * 0.9 + phase[i])) + beat * (0.11 * pulse + 0.2 * e * wob + 0.05 * lvl);
      x *= r; y *= r; z *= r;
    } else {
      const d = Math.sqrt(x * x + z * z);
      y = 0.07 * Math.sin(x * 3.1 + t * 0.9) * Math.cos(z * 2.3 + t * 0.7) + (still ? 0 : 0.03 * Math.sin(d * 5 - t * 1.4))
        + beat * (0.26 * e * (0.6 + 0.4 * Math.sin(phase[i] + t * 2)) + 0.14 * pulse * Math.sin(d * 9 - t * 7) * Math.exp(-d * 1.6) + 0.03 * lvl);
    }
    // поворот вокруг вертикали, потом наклон
    const x1 = x * cr - z * sr, z1 = x * sr + z * cr;
    const y2 = y * ct - z1 * st, z2 = y * st + z1 * ct;
    const s = f / (z2 + cam);
    let px = cxs + x1 * s * R, py = cys + y2 * s * R;
    if (mouse) {
      const dx = px + ox[i] - mx, dy = py + oy[i] - my, dd = Math.sqrt(dx * dx + dy * dy);
      let tx = 0, ty = 0;
      if (dd < rad && dd > 0.01) { const k = (1 - dd / rad); const p = k * k * push; tx = dx / dd * p; ty = dy / dd * p; }
      ox[i] += (tx - ox[i]) * ease; oy[i] += (ty - oy[i]) * ease;
    } else if (!still) { ox[i] *= 1 - ease; oy[i] *= 1 - ease; }
    px += ox[i]; py += oy[i];
    const ao = Math.abs(ox[i]) + Math.abs(oy[i]); if (ao > maxOff) maxOff = ao;
    if (!(px === px && py === py)) continue;  // защита от NaN: одна сломанная точка не должна гасить весь кадр
    const depth = Math.max(0, Math.min(1, (1.35 - z2) / 2.7));  // 1 — ближе к нам
    sx[i] = px; sy[i] = py; ss[i] = dotBase * (0.45 + s * 0.55) * (0.7 + 0.3 * depth); sd[i] = depth;
    const a = kind === 'sphere' ? 0.14 + 0.86 * depth * depth : 0.1 + 0.9 * depth * (1 - Math.abs(base[i * 3]) * 0.55);
    const b = Math.min(BUCKETS - 1, Math.floor(a * BUCKETS));
    order[b * n + counts[b]++] = i;
  }
  settled = maxOff < 0.3;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const mode = cfg.wpColor, round = cfg.wpShape === 'round';
  for (let b = 0; b < BUCKETS; b++) {
    const c = counts[b]; if (!c) continue;
    const alpha = (b + 0.5) / BUCKETS;
    const mixK = mode === 'mix' ? b / (BUCKETS - 1) : 0;
    const col = mode === 'fg' ? colF : mode === 'mix' ? colA.map((v, k) => v + (colB[k] - v) * (1 - mixK)) : colA;
    g.fillStyle = `rgba(${col[0] | 0},${col[1] | 0},${col[2] | 0},${alpha.toFixed(3)})`;
    g.beginPath();
    if (round) for (let q = 0; q < c; q++) { const i = order[b * n + q], r = ss[i] * 0.62; g.moveTo(sx[i] + r, sy[i]); g.arc(sx[i], sy[i], r, 0, 6.2832); }
    else for (let q = 0; q < c; q++) { const i = order[b * n + q], r = ss[i]; g.rect(sx[i] - r / 2, sy[i] - r / 2, r, r); }
    g.fill();
  }
}

// для проверок: сколько точек и куда сдвинуты от курсора
export const probe = () => ({ kind, n, running, pulse, colA: colA.map(Math.round), maxPush: ox ? Math.max(...Array.from(ox, Math.abs).slice(0, n)) : 0 });
