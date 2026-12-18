// Динамический островок. В караоке — часы и дата рядом с кнопкой «Свернуть». Когда караоке закрыто,
// островок переезжает вверх по центру и показывает обложку и название; по нажатию раскрывается
// в мини-текст (прошлая, текущая и следующая строки) или открывает караоке. Вид «Только текущая строка»
// не раскрывается: обложка, название и строка, которая звучит сейчас.
import { S, artistOf } from './store.js';
import { coverUrl } from './api.js';
import * as player from './player.js';
import * as lyrics from './lyrics.js';
import { current, isLow } from './theme.js';
import { h, icon, bus, hashColor, clamp } from './util.js';
import { t as T, weekdayLabel, dateLabel } from './i18n.js';

let el = null, inner = null, ctx = { openNP: () => {}, isNPOpen: () => false };
let mode = 'off', expanded = false, shownKey = '', timer = 0;

// ---- сеть и батарея для верхней панели. Сила Wi-Fi браузеру недоступна: показываем, есть ли связь и насколько
// она быстрая (navigator.connection). Батарея — Battery API (Chrome, Edge); у компьютера без батареи значок прячется.
const NET = { on: navigator.onLine, bars: 3, info: '' };
function readNet() {
  const cn = navigator.connection;
  NET.on = navigator.onLine;
  NET.bars = !cn ? 3 : ({ 'slow-2g': 1, '2g': 1, '3g': 2, '4g': 3 }[cn.effectiveType] || 3);
  NET.info = !NET.on ? T('Нет сети') : cn && cn.downlink ? T('В сети, около {n} Мбит/с', { n: cn.downlink }) : T('В сети');
  paintStatus();
}
window.addEventListener('online', readNet); window.addEventListener('offline', readNet);
if (navigator.connection && navigator.connection.addEventListener) navigator.connection.addEventListener('change', readNet);
const BAT = { ok: false, level: 1, charging: false };
export const batterySupported = () => !!navigator.getBattery;
if (navigator.getBattery) {
  navigator.getBattery().then((b) => {
    const read = () => {
      // Ноутбук на зарядке со 100% и компьютер без батареи сообщают одно и то же («заряжается, 100%»), отличить нельзя.
      // Раньше такой значок прятался — и пропадал у заряженного ноутбука. Теперь показывается всегда, когда браузер даёт данные.
      BAT.ok = true;
      BAT.level = b.level; BAT.charging = b.charging; paintStatus();
    };
    b.addEventListener('levelchange', read); b.addEventListener('chargingchange', read); read();
  }).catch(() => {});
}
const WIFI = (bars, on) => `<svg class="i sb-ic" viewBox="0 0 24 24" aria-hidden="true">${[[0, 'M12 18.5h.01'], [1, 'M9 15.2a4.5 4.5 0 016 0'], [2, 'M6 12a8.5 8.5 0 0112 0'], [3, 'M3 8.8a12.7 12.7 0 0118 0']]
  .map(([k, d]) => `<path d="${d}" opacity="${on && k <= bars ? 1 : 0.28}"/>`).join('')}${on ? '' : '<path d="M4 4l16 16"/>'}</svg>`;
const BATT = (lvl, ch) => `<svg class="i sb-ic bat" viewBox="0 0 28 24" aria-hidden="true"><rect x="2" y="7" width="21" height="10" rx="3"/><path d="M25.5 10.5v3"/>` +
  `<rect class="lvl" x="4" y="9" width="${Math.max(1, Math.round(17 * lvl))}" height="6" rx="1.5" stroke="none" fill="currentColor"/>` +
  (ch ? '<path class="ch" d="M13.5 5.5l-3 6.5h4l-3 6.5" stroke-width="1.6"/>' : '') + '</svg>';

export function wantsLyrics() {
  const c = current();
  return !!(c.island && c.islandMain && (c.islandMode === 'line' || c.islandClick === 'mini'));
}

