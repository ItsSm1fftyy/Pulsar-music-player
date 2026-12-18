// Эквалайзер (общий или свой у конкретного трека) и скорость, тон и реверберация (отдельно у каждого трека).
import { patch } from './api.js';
import { S, updateTrack } from './store.js';
import { $, h, icon, bus, debounce, clamp, fmtTime, toast } from './util.js';
import { modal } from './ui.js';
import { current } from './theme.js';
import * as fx from './audiofx.js';
import { t as T, DS } from './i18n.js';

let setCfg = () => {}, refreshRows = () => {};
let eqEl = null, fxEl = null, spEl = null, eqUi = null, spUi = null;

export function init(o) {
  setCfg = o.setCfg; refreshRows = o.refreshRows || refreshRows;
  eqEl = h('aside', { id: 'eq-pop', class: 'glass pop', 'aria-label': T('Эквалайзер') });
  fxEl = h('aside', { id: 'fx-pop', class: 'glass pop', 'aria-label': T('Скорость трека') });
  spEl = h('aside', { id: 'sp-pop', class: 'glass pop', 'aria-label': T('Пространство') });
  document.body.append(eqEl, fxEl, spEl);
  $('#b-eq').addEventListener('click', () => toggleEq());
  $('#b-fx').addEventListener('click', () => toggleFx());
  $('#b-sp').addEventListener('click', () => toggleSp());
  document.addEventListener('pointerdown', (e) => {
    for (const [el, btn] of [[eqEl, '#b-eq'], [fxEl, '#b-fx'], [spEl, '#b-sp']]) {
      if (el.classList.contains('open') && !el.contains(e.target) && !e.target.closest(btn) && !e.target.closest('#modal-root')) setOpen(el, btn, false);
    }
  });
  bus.on('track', paintChip); bus.on('fx-changed', paintChip); bus.on('track-updated', (t) => { if (S.cur && S.cur.id === t.id) paintChip(); });
  bus.on('fx-state', () => { if (eqUi) eqUi.note(); });
  paintChip();
}

function setOpen(el, btn, on) {
  el.classList.toggle('open', on);
  $(btn).classList.toggle('on', on);
}
export function toggleEq(force) {
  const on = force == null ? !eqEl.classList.contains('open') : force;
  if (on) { setOpen(fxEl, '#b-fx', false); setOpen(spEl, '#b-sp', false); buildEq(); }
  setOpen(eqEl, '#b-eq', on);
}
export function toggleFx(force) {
  const on = force == null ? !fxEl.classList.contains('open') : force;
  if (on) {
    if (!S.cur) { toast(T('Сначала выберите трек')); return; }
    setOpen(eqEl, '#b-eq', false); setOpen(spEl, '#b-sp', false); buildFx();
  }
  setOpen(fxEl, '#b-fx', on);
}

// ================================================================ значок скорости в панели плеера
const hasSpeed = (f) => !!f && (Math.abs((f.rate || 1) - 1) > 0.004 || (f.reverb || 0) > 0);
export const fxLabel = (f) => {
  if (!f) return '';
  const parts = [];
  if (Math.abs((f.rate || 1) - 1) > 0.004) parts.push('×' + String(+f.rate.toFixed(2)).replace('.', DS));
  if (f.reverb > 0) parts.push(T('реверб'));
  if (f.eq) parts.push(T('свой экв.'));
  if (f.space) parts.push(T('пространство'));
  return parts.join(' + ');
};
function paintChip() {
  const t = S.cur, f = t && t.fx, chip = $('#fx-chip'), b = $('#b-fx');
  if (!chip) return;
  const sp = hasSpeed(f);
  chip.hidden = !sp; chip.textContent = sp ? (Math.abs(f.rate - 1) > 0.004 ? '×' + String(+f.rate.toFixed(2)).replace('.', DS) : T('эфф.')) : '';
  b.classList.toggle('has', sp);
  const eq = $('#b-eq'); if (eq) { eq.classList.toggle('has', fx.eqActive()); eq.classList.toggle('own', fx.eqOwn()); }
  const sb = $('#b-sp'); if (sb) { sb.classList.toggle('has', fx.spaceActive()); sb.classList.toggle('own', fx.spaceOwn()); }
}

// ================================================================ эквалайзер
const sameGains = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.01);
const matchPreset = (g) => { const p = fx.PRESETS.find((x) => sameGains(x[2], g)); return p ? p[0] : 'custom'; };

