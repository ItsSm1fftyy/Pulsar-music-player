// Аудиограф Web Audio: эквалайзер, реверберация, громкость и анализатор для визуализатора.
//
//   audio → предусилитель → 10 полос → (сухой звук + реверберация) → анализатор
//                                                                   ↘ громкость → выход
//
// Граф строится только когда он нужен: включён эквалайзер, у трека есть реверберация или открыт визуализатор.
// Пока он не нужен, звук идёт напрямую и громкость задаёт сам элемент audio.
// Громкость стоит ПОСЛЕ анализатора, поэтому визуализатор не зависит от положения ползунка.
import { bus, clamp } from './util.js';
import { current } from './theme.js';
import { t as T } from './i18n.js';

export const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const BAND_LABELS = ['31', '62', '125', '250', '500', T('1к'), T('2к'), T('4к'), T('8к'), T('16к')];

// [ключ, название, усиление по полосам в дБ для частот BANDS]
export const PRESETS = [
  ['superbass', T('Супер бас'), [8, 7, 5, 2, 0, -1, -1, 0, 1, 2]],  // вместе с бас-бустом +18 дБ, см. fxpanel.js
  ['flat', T('Плоский'), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  ['bass', T('Больше баса'), [6, 5, 4, 2, 0, 0, 0, 0, 0, 0]],
  ['lessbass', T('Меньше баса'), [-6, -5, -3, -1, 0, 0, 0, 0, 0, 0]],
  ['treble', T('Больше высоких'), [0, 0, 0, 0, 0, 1, 2, 4, 5, 6]],
  ['loud', T('Громкость (V-кривая)'), [5, 4, 2, 0, -2, -2, 0, 2, 4, 5]],
  ['hiphop', T('Хип-хоп'), [6, 5, 3, 3, 1, -1, 1, 0, 2, 3]],
  ['phonk', T('Фонк'), [7, 6, 3, 0, -2, -1, 1, 3, 2, 0]],
  ['edm', T('Электроника'), [5, 4, 1, 0, -2, 2, 1, 1, 4, 5]],
  ['dance', T('Клубная'), [5, 5, 2, 0, 0, -2, -3, -3, 0, 0]],
  ['pop', T('Поп'), [-1, 2, 4, 5, 3, 0, -1, -1, -1, -2]],
  ['rock', T('Рок'), [4, 3, 2, -1, -2, -1, 1, 3, 4, 5]],
  ['metal', T('Метал'), [4, 3, 1, -1, -3, -2, 1, 3, 4, 3]],
  ['rnb', T('R&B и соул'), [3, 6, 5, 2, -2, -1, 2, 2, 2, 3]],
  ['jazz', T('Джаз'), [3, 2, 1, 2, -2, -2, 0, 1, 2, 3]],
  ['classic', T('Классика'), [4, 3, 2, 1, -1, -1, 0, 2, 3, 4]],
  ['acoustic', T('Акустика'), [4, 4, 3, 1, 1, 1, 3, 3, 3, 2]],
  ['vocal', T('Вокал и речь'), [-3, -2, -1, 1, 3, 4, 4, 3, 1, -1]],
  ['lofi', T('Lo-fi (тёплый)'), [3, 3, 2, 1, 0, -1, -2, -4, -6, -8]],
];
export const presetGains = (key) => { const p = PRESETS.find((x) => x[0] === key); return p ? p[2].slice() : null; };

export const FX = { state: 'idle', error: '', an: null, ctx: null };
const wants = new Set();
let el = null, getVol = () => 1;
let g = null, building = null, trackFx = null, ir = null, retryArmed = false;

const dbToLin = (db) => Math.pow(10, db / 20);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function init(audioEl, volumeFn) {
  el = audioEl; getVol = volumeFn;
  // Если контекст «уснул» (браузер так делает), звук через граф пропадает. Будим при каждом запуске.
  el.addEventListener('play', () => { wake(); if (wanted()) ensure(true); });
  el.addEventListener('loadstart', applyRate);
}

function wake() { if (FX.ctx && FX.ctx.state === 'suspended') FX.ctx.resume().catch(() => {}); }

// ---------------------------------------------------------------- эквалайзер
// Какой эквалайзер действует сейчас: свой у играющего трека (если для него сохранён) или общий из настроек.
export const eqOwn = () => !!(trackFx && trackFx.eq);
export function eqState() {
  const e = trackFx && trackFx.eq, s = current();
  if (e) return { on: e.on !== false, preset: e.preset || 'custom', gains: e.gains, pre: Number(e.pre) || 0, bass: clamp(Number(e.bass) || 0, 0, BASS_MAX), own: true };
  return { on: !!s.eqOn, preset: s.eqPreset, gains: s.eqGains, pre: Number(s.eqPre) || 0, bass: clamp(Number(s.eqBass) || 0, 0, BASS_MAX), own: false };
}
export function eqGains() {
  const s = eqState();
  const a = Array.isArray(s.gains) && s.gains.length === BANDS.length ? s.gains : presetGains(s.preset) || new Array(BANDS.length).fill(0);
  return a.map((v) => clamp(Number(v) || 0, -12, 12));
}
export function eqActive() {
  const s = eqState();
  return s.on && (eqGains().some((v) => Math.abs(v) > 0.05) || Math.abs(s.pre) > 0.05 || s.bass > 0.05);
}
// Супер бас-буст: отдельно от десяти полос, до +30 дБ. Полка ниже 90 Гц плюс подъём «саба» около 50 Гц.
// Звук делится на низ (до 150 Гц) и всё остальное. Низ поднимается и мягко упирается в потолок (насыщение),
// остальное почти не трогается. Почему не просто подъём: у громко сведённых треков запаса нет, и честный подъём
// заставил бы ограничитель приглушить всё остальное. Почему не компрессор: он съедал подъём почти целиком.
// Замер на треке обычной громкости при +18: низ +11,5 дБ, обертоны баса (150–400 Гц) +5,6 дБ, середина −3,6 дБ.
export const BASS_MAX = 30;
const SPLIT_HZ = 150;
const LR2_Q = -6.0206;          // у фильтров ВЧ/НЧ в Web Audio добротность в дБ: −6 дБ = 0,5, тогда низ и верх в сумме дают ровную АЧХ
const SAT_CEIL = 0.9;           // потолок низа после подъёма (−0,9 дБ от полной шкалы)
const SAT_LIN = 0.4;            // до 40 % потолка низ не трогается вовсе
const BASS_ROOM = 0.15;         // на каждый дБ баса остальной звук опускается на 0,15 дБ (при +18 — на 2,7 дБ): так ограничителю меньше работы
const LIM_TH = -1;
// компрессор браузера (им сделан ограничитель) сам добавляет громкость: 0,6 × |порог| × (1 − 1/ratio) дБ. Её убираем.
const autoMakeup = (th, ratio) => 0.6 * -th * (1 - 1 / ratio);
// Низ после подъёма мягко упирается в потолок: громкие места скругляются, а не режутся.
// Так бас звучит плотнее и громче, у него появляются обертоны (их слышно даже в маленьких динамиках),
// а пики не растут — значит, остальной звук приглушать не нужно.
const SAT_RANGE = 40;           // на вход скругления сигнал приходит уменьшенным в 40 раз: поднятый на 30 дБ бас помещается в −1…1
function satCurve(c = SAT_CEIL, lin = SAT_LIN) {
  const n = 65537, curve = new Float32Array(n), k = lin * c;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1) * 2 - 1) * SAT_RANGE, a = Math.abs(x);
    // до k звук не трогаем, дальше плавно подходим к потолку c
    curve[i] = Math.sign(x) * (a <= k ? a : k + (c - k) * Math.tanh((a - k) / (c - k)));
  }
  return curve;
}
// Запас по громкости: если полосы середины и верха поднимают звук, общий уровень чуть опускаем.
// Низкие полосы (31–250 Гц) сюда не входят: их пики ловит ограничитель, а голос и гитары не проседают.
export function headroomDb() {
  const s = eqState();
  if (!s.on || current().eqAuto === false) return 0;
  return -0.8 * Math.max(0, ...eqGains().slice(4)) - BASS_ROOM * s.bass;
}

