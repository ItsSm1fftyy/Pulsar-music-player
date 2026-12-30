// Визуализатор. Звук для него берётся из общего аудиографа (audiofx.js) уже после эквалайзера и до регулятора громкости,
// поэтому столбики не зависят от положения ползунка громкости.
import { audio } from './player.js';
import { bus } from './util.js';
import { current, isLow } from './theme.js';
import * as fx from './audiofx.js';
import { t as T } from './i18n.js';

let an = null, freq = null, wave = null, last = 0, n = 0, lastMode = '', silentSince = 0;
let colA = '#ff5c8a', colB = '#7c5cff', spin = 0;
const bars = () => document.getElementById('bars');
const ring = () => document.getElementById('ring');
const scopeCv = () => document.getElementById('scope');
export const SCOPES = [['beam', T('Луч')], ['phosphor', T('Фосфор')], ['circle', T('Круг')], ['xy', 'XY']];
const note = () => document.getElementById('viz-note');

function ensure() {
  if (fx.FX.state === 'ready' && fx.FX.an) {
    if (an !== fx.FX.an) { an = fx.FX.an; freq = new Uint8Array(an.frequencyBinCount); wave = new Uint8Array(an.fftSize); }
    return true;
  }
  fx.want('viz'); fx.ensure();  // строится в фоне, рисовать начнём в одном из следующих кадров
  return false;
}

// Если браузер не дал построить аудиограф, объясняем причину прямо на экране, а не молчим
function paintNote() {
  const el = note(); if (!el) return;
  const st = fx.FX.state, bad = st === 'failed' || st === 'bare';
  el.hidden = !bad;
  if (bad) el.textContent = T('Визуализатор не запустился: ') + fx.FX.error;
}
bus.on('fx-state', paintNote);

export function sizeCanvases() {
  const dpr = Math.min(window.devicePixelRatio || 1, isLow() ? 1 : 1.5);
  for (const c of [bars(), ring(), scopeCv()]) {
    if (!c) continue;
    const w = Math.max(1, Math.round(c.clientWidth * dpr)), hh = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; }
  }
}

function wipe() {
  for (const c of [bars(), ring(), scopeCv()]) if (c) c.getContext('2d').clearRect(0, 0, c.width, c.height);
}
export function clear() {
  wipe();
  if (current().viz !== 'scope') releaseScope();
}
function releaseScope() { if (sc) { sc = null; fx.scopeRelease(); } }

function band(i, count) {  // логарифмическая раскладка — басы не занимают пол-экрана
  const max = freq.length * 0.72;
  const a = Math.floor(Math.pow(i / count, 1.7) * max), b = Math.max(a + 1, Math.floor(Math.pow((i + 1) / count, 1.7) * max));
  let s = 0; for (let k = a; k < b; k++) s += freq[k];
  return s / (b - a) / 255;
}

function drawBars(c, sens) {
  const g = c.getContext('2d'), W = c.width, H = c.height, N = Math.max(24, Math.min(72, Math.floor(W / 22)));
  g.clearRect(0, 0, W, H);
  const gap = W / N, bw = gap * 0.56;
  const grad = g.createLinearGradient(0, H, 0, 0); grad.addColorStop(0, colA); grad.addColorStop(1, colB);
  g.fillStyle = grad;
  for (let i = 0; i < N; i++) {
    const v = Math.min(1, band(i, N) * sens * 1.15), bh = Math.max(3, v * H * 0.92);
    g.globalAlpha = 0.28 + v * 0.6;
    g.beginPath(); if (g.roundRect) g.roundRect(i * gap + (gap - bw) / 2, H - bh, bw, bh, bw / 2); else g.rect(i * gap + (gap - bw) / 2, H - bh, bw, bh); g.fill();
  }
  g.globalAlpha = 1;
}

function drawWave(c, sens, live) {
  if (live) an.getByteTimeDomainData(wave);
  const g = c.getContext('2d'), W = c.width, H = c.height, step = Math.max(1, Math.floor(wave.length / 160));
  g.clearRect(0, 0, W, H);
  const grad = g.createLinearGradient(0, 0, W, 0); grad.addColorStop(0, colA); grad.addColorStop(1, colB);
  g.strokeStyle = grad; g.lineWidth = Math.max(2, W / 420); g.lineJoin = g.lineCap = 'round';
  g.shadowColor = colA; g.shadowBlur = 14; g.beginPath();
  for (let i = 0, x = 0; i < wave.length; i += step, x++) {
    const px = (i / wave.length) * W, py = H * 0.72 + ((wave[i] - 128) / 128) * H * 0.34 * sens;
    x ? g.lineTo(px, py) : g.moveTo(px, py);
  }
  g.stroke(); g.shadowBlur = 0;
}