function curve(canvas, gains, on) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2), W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H) return;
  if (canvas.width !== Math.round(W * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const n = gains.length, x = (i) => ((i + 0.5) / n) * W, y = (v) => H / 2 - (v / 12) * (H / 2 - 4);
  const cs = getComputedStyle(document.documentElement), a = cs.getPropertyValue('--a').trim() || '#ff5c8a', b = cs.getPropertyValue('--b').trim() || '#7c5cff';
  g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
  const pts = gains.map((v, i) => [x(i), y(v)]);
  // плавная кривая через точки (Catmull-Rom → безье)
  const path = new Path2D(); path.moveTo(0, pts[0][1]); path.lineTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
    path.bezierCurveTo(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6, p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]);
  }
  path.lineTo(W, pts[n - 1][1]);
  const grad = g.createLinearGradient(0, 0, W, 0); grad.addColorStop(0, a); grad.addColorStop(1, b);
  g.globalAlpha = on ? 1 : 0.35;
  const fill = new Path2D(path); fill.lineTo(W, H / 2); fill.lineTo(0, H / 2); fill.closePath();
  g.fillStyle = grad; g.globalAlpha = on ? 0.18 : 0.06; g.fill(fill);
  g.globalAlpha = on ? 1 : 0.35; g.strokeStyle = grad; g.lineWidth = 2.5; g.lineJoin = 'round'; g.stroke(path);
  g.globalAlpha = 1;
}

export function refreshEq() { if (eqUi) eqUi.paint(); paintChip(); }

function buildEq() {
  const onSw = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-label': T('Эквалайзер включён'), 'aria-checked': String(fx.eqState().on) });
  onSw.addEventListener('click', () => set({ eqOn: !fx.eqState().on }));
  // Для кого настройка: для всех треков (общая) или только для играющего (сохраняется у трека и включается сама при его запуске)
  const scope = h('div', { class: 'seg eq-scope', role: 'group', 'aria-label': T('Для каких треков') },
    h('button', { type: 'button', dataset: { v: 'all' }, onclick: () => setOwn(false) }, T('Для всех треков')),
    h('button', { type: 'button', dataset: { v: 'own' }, onclick: () => setOwn(true) }, T('Только для этого трека')));
  const scopeNote = h('div', { class: 'pop-note soft eq-scope-note' });
  const note = h('div', { class: 'pop-note', hidden: true });
  const cv = h('canvas', { class: 'eq-curve' });
  const chips = h('div', { class: 'chips' });
  const bands = h('div', { class: 'eq-bands' });
  const vb = fx.BANDS.map((f, i) => vband(i, (v) => {
    const g = fx.eqGains(); g[i] = v; set({ eqGains: g, eqPreset: matchPreset(g), eqOn: true });
  }));
  vb.forEach((b) => bands.append(b.el));
  fx.PRESETS.forEach(([k, name, gains]) => chips.append(h('button', { type: 'button', class: 'chip-btn' + (k === 'superbass' ? ' hot' : ''), dataset: { k },
    onclick: () => set(k === 'superbass' ? { eqPreset: k, eqGains: gains.slice(), eqBass: Math.max(18, fx.eqState().bass), eqOn: true } : { eqPreset: k, eqGains: gains.slice(), eqOn: true }) }, name)));
  // Супер бас-буст: до +30 дБ поверх полос
  const bass = h('input', { type: 'range', min: 0, max: fx.BASS_MAX, step: 1, 'aria-label': T('Супер бас-буст') });
  bass.addEventListener('input', () => set({ eqBass: Number(bass.value), eqOn: true }));
  const bassVal = h('span', { class: 'val' });
  const bassSw = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-label': T('Супер бас-буст включён') });
  bassSw.addEventListener('click', () => set({ eqBass: fx.eqState().bass > 0 ? 0 : 18, eqOn: true }));
  const pre = h('input', { type: 'range', min: -12, max: 12, step: 0.5, 'aria-label': T('Предусилитель') });
  pre.addEventListener('input', () => set({ eqPre: Number(pre.value), eqOn: true }));
  const preVal = h('span', { class: 'val' });
  const autoSw = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-label': T('Защита от перегрузки') });
  autoSw.addEventListener('click', () => set({ eqAuto: current().eqAuto === false }));
  const reset = h('button', { class: 'btn sm', type: 'button', onclick: () => set({ eqPreset: 'flat', eqGains: new Array(10).fill(0), eqPre: 0, eqBass: 0 }) }, T('Сбросить'));

  eqEl.replaceChildren(
    h('header', {}, h('span', {}, T('Эквалайзер')), h('span', { class: 'hd-r' }, onSw, h('button', { class: 'icon-btn sm', 'aria-label': T('Закрыть'), html: icon('close'), onclick: () => toggleEq(false) }))),
    scope, scopeNote,
    note,
    h('div', { class: 'eq-stage' }, cv, bands),
    h('div', { class: 'pop-row bass-row' }, h('label', { title: T('Подъём баса ниже 90 Гц и «саба» около 50 Гц, до +30 дБ. Общий уровень при этом опускается, а пики срезает ограничитель, чтобы не было хрипа.') }, T('Супер бас-буст')), bassSw, bass, bassVal),
    h('div', { class: 'pop-row' }, h('label', {}, T('Предусилитель')), pre, preVal),
    h('div', { class: 'pop-row' }, h('label', { title: T('Если полосы поднимают звук, общий уровень чуть опускается, чтобы не было хрипа') }, T('Защита от перегрузки')), h('span', { class: 'sp' }), autoSw, reset),
    h('div', { class: 'pop-h' }, T('Пресеты по жанрам')), chips);

  const paint = () => {
    const c = fx.eqState(), g = fx.eqGains(), t = S.cur;
    onSw.setAttribute('aria-checked', String(c.on)); eqEl.classList.toggle('off', !c.on);
    [...scope.children].forEach((b) => { b.classList.toggle('on', (b.dataset.v === 'own') === c.own); b.disabled = !t && b.dataset.v === 'own'; });
    scopeNote.textContent = c.own ? T('Сохранено у трека «{title}»: включится само, когда он заиграет. У остальных треков общий эквалайзер.', { title: t ? t.title : '' })
      : T('Общая настройка. Треки со своим эквалайзером играют со своим.');
    vb.forEach((b, i) => b.set(g[i]));
    [...chips.children].forEach((b) => b.classList.toggle('on', b.dataset.k === c.preset));
    pre.value = String(c.pre); pre.style.setProperty('--p', ((c.pre + 12) / 24) * 100 + '%');
    preVal.textContent = (c.pre > 0 ? '+' : '') + c.pre.toFixed(1) + T(' дБ');
    bass.value = String(c.bass); bass.style.setProperty('--p', (c.bass / fx.BASS_MAX) * 100 + '%');
    bassVal.textContent = c.bass > 0 ? '+' + Math.round(c.bass) + T(' дБ') : T('выкл');
    bassSw.setAttribute('aria-checked', String(c.bass > 0));
    eqEl.classList.toggle('bass-on', c.bass > 0);
    autoSw.setAttribute('aria-checked', String(current().eqAuto !== false));
    curve(cv, g, c.on);
  };
  eqUi = {
    paint,
    note: () => {
      const bad = (fx.FX.state === 'failed' || fx.FX.state === 'bare') && fx.eqState().on;
      note.hidden = !bad; if (bad) note.textContent = T('Эквалайзер не запустился: ') + fx.FX.error;
    },
  };
  paint(); eqUi.note();
  requestAnimationFrame(paint);
}