export function applyEq() {
  if (!g) return;
  const s = eqState(), on = s.on, t = FX.ctx.currentTime, gains = eqGains();
  g.filters.forEach((f, i) => f.gain.setTargetAtTime(on ? gains[i] : 0, t, 0.03));
  const b = on ? s.bass : 0, split = b > 0.05;
  g.pre.gain.setTargetAtTime(dbToLin(on ? s.pre + headroomDb() : 0), t, 0.03);
  g.bassShelf.gain.setTargetAtTime(b, t, 0.05);
  g.bassSub.gain.setTargetAtTime(b * 0.4, t, 0.05);
  g.full.gain.setTargetAtTime(split ? 0 : 1, t, 0.04);
  g.lowOut.gain.setTargetAtTime(split ? 1 : 0, t, 0.04);
  g.hiOut.gain.setTargetAtTime(split ? -1 : 0, t, 0.04);  // полярность верха перевёрнута: так устроен ровный раздел Линквица–Райли
  // ограничитель: если ничего не поднято, ratio 1 и звук проходит без изменений
  const boost = on && (split || gains.some((v) => v > 0.05) || s.pre > 0.05);
  g.lim.threshold.setTargetAtTime(boost ? LIM_TH : 0, t, 0.05);
  g.lim.ratio.setTargetAtTime(boost ? 20 : 1, t, 0.05);
  g.limTrim.gain.setTargetAtTime(dbToLin(boost ? -autoMakeup(LIM_TH, 20) : 0), t, 0.05);
}