// Зеркальные столбцы: растут вверх и вниз от средней линии
function drawMirror(c, sens) {
  const g = c.getContext('2d'), W = c.width, H = c.height, N = Math.max(24, Math.min(64, Math.floor(W / 24)));
  g.clearRect(0, 0, W, H);
  const gap = W / N, bw = gap * 0.5, mid = H * 0.62;
  const grad = g.createLinearGradient(0, mid - H * 0.45, 0, mid + H * 0.3); grad.addColorStop(0, colB); grad.addColorStop(0.6, colA); grad.addColorStop(1, colB);
  g.fillStyle = grad;
  for (let i = 0; i < N; i++) {
    // от центра к краям: басы в середине, верха по бокам
    const k = Math.abs(i - (N - 1) / 2) / (N / 2), v = Math.min(1, band(Math.floor(k * N * 0.9), N) * sens * 1.2);
    const up = Math.max(2, v * H * 0.5), dn = up * 0.55, x = i * gap + (gap - bw) / 2;
    g.globalAlpha = 0.3 + v * 0.6;
    g.beginPath(); if (g.roundRect) g.roundRect(x, mid - up, bw, up + dn, bw / 2); else g.rect(x, mid - up, bw, up + dn); g.fill();
  }
  g.globalAlpha = 1;
}

// Спектр-«холм»: гладкая залитая кривая по всем частотам
function drawArea(c, sens) {
  const g = c.getContext('2d'), W = c.width, H = c.height, N = 56;
  g.clearRect(0, 0, W, H);
  const pts = [];
  for (let i = 0; i < N; i++) pts.push([(i / (N - 1)) * W, H - Math.min(1, band(i, N) * sens * 1.15) * H * 0.9 - 2]);
  const path = () => {
    g.beginPath(); g.moveTo(0, H); g.lineTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < N; i++) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; g.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2); }
    g.lineTo(W, pts[N - 1][1]); g.lineTo(W, H); g.closePath();
  };
  const fill = g.createLinearGradient(0, 0, 0, H); fill.addColorStop(0, colA); fill.addColorStop(1, 'transparent');
  path(); g.globalAlpha = 0.45; g.fillStyle = fill; g.fill();
  g.globalAlpha = 1; g.strokeStyle = colA; g.lineWidth = Math.max(2, W / 500); g.lineJoin = 'round';
  g.beginPath(); g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < N; i++) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; g.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2); }
  g.stroke();
}

// Точечная матрица, как индикатор уровня на старом усилителе
const peaks = new Float32Array(96);
function drawDots(c, sens) {
  const g = c.getContext('2d'), W = c.width, H = c.height, N = Math.max(20, Math.min(48, Math.floor(W / 26))), M = 14;
  g.clearRect(0, 0, W, H);
  const cw = W / N, ch = (H * 0.92) / M, r = Math.max(1.5, Math.min(cw, ch) * 0.3);
  for (let i = 0; i < N; i++) {
    const v = Math.min(1, band(i, N) * sens * 1.15), on = Math.round(v * M);
    peaks[i] = Math.max(on, peaks[i] - 0.25);
    for (let j = 0; j < M; j++) {
      const lit = j < on, pk = Math.round(peaks[i]) - 1 === j;
      if (!lit && !pk) { g.globalAlpha = 0.08; g.fillStyle = colA; }
      else { g.globalAlpha = pk && !lit ? 0.9 : 0.35 + (j / M) * 0.65; g.fillStyle = j > M * 0.66 ? colB : colA; }
      g.beginPath(); g.arc(i * cw + cw / 2, H - (j + 0.5) * ch, r, 0, 6.2832); g.fill();
    }
  }
  g.globalAlpha = 1;
}