// Изменения эквалайзера идут туда, где он сейчас «живёт»: в общий (настройки) или в свой у играющего трека
function set(patch) {
  const t = S.cur;
  if (fx.eqOwn() && t) {
    const e = { ...t.fx.eq };
    if ('eqOn' in patch) e.on = !!patch.eqOn;
    if ('eqPreset' in patch) e.preset = patch.eqPreset;
    if ('eqGains' in patch) e.gains = patch.eqGains.slice();
    if ('eqPre' in patch) e.pre = patch.eqPre;
    if ('eqBass' in patch) e.bass = patch.eqBass;
    if ('eqAuto' in patch) setCfg({ eqAuto: patch.eqAuto });  // защита от перегрузки общая
    saveTrackEq(t, e);
  } else setCfg(patch);
  fx.sync();
  if (eqUi) { eqUi.paint(); eqUi.note(); }
  paintChip();
}

function saveTrackEq(t, e) {
  const base = t.fx || { rate: 1, pitch: true, reverb: 0 };
  const next = normalizeFx({ ...base, eq: e });
  updateTrack(t.id, { fx: next }, false);
  saveFx(t.id, next);
  fx.setTrack(t);
  refreshRows();
}

// «Только для этого трека»: копируем то, что звучит сейчас, в трек. «Для всех»: убираем свой эквалайзер у трека.
function setOwn(own) {
  const t = S.cur; if (!t || own === fx.eqOwn()) return;
  if (own) {
    const c = fx.eqState();
    saveTrackEq(t, { on: true, preset: c.preset, gains: fx.eqGains(), pre: c.pre, bass: c.bass });
    toast(T('Эквалайзер сохранён для трека «{title}»', { title: t.title }), 'ok');
  } else {
    saveTrackEq(t, undefined);
    toast(T('У трека снова общий эквалайзер'));
  }
  fx.sync();
  if (eqUi) { eqUi.paint(); eqUi.note(); }
  paintChip();
}