// ---------------------------------------------------------------- громкость
export function applyVolume() {
  if (g && FX.state === 'ready') {
    el.volume = 1;
    g.master.gain.setTargetAtTime(clamp(getVol(), 0, 1), FX.ctx.currentTime, 0.015);
  } else if (el) el.volume = clamp(getVol(), 0, 1);
}

// ---------------------------------------------------------------- скорость и реверберация одного трека
function applyRate() {
  if (!el) return;
  const f = trackFx, rate = f ? clamp(f.rate || 1, 0.5, 2) : 1;
  // при смене источника браузер возвращает скорость к defaultPlaybackRate, поэтому задаём обе
  el.defaultPlaybackRate = rate; el.playbackRate = rate;
  const keep = f ? f.pitch === false : true;  // pitch=true: тон меняется вместе со скоростью (как в speed up и nightcore)
  el.preservesPitch = keep; el.mozPreservesPitch = keep; el.webkitPreservesPitch = keep;
}

export function setTrack(t) {
  trackFx = t && t.fx ? t.fx : null;
  applyRate();
  applyReverb();
  applySpace();
  applyEq();  // у трека может быть свой эквалайзер, у следующего — общий
  if (wanted()) ensure();
  bus.emit('fx-changed');
}

function impulse(ctx) {
  // Затухающий шум с потемнением хвоста: звучит как большой зал. Секунд 3, примерно 1 МБ памяти.
  if (ir && ir.sampleRate === ctx.sampleRate) return ir;
  const len = Math.floor(ctx.sampleRate * 3.2), buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch); let y = 0;
    for (let i = 0; i < len; i++) {
      const k = i / len, x = (Math.random() * 2 - 1) * Math.pow(1 - k, 2.6);
      y += (x - y) * (0.55 - 0.4 * k);  // чем дальше, тем темнее
      d[i] = i < ctx.sampleRate * 0.012 ? 0 : y;
    }
  }
  ir = buf; return buf;
}

export function applyReverb() {
  if (!g) return;
  const r = trackFx ? clamp(trackFx.reverb || 0, 0, 1) : 0, t = FX.ctx.currentTime;
  if (r > 0 && !g.wetOn) { g.eqOut.connect(g.conv); g.wetOn = true; }
  if (!g.conv.buffer && r > 0) g.conv.buffer = impulse(FX.ctx);
  g.dry.gain.setTargetAtTime(1 - r * 0.35, t, 0.05);
  g.wet.gain.setTargetAtTime(r * 0.9, t, 0.05);
  if (r === 0 && g.wetOn) {
    setTimeout(() => { if (g && g.wetOn && !(trackFx && trackFx.reverb > 0)) { try { g.eqOut.disconnect(g.conv); } catch (e) { /* уже отключён */ } g.wetOn = false; } }, 400);
  }
}