function drawRing(c, sens, dt) {
  // Холст больше обложки (140%), кольцо выходит за её край и лежит позади названия (см. слои в app.css)
  const g = c.getContext('2d'), W = c.width, cx = W / 2, N = 84, r0 = W * 0.385, rm = W * 0.105;
  g.clearRect(0, 0, W, c.height);
  spin += dt * 0.00006;
  const grad = g.createLinearGradient(0, 0, W, W); grad.addColorStop(0, colA); grad.addColorStop(1, colB);
  g.strokeStyle = grad; g.lineCap = 'round'; g.lineWidth = Math.max(2, W / 150);
  for (let i = 0; i < N; i++) {
    const m = i < N / 2 ? i : N - 1 - i, v = Math.min(1, band(Math.floor(m * 1.7), N * 0.85) * sens * 1.1);
    const ang = (i / N) * Math.PI * 2 + spin, r1 = r0 + 2 + v * rm;
    g.globalAlpha = 0.3 + v * 0.7;
    g.beginPath(); g.moveTo(cx + Math.cos(ang) * r0, cx + Math.sin(ang) * r0); g.lineTo(cx + Math.cos(ang) * r1, cx + Math.sin(ang) * r1); g.stroke();
  }
  g.globalAlpha = 1;
}

// ---------------------------------------------------------------- осциллограф
// Четыре вида: «Луч» (чёткая развёртка), «Фосфор» (тот же луч с послесвечением), «Круг» (волна по окружности),
// «XY» (левый и правый каналы друг против друга). Сетка нарисована стилями на самом холсте (см. #scope в app.css).
let sc = null, tBuf = null, lBuf = null, rBuf = null, peak = 0.25;

function scopeData(style, live) {
  if (!sc) sc = fx.scope();
  if (!sc) return false;
  if (!tBuf || tBuf.length !== sc.mono.fftSize) { tBuf = new Float32Array(sc.mono.fftSize); lBuf = new Float32Array(sc.l.fftSize); rBuf = new Float32Array(sc.r.fftSize); }
  if (!live) return true;  // пауза: рисуем последний кадр, постепенно приглушая
  if (style === 'xy') { sc.l.getFloatTimeDomainData(lBuf); sc.r.getFloatTimeDomainData(rBuf); }
  else sc.mono.getFloatTimeDomainData(tBuf);
  return true;
}

// Усиление подбирается по недавнему пику: тихий трек остаётся читаемым, громкий не выходит за экран
function gainFor(arrs, sens) {
  let m = 0;
  for (const a of arrs) for (let i = 0; i < a.length; i += 2) { const v = Math.abs(a[i]); if (v > m) m = v; }
  peak = Math.max(m, peak * 0.993);
  return Math.min(6, 0.85 / Math.max(peak, 0.04)) * sens;
}

// Начало окна: нарастающий переход через среднее, чтобы форма волны стояла на месте, а не бежала
function triggerAt(buf, span) {
  const last = buf.length - span - 1; let mean = 0;
  for (let i = 0; i < buf.length; i++) mean += buf[i];
  mean /= buf.length;
  for (let i = 1; i < last; i++) if (buf[i - 1] < mean && buf[i] >= mean && buf[i + 6] > buf[i]) return i;
  return 0;
}

function fade(g, W, H, a) {  // послесвечение: прежний кадр бледнеет, новый складывается с ним
  g.globalCompositeOperation = 'destination-out'; g.fillStyle = 'rgba(0,0,0,' + a + ')'; g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'lighter';
}

// Линия с мягким свечением: широкий бледный проход и тонкий яркий. Обводка — самая дорогая часть экрана «Сейчас играет»,
// поэтому стыки простые, а точек в линии вдвое меньше, чем пикселей: на глаз разницы нет
function glow(g, W, trace, grad, core) {
  g.lineJoin = 'bevel'; g.strokeStyle = grad;
  trace(); g.globalAlpha = 0.26; g.lineWidth = Math.max(5, W / 110); g.stroke();
  trace(); g.globalAlpha = 1; g.lineWidth = Math.max(1.6, W / 330); g.shadowColor = colA; g.shadowBlur = 12; g.stroke(); g.shadowBlur = 0;
  if (core) { trace(); g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = Math.max(1, W / 720); g.stroke(); }
}

function drawBeam(c, sens, persist) {
  const g = c.getContext('2d'), W = c.width, H = c.height, span = 1024;
  const t0 = triggerAt(tBuf, span), gain = gainFor([tBuf], sens), pts = Math.max(64, Math.min(span, Math.floor(W / 2))), step = span / pts;
  if (persist) fade(g, W, H, 0.2); else g.clearRect(0, 0, W, H);
  const grad = g.createLinearGradient(0, 0, W, 0); grad.addColorStop(0, colA); grad.addColorStop(1, colB);
  glow(g, W, () => {
    g.beginPath();
    for (let k = 0; k < pts; k++) {
      const x = (k / (pts - 1)) * W, y = H / 2 - tBuf[t0 + Math.floor(k * step)] * gain * H * 0.42;
      k ? g.lineTo(x, y) : g.moveTo(x, y);
    }
  }, grad, persist);
  g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
}