// вертикальный ползунок полосы: мышь, касание и стрелки
function vband(i, onChange) {
  const knob = h('b', { class: 'vb-knob' }), fill = h('i', { class: 'vb-fill' }), track = h('div', { class: 'vb-track' }, fill, knob);
  const val = h('span', { class: 'vb-val' });
  const el = h('div', { class: 'vb', role: 'slider', tabindex: '0', 'aria-label': fx.BANDS[i] + T(' Гц'), 'aria-valuemin': '-12', 'aria-valuemax': '12', 'aria-orientation': 'vertical' },
    val, track, h('span', { class: 'vb-hz', title: fx.BANDS[i] + T(' Гц') }, fx.BAND_LABELS[i]));
  let v = 0;
  const show = (x) => {
    v = x; const f = (x + 12) / 24;
    knob.style.bottom = f * 100 + '%'; fill.style.height = Math.abs(x) / 24 * 100 + '%'; fill.style.bottom = (x >= 0 ? 50 : 50 - Math.abs(x) / 24 * 100) + '%';
    val.textContent = (x > 0 ? '+' : '') + (Math.abs(x) < 0.05 ? '0' : x.toFixed(1)); el.setAttribute('aria-valuenow', String(x)); el.setAttribute('aria-valuetext', val.textContent + T(' дБ'));
  };
  const fromEvent = (e) => {
    const r = track.getBoundingClientRect(), f = clamp(1 - (e.clientY - r.top) / r.height, 0, 1);
    let x = Math.round((f * 24 - 12) * 2) / 2; if (Math.abs(x) < 0.5) x = 0;  // у нуля «прилипает»
    show(x); onChange(x);
  };
  el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); el.focus(); fromEvent(e); });
  el.addEventListener('pointermove', (e) => { if (el.hasPointerCapture(e.pointerId)) fromEvent(e); });
  el.addEventListener('dblclick', () => { show(0); onChange(0); });
  el.addEventListener('keydown', (e) => {
    const d = { ArrowUp: 0.5, ArrowRight: 0.5, ArrowDown: -0.5, ArrowLeft: -0.5, PageUp: 3, PageDown: -3 }[e.key];
    if (d == null && e.key !== 'Home') return;
    e.preventDefault(); e.stopPropagation();
    const x = e.key === 'Home' ? 0 : clamp(v + d, -12, 12); show(x); onChange(x);
  });
  return { el, set: show };
}

// ================================================================ скорость трека
export const FX_PRESETS = [
  [T('Обычная'), { rate: 1, reverb: 0 }],
  ['Speed up', { rate: 1.25, reverb: 0 }],
  ['Nightcore', { rate: 1.4, reverb: 0 }],
  ['Slowed', { rate: 0.85, reverb: 0 }],
  ['Slowed + reverb', { rate: 0.8, reverb: 0.4 }],
];

export function normalizeFx(d) {
  if (!d) return null;
  const rate = Math.round(clamp(Number(d.rate) || 1, 0.5, 2) * 100) / 100, reverb = Math.round(clamp(Number(d.reverb) || 0, 0, 1) * 100) / 100;
  const eq = d.eq && Array.isArray(d.eq.gains) && d.eq.gains.length === 10 ? d.eq : null;
  const sp = d.space && typeof d.space === 'object' ? d.space : null;
  if (Math.abs(rate - 1) < 0.005 && reverb < 0.01 && !eq && !sp) return null;
  const out = { rate, pitch: d.pitch !== false, reverb };
  if (sp) out.space = { width: clamp(Number(sp.width) || 0, 0, 1), echo: clamp(Number(sp.echo) || 0, 0, 1), echoTime: clamp(Number(sp.echoTime) || 0.32, 0.05, 1), orbit: clamp(Number(sp.orbit) || 0, 0, 1), orbitSec: clamp(Number(sp.orbitSec) || 8, 2, 30),
    place: !!sp.place, x: clamp(Number(sp.x) || 0, -1, 1), z: clamp(sp.z == null ? -0.7 : Number(sp.z) || 0, -1, 1) };
  if (out.space && out.space.width + out.space.echo + out.space.orbit < 0.005 && !out.space.place) delete out.space;
  if (eq) out.eq = { on: eq.on !== false, gains: eq.gains.map((v) => clamp(Number(v) || 0, -12, 12)), pre: clamp(Number(eq.pre) || 0, -12, 12), bass: clamp(Number(eq.bass) || 0, 0, 30), preset: eq.preset || 'custom' };
  return out;
}