export function init(o) {
  ctx = { ...ctx, ...o };
  inner = h('div', { class: 'is-in' });
  el = h('div', { id: 'island', class: 'glass', role: 'button', tabindex: '0', 'aria-label': T('Динамический островок') }, inner);
  document.body.append(el);
  el.addEventListener('click', onClick);
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(e); } });
  document.addEventListener('pointerdown', (e) => { if (expanded && !el.contains(e.target)) collapse(); });
  bus.on('np', () => { expanded = false; sync(); });
  bus.on('track', () => sync(true));
  bus.on('track-updated', () => sync(true));
  bus.on('state', paintState);
  bus.on('frame', paintProgress);
  bus.on('ly-line', () => { if (mode === 'track') paintLyrics(); });
  bus.on('lyrics-loaded', () => { if (mode === 'track') paintLyrics(); });
  window.addEventListener('resize', () => fit());
  readNet();
  window.addEventListener('hashchange', () => setTimeout(fit, 60));  // строка поиска есть не на всех экранах: пересчитать
}

function onClick(e) {
  if (mode === 'clock') return;
  const c = current();
  if (e.target.closest('[data-act="play"]')) { player.toggle(); return; }
  if (c.islandMode === 'line' || c.islandClick === 'karaoke') { ctx.openNP(true); return; }
  if (e.target.closest('[data-act="open"]')) { collapse(); ctx.openNP(true); return; }
  expanded = !expanded;
  paint(true);
}
function collapse() { if (!expanded) return; expanded = false; paint(true); }

// какой вид сейчас нужен: часы в караоке, трек на главном экране или ничего
export function sync(force = false) {
  if (!el) return;
  const c = current(), np = ctx.isNPOpen();
  const next = !c.island ? 'off' : np ? (c.islandNP ? 'clock' : 'off') : (c.islandMain && S.cur ? 'track' : 'off');
  if (next !== mode) { mode = next; expanded = false; force = true; }
  document.body.classList.toggle('island-main', mode === 'track');
  el.dataset.mode = mode;
  el.dataset.pos = mode === 'clock' ? (c.islandPosNP || 'tl') : (c.islandPosMain || 'tc');
  el.dataset.size = c.islandSize || 'm';
  el.classList.toggle('no-prog', !c.islandProgress);
  el.classList.toggle('no-eq', !c.islandEq);
  look(c);
  el.hidden = mode === 'off';
  clearInterval(timer);
  if (mode === 'clock') timer = setInterval(tick, 1000);
  if (mode !== 'off') paint(force);
  else shrinkSearch(0);
}

