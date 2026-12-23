// Полоски «эквалайзера» (островок, играющая строка, карточки караоке) движутся по
// настоящему звуку, а не по готовой анимации или случайным числам. Анализатор раскладывает звук на полосы:
// бас, низ середины, середина, верх. Каждая полоска следит за своей полосой.
// Громкость подстраивается сама: у каждой полосы запоминается недавний пик, и полоска показывает, насколько
// текущий звук близок к нему. Поэтому тихий трек двигает полоски так же живо, как громкий.
import * as fx from './audiofx.js';
import * as player from './player.js';
import { bus } from './util.js';
import { current, isLow } from './theme.js';

// живой список: строки списка, островок и карточки появляются и исчезают сами, искать их заново не нужно
const els = document.getElementsByClassName('beat');
const BANDS = [[35, 140], [140, 500], [500, 2200], [2200, 8000]];
const PICK = { 1: [0], 2: [0, 2], 3: [0, 2, 3], 4: [0, 1, 2, 3] };
const RANGE = 20;          // сколько дБ ниже недавнего пика ещё видно (ниже — полоска внизу)
const FALL = 0.12;         // на сколько дБ за кадр «остывает» запомненный пик (≈ 2–3 дБ в секунду)
const REST = 0.15;         // высота полосок на паузе

let an = null, src = null, data = null, timer = 0, running = false;
const top = [-60, -60, -60, -60], shown = [0, 0, 0, 0];

// в режиме «Мало памяти» выключено: анализатору нужен звуковой граф (~50 МБ)
export const enabled = () => current().beatBars !== false && !current().lowRam;

function analyser() {
  const base = fx.FX.an;
  if (!base || fx.FX.state !== 'ready') return null;
  if (src !== base) {
    // своя копия анализатора без сглаживания: у общего (для визуализатора) оно сильное и смазывает удары
    an = fx.FX.ctx.createAnalyser(); an.fftSize = 1024; an.smoothingTimeConstant = 0.35;
    an.minDecibels = -90; an.maxDecibels = -10;
    base.connect(an); src = base; data = new Uint8Array(an.frequencyBinCount);
  }
  return an;
}

function levels() {
  const a = analyser();
  if (!a) return null;
  a.getByteFrequencyData(data);
  const hz = fx.FX.ctx.sampleRate / a.fftSize, span = a.maxDecibels - a.minDecibels;
  for (let b = 0; b < 4; b++) {
    const [lo, hi] = BANDS[b];
    let p = 0, n = 0;
    for (let i = Math.max(1, Math.floor(lo / hz)); i <= Math.min(data.length - 1, Math.ceil(hi / hz)); i++) {
      p += Math.pow(10, (a.minDecibels + (data[i] / 255) * span) / 10); n++;
    }
    const db = 10 * Math.log10(p / Math.max(1, n) + 1e-12);
    top[b] = Math.max(db, top[b] - FALL, -70);
    const v = Math.min(1, Math.max(0, (db - top[b] + RANGE) / RANGE));
    // вверх сразу (удар виден в тот же кадр), вниз плавнее
    shown[b] = v > shown[b] ? v : shown[b] + (v - shown[b]) * 0.45;
  }
  return shown;
}

function paint(lv) {
  for (const el of els) {
    const kids = el.children, n = kids.length, pick = PICK[n] || PICK[4];
    const pulse = el.classList.contains('beat-pulse');
    for (let i = 0; i < n; i++) {
      const v = lv ? lv[pick[i] ?? 3] : 0;
      // высота шагами по 1/12: мелкое дрожание не перерисовывает окно
      const q = Math.round(v * 12) / 12;
      const tf = pulse ? `scale(${(0.9 + q * 0.18).toFixed(3)})` : `scaleY(${(lv ? REST + q * (1 - REST) : REST).toFixed(2)})`;
      if (kids[i]._tf !== tf) { kids[i]._tf = tf; kids[i].style.transform = tf; }
    }
  }
}

function tick() {
  timer = 0;
  if (!running) return;
  const lv = levels();
  if (lv) paint(lv);
  // 15 кадров в секунду хватает, чтобы удары читались; в экономном режиме 8
  timer = setTimeout(tick, isLow() ? 125 : 66);
}

function rest() {
  for (let b = 0; b < 4; b++) shown[b] = 0;
  for (const el of els) for (const k of el.children) { k._tf = ''; k.style.transform = ''; }
}

export function sync() {
  const want = enabled() && !player.audio.paused && !document.hidden;
  document.body.classList.toggle('beat-on', enabled() && fx.FX.state !== 'failed' && fx.FX.state !== 'bare');
  fx.want('beat', enabled());
  if (want && !running) {
    running = true;
    fx.ensure();
    if (!timer) tick();
  } else if (!want && running) {
    running = false;
    clearTimeout(timer); timer = 0;
    if (an) { try { src.disconnect(an); } catch (e) { /* уже отключён */ } an = src = null; }  // иначе он считается и в фоне
    rest();
  }
}

export function init() {
  bus.on('state', sync);
  bus.on('track', sync);
  document.addEventListener('visibilitychange', sync);
  sync();
}

// для проверок: текущие уровни полос
export const probe = () => ({ running, shown: shown.map((v) => +v.toFixed(2)), top: top.map((v) => +v.toFixed(1)), n: els.length });