const saveFx = debounce((id, v) => patch('/api/tracks/' + id, { fx: v }).catch(() => {}), 450);
export function setTrackFx(t, p) {
  const next = normalizeFx({ ...(t.fx || { rate: 1, pitch: true, reverb: 0 }), ...p });
  updateTrack(t.id, { fx: next }, false);  // только у этого трека; остальные не затрагиваются
  saveFx(t.id, next);
  if (S.cur && S.cur.id === t.id) fx.setTrack(t);
  refreshRows();
}

// Элементы управления для одного трека. Работают и для играющего (слышно сразу), и для любого другого из меню.
export function fxControls(t) {
  let pitch = !t.fx || t.fx.pitch !== false;  // помним выбор, даже пока скорость обычная
  const cur = () => t.fx || { rate: 1, reverb: 0 };
  const put = (p) => setTrackFx(t, { rate: cur().rate, reverb: cur().reverb, ...p, pitch, eq: t.fx && t.fx.eq, space: t.fx && t.fx.space });
  const chips = h('div', { class: 'chips' });
  FX_PRESETS.forEach(([name, p], i) => chips.append(h('button', { type: 'button', class: 'chip-btn', dataset: { i }, onclick: () => { put(p); paint(); } }, name)));
  const rate = h('input', { type: 'range', min: 0.5, max: 2, step: 0.01, 'aria-label': T('Скорость') });
  const rateVal = h('span', { class: 'val' }), info = h('div', { class: 'pop-note soft' });
  rate.addEventListener('input', () => { put({ rate: Number(rate.value) }); paint(true); });
  const rev = h('input', { type: 'range', min: 0, max: 100, step: 1, 'aria-label': T('Реверберация') });
  const revVal = h('span', { class: 'val' });
  rev.addEventListener('input', () => { put({ reverb: Number(rev.value) / 100 }); paint(true); });
  const pitchSw = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-label': T('Менять тон вместе со скоростью') });
  pitchSw.addEventListener('click', () => { pitch = !pitch; put({}); paint(); });
  const reset = h('button', { class: 'btn sm', type: 'button', onclick: () => {
    pitch = true;
    const keep = normalizeFx(t.fx ? { rate: 1, reverb: 0, eq: t.fx.eq, space: t.fx.space } : null);  // свой эквалайзер и пространство трека не трогаем
    updateTrack(t.id, { fx: keep }, false); saveFx(t.id, keep);
    if (S.cur && S.cur.id === t.id) fx.setTrack(t);
    refreshRows(); paint();
  } }, T('Вернуть обычное звучание'));
  const paint = (dragging) => {
    const c = cur(), semis = 12 * Math.log2(c.rate || 1), dur = t.duration || 0;
    if (!dragging) { rate.value = String(c.rate); rev.value = String(Math.round((c.reverb || 0) * 100)); }
    rate.style.setProperty('--p', ((c.rate - 0.5) / 1.5) * 100 + '%'); rev.style.setProperty('--p', (c.reverb || 0) * 100 + '%');
    rateVal.textContent = '×' + c.rate.toFixed(2).replace('.', DS);
    revVal.textContent = Math.round((c.reverb || 0) * 100) + '%';
    pitchSw.setAttribute('aria-checked', String(pitch));
    info.textContent = Math.abs(c.rate - 1) < 0.005 ? (c.reverb > 0 ? T('Темп и тон как в оригинале, добавлена реверберация.') : T('Звучит как в оригинале.'))
      : (pitch ? T(semis > 0 ? 'Тон выше на {n} полутона. ' : 'Тон ниже на {n} полутона. ', { n: Math.abs(semis).toFixed(1).replace('.', DS) }) : T('Тон не меняется, меняется только темп. ')) + T('Трек будет идти {a} вместо {b}.', { a: fmtTime(dur / c.rate), b: fmtTime(dur) });
    const act = FX_PRESETS.findIndex(([, p]) => Math.abs(p.rate - c.rate) < 0.005 && Math.abs(p.reverb - (c.reverb || 0)) < 0.01);
    [...chips.children].forEach((b, i) => b.classList.toggle('on', i === act));
  };
  paint();
  return h('div', { class: 'fx-ctl' },
    h('div', { class: 'pop-note soft' }, T('Действует только на этот трек. Остальные играют как обычно.')),
    chips,
    h('div', { class: 'pop-row' }, h('label', {}, T('Скорость')), rate, rateVal),
    h('div', { class: 'pop-row' }, h('label', {}, T('Реверберация')), rev, revVal),
    h('div', { class: 'pop-row' }, h('label', { title: T('Включено: как в speed up и nightcore, голос выше при ускорении и ниже при замедлении. Выключено: меняется только темп.') }, T('Менять тон вместе со скоростью')), h('span', { class: 'sp' }), pitchSw),
    info, h('div', { class: 'pop-row end' }, reset));
}