function paint(force) {
  const c = current();
  el.classList.toggle('expanded', expanded);
  el.classList.toggle('line', mode === 'track' && c.islandMode === 'line');
  if (mode === 'clock') {
    shownKey = '';
    inner.replaceChildren(h('b', { class: 'is-time' }), h('span', { class: 'is-date' }), h('span', { class: 'sb-net', role: 'img' }), h('span', { class: 'sb-bat', role: 'img' }));
    el.classList.toggle('plain', !c.sbBg);
    tick(); paintStatus(); fit(); return;
  }
  el.classList.remove('plain');
  const t = S.cur; if (!t) return;
  const key = [t.id, t.title, t.artist, t.cover, c.islandMode, expanded].join('|');
  if (key === shownKey && !force) return;
  shownKey = key;
  const cov = h('div', { class: 'cover is-cover', style: { '--cv': hashColor(t.sc_id || t.id) } });
  if (t.cover >= 2) { const img = new Image(); img.alt = ''; img.decoding = 'async'; if (t.remote) img.referrerPolicy = 'no-referrer'; img.onload = () => img.classList.add('ready'); img.src = coverUrl(t, true); cov.append(img); }
  const eq = h('span', { class: 'is-eq beat', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'));
  const prog = h('i', { class: 'is-prog', 'aria-hidden': 'true' });
  if (c.islandMode === 'line') {
    // строка текста; если текста нет, островок показывает название и исполнителя, а не «Текста нет»
    inner.replaceChildren(cov, h('div', { class: 'is-txt' }, h('span', { class: 'is-sub' }, t.title), h('b', { class: 'is-cur' })), eq);
  } else if (expanded) {
    inner.replaceChildren(
      h('div', { class: 'is-top' }, cov, h('div', { class: 'is-txt' }, h('b', {}, t.title), h('span', {}, artistOf(t))),
        h('button', { class: 'icon-btn sm', type: 'button', dataset: { act: 'play' }, 'aria-label': T('Пауза или играть'), html: icon('play', 'i-play') + icon('pause', 'i-pause') }),
        h('button', { class: 'icon-btn sm', type: 'button', dataset: { act: 'open' }, title: T('Открыть караоке'), 'aria-label': T('Открыть караоке'), html: icon('expand') })),
      h('div', { class: 'is-ly' }, h('p', { class: 'p' }), h('p', { class: 'c' }), h('p', { class: 'n' })));
  } else {
    inner.replaceChildren(cov, h('div', { class: 'is-txt' }, h('b', {}, t.title), h('span', {}, artistOf(t))), eq);
  }
  el.querySelector('.is-prog') || el.append(prog);
  shownP = -1;
  paintState(); paintLyrics(); paintProgress(); fit();
}

// цвет островка: чёрный (как у телефонов), стекло, цвет акцента или свой
const lum = (hex) => { const n = parseInt(hex.slice(1), 16), f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(n >> 16 & 255) + 0.7152 * f(n >> 8 & 255) + 0.0722 * f(n & 255); };
function look(c) {
  const kind = c.islandColor || 'black';
  el.dataset.look = kind;
  const st = el.style;
  if (kind === 'custom' && /^#[0-9a-f]{6}$/i.test(c.islandHex || '')) {
    const light = lum(c.islandHex) > 0.45;
    st.setProperty('--is-bg', c.islandHex); st.setProperty('--is-fg', light ? '#111114' : '#f6f6f8'); st.setProperty('--is-dim', light ? 'rgb(17 17 20 / .6)' : 'rgb(246 246 248 / .62)');
  } else { st.removeProperty('--is-bg'); st.removeProperty('--is-fg'); st.removeProperty('--is-dim'); }
}

// тонкая полоска прогресса по нижнему краю
let shownP = -1;
function paintProgress() {
  if (!el || mode !== 'track' || el.hidden) return;
  const d = player.durationNow(), p = d ? clamp(player.audio.currentTime / d, 0, 1) : 0;
  const k = Math.round(p * 400);
  if (k === shownP) return;
  shownP = k;
  el.style.setProperty('--is-p', (k / 400).toFixed(4));
}

function paintState() { if (el) el.classList.toggle('playing', player.isPlaying()); }

function lineText(i) { const l = lyrics.LY.lines[i]; return l && l.text ? l.text : ''; }
function paintLyrics() {
  if (!el || mode !== 'track') return;
  const idx = lyrics.LY.idx, none = lyrics.LY.kind === 'none' || !lyrics.LY.lines.length;
  const cur = el.querySelector('.is-cur');
  if (cur) {
    const t = S.cur, sub = el.querySelector('.is-sub');
    const txt = none ? (t ? t.title : '') : idx >= 0 ? (lineText(idx) || '♪') : '♪';
    const subTxt = none ? (t ? artistOf(t) : '') : (t ? `${t.title} — ${artistOf(t)}` : '');
    if (sub && sub.textContent !== subTxt) sub.textContent = subTxt;
    if (cur.textContent !== txt) { cur.textContent = txt; cur.classList.remove('in'); void cur.offsetWidth; cur.classList.add('in'); fit(); }
  }
  const ly = el.querySelector('.is-ly');
  if (ly) {
    const [p, c, n] = ly.children;
    if (none) { p.textContent = ''; c.textContent = lyrics.LY.loading ? '…' : T('Без текста'); n.textContent = ''; ly.classList.add('none'); }
    else {
      ly.classList.remove('none');
      const nc = idx >= 0 ? (lineText(idx) || '♪') : '♪';
      if (c.textContent !== nc) {
        p.textContent = idx > 0 ? lineText(idx - 1) : ''; c.textContent = nc; n.textContent = lineText(idx + 1);
        ly.classList.remove('step'); void ly.offsetWidth; ly.classList.add('step');
      }
    }
  }
}

function tick() {
  if (mode !== 'clock') return;
  const c = current(), d = new Date();
  const pad = (v) => String(v).padStart(2, '0');
  let hh = d.getHours(), ampm = '';
  if (c.sbTimeFmt === '12') { ampm = hh < 12 ? ' AM' : ' PM'; hh = hh % 12 || 12; }
  const time = !c.sbTime ? '' : `${c.sbTimeFmt === '12' ? hh : pad(hh)}:${pad(d.getMinutes())}${c.islandSec ? ':' + pad(d.getSeconds()) : ''}${ampm}`;
  const wd = weekdayLabel(d, c.sbWeekday);
  const dt = dateLabel(d, c.sbDate);
  const date = [wd, dt].filter(Boolean).join(c.sbDate === 'short' || !dt || !wd ? ' ' : ', ');
  const tEl = el.querySelector('.is-time'), dEl = el.querySelector('.is-date');
  if (!tEl) return;
  if (tEl.textContent !== time) { tEl.textContent = time; tEl.hidden = !time; }
  if (dEl.textContent !== date) { dEl.textContent = date; dEl.hidden = !date; fit(); }
}

// значки сети и батареи перерисовываются только когда что-то изменилось
let statusKey = '';
function paintStatus() {
  if (!el || mode !== 'clock') return;
  const c = current(), net = el.querySelector('.sb-net'), bat = el.querySelector('.sb-bat');
  if (!net) return;
  const key = [c.sbWifi, NET.on, NET.bars, c.sbBattery, c.sbBatteryPct, BAT.ok, Math.round(BAT.level * 100), BAT.charging].join('|');
  if (key === statusKey && net.childElementCount + bat.childElementCount) return;
  statusKey = key;
  net.hidden = !c.sbWifi;
  if (c.sbWifi) { net.innerHTML = WIFI(NET.bars, NET.on); net.title = NET.info || (NET.on ? T('В сети') : T('Нет сети')); net.setAttribute('aria-label', net.title); }
  bat.hidden = !c.sbBattery || !BAT.ok;
  if (!bat.hidden) {
    const pct = Math.round(BAT.level * 100);
    bat.innerHTML = (c.sbBatteryPct ? `<em>${pct}%</em>` : '') + BATT(BAT.level, BAT.charging);
    bat.classList.toggle('low', pct <= 15 && !BAT.charging);
    bat.title = T('Батарея {p}%', { p: pct }) + (BAT.charging ? T(', заряжается') : ''); bat.setAttribute('aria-label', bat.title);
  }
  fit();
}

// ширина и высота меняются плавно: задаём их явно по размеру содержимого
function fit() {
  if (!el || el.hidden) { shrinkSearch(0); return; }
  requestAnimationFrame(() => {
    const cs = getComputedStyle(el);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const max = window.innerWidth - 24;
    const w = Math.min(max, Math.ceil(inner.scrollWidth + padX));
    el.style.width = w + 'px';
    el.style.height = Math.ceil(inner.scrollHeight + padY) + 'px';
    if (!expanded) shrinkSearch(w);
  });
}

// Строка поиска не должна уходить под островок сверху по центру: её ширина — до левого края островка с зазором.
// Считается по итоговой ширине островка (а не по анимации), раскрытый мини-текст поиск не двигает.
function shrinkSearch(w) {
  const box = document.getElementById('search-box'); if (!box) return;
  const top = mode === 'track' && el && !el.hidden && el.dataset.pos === 'tc' && window.innerWidth > 820;
  if (!top || !w) { if (box.style.maxWidth) box.style.maxWidth = ''; return; }
  if (box.hidden) return;  // на этом экране своя строка поиска; пересчитаем, когда общая снова появится
  const left = box.getBoundingClientRect().left;
  const room = Math.floor(window.innerWidth / 2 - w / 2 - left - 16);
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  box.style.maxWidth = Math.max(140, Math.min(room, 34 * rem)) + 'px';
}

export const probe = () => ({ mode, expanded, hidden: el ? el.hidden : true, text: el ? el.textContent : '', low: isLow() });
