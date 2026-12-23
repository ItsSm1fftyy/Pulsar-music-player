// Аудиограф Web Audio: эквалайзер, реверберация, пространство, громкость и анализатор для визуализатора.
//
//   audio → [усиление] → [полосы] → [бас] → [реверберация] → [ширина] → [эхо] → [круг] → громкость → выход
//                                                          ↘ осциллограф               ↘ анализатор ↘ [ограничитель]
//
// Граф строится только когда он нужен: включён эквалайзер, у трека есть реверберация или открыт визуализатор.
// Пока он не нужен, звук идёт напрямую и громкость задаёт сам элемент audio. Назад, мимо графа, звук уже не вернуть.
// Громкость стоит ПОСЛЕ анализатора, поэтому визуализатор не зависит от положения ползунка.
//
// В скобках [ ] — ступени, которые есть в цепи, только пока включены. Каждый узел Web Audio считается всегда, даже
// если ничего не меняет: сорок узлов вхолостую занимали треть ядра, и свёрнутый плеер заикался, потому что в фоне
// Android держит процессор на низкой частоте. По той же причине анализатор отключается, пока экрана не видно.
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

export const FX = {
  state: 'idle', error: '', an: null, ctx: null,
  // для проверок: точка входа перед эквалайзером (создаётся при первом обращении) и звук на выходе
  get input() { if (!g) return null; if (!g.input) { g.input = FX.ctx.createGain(); link(); } return g.input; },
  get out() { return g && (g.st.lim && boosted() ? g.st.lim.out : g.master); },
};
const wants = new Set();
let el = null, getVol = () => 1;
let g = null, building = null, trackFx = null, ir = null, sat = null, retryArmed = false;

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
const LIM_TH = -1, LIM_RATIO = 20;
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

// Поднято ли что-нибудь: тогда нужен ограничитель
function boosted() {
  const s = eqState();
  return s.on && (s.bass > 0.05 || s.pre > 0.05 || eqGains().some((v) => v > 0.05));
}

// Плавные переходы назначаем чуть вперёд: команда доходит до звукового потока не сразу, и у опоздавшей срезалось бы начало
const soon = () => FX.ctx.currentTime + 0.02;

export function applyEq() {
  if (!g) return;
  route();
  const s = eqState(), on = s.on, t = soon(), gains = eqGains(), st = g.st;
  gains.forEach((v, i) => { if (st['f' + i]) st['f' + i].out.gain.setTargetAtTime(on ? v : 0, t, 0.03); });
  if (st.pre) st.pre.out.gain.setTargetAtTime(dbToLin(on ? s.pre + headroomDb() : 0), t, 0.03);
  if (st.bass) {
    const b = on ? s.bass : 0, split = b > 0.05, n = st.bass;
    n.shelf.gain.setTargetAtTime(b, t, 0.05);
    n.sub.gain.setTargetAtTime(b * 0.4, t, 0.05);
    n.full.gain.setTargetAtTime(split ? 0 : 1, t, 0.04);
    n.lowOut.gain.setTargetAtTime(split ? 1 : 0, t, 0.04);
    n.hiOut.gain.setTargetAtTime(split ? -1 : 0, t, 0.04);  // полярность верха перевёрнута: так устроен ровный раздел Линквица–Райли
  }
  applyVolume();
}