function buildFx() {
  const t = S.cur; if (!t) return;
  fxEl.replaceChildren(
    h('header', {}, h('span', {}, T('Скорость трека')), h('span', { class: 'hd-r' }, h('button', { class: 'icon-btn sm', 'aria-label': T('Закрыть'), html: icon('close'), onclick: () => toggleFx(false) }))),
    h('div', { class: 'pop-track' }, t.title), fxControls(t));
}
bus.on('track', () => {
  if (fxEl && fxEl.classList.contains('open')) { if (S.cur) buildFx(); else toggleFx(false); }
  if (eqUi) eqUi.paint();  // у нового трека может быть свой эквалайзер
});

// Из меню трека: окно с теми же настройками для любого трека библиотеки
export function openFxModal(t) {
  modal({ title: T('Скорость трека'), wide: false, body: [h('div', { class: 'pop-track' }, t.title), fxControls(t)], actions: [{ label: T('Готово'), primary: true }] });
}


// ================================================================ пространство: ширина, эхо, звук по кругу
export const SP_PRESETS = [
  ['off', T('Выкл'), { width: 0, echo: 0, orbit: 0, place: false }],
  ['wide', T('Широкая сцена'), { width: 0.7, echo: 0, orbit: 0 }],
  ['8d', T('8D (по кругу)'), { width: 0.25, echo: 0, orbit: 0.9, orbitSec: 8 }],
  ['echo', T('Эхо в горах'), { width: 0.2, echo: 0.5, echoTime: 0.45, orbit: 0 }],
  ['hall', T('Стадион'), { width: 0.6, echo: 0.3, echoTime: 0.22, orbit: 0 }],
  ['space', T('Космос'), { width: 0.8, echo: 0.35, echoTime: 0.6, orbit: 0.5, orbitSec: 14 }],
];
const SP_SETTING = { width: 'spWidth', echo: 'spEcho', echoTime: 'spEchoTime', orbit: 'spOrbit', orbitSec: 'spOrbitSec', place: 'spPlace', x: 'spX', z: 'spZ' };

export function toggleSp(force) {
  const on = force == null ? !spEl.classList.contains('open') : force;
  if (on) { setOpen(eqEl, '#b-eq', false); setOpen(fxEl, '#b-fx', false); buildSp(); }
  setOpen(spEl, '#b-sp', on);
}

// изменения идут в общий набор (настройки) или в трек, если у него своё пространство
function spSet(p) {
  const t = S.cur;
  if (fx.spaceOwn() && t) {
    const next = normalizeFx({ ...t.fx, space: { ...t.fx.space, ...p } });
    updateTrack(t.id, { fx: next }, false); saveFx(t.id, next); fx.setTrack(t); refreshRows();
  } else {
    const patch = {}; for (const k in p) patch[SP_SETTING[k]] = p[k];
    setCfg(patch); fx.applySpace();
  }
  if (spUi) spUi.paint(); paintChip();
}

function spOwn(own) {
  const t = S.cur; if (!t || own === fx.spaceOwn()) return;
  const cur = fx.spaceState();
  const space = own ? { width: cur.width, echo: cur.echo, echoTime: cur.echoTime, orbit: cur.orbit, orbitSec: cur.orbitSec, place: cur.place, x: cur.x, z: cur.z } : undefined;
  if (own && cur.width + cur.echo + cur.orbit < 0.01 && !cur.place) space.width = 0.01;  // чтобы трек получил своё пространство, даже если сейчас всё выключено
  const next = normalizeFx({ ...(t.fx || { rate: 1, pitch: true, reverb: 0 }), space });
  updateTrack(t.id, { fx: next }, false); saveFx(t.id, next); fx.setTrack(t); refreshRows();
  toast(own ? T('Пространство сохранено для трека «{title}»', { title: t.title }) : T('У трека снова общее пространство'), own ? 'ok' : '');
  if (spUi) spUi.paint(); paintChip();
}

function slider(label, min, max, step, get, put, fmt, title) {
  const inp = h('input', { type: 'range', min, max, step, 'aria-label': label });
  const val = h('span', { class: 'val' });
  inp.addEventListener('input', () => put(Number(inp.value)));
  const row = h('div', { class: 'pop-row' }, h('label', title ? { title } : {}, label), inp, val);
  return { row, paint: () => { const v = get(); inp.value = String(v); inp.style.setProperty('--p', ((v - min) / (max - min)) * 100 + '%'); val.textContent = fmt(v); } };
}