// ---------------------------------------------------------------- пространство: ширина, эхо, звук по кругу
// Как и эквалайзер, настройка общая или своя у трека (fx.space). Ширина: середина и бока стерео (M/S),
// бока усиливаются. Эхо: задержка с затухающими повторами, повторы чуть темнее. Звук по кругу (8D):
// источник вращается вокруг головы через HRTF-панораму; HRTF подключается, только пока круг включён.
// HRTF даёт разницу каналов в несколько децибел: в наушниках её хватает, а в динамиках телефона она теряется
// (динамики рядом, звук смешивается). Поэтому поверх неё звук ещё и уводится панорамой вслед за источником.
export const SPACE_KEYS = ['width', 'echo', 'echoTime', 'orbit', 'orbitSec', 'place', 'x', 'z'];
export const spaceOwn = () => !!(trackFx && trackFx.space);
export function spaceState() {
  const own = trackFx && trackFx.space, s = current();
  const src = own || { width: s.spWidth, echo: s.spEcho, echoTime: s.spEchoTime, orbit: s.spOrbit, orbitSec: s.spOrbitSec, place: s.spPlace, x: s.spX, z: s.spZ };
  return {
    width: clamp(Number(src.width) || 0, 0, 1), echo: clamp(Number(src.echo) || 0, 0, 1), echoTime: clamp(Number(src.echoTime) || 0.32, 0.05, 1),
    orbit: clamp(Number(src.orbit) || 0, 0, 1), orbitSec: clamp(Number(src.orbitSec) || 8, 2, 30),
    place: !!src.place, x: clamp(Number(src.x) || 0, -1, 1), z: clamp(src.z == null ? -0.7 : Number(src.z) || 0, -1, 1), own: !!own,
  };
}
export function spaceActive() { const s = spaceState(); return s.width > 0.005 || s.echo > 0.005 || s.orbit > 0.005 || s.place; }
// Источник звука: точка на плоскости вокруг головы. 1 в координатах точки — 2,2 м; минус по z — впереди.
const METERS = 2.2;
export function orbitRadius(s = spaceState()) { return s.place ? Math.max(0.3, Math.hypot(s.x, s.z)) : 0.68; }
// Где сейчас источник: для «по кругу» — угол генератора, считается по тому же времени аудиоконтекста, что и звук
export function sourceNow() {
  const s = spaceState();
  if (s.orbit > 0.005 && g && g.sp && FX.ctx) {
    const o = g.sp.orb, ph = o.ph + 2 * Math.PI * o.f * (FX.ctx.currentTime - o.t), r = orbitRadius(s);
    return { x: r * Math.sin(ph), z: r * Math.cos(ph), moving: true };
  }
  if (s.orbit > 0.005) return { x: 0, z: orbitRadius(s), moving: true };
  return { x: s.place ? s.x : 0, z: s.place ? s.z : 0, moving: false };
}

function buildSpace(ctx) {
  const G = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };
  const input = G(), output = G();
  // ширина
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2), up = G();
  up.channelCount = 2; up.channelCountMode = 'explicit'; up.channelInterpretation = 'speakers';
  const LL = G(1), RL = G(0), RR = G(1), LR = G(0);
  input.connect(up); up.connect(split);
  split.connect(LL, 0); split.connect(RL, 1); LL.connect(merge, 0, 0); RL.connect(merge, 0, 0);
  split.connect(RR, 1); split.connect(LR, 0); RR.connect(merge, 0, 1); LR.connect(merge, 0, 1);
  // эхо
  const echoIn = merge, echoOut = G(), delay = ctx.createDelay(1.2), fb = G(0), damp = ctx.createBiquadFilter(), echoWet = G(0);
  damp.type = 'lowpass'; damp.frequency.value = 3800;
  echoIn.connect(echoOut);
  echoIn.connect(delay); delay.connect(damp); damp.connect(fb); fb.connect(delay); delay.connect(echoWet); echoWet.connect(echoOut);
  // звук по кругу
  const orbDry = G(1), orbWet = G(0), panner = ctx.createPanner();
  panner.panningModel = 'HRTF'; panner.distanceModel = 'inverse'; panner.refDistance = 1.5; panner.rolloffFactor = 0.3;
  const lfoS = ctx.createOscillator(), lfoC = ctx.createOscillator(), gx = G(1.5), gz = G(1.5);
  lfoC.setPeriodicWave(ctx.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0])));  // косинус
  lfoS.connect(gx); lfoC.connect(gz);
  if (panner.positionX) { panner.positionX.value = 0; panner.positionZ.value = 0; gx.connect(panner.positionX); gz.connect(panner.positionZ); }
  lfoS.frequency.value = 1 / 8; lfoC.frequency.value = 1 / 8;
  const t0 = ctx.currentTime;
  lfoS.start(t0); lfoC.start(t0);
  const pan = ctx.createStereoPanner(), panDepth = G(0);   // тот же синус, что двигает источник по оси X
  lfoS.connect(panDepth); panDepth.connect(pan.pan);
  echoOut.connect(orbDry); orbDry.connect(output);
  panner.connect(pan); pan.connect(orbWet); orbWet.connect(output);
  // orb: фаза круга (t — момент последней смены скорости, ph — угол в этот момент), чтобы точку на схеме рисовать там, где звук
  return { input, output, LL, RL, RR, LR, delay, fb, echoWet, orbDry, orbWet, panner, pan, panDepth, echoOut, lfoS, lfoC, gx, gz, hrtf: false, orb: { t: t0, ph: 0, f: 1 / 8 } };
}