// ---------------------------------------------------------------- громкость
export function applyVolume() {
  if (g && FX.state === 'ready') {
    el.volume = 1;
    const v = clamp(getVol(), 0, 1), t = soon(), lim = g.st.lim, boost = boosted();
    // с ограничителем звук идёт через него, без него — через master; между ними короткий плавный переход.
    // Новый ограничитель первые миллисекунды молчит (он смотрит вперёд), поэтому переход начинается чуть позже.
    const from = lim ? Math.max(t, lim.ready) : t;
    if (!g.solo) g.master.gain.setTargetAtTime(lim && boost ? 0 : v, from, 0.015);
    if (lim) {
      lim.vol.gain.setTargetAtTime(v, t, 0.015);
      lim.out.gain.setTargetAtTime(boost ? dbToLin(-autoMakeup(LIM_TH, LIM_RATIO)) : 0, from, 0.015);
    }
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

const reverbNow = () => (trackFx ? clamp(trackFx.reverb || 0, 0, 1) : 0);
export function applyReverb() {
  if (!g) return;
  route();
  const r = reverbNow(), t = soon(), n = g.st.reverb;
  if (!n) return;
  n.dry.gain.setTargetAtTime(1 - r * 0.35, t, 0.05);
  n.wet.gain.setTargetAtTime(r * 0.9, t, 0.05);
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
  const o = g && g.st.orbit && g.st.orbit.orb;
  if (s.orbit > 0.005 && o) {
    const ph = o.ph + 2 * Math.PI * o.f * (FX.ctx.currentTime - o.t), r = orbitRadius(s);
    return { x: r * Math.sin(ph), z: r * Math.cos(ph), moving: true };
  }
  if (s.orbit > 0.005) return { x: 0, z: orbitRadius(s), moving: true };
  return { x: s.place ? s.x : 0, z: s.place ? s.z : 0, moving: false };
}

export function applySpace() {
  if (!g) { if (spaceActive()) ensure(); return; }
  route();
  const s = spaceState(), { width, echo, orbit: sp } = g.st, t = soon();
  const set = (p, v) => p.setTargetAtTime(v, t, 0.06);
  if (width) {
    const k = 1 + s.width * 1.6;  // во сколько раз усилены бока
    set(width.LL.gain, (1 + k) / 2); set(width.RR.gain, (1 + k) / 2); set(width.RL.gain, (1 - k) / 2); set(width.LR.gain, (1 - k) / 2);
  }
  if (echo) {
    if (s.echo > 0.005) set(echo.delay.delayTime, s.echoTime);  // затихающее эхо не перестраиваем: скачок времени слышен
    set(echo.feed.gain, 1); set(echo.wet.gain, s.echo * 0.7); set(echo.fb.gain, s.echo > 0 ? 0.22 + s.echo * 0.38 : 0);
  }
  if (!sp) return;
  const orbiting = s.orbit > 0.005, placed = s.place && !orbiting, f = 1 / s.orbitSec;
  if (orbiting && !sp.orb) spin(sp, f);
  const o = sp.orb;
  if (o && Math.abs(f - o.f) > 1e-6) {  // скорость круга меняется мгновенно, чтобы угол на схеме совпадал со звуком
    o.ph += 2 * Math.PI * o.f * (t - o.t); o.t = t; o.f = f;
    sp.lfoS.frequency.setValueAtTime(f, t); sp.lfoC.frequency.setValueAtTime(f, t);
  }
  const r = orbitRadius(s) * METERS;
  set(sp.gx.gain, orbiting ? r : 0); set(sp.gz.gain, orbiting ? r : 0);
  if (g.panner.positionX) { set(g.panner.positionX, placed ? s.x * METERS : 0); set(g.panner.positionZ, placed ? s.z * METERS : 0); }
  const wet = placed ? 1 : s.orbit;
  set(sp.dry.gain, 1 - wet * 0.85 - (placed ? 0.15 : 0)); set(sp.wet.gain, wet * 1.15);
  set(sp.panDepth.gain, orbiting ? s.orbit * 0.75 : 0); set(sp.pan.pan, placed ? s.x * 0.6 : 0);
}

// ---------------------------------------------------------------- ступени цепи
// Ступень создаётся нейтральной (звук проходит через неё без изменений), встаёт в цепь, и только потом плавно
// меняются её параметры. Выключение наоборот: параметры уходят в ноль, через полсекунды ступень убирается.
// Поэтому щелчков нет. Новая ступень каждый раз собирается заново: в старой линии задержки остался бы старый звук.
const ORDER = ['pre', ...BANDS.map((_, i) => 'f' + i), 'bass', 'reverb', 'width', 'echo', 'orbit'];

function make(name) {
  const ctx = FX.ctx, G = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };
  const one = (n) => ({ in: [n], out: n });
  if (name[0] === 'f') {
    const i = Number(name.slice(1)), b = ctx.createBiquadFilter();
    b.type = i === 0 ? 'lowshelf' : i === BANDS.length - 1 ? 'highshelf' : 'peaking';
    b.frequency.value = BANDS[i]; b.Q.value = 1.35; b.gain.value = 0;
    return one(b);
  }
  if (name === 'pre') return one(G());
  if (name === 'bass') {  // низ отдельно через подъём и мягкий потолок, остальное отдельно
    const F = (type, hz, q) => { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = hz; if (q != null) f.Q.value = q; f.gain.value = 0; return f; };
    const out = G(), full = G(1), lowOut = G(0), hiOut = G(0), drive = G(1 / SAT_RANGE), shaper = ctx.createWaveShaper();
    const lowCut = F('lowpass', SPLIT_HZ, LR2_Q), hiCut = F('highpass', SPLIT_HZ, LR2_Q), shelf = F('lowshelf', 90), sub = F('peaking', 50, 0.9);
    shaper.curve = sat || (sat = satCurve());
    shaper.oversample = 'none';  // без передискретизации нет задержки, а у низа, который скругляется, призвуков почти нет
    full.connect(out);
    lowCut.connect(shelf); shelf.connect(sub); sub.connect(drive); drive.connect(shaper); shaper.connect(lowOut); lowOut.connect(out);
    hiCut.connect(hiOut); hiOut.connect(out);
    return { in: [full, lowCut, hiCut], out, full, shelf, sub, lowOut, hiOut };
  }
  if (name === 'reverb') {
    const out = G(), dry = G(1), wet = G(0), conv = ctx.createConvolver();
    conv.buffer = impulse(ctx);
    dry.connect(out); conv.connect(wet); wet.connect(out);
    return { in: [dry, conv], out, dry, wet };
  }
  if (name === 'width') {
    const up = G(), split = ctx.createChannelSplitter(2), out = ctx.createChannelMerger(2), LL = G(1), RL = G(0), RR = G(1), LR = G(0);
    up.channelCount = 2; up.channelCountMode = 'explicit'; up.channelInterpretation = 'speakers';
    up.connect(split);
    split.connect(LL, 0); split.connect(RL, 1); LL.connect(out, 0, 0); RL.connect(out, 0, 0);
    split.connect(RR, 1); split.connect(LR, 0); RR.connect(out, 0, 1); LR.connect(out, 0, 1);
    return { in: [up], out, LL, RL, RR, LR };
  }
  if (name === 'echo') {
    const out = G(), feed = G(0), delay = ctx.createDelay(1.2), fb = G(0), damp = ctx.createBiquadFilter(), wet = G(0);
    delay.delayTime.value = spaceState().echoTime;
    damp.type = 'lowpass'; damp.frequency.value = 3800;
    feed.connect(delay); delay.connect(damp); damp.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(out);
    return { in: [out, feed], out, feed, delay, fb, wet };  // feed открывается плавно, иначе эхо повторит щелчок включения
  }
  if (name === 'orbit') {
    const out = G(), dry = G(1), wet = G(0), pan = ctx.createStereoPanner(), panDepth = G(0), gx = G(0), gz = G(0);
    dry.connect(out); g.panner.disconnect(); g.panner.connect(pan); pan.connect(wet); wet.connect(out);
    panDepth.connect(pan.pan);  // тот же синус, что двигает источник по оси X
    // orb: фаза круга (t — момент последней смены скорости, ph — угол в этот момент), чтобы точку на схеме рисовать там, где звук
    return { in: [dry, g.panner], out, dry, wet, pan, panDepth, gx, gz, orb: null };
  }
  // ограничитель: своя громкость на входе. Когда она не на максимуме, у поднятого баса есть запас и остальной звук не трогается
  const vol = G(clamp(getVol(), 0, 1)), lim = ctx.createDynamicsCompressor(), out = G(0);
  lim.threshold.value = LIM_TH; lim.knee.value = 0; lim.ratio.value = LIM_RATIO; lim.attack.value = 0.002; lim.release.value = 0.15;
  vol.connect(lim); lim.connect(out);
  return { in: [vol], out, vol, ready: ctx.currentTime + 0.03 };
}

// Генераторы круга: синус и косинус. Нужны, только когда источник движется, для неподвижной точки их нет.
function spin(sp, f) {
  const ctx = FX.ctx, t = ctx.currentTime, p = g.panner;
  sp.lfoS = ctx.createOscillator(); sp.lfoC = ctx.createOscillator();
  sp.lfoC.setPeriodicWave(ctx.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0])));  // косинус
  sp.lfoS.frequency.value = f; sp.lfoC.frequency.value = f;
  sp.lfoS.connect(sp.gx); sp.lfoC.connect(sp.gz); sp.lfoS.connect(sp.panDepth);
  if (p.positionX) { sp.gx.connect(p.positionX); sp.gz.connect(p.positionZ); }
  sp.lfoS.start(t); sp.lfoC.start(t);
  sp.orb = { t, ph: 0, f };
}