function buildSp() {
  const scope = h('div', { class: 'seg eq-scope', role: 'group', 'aria-label': T('Для каких треков') },
    h('button', { type: 'button', dataset: { v: 'all' }, onclick: () => spOwn(false) }, T('Для всех треков')),
    h('button', { type: 'button', dataset: { v: 'own' }, onclick: () => spOwn(true) }, T('Только для этого трека')));
  const note = h('div', { class: 'pop-note soft' });
  const pct = (v) => (v > 0.005 ? Math.round(v * 100) + '%' : T('выкл'));
  const S_ = () => fx.spaceState();
  const rows = [
    slider(T('Пространственный звук'), 0, 1, 0.01, () => S_().width, (v) => spSet({ width: v }), pct, T('Стерео шире: звук выходит за пределы колонок или наушников. На моно-записях почти не слышно.')),
    slider(T('Эхо'), 0, 1, 0.01, () => S_().echo, (v) => spSet({ echo: v }), pct, T('Затухающие повторы звука')),
    slider(T('Задержка эха'), 0.05, 1, 0.01, () => S_().echoTime, (v) => spSet({ echoTime: v }), (v) => Math.round(v * 1000) + T(' мс')),
    slider(T('Звук по кругу (8D)'), 0, 1, 0.01, () => S_().orbit, (v) => spSet({ orbit: v }), pct, T('Звук вращается вокруг головы. Лучше всего слышно в наушниках.')),
    slider(T('Один круг за'), 2, 30, 0.5, () => S_().orbitSec, (v) => spSet({ orbitSec: v }), (v) => String(v).replace('.', DS) + T(' с')),
  ];
  const pad = sourcePad();
  const chips = h('div', { class: 'chips' });
  SP_PRESETS.forEach(([k, name, p]) => chips.append(h('button', { type: 'button', class: 'chip-btn', dataset: { k }, onclick: () => spSet({ echoTime: 0.32, orbitSec: 8, ...p }) }, name)));
  spEl.replaceChildren(
    h('header', {}, h('span', {}, T('Пространство')), h('span', { class: 'hd-r' }, h('button', { class: 'icon-btn sm', 'aria-label': T('Закрыть'), html: icon('close'), onclick: () => toggleSp(false) }))),
    scope, note, ...rows.map((r) => r.row),
    pad.el,
    h('div', { class: 'pop-note soft' }, T('Пространственный звук слышен только в наушниках: динамики телефона стоят рядом, и разница между каналами пропадает. Звук по кругу в динамиках слышен как плавный переход слева направо.')),
    h('div', { class: 'pop-h' }, T('Готовые варианты')), chips);
  const paint = () => {
    const c = fx.spaceState(), t = S.cur;
    [...scope.children].forEach((b) => { b.classList.toggle('on', (b.dataset.v === 'own') === c.own); b.disabled = !t && b.dataset.v === 'own'; });
    note.textContent = c.own ? T('Сохранено у трека «{title}»: включится само, когда он заиграет. У остальных треков общее пространство.', { title: t ? t.title : '' })
      : T('Общая настройка. Треки со своим пространством играют со своим.');
    rows.forEach((r) => r.paint());
    pad.paint();
    const act = SP_PRESETS.find(([, , p]) => Math.abs((p.width || 0) - c.width) < 0.02 && Math.abs((p.echo || 0) - c.echo) < 0.02 && Math.abs((p.orbit || 0) - c.orbit) < 0.02 && (p.place !== false || !c.place));
    [...chips.children].forEach((b) => b.classList.toggle('on', !!act && b.dataset.k === act[0]));
    spEl.classList.toggle('off', !fx.spaceActive());
  };
  spUi = { paint };
  paint();
}
bus.on('track', () => { if (spUi) spUi.paint(); });