export function applySpace() {
  if (!g || !g.sp) { if (spaceActive()) ensure(); return; }
  const s = spaceState(), sp = g.sp, t = FX.ctx.currentTime, k = 1 + s.width * 1.6;  // k — во сколько раз усилены бока
  const set = (p, v) => p.setTargetAtTime(v, t, 0.06);
  set(sp.LL.gain, (1 + k) / 2); set(sp.RR.gain, (1 + k) / 2); set(sp.RL.gain, (1 - k) / 2); set(sp.LR.gain, (1 - k) / 2);
  set(sp.delay.delayTime, s.echoTime); set(sp.echoWet.gain, s.echo * 0.7); set(sp.fb.gain, s.echo > 0 ? 0.22 + s.echo * 0.38 : 0);
  const f = 1 / s.orbitSec, o = sp.orb;
  if (Math.abs(f - o.f) > 1e-6) {  // скорость круга меняется мгновенно, чтобы угол на схеме совпадал со звуком
    o.ph += 2 * Math.PI * o.f * (t - o.t); o.t = t; o.f = f;
    sp.lfoS.frequency.setValueAtTime(f, t); sp.lfoC.frequency.setValueAtTime(f, t);
  }
  const orbiting = s.orbit > 0.005, placed = s.place && !orbiting, need = orbiting || s.place;
  const r = orbitRadius(s) * METERS;
  set(sp.gx.gain, orbiting ? r : 0); set(sp.gz.gain, orbiting ? r : 0);
  if (sp.panner.positionX) { set(sp.panner.positionX, placed ? s.x * METERS : 0); set(sp.panner.positionZ, placed ? s.z * METERS : 0); }
  if (need && !sp.hrtf) { sp.echoOut.connect(sp.panner); sp.hrtf = true; }
  const wet = placed ? 1 : s.orbit;
  set(sp.orbDry.gain, 1 - wet * 0.85 - (placed ? 0.15 : 0)); set(sp.orbWet.gain, wet * 1.15);
  set(sp.panDepth.gain, orbiting ? s.orbit * 0.75 : 0); set(sp.pan.pan, placed ? s.x * 0.6 : 0);
  if (!need && sp.hrtf) {
    setTimeout(() => { const n = spaceState(); if (g && g.sp.hrtf && n.orbit <= 0.005 && !n.place) { try { g.sp.echoOut.disconnect(g.sp.panner); } catch (e) { /* */ } g.sp.hrtf = false; } }, 300);
  }
}

// ---------------------------------------------------------------- построение графа
export function want(name, on = true) { if (on) wants.add(name); else wants.delete(name); }
export function wanted() { return wants.size > 0 || eqActive() || spaceActive() || !!(trackFx && trackFx.reverb > 0); }

let lastTry = 0;
// force: повтор после неудачи (по нажатию пользователя или при запуске трека), не чаще раза в 3 секунды.
// Без него неудача не повторяется сама: иначе каждый кадр запускал бы новую попытку.
export function ensure(force = false) {
  if (FX.state === 'ready') { wake(); return Promise.resolve(true); }
  if (building) return building;
  if (FX.state === 'failed' || FX.state === 'bare') {
    if (!force || FX.state === 'bare' || Date.now() - lastTry < 3000) return Promise.resolve(false);
  }
  lastTry = Date.now();
  building = build().finally(() => { building = null; });
  return building;
}