function drop(name) {
  const s = g.st[name];
  delete g.st[name];
  if (name !== 'orbit') return;
  if (s.orb) { s.lfoS.stop(); s.lfoC.stop(); }
  for (const n of [s.gx, s.gz, g.panner]) { try { n.disconnect(); } catch (e) { /* не подключён */ } }
}

function needed() {
  const s = eqState(), sp = spaceState(), need = new Set();
  if (s.on) {
    if (Math.abs(s.pre + headroomDb()) > 0.05) need.add('pre');
    eqGains().forEach((v, i) => { if (Math.abs(v) > 0.05) need.add('f' + i); });
    if (s.bass > 0.05) need.add('bass');
  }
  if (reverbNow() > 0) need.add('reverb');
  if (sp.width > 0.005) need.add('width');
  if (sp.echo > 0.005) need.add('echo');
  if (sp.orbit > 0.005 || sp.place) need.add('orbit');
  if (boosted()) need.add('lim');
  return need;
}

// Привести цепь к текущим настройкам. Новые ступени встают сразу, лишние уходят, когда их параметры утихли.
function route() {
  const need = needed();
  for (const k of need) if (!g.st[k]) g.st[k] = make(k);
  if (!need.has('lim')) g.solo = false;
  link();
  clearTimeout(g.settle);
  if (Object.keys(g.st).some((k) => !need.has(k)) || need.has('lim') !== g.solo) {
    g.settle = setTimeout(() => {
      const still = needed(), gone = Object.keys(g.st).filter((k) => !still.has(k)), kept = g.st;
      g.st = Object.fromEntries(Object.entries(kept).filter(([k]) => still.has(k)));
      g.solo = still.has('lim');  // дальше звук идёт только через ограничитель
      link();
      g.st = kept; gone.forEach(drop);
    }, 500);
  }
}