function drawCircle(c, sens) {
  const g = c.getContext('2d'), W = c.width, H = c.height, R = Math.min(W, H) / 2, span = 1024, N = 512;
  const t0 = triggerAt(tBuf, span), gain = gainFor([tBuf], sens), r0 = R * 0.56, amp = R * 0.3 * gain;
  const a = tBuf[t0], seam = tBuf[t0 + span - 2] - a;  // убираем стык начала и конца, чтобы кольцо замыкалось без излома
  g.clearRect(0, 0, W, H);
  const grad = g.createLinearGradient(W / 2 - R, 0, W / 2 + R, 0); grad.addColorStop(0, colA); grad.addColorStop(1, colB);
  const trace = () => {
    g.beginPath();
    for (let k = 0; k <= N; k++) {
      const i = k % N, s = tBuf[t0 + i * 2] - seam * (i / N), ang = -Math.PI / 2 + (i / N) * Math.PI * 2;
      const r = Math.max(R * 0.1, r0 + s * amp), x = W / 2 + Math.cos(ang) * r, y = H / 2 + Math.sin(ang) * r;
      k ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.closePath();
  };
  trace(); g.fillStyle = grad; g.globalAlpha = 0.07; g.fill(); g.globalAlpha = 1;
  glow(g, W, trace, grad, false);
}

function drawXY(c, sens) {
  const g = c.getContext('2d'), W = c.width, H = c.height, R = Math.min(W, H) / 2 * 0.92, n = lBuf.length;
  const gain = gainFor([lBuf, rBuf], sens);
  fade(g, W, H, 0.24);
  const grad = g.createLinearGradient(W / 2 - R, H / 2 + R, W / 2 + R, H / 2 - R); grad.addColorStop(0, colA); grad.addColorStop(1, colB);
  // поворот на 45°: одинаковые каналы (моно) дают вертикальную линию, разные уводят фигуру вширь
  glow(g, W, () => {
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const x = W / 2 + ((lBuf[i] - rBuf[i]) / 2) * gain * R * 1.6, y = H / 2 - ((lBuf[i] + rBuf[i]) / 2) * gain * R;
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
  }, grad, true);
  g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
}

function drawScope(style, sens) {
  const c = scopeCv(); if (!c) return;
  if (style === 'circle') drawCircle(c, sens);
  else if (style === 'xy') drawXY(c, sens);
  else drawBeam(c, sens, style === 'phosphor');
}

// Сколько места остаётся обложке: высота колонки минус название, осциллограф и промежутки. Так название любой длины
// и невысокое окно не сдвигают кольцо на текст. Смотрим на размеры колонки и названия, при их изменении пересчитываем.
export function fitNP() {
  const left = document.querySelector('.np-left'); if (!left) return;
  const cs = getComputedStyle(left);
  if (cs.flexDirection === 'row') { left.style.removeProperty('--wrap-fit'); return; }  // узкое окно: обложка фиксированная
  const items = [...left.children].filter((el) => !el.classList.contains('np-cover-wrap') && el.offsetParent !== null && getComputedStyle(el).position !== 'absolute');
  const used = items.reduce((s, el) => s + el.offsetHeight, 0), gap = parseFloat(cs.rowGap) || 0;
  // свободная высота берётся у самого экрана «Сейчас играет» без его полей: у колонки она растёт вместе с содержимым
  const np = left.closest('#np'), ps = getComputedStyle(np);
  const avail = np.clientHeight - parseFloat(ps.paddingTop) - parseFloat(ps.paddingBottom);
  const free = avail - used - gap * items.length;
  left.style.setProperty('--wrap-fit', Math.max(112, Math.floor(free)) + 'px');
  clipRing(left);
}

// Кольцо больше обложки и заходит в колонку с текстом песни. Хотя оно и лежит позади, столбики между буквами мешают
// читать, поэтому у края колонки кольцо плавно гаснет.
function clipRing(left) {
  const r = ring(), np = left.closest('#np'); if (!r) return;
  const solo = np.classList.contains('np-solo') || getComputedStyle(left).flexDirection === 'row';
  if (solo) { r.style.removeProperty('mask-image'); r.style.removeProperty('-webkit-mask-image'); return; }
  const rr = r.getBoundingClientRect(), lr = left.getBoundingClientRect();
  if (!rr.width) return;
  const cut = Math.round(lr.right - rr.left + 6);
  const m = cut >= rr.width ? 'none' : `linear-gradient(90deg, #000 ${Math.max(0, cut - 36)}px, transparent ${cut}px)`;
  r.style.maskImage = m; r.style.webkitMaskImage = m;
}
if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => fitNP());
  for (const sel of ['#np', '.np-meta', '#scope-wrap']) { const el = document.querySelector(sel); if (el) ro.observe(el); }
}

