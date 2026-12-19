// Всё, что нужно только на телефоне:
//  - связь с Android: уведомление и экран блокировки (плагин PulsarMedia), кнопка «Назад», цвет значков строки состояния;
//  - раскладка для узкого экрана: вкладки внизу, мини-плеер, «Сейчас играет» на весь экран с переключением обложка/текст,
//    затемнение под выезжающими снизу панелями, жесты (смахнуть плеер вверх/вниз, листать текст пальцем).
// Стили к этому — в css/mobile.css. Раскладка включается по ширине экрана (до 760 px), на планшете остаётся компьютерная.
import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { App } from '@capacitor/app';
import * as player from './player.js';
import { audio } from './player.js';
import { artistOf } from './store.js';
import { $, h, icon, bus } from './util.js';
import { closeMenu } from './ui.js';
import * as lyrics from './lyrics.js';
import * as viz from './viz.js';
import * as fxpanel from './fxpanel.js';
import * as theme from './theme.js';
import { toggleJobs } from './jobs.js';
import * as api from './api.js';
import { mountWave } from './record.js';
import { t as T } from './i18n.js';

const native = Capacitor.isNativePlatform();
const phone = matchMedia('(max-width: 760px)');
const body = document.body;

/* global __PULSAR_DEBUG__ */
if (typeof __PULSAR_DEBUG__ !== 'undefined' && __PULSAR_DEBUG__) window.pulsarDebug = { player, audio, api };
const Media = registerPlugin('PulsarMedia');
// Заставка с логотипом держится, пока интерфейс не отрисован: настройки пришли (конец загрузки) и прошёл кадр
let splashSent = false;
if (native) bus.on('settings-applied', splashDone);
function splashDone() {
  if (splashSent) return;
  splashSent = true;
  // два кадра и запас: WebView показывает отрисованное не сразу
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => Media.ready().catch(() => {}), 150)));
}

// ---------------------------------------------------------------- уведомление и экран блокировки
let cur = null;
let stopped = true;

function send(extra = {}) {
  if (!native || !cur) return;
  stopped = false;
  Media.update({
    playing: player.isPlaying(),
    position: audio.currentTime || 0,
    duration: isFinite(audio.duration) ? audio.duration : cur.duration || 0,
    rate: audio.playbackRate || 1,
    ...extra,
  }).catch(() => {});
}

function onTrack(t) {
  cur = t;
  if (!native) return;
  if (!t) {
    if (!stopped) { stopped = true; Media.stop().catch(() => {}); }
    return;
  }
  send({ title: t.title, artist: artistOf(t), album: t.album || '', artwork: artOf(t), position: 0 });
}
// картинка уведомления — файл в памяти приложения; у трека без скачивания он появляется вместе со звуком
const artOf = (t) => (!t.cover ? '' : !t.remote ? `covers/${t.id}.jpg` : api.audioUrl(t.id) ? api.previewArt(t) : '');

if (native) {
  bus.on('track', onTrack);
  // обложку ужали уже после начала трека: обновим картинку
  bus.on('cover-ready', (id) => { if (cur && cur.id === id) send({ artwork: `covers/${id}.jpg` }); });
  bus.on('remote-ready', (t) => { if (cur === t) send({ artwork: artOf(t) }); });
  bus.on('state', () => send());   // пока трек загружается, событий у самого звука нет
  for (const ev of ['play', 'pause', 'seeked', 'ratechange', 'durationchange', 'ended']) audio.addEventListener(ev, () => send());

  Media.addListener('action', ({ action, position }) => {
    if (action === 'play') { if (!player.isPlaying()) player.toggle(); }
    else if (action === 'pause') { if (player.isPlaying()) player.toggle(); }
    else if (action === 'next') player.next();
    else if (action === 'prev') player.prev();
    else if (action === 'seek' && typeof position === 'number') { player.seek(position); send(); }
  });

  // значки строки состояния: светлые на тёмной теме, тёмные на светлой
  const paintBars = () => {
    const light = document.documentElement.dataset.light === '1';
    SystemBars.setStyle({ style: light ? SystemBarsStyle.Light : SystemBarsStyle.Dark }).catch(() => {});
  };
  new MutationObserver(paintBars).observe(document.documentElement, { attributes: true, attributeFilter: ['data-light'] });
  paintBars();
}