// Соединить ступени по порядку. Меняются только отличия от прошлого раза, остальные соединения не трогаем.
// Chrome применяет каждое соединение отдельно, и звук может попасть между двумя вызовами. Поэтому новый путь сначала
// собирается без входа, а потом каждый работающий узел переключается двумя вызовами подряд: новый путь, старый путь.
// Первым в списке входов ступени стоит основной звук, остальные входы в этот момент ещё заглушены.
function link() {
  if (!g) return;
  const want = [], add = (a, list) => { for (const b of list) want.push([a, b]); };
  let q = g.src;
  if (g.input) { add(q, [g.input]); q = g.input; }
  let mix = q;
  for (const k of ORDER) {
    if (k === 'width') mix = q;  // осциллограф смотрит на звук до «пространства»
    const s = g.st[k];
    if (s) { add(q, s.in); q = s.out; }
  }
  const end = FX.ctx.destination, lim = g.st.lim;
  if (lim) { add(q, lim.in); add(lim.out, [end]); }
  if (!lim || !g.solo) { add(q, [g.master]); add(g.master, [end]); }
  if (!document.hidden) {  // анализатор «подтянут» к выходу, но без звука
    add(q, [g.an]); add(g.an, [g.mute]); add(g.mute, [end]);
    if (g.scope) add(mix, [g.scope.mono, g.scope.up]);
  }
  const has = (list, [a, b]) => list.some((x) => x[0] === a && x[1] === b), old = g.links;
  const fresh = want.filter((l) => !has(old, l)), gone = old.filter((l) => !has(want, l)), live = new Set(old.map((l) => l[0]));
  const on = (l) => l[0].connect(l[1]), off = (l) => { try { l[0].disconnect(l[1]); } catch (e) { /* уже отключён */ } };
  fresh.filter((l) => !live.has(l[0])).reverse().forEach(on);
  for (const a of live) {
    const [main, ...rest] = fresh.filter((l) => l[0] === a), stale = gone.filter((l) => l[0] === a);
    if (main) on(main);
    stale.forEach(off); rest.forEach(on);
  }
  g.links = want;
}
document.addEventListener('visibilitychange', link);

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
    // Запас звука около 60 мс вместо самого маленького: в фоне телефон просыпается реже. На глаз это не видно.
    ctx = new AC({ latencyHint: 0.06 });
    if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), sleep(1200)]);
    // Источник создаём только когда контекст точно работает: иначе звук из элемента пропадёт совсем.
    if (ctx.state !== 'running') throw new Error(T('браузер не разрешил запустить звук (состояние «{s}»); нажмите любую кнопку плеера', { s: ctx.state }));
    const mk = { master: ctx.createGain(), an: ctx.createAnalyser(), mute: ctx.createGain(), panner: ctx.createPanner() };
    mk.an.fftSize = 512; mk.an.smoothingTimeConstant = 0.8;
    mk.mute.gain.value = 0;
    // панорама создаётся заранее, но не подключается: таблица HRTF загружается не сразу
    mk.panner.panningModel = 'HRTF'; mk.panner.distanceModel = 'inverse'; mk.panner.refDistance = 1.5; mk.panner.rolloffFactor = 0.3;
    if (mk.panner.positionX) { mk.panner.positionX.value = 0; mk.panner.positionZ.value = 0; }
    src = ctx.createMediaElementSource(el);
    FX.ctx = ctx; FX.an = mk.an;
    // st — включённые ступени, links — соединения между ними, solo — звук идёт только через ограничитель
    g = { ...mk, src, st: {}, links: [], solo: false, settle: 0, scope: null, input: null };
    FX.state = 'ready'; FX.error = '';
    ctx.onstatechange = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); bus.emit('fx-state'); };
    applyEq(); applyReverb(); applySpace();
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
    mono.connect(g.mute); up.connect(split); split.connect(l, 0); split.connect(r, 1); l.connect(g.mute); r.connect(g.mute);
    g.scope = { mono, l, r, up, split };
    link();
  }
  return g.scope;
}
export function scopeRelease() {
  if (!g || !g.scope) return;
  const s = g.scope; g.scope = null;
  link();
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

// Для проверок и диагностики: какие ступени сейчас в цепи и что на них стоит. У ступени, которой нет, значения нейтральные.
export function probe() {
  if (!g) return { state: FX.state };
  const { pre, bass, reverb, width, echo, orbit, lim } = g.st, v = (p, off, k = 3) => (p ? +p.value.toFixed(k) : off), pos = orbit && g.panner.positionX;
  return {
    state: FX.state, ctx: FX.ctx.state, scope: !!g.scope, stages: [...ORDER, 'lim'].filter((k) => g.st[k]), links: g.links.length, solo: g.solo,
    gains: BANDS.map((_, i) => v(g.st['f' + i]?.out.gain, 0, 2)), pre: v(pre?.out.gain, 1), limRatio: lim ? LIM_RATIO : 1,
    bass: v(bass?.shelf.gain, 0, 2), sub: v(bass?.sub.gain, 0, 2), split: v(bass?.full.gain, 1, 2) === 0, low: v(bass?.lowOut.gain, 0, 2),
    wet: v(reverb?.wet.gain, 0), dry: v(reverb?.dry.gain, 1), wetOn: !!reverb, master: v(lim && boosted() ? lim.vol.gain : g.master.gain, 0, 4),
    space: { side: v(width?.LL.gain, 1), echo: v(echo?.wet.gain, 0), echoTime: v(echo?.delay.delayTime, 0), orbit: v(orbit?.wet.gain, 0), dry: v(orbit?.dry.gain, 1), hrtf: !!orbit,
      orbitHz: orbit?.orb ? v(orbit.lfoS.frequency, 0, 4) : 0, radius: v(orbit?.gx.gain, 0), px: pos ? v(g.panner.positionX, 0) : null, pz: pos ? v(g.panner.positionZ, 0) : null },
  };
}