let tagTimer = 0;
export function tag(text) {  // название вида на экране осциллографа на пару секунд
  const el = document.getElementById('scope-tag'); if (!el) return;
  el.textContent = text; el.classList.add('show');
  clearTimeout(tagTimer); tagTimer = setTimeout(() => el.classList.remove('show'), 1800);
}
document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#scope-wrap')) bus.emit('scope-cycle'); });

// Громкость картинки: при паузе плавно уходит в ноль (последний кадр звука «затихает»), при запуске плавно возвращается.
let level = 0, fading = 0;

function render() {
  if (document.hidden) return false;  // в фоне рисовать некому
  const s = current();
  // кольцо рисуется вокруг обложки; в видах с карточками обложки нет — вместо кольца столбцы
  const mode = s.viz === 'ring' && s.npLayout !== 'classic' ? 'bars' : s.viz;
  if (mode === 'off' || isLow()) return false;
  const np = document.getElementById('np');
  if (!np || !np.classList.contains('open')) return false;
  const now = performance.now();
  if (now - last < 1000 / (s.vizFps || 60) * 0.7) return true;
  const dt = Math.min(100, now - last); last = now;
  if (!ensure()) return !audio.paused;
  const live = !audio.paused;
  level += ((live ? 1 : 0) - level) * (1 - Math.exp(-dt / (live ? 90 : 170)));
  if (!live && level < 0.012) level = 0;
  if ((n++ % 24) === 0) {
    const cs = getComputedStyle(document.documentElement);
    colA = cs.getPropertyValue('--a').trim() || colA; colB = cs.getPropertyValue('--b').trim() || colB;
  }
  const sens = (s.vizSens || 100) / 100 * level;
  if (live) {
    an.getByteFrequencyData(freq);
    // Полная тишина на входе дольше нескольких секунд при играющем треке: браузер не отдаёт звук анализатору
    let sum = 0; for (let k = 0; k < freq.length; k += 4) sum += freq[k];
    if (sum > 0 || audio.muted || audio.currentTime < 6) { silentSince = 0; if (fx.FX.state === 'ready') note().hidden = true; }
    else if (!silentSince) silentSince = now;
    else if (now - silentSince > 5000 && note()) { note().hidden = false; note().textContent = T('Визуализатор не получает звук от браузера (состояние аудио: ') + (fx.FX.ctx ? fx.FX.ctx.state : T('нет')) + ').'; }
  } else silentSince = 0;
  const b = bars(), r = ring();
  const key = mode === 'scope' ? 'scope:' + s.scopeStyle : mode;
  if (key !== lastMode) { wipe(); if (mode !== 'scope') releaseScope(); lastMode = key; }
  if (mode === 'scope') { if (scopeData(s.scopeStyle, live)) drawScope(s.scopeStyle, sens); }
  else if (mode === 'ring') drawRing(r, sens, live ? dt : 0);
  else if (mode === 'wave') drawWave(b, sens, live);
  else if (mode === 'mirror') drawMirror(b, sens);
  else if (mode === 'area') drawArea(b, sens);
  else if (mode === 'dots') drawDots(b, sens);
  else drawBars(b, sens);
  return live || level > 0;
}

bus.on('frame', () => { if (!audio.paused) render(); });
// После паузы кадры от плеера больше не приходят, поэтому затухание доводим своим циклом
audio.addEventListener('pause', () => {
  cancelAnimationFrame(fading);
  const step = () => { fading = audio.paused && render() ? requestAnimationFrame(step) : 0; };
  fading = requestAnimationFrame(step);
});
export const vizLevel = () => level;