// ---------------------------------------------------------------- вкладки внизу
const TABS = [['library', 'home', T('Главная')], ['wave', 'radio', T('Волна')], ['sc', 'search', T('Поиск')], ['playlists', 'list', T('Плейлисты')], ['favs', 'heart', T('Любимые')]];
const routeNow = () => (location.hash.slice(2) || 'library').split('?')[0];
const tabOf = (r) => (r.startsWith('pl/') ? 'playlists' : /^(artist|scset)\//.test(r) ? 'sc' : r === 'stats' ? 'library' : r);

const tabs = h('nav', { id: 'm-tabs', 'aria-label': T('Разделы') });
for (const [route, ic, label] of TABS) {
  const b = h('button', { class: 'm-tab', type: 'button', dataset: { route }, html: `<i>${icon(ic)}</i><span></span>` });
  b.lastChild.textContent = label;
  b.addEventListener('click', () => {
    // повторное нажатие на открытую вкладку возвращает список наверх
    if (routeNow() === route) $('#view').scrollTo({ top: 0, behavior: 'smooth' });
    else location.hash = '#/' + route;
  });
  tabs.append(b);
}
document.body.append(tabs);
function markTabs() {
  const t = tabOf(routeNow());
  for (const b of tabs.children) {
    const on = b.dataset.route === t;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
}
window.addEventListener('hashchange', markTabs);
markTabs();

// ---------------------------------------------------------------- верхняя строка
// Боковой панели на телефоне нет: её кнопки «Загрузки» и «Настройки» переезжают вправо к поиску,
// а слева, где нет поиска (SoundCloud, плейлисты), стоит название приложения.
const brand = $('#side .brand').cloneNode(true);
brand.classList.add('m-brand');
brand.removeAttribute('title');
$('#top').prepend(brand);
const jobsBtn = $('#jobs-btn'), setBtn = $('#settings-btn'), sideFoot = $('#side .side-foot');
const search = $('#search'), searchHint = search.placeholder;
function arrange() {
  if (phone.matches) $('#top-actions').append(jobsBtn, setBtn);
  else sideFoot.append(jobsBtn, setBtn);
  search.placeholder = phone.matches ? T('Найти в библиотеке') : searchHint;   // полная подсказка не влезает в узкое поле
}
phone.addEventListener('change', arrange);
arrange();

// Главная: под значками сразу пластинка, поэтому поиск спрятан за значком слева, рядом статистика.
const iconBtn = (ic, label, onclick) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, html: icon(ic), onclick });
$('#top').prepend(h('div', { class: 'm-top' },
  iconBtn('search', T('Найти в библиотеке'), () => { setSearch(true); search.focus(); }),
  iconBtn('stats', T('Статистика'), () => { location.hash = '#/stats'; })));
const setSearch = (on) => body.classList.toggle('m-search', on);
const syncSearch = () => setSearch(!!search.value || document.activeElement === search);
search.addEventListener('input', syncSearch);
search.addEventListener('blur', () => setTimeout(syncSearch, 150));   // кнопка очистки успевает вернуть фокус
const view = $('#view');
const syncTop = () => body.classList.toggle('m-scrolled', view.scrollTop > 24);
view.addEventListener('scroll', syncTop, { passive: true });
function syncHome() { body.classList.toggle('m-home', routeNow() === 'library'); syncSearch(); syncTop(); }
window.addEventListener('hashchange', syncHome);
syncHome();

// ---------------------------------------------------------------- клавиатура
// Окно сжимается, когда выезжает клавиатура: тогда вкладки и мини-плеер прячутся (класс m-kb).
let fullH = innerHeight;
addEventListener('resize', () => {
  fullH = Math.max(fullH, innerHeight);
  body.classList.toggle('m-kb', innerHeight < fullH * 0.8);
});

// ---------------------------------------------------------------- мини-плеер
const bar = $('#bar');
body.classList.add('m-idle');   // пока ничего не выбрано, мини-плеер не занимает место
bus.on('track', (t) => body.classList.toggle('m-idle', !t));
const miniWave = h('canvas', { id: 'mini-wave', 'aria-hidden': 'true' });   // прогресс: маленькая полоса по громкости трека
$('#bar .now').after(miniWave);
mountWave(miniWave, { step: 4, bar: 2 });

// ---------------------------------------------------------------- «Сейчас играет»: обложка или текст
const np = $('#np');
np.append(h('div', { id: 'np-label' }, T('Сейчас играет')));
const lyBtn = $('#b-lyrics');
lyBtn.setAttribute('title', T('Текст песни'));
let lyMode = false;
function setLyMode(on) {
  lyMode = on;
  body.classList.toggle('m-ly', on);
  lyBtn.classList.toggle('on', on);
  requestAnimationFrame(() => {
    viz.sizeCanvases();
    if (!on) viz.fitNP();
    syncLyLine(true);
    lyrics.replay();
  });
}