// ---- источник звука: точка вокруг головы. Тяните точку — звук будет слышен оттуда. При «по кругу» точка бежит по окружности.
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
function sourcePad() {
  const svg = svgEl('svg', { viewBox: '-1.25 -1.25 2.5 2.5', class: 'sp-pad', role: 'slider', 'aria-label': T('Положение источника звука') });
  const ring = svgEl('circle', { cx: 0, cy: 0, r: 1, class: 'sp-ring' });
  const path = svgEl('circle', { cx: 0, cy: 0, r: 0.68, class: 'sp-path' });
  const cross = svgEl('path', { d: 'M-1 0H1M0 -1V1', class: 'sp-cross' });
  const head = svgEl('g', { class: 'sp-head' });
  head.append(svgEl('path', { d: 'M-.07 -.17L0 -.27L.07 -.17Z' }), svgEl('circle', { cx: 0, cy: 0, r: 0.17 }), svgEl('rect', { x: -0.21, y: -0.06, width: 0.05, height: 0.12, rx: 0.02 }), svgEl('rect', { x: 0.16, y: -0.06, width: 0.05, height: 0.12, rx: 0.02 }));
  const trail = svgEl('circle', { cx: 0, cy: -0.7, r: 0.16, class: 'sp-glow' });
  const dot = svgEl('circle', { cx: 0, cy: -0.7, r: 0.085, class: 'sp-dot' });
  const lbl = (x, y, t) => { const e = svgEl('text', { x, y, class: 'sp-lbl', 'text-anchor': 'middle', 'dominant-baseline': 'middle' }); e.textContent = t; return e; };
  svg.append(ring, cross, path, head, trail, dot, lbl(0, -1.13, T('спереди')), lbl(0, 1.14, T('сзади')), lbl(-1.15, 0, T('Л')), lbl(1.15, 0, T('П')));
  const place = h('button', { type: 'button', class: 'switch', role: 'switch' });
  const center = h('button', { type: 'button', class: 'btn sm', html: icon('target') + T('По центру') });
  const info = h('div', { class: 'pop-note soft sp-info' });
  const el = h('div', { class: 'sp-src' }, h('div', { class: 'pop-h' }, T('Источник звука')),
    h('div', { class: 'sp-src-in' }, svg, h('div', { class: 'sp-side' },
      h('label', { class: 'sp-sw' }, place, h('span', {}, T('Своё положение'))), info, center)));
  const at = (e) => {
    const r = svg.getBoundingClientRect(), k = 2.5 / r.width;
    let x = (e.clientX - r.left) * k - 1.25, z = (e.clientY - r.top) * k - 1.25;
    const d = Math.hypot(x, z); if (d > 1) { x /= d; z /= d; }
    return { x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100 };
  };
  let drag = false;
  svg.addEventListener('pointerdown', (e) => { drag = true; svg.setPointerCapture(e.pointerId); spSet({ place: true, ...at(e) }); });
  svg.addEventListener('pointermove', (e) => { if (drag) spSet({ place: true, ...at(e) }); });
  svg.addEventListener('pointerup', () => { drag = false; });
  svg.addEventListener('keydown', (e) => {
    const s = fx.spaceState(), d = 0.08, m = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
    if (!m) return; e.preventDefault();
    spSet({ place: true, x: clamp(s.x + m[0], -1, 1), z: clamp(s.z + m[1], -1, 1) });
  });
  svg.setAttribute('tabindex', '0');
  place.addEventListener('click', () => spSet({ place: !fx.spaceState().place }));
  center.addEventListener('click', () => spSet({ place: false }));
  let raf = 0;
  const draw = () => {
    raf = 0;
    const s = fx.spaceState(), p = fx.sourceNow(), orbit = s.orbit > 0.005;
    dot.setAttribute('cx', p.x.toFixed(3)); dot.setAttribute('cy', p.z.toFixed(3));
    trail.setAttribute('cx', p.x.toFixed(3)); trail.setAttribute('cy', p.z.toFixed(3));
    path.setAttribute('r', fx.orbitRadius(s).toFixed(3));
    svg.classList.toggle('orbit', orbit); svg.classList.toggle('placed', s.place);
    // пока звук идёт по кругу, точка бежит вместе с ним (только пока панель открыта)
    if (orbit && spEl.classList.contains('open') && !document.hidden) raf = requestAnimationFrame(draw);
  };
  const paint = () => {
    const s = fx.spaceState();
    place.setAttribute('aria-checked', String(s.place));
    const side = Math.abs(s.x) < 0.15 ? '' : s.x < 0 ? T('слева') : T('справа'), fb = Math.abs(s.z) < 0.15 ? '' : s.z < 0 ? T('спереди') : T('сзади');
    info.textContent = s.orbit > 0.005 ? (s.place ? T('Звук идёт по кругу на расстоянии точки. Тяните точку ближе или дальше.') : T('Звук идёт по кругу. Тяните точку, чтобы поменять радиус.'))
      : s.place ? ([fb, side].filter(Boolean).length ? T('Звук слышен {where}.', { where: [fb, side].filter(Boolean).join(T(' и ')) }) : T('Звук слышен прямо из центра.')) : T('Нажмите на схему или тяните точку: звук будет слышен оттуда.');
    if (!raf) draw();
  };
  return { el, paint };
}