async function build() {
  FX.state = 'building'; bus.emit('fx-state');
  let ctx = null, src = null;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error(T('Браузер не поддерживает Web Audio'));
    ctx = new AC();
    if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), sleep(1200)]);
    // Источник создаём только когда контекст точно работает: иначе звук из элемента пропадёт совсем.
    if (ctx.state !== 'running') throw new Error(T('браузер не разрешил запустить звук (состояние «{s}»); нажмите любую кнопку плеера', { s: ctx.state }));
    const mk = {
      pre: ctx.createGain(), master: ctx.createGain(), mix: ctx.createGain(), eqOut: ctx.createGain(),
      dry: ctx.createGain(), wet: ctx.createGain(), conv: ctx.createConvolver(), an: ctx.createAnalyser(), mute: ctx.createGain(),
      bassShelf: ctx.createBiquadFilter(), bassSub: ctx.createBiquadFilter(), lim: ctx.createDynamicsCompressor(), limTrim: ctx.createGain(),
      full: ctx.createGain(), lowOut: ctx.createGain(), hiOut: ctx.createGain(),
      lowCut: ctx.createBiquadFilter(), hiCut: ctx.createBiquadFilter(), lowDrive: ctx.createGain(), lowSat: ctx.createWaveShaper(),
    };
    mk.lowCut.type = 'lowpass'; mk.hiCut.type = 'highpass';
    for (const f of [mk.lowCut, mk.hiCut]) { f.frequency.value = SPLIT_HZ; f.Q.value = LR2_Q; }
    mk.lowDrive.gain.value = 1 / SAT_RANGE; mk.lowSat.curve = satCurve();
    mk.lowSat.oversample = 'none';  // без передискретизации нет задержки, а у низа, который скругляется, призвуков почти нет
    mk.full.gain.value = 1; mk.lowOut.gain.value = 0; mk.hiOut.gain.value = 0;
    mk.bassShelf.type = 'lowshelf'; mk.bassShelf.frequency.value = 90; mk.bassShelf.gain.value = 0;
    mk.bassSub.type = 'peaking'; mk.bassSub.frequency.value = 50; mk.bassSub.Q.value = 0.9; mk.bassSub.gain.value = 0;
    mk.lim.threshold.value = 0; mk.lim.knee.value = 0; mk.lim.ratio.value = 1; mk.lim.attack.value = 0.002; mk.lim.release.value = 0.15;
    mk.an.fftSize = 512; mk.an.smoothingTimeConstant = 0.8;
    mk.mute.gain.value = 0;
    const filters = BANDS.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = i === 0 ? 'lowshelf' : i === BANDS.length - 1 ? 'highshelf' : 'peaking';
      b.frequency.value = f; b.Q.value = 1.35; b.gain.value = 0;
      return b;
    });
    src = ctx.createMediaElementSource(el);
    src.connect(mk.pre);
    let prev = mk.pre;
    for (const f of filters) { prev.connect(f); prev = f; }
    // без бас-буста звук идёт напрямую (full); с ним — низ отдельно через подъём и мягкий потолок, остальное отдельно
    prev.connect(mk.full); mk.full.connect(mk.eqOut);
    prev.connect(mk.lowCut); mk.lowCut.connect(mk.bassShelf); mk.bassShelf.connect(mk.bassSub); mk.bassSub.connect(mk.lowDrive); mk.lowDrive.connect(mk.lowSat); mk.lowSat.connect(mk.lowOut); mk.lowOut.connect(mk.eqOut);
    prev.connect(mk.hiCut); mk.hiCut.connect(mk.hiOut); mk.hiOut.connect(mk.eqOut);
    mk.eqOut.connect(mk.dry); mk.dry.connect(mk.mix);
    mk.conv.connect(mk.wet); mk.wet.connect(mk.mix);
    const sp = buildSpace(ctx);
    mk.mix.connect(sp.input);
    sp.output.connect(mk.an); mk.an.connect(mk.mute); mk.mute.connect(ctx.destination);  // анализатор «подтянут» к выходу, но без звука
    // громкость стоит до ограничителя: когда она не на максимуме, у поднятого баса есть запас и ограничитель не трогает остальной звук
    sp.output.connect(mk.master); mk.master.connect(mk.lim); mk.lim.connect(mk.limTrim); mk.limTrim.connect(ctx.destination);
    g = { ...mk, filters, sp, wetOn: false };
    FX.ctx = ctx; FX.an = mk.an; FX.out = mk.limTrim; FX.input = mk.pre; FX.state = 'ready'; FX.error = '';  // input/out — для тестов: вход эквалайзера и звук после ограничителя
    ctx.onstatechange = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); bus.emit('fx-state'); };
    applyEq(); applyReverb(); applySpace(); applyVolume();
    bus.emit('fx-state');
    return true;
  } catch (e) {
    if (src) { try { src.connect(ctx.destination); } catch (e2) { /* звук оставляем как есть */ } }  // не оставляем элемент без выхода
    else if (ctx) { try { ctx.close(); } catch (e2) { /* */ } }
    g = null; FX.an = null; FX.ctx = src ? ctx : null;
    FX.state = src ? 'bare' : 'failed'; FX.error = e.message || String(e);
    armRetry(); bus.emit('fx-state');
    return false;
  }
}