// Пока показана обложка, текст песни выплывает из-под неё, а текущая строка стоит в полосе под обложкой.
// Текст есть, только когда строки идут по времени: нет текста, он ещё грузится или у него нет таймингов — не показываем
// (о тексте без таймингов предупреждает плашка lyrics.js в углу экрана).
const band = h('div', { id: 'm-ly-band' });
$('.np-cover-wrap').after(band);
const lyV = $('#ly-view');
let lineNow = '';
const vizSlots = [$('#scope-wrap'), $('#bars')];
function syncLyLine(force) {
  let val = '', cut = '', top = '';
  if (phone.matches && !lyMode && band.offsetParent) {
    const vr = lyV.getBoundingClientRect(), br = band.getBoundingClientRect();
    if (vr.height > 0) val = ((br.top + br.height / 2 - vr.top) / vr.height).toFixed(3);
    // выше нижнего края обложки текста не видно: по бокам торчали бы обрезки букв
    if (vr.height > 0) top = Math.round(band.previousElementSibling.getBoundingClientRect().bottom - vr.top) + 'px';
    // под полосой визуализатора текст гаснет, чтобы строки не ложились на волну и столбики
    const slot = vizSlots.find((el) => el && el.offsetParent && el.getBoundingClientRect().height > 0);
    if (slot && vr.height > 0) cut = Math.round(slot.getBoundingClientRect().top - vr.top) + 'px';
  }
  if (top) lyV.style.setProperty('--ly-top', top); else lyV.style.removeProperty('--ly-top');
  if (cut) lyV.style.setProperty('--ly-cut', cut); else lyV.style.removeProperty('--ly-cut');
  if (val === lineNow && !force) return;
  lineNow = val;
  if (val) lyV.style.setProperty('--ly-line', val); else lyV.style.removeProperty('--ly-line');
  lyrics.relayout();
}
function syncFlow() {
  const L = lyrics.LY;
  const flow = !np.classList.contains('np-solo') && L.lines.length > 0 && !L.loading && !L.searching
    && !(L.kind === 'plain' && !theme.current().lyricsPlain);
  if (flow === body.classList.contains('m-lyflow')) return;
  body.classList.toggle('m-lyflow', flow);
  requestAnimationFrame(() => { viz.fitNP(); syncLyLine(true); });
}
new MutationObserver(syncFlow).observe($('#ly'), { childList: true });
// полоса сдвигается вместе с обложкой, когда меняется её размер
if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => requestAnimationFrame(() => syncLyLine(false)));
  for (const el of [band, lyV, $('.np-cover-wrap')]) ro.observe(el);
}
// на телефоне кнопка с микрофоном на открытом экране переключает обложку и текст, а не закрывает экран
lyBtn.addEventListener('click', (e) => {
  if (!phone.matches || !np.classList.contains('open')) return;
  e.stopImmediatePropagation();
  setLyMode(!lyMode);
}, true);
// при открытии экрана кнопка подсвечивается, только если показан текст
new MutationObserver(() => { syncFlow(); if (phone.matches) lyBtn.classList.toggle('on', np.classList.contains('open') && lyMode); })
  .observe(np, { attributes: true, attributeFilter: ['class'] });

// ---------------------------------------------------------------- жесты
// Вертикальное движение пальца: start решает, брать ли касание; move получает смещение, end — итог и скорость.
function drag(el, { start, move, end }) {
  let id = null, x0 = 0, y0 = 0, t0 = 0, dy = 0, live = false, swallow = false;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !phone.matches || id !== null || !start(e)) return;
    id = e.pointerId; x0 = e.clientX; y0 = e.clientY; t0 = performance.now(); dy = 0; live = false;
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - x0;
    dy = e.clientY - y0;
    if (!live) {
      if (Math.abs(dy) < 10 || Math.abs(dx) > Math.abs(dy)) return;
      live = true;
      el.setPointerCapture(id);
    }
    move(dy, e);
  });
  const fin = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    // занятый браузер может слить промежуточные движения в одно или пропустить их: досчитываем по точке отпускания
    if (e.type === 'pointerup') {
      const dx = e.clientX - x0, ddy = e.clientY - y0;
      if (live || (Math.abs(ddy) >= 10 && Math.abs(ddy) > Math.abs(dx))) { dy = ddy; live = true; move(dy, e); }
    }
    if (!live) return;
    live = false;
    end(dy, dy / Math.max(1, performance.now() - t0));
    // нажатие, которое браузер пришлёт после отпускания пальца, глотаем; нажатия из end() уже прошли
    swallow = true;
    setTimeout(() => { swallow = false; }, 0);
  };
  el.addEventListener('pointerup', fin);
  el.addEventListener('pointercancel', fin);
  // после перетаскивания касание не должно сработать как нажатие
  el.addEventListener('click', (e) => { if (swallow) { e.stopPropagation(); e.preventDefault(); } }, true);
}

// мини-плеер: смахнуть вверх — открыть экран «Сейчас играет»
drag(bar, {
  start: () => !body.classList.contains('np-open'),
  move: (dy) => { bar.style.transition = 'none'; bar.style.transform = `translateY(${Math.min(0, dy) * 0.3}px)`; },
  end: (dy, v) => {
    bar.style.transition = ''; bar.style.transform = '';
    if (dy < -36 || v < -0.45) $('#bar-txt').click();
  },
});

// экран «Сейчас играет»: смахнуть вниз — свернуть (за обложку, за верх экрана или за название внизу);
// на тексте песни палец листает строки
const lyView = $('#ly-view');
let lyDrag = false, lyLast = 0;
const npGesture = {
  start: (e) => {
    if (!np.classList.contains('open') || e.target.closest('button, input, a, select, .seek')) return false;
    lyDrag = lyMode && lyView.contains(e.target);
    lyLast = 0;
    return true;
  },
  move: (dy) => {
    if (lyDrag) {   // листаем текст тем же способом, что колесо мыши
      const step = lyLast - dy;
      lyLast = dy;
      $('#ly').style.transition = 'none';
      lyView.dispatchEvent(new WheelEvent('wheel', { deltaY: step, cancelable: true }));
      return;
    }
    const y = Math.max(0, dy);
    for (const el of [np, bar]) { el.style.transition = 'none'; el.style.transform = `translateY(${y}px)`; }
    np.style.opacity = String(1 - Math.min(0.4, y / 900));
  },
  end: (dy, v) => {
    if (lyDrag) { lyDrag = false; $('#ly').style.transition = ''; return; }
    const close = dy > 110 || (dy > 30 && v > 0.55);
    np.style.transition = ''; np.style.transform = ''; np.style.opacity = '';
    if (close) { bar.style.transition = ''; bar.style.transform = ''; $('#np-close').click(); return; }
    bar.style.transition = 'transform .35s cubic-bezier(.22, 1, .36, 1)'; bar.style.transform = '';
    setTimeout(() => { bar.style.transition = ''; }, 400);
  },
};
drag(np, npGesture);
drag(bar, npGesture);   // у мини-плеера своя проверка в start, так что жесты не путаются

// ---------------------------------------------------------------- выезжающие снизу панели
// Очередь, эквалайзер, скорость, пространство и загрузки на телефоне — панели снизу поверх затемнения.
// Касание по затемнению закрывает панель. Затемнение убирается чуть позже панели, чтобы то же касание
// не нажало кнопку, которая окажется под пальцем.
const SHEETS = ['#queue', '#jobs-pop', '#eq-pop', '#fx-pop', '#sp-pop'];
const scrim = h('div', { id: 'm-scrim' });
document.body.append(scrim);
const anySheet = () => SHEETS.some((s) => { const el = $(s); return el && el.classList.contains('open'); });
let scrimTimer = 0;
function syncScrim() {
  clearTimeout(scrimTimer);
  if (phone.matches && anySheet()) body.classList.add('m-sheet');
  else scrimTimer = setTimeout(() => body.classList.remove('m-sheet'), 280);
}
function closeSheets() {
  if ($('#queue').classList.contains('open')) $('#q-close').click();
  toggleJobs(false);
  fxpanel.toggleEq(false); fxpanel.toggleFx(false); fxpanel.toggleSp(false);
}
scrim.addEventListener('click', closeSheets);
// панели эквалайзера и скорости создаются при запуске интерфейса, сразу после этого модуля
setTimeout(() => {
  const mo = new MutationObserver(syncScrim);
  for (const s of SHEETS) { const el = $(s); if (el) mo.observe(el, { attributes: true, attributeFilter: ['class'] }); }
});

// ---------------------------------------------------------------- «Назад»
// Сначала закрываем самое верхнее (меню, окно, панель, настройки, экран плеера), потом шаг назад по разделам,
// а с главной сворачиваемся, не останавливая музыку.
const isOpen = (s) => !!document.querySelector(s);
function escape() {
  (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}
function goBack() {
  if (isOpen('.menu')) { closeMenu(); return true; }
  if (isOpen('#modal-root.open')) { escape(); return true; }
  if (anySheet()) { closeSheets(); return true; }
  if (isOpen('#settings.open') || isOpen('#np.open') || isOpen('#side.open')) { escape(); return true; }
  const r = routeNow();
  if (r === 'library' && body.classList.contains('m-search')) { $('#search-clear').click(); search.blur(); setSearch(false); return true; }
  if (r.startsWith('pl/')) { location.replace('#/playlists'); return true; }
  // профиль и альбом открывают из поиска, волны или друг из друга: возвращаемся туда, откуда пришли
  if (/^(artist|scset)\//.test(r)) { if (history.length > 1) history.back(); else location.replace('#/sc'); return true; }
  if (r !== 'library') { location.replace('#/library'); return true; }
  return false;
}
if (native) App.addListener('backButton', () => { if (!goBack()) App.minimizeApp(); });