// Если браузер не разрешил запуск звука без нажатия, пробуем снова при первом жесте пользователя.
function armRetry() {
  if (retryArmed || FX.state !== 'failed') return;
  retryArmed = true;
  const go = () => {
    window.removeEventListener('pointerdown', go, true); window.removeEventListener('keydown', go, true);
    retryArmed = false;
    if (FX.state === 'failed' && wanted()) ensure(true);
  };
  window.addEventListener('pointerdown', go, true); window.addEventListener('keydown', go, true);
}

// Узлы осциллографа создаются при первом обращении и убираются, когда вид меняется: остальным режимам они не нужны.
// Для «XY» сигнал сначала доводится до двух каналов (моно дублируется), затем делится на левый и правый.
export function scope() {
  if (!g || FX.state !== 'ready') return null;
  if (!g.scope) {
    const ctx = FX.ctx, an = (size) => { const a = ctx.createAnalyser(); a.fftSize = size; a.smoothingTimeConstant = 0; return a; };
    const mono = an(2048), l = an(1024), r = an(1024), up = ctx.createGain(), split = ctx.createChannelSplitter(2);
    up.channelCount = 2; up.channelCountMode = 'explicit'; up.channelInterpretation = 'speakers';
    g.mix.connect(mono); mono.connect(g.mute);
    g.mix.connect(up); up.connect(split); split.connect(l, 0); split.connect(r, 1); l.connect(g.mute); r.connect(g.mute);
    g.scope = { mono, l, r, up, split };
  }
  return g.scope;
}
export function scopeRelease() {
  if (!g || !g.scope) return;
  const s = g.scope; g.scope = null;
  for (const n of [s.mono, s.up]) { try { g.mix.disconnect(n); } catch (e) { /* уже отключён */ } }
  for (const n of [s.mono, s.l, s.r, s.up, s.split]) { try { n.disconnect(); } catch (e) { /* */ } }
}

// Состояние для вкладки «Система» и подсказки на экране визуализатора
export function describe() {
  return {
    idle: T('не запущен (включится, когда понадобится)'), building: T('запускается…'),
    ready: T('работает (') + (FX.ctx ? Math.round(FX.ctx.sampleRate / 1000) : '?') + T(' кГц)'),
    failed: T('не запущен: ') + FX.error, bare: T('ошибка построения, звук идёт напрямую: ') + FX.error,
  }[FX.state];
}

// Включение и выключение эквалайзера, смена пресета: вызывается после изменения настроек
export function sync() {
  if (g) { applyEq(); applySpace(); applyVolume(); }
  else if (eqActive() || spaceActive()) ensure();
}

// Для проверок и диагностики: текущие значения узлов графа
export function probe() {
  if (!g) return { state: FX.state };
  const r = (n, k = 3) => +n.value.toFixed(k);
  return { state: FX.state, scope: !!g.scope, gains: g.filters.map((f) => r(f.gain, 2)), pre: r(g.pre.gain), bass: r(g.bassShelf.gain, 2), sub: r(g.bassSub.gain, 2), limRatio: r(g.lim.ratio, 1), split: r(g.full.gain, 2) === 0, low: r(g.lowOut.gain, 2), space: { side: r(g.sp.LL.gain, 3), echo: r(g.sp.echoWet.gain, 3), echoTime: r(g.sp.delay.delayTime, 3), orbit: r(g.sp.orbWet.gain, 3), dry: r(g.sp.orbDry.gain, 3), hrtf: g.sp.hrtf, orbitHz: r(g.sp.lfoS.frequency, 4), radius: r(g.sp.gx.gain, 3), px: g.sp.panner.positionX ? r(g.sp.panner.positionX, 3) : null, pz: g.sp.panner.positionZ ? r(g.sp.panner.positionZ, 3) : null }, master: r(g.master.gain, 4), wet: r(g.wet.gain), dry: r(g.dry.gain), wetOn: g.wetOn, ctx: FX.ctx.state };
}
