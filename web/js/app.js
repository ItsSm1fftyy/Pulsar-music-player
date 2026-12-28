// Запуск интерфейса: навигация, панель плеера, «Сейчас играет», очередь, настройки, перетаскивание файлов.
import { glide, rectOf } from './glide.js';
import { get, post, upload, coverUrl } from './api.js';
import { S, refresh, updateTrack, artistOf } from './store.js';
import * as player from './player.js';
import { audio } from './player.js';
import * as lyrics from './lyrics.js';
import * as viz from './viz.js';
import * as ambient from './ambient.js';
import * as covers from './covers.js';
import * as audiofx from './audiofx.js';
import * as fxpanel from './fxpanel.js';
import * as lyricsver from './lyricsver.js';
import * as theme from './theme.js';
import * as views from './views.js';
import { initJobs, startPolling, toggleJobs } from './jobs.js';
import * as settings from './settings.js';
import * as browse from './browse.js';
import * as remote from './remote.js';
import * as wallpaper from './wallpaper.js';
import * as island from './island.js';
import * as overlay from './overlay.js';
import * as clip from './clip.js';
import * as npcards from './npcards.js';
import * as beat from './beat.js';
import * as statsPage from './stats.js';
import { modal, confirmBox, closeMenu } from './ui.js';
import { $, $$, h, icon, fmtTime, plural, bus, toast, debounce, initials, hashColor, stillFrame } from './util.js';
import * as record from './record.js';
import { openLabel } from './sources.js';
import { t as T, DS, LANG, resolveLang, translateStatic } from './i18n.js';

const AUDIO_RE = /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|webm)$/i;
let routeNow = 'library';

// Сервер отказал на нажатие в меню или диалоге: показываем причину. Раньше такая ошибка молча уходила в консоль.
window.addEventListener('unhandledrejection', (e) => { if (e.reason && e.reason.api) { e.preventDefault(); toast(e.reason.message, 'err'); } });

// ============================================================ маршруты
export function go(route) {
  if (location.hash === '#/' + route) renderRoute(); else location.hash = '#/' + route;
}

function renderRoute() {
  const raw = location.hash.slice(2) || 'library';
  const [name, qs = ''] = raw.split('?');
  if (name !== routeNow) views.V.colRoute = null;
  routeNow = name;
  $('#side').classList.remove('open');
  const isSC = name === 'sc';
  views.V.query = $('#search').value;
  const own = isSC || name === 'playlists' || name === 'wave' || name === 'stats' || name.startsWith('artist/') || name.startsWith('scset/') || name.startsWith('pl/') || name === 'favs';
  $('#search-box').hidden = own;
  if (isSC) views.showSC(qs);
  else if (name === 'playlists') views.showPlaylists();
  else if (name === 'wave') browse.showWave();
  else if (name === 'stats') statsPage.show();
  else if (name.startsWith('artist/')) browse.showArtist(name.slice(7));
  else if (name.startsWith('scset/')) browse.showSet(name.slice(6));
  else views.showList(name);
  markNav();
}
window.addEventListener('hashchange', renderRoute);

function markNav(instant) {
  $$('.nav-item').forEach((el) => el.classList.toggle('on', el.dataset.route === routeNow || (el.dataset.route === 'playlists' && routeNow.startsWith('pl/')) || (el.dataset.route === 'sc' && (routeNow.startsWith('artist/') || routeNow.startsWith('scset/')))));
  const nav = $('#nav');
  glide(nav, rectOf(nav.querySelector('.nav-item.on')), instant);
}
// панель сменила ширину (подписи, узкий экран) — подложка встаёт на место без анимации
new ResizeObserver(() => markNav(true)).observe($('#nav'));

function navItem(route, ic, label, count) {
  const b = h('button', { class: 'nav-item', dataset: { route }, title: label, 'aria-label': label, onclick: () => go(route), html: icon(ic) });
  b.append(h('span', { class: 'nav-lbl' }, label));
  if (count != null) b.append(h('span', { class: 'count' }, String(count)));
  return b;
}

function renderNav() {
  const nav = $('#nav');
  // узкая панель слева: только значки, подписи — во всплывающих подсказках
  nav.replaceChildren(
    navItem('library', 'home', T('Главная')),
    navItem('wave', 'radio', T('Моя волна')),
    navItem('sc', 'search', T('Поиск')),
    navItem('playlists', 'list', T('Плейлисты'), S.playlists.length || null),
    navItem('favs', 'heart', T('Мне нравится')),
    navItem('stats', 'stats', T('Статистика')));
  markNav();
}

// ============================================================ обложки и подписи
function fillCover(el, t, small) {
  el.style.setProperty('--cv', hashColor(t.id));
  el.replaceChildren(h('span', { class: 'ph' }, initials(t.title)));
  if (t.cover >= 2) {
    const img = new Image(); img.alt = ''; img.decoding = 'async';
    img.onload = () => img.classList.add('ready');
    img.src = coverUrl(t, small);
    el.append(img);
  }
}

function paintTrack(t) {
  const bc = $('#bar-cover'), nc = $('#np-cover');
  if (!t) {
    bc.replaceChildren(); nc.replaceChildren();
    $('#bar-txt b').textContent = T('Ничего не играет'); $('#bar-txt span').textContent = T('Выберите трек в библиотеке');
    $('#np-title').textContent = ''; $('#np-artist').textContent = ''; $('#np-link').hidden = true;
    $('#bar-fav').classList.remove('on'); document.title = 'Velvet Needle'; paintRemote(null);
    theme.setCoverColors(null); paintAmbient(); return;
  }
  fillCover(bc, t, true); fillCover(nc, t, false);
  $('#bar-txt b').textContent = t.title; $('#bar-txt span').textContent = artistOf(t);
  $('#np-title').textContent = t.title; $('#np-artist').textContent = artistOf(t);
  const link = $('#np-link'); link.hidden = !t.sc_url; if (t.sc_url) { link.href = t.sc_url; link.textContent = openLabel(t.sc_url); }
  $('#bar-fav').classList.toggle('on', !!t.fav);
  document.title = `${t.title} — ${artistOf(t)}`;
  paintRemote(t);
  paintAmbient();
}

// трек без скачивания: вместо сердечка кнопка «Скачать», в названии метка
function paintRemote(t) {
  const r = !!(t && t.remote), dl = $('#bar-dl');
  $('#bar-fav').hidden = r; dl.hidden = !r;
  document.body.classList.toggle('remote-cur', r);
  if (!r) return;
  const lib = remote.libFor(t), busy = remote.busy(t.sc_id);
  dl.className = 'icon-btn sm' + (lib ? ' on done' : busy ? ' busy' : '');
  dl.innerHTML = icon(lib ? 'check' : busy ? 'ring' : 'download');
  dl.title = lib ? T('Уже в библиотеке') : busy ? T('Скачивается…') : T('Скачать в библиотеку');
}

function paintAmbient() {
  const cfg = theme.current(), t = S.cur, cb = $('#ambient .cover-bg');
  cb.style.backgroundImage = t && t.cover >= 2 && cfg.bgStyle === 'cover' && !theme.isLow() ? `url(${coverUrl(t)})` : '';
  paintBgImage();
}

let bgPainted = '';
async function paintBgImage() {
  const cfg = theme.current(), el = $('#ambient .bg-img');
  document.documentElement.style.setProperty('--bg-dim', String((cfg.bgDim ?? 45) / 100));
  const id = cfg.bgKind === 'gif' ? cfg.bgGif : cfg.bgPhoto;
  document.body.classList.toggle('bg-parallax', !!(cfg.bgParallax && cfg.bgStyle === 'image' && id && !theme.isLow()));
  if (cfg.bgStyle !== 'image' || !id) { el.style.backgroundImage = ''; bgPainted = ''; return; }
  const url = `/api/wallpapers/${id}`, low = theme.isLow(), key = url + (low ? '#still' : '');
  if (key === bgPainted) return;
  bgPainted = key;
  let src = url;
  if (low) { try { src = await stillFrame(url); } catch (e) { src = url; } }
  if (bgPainted === key) el.style.backgroundImage = `url("${src}")`;
}

const wantLyrics = () => { const c = theme.current(); return c.lyricsOn || c.lyricsBar || island.wantsLyrics() || overlay.wantsLyrics(); };
function ensureLyrics() {
  const t = player.track();
  if (t && wantLyrics() && lyrics.LY.id !== t.id) lyrics.loadFor(t);
}

// Цвета по обложке. Раньше они брались только у обложек, уже ужатых плеером (cover = 2); пока обложка ещё
// не обработана (cover = 1, например сразу после загрузки трека), оставались цвета темы. Теперь берём и из оригинала.
function paintCoverColors(t) {
  if (!t || !t.cover || !theme.current().dynamic) { theme.setCoverColors(null); return; }
  const url = t.cover >= 2 ? coverUrl(t, true) : `/api/cover/${t.id}?raw=1&v=${t.cover}`;
  theme.extractColors(url).then((c) => { if (S.cur && S.cur.id === t.id) theme.setCoverColors(c); });
}

let pulseTimer = 0;
bus.on('track', (t) => {
  document.body.classList.toggle('pulse', !!t); clearTimeout(pulseTimer);
  pulseTimer = setTimeout(() => document.body.classList.remove('pulse'), 6400);  // две волны логотипа, дальше покой
  paintTrack(t);
  views.refreshCurrentRow();
  renderQueue();
  updateOffsetLabel();
  if (!t) { lyrics.loadFor(null); return; }
  if (wantLyrics()) lyrics.loadFor(t); else lyrics.loadFor(null);
  paintCoverColors(t);
});

bus.on('track-updated', (t) => {
  if (S.cur && S.cur.id === t.id) {
    $('#bar-txt b').textContent = t.title; $('#bar-txt span').textContent = artistOf(t);
    $('#np-title').textContent = t.title; $('#np-artist').textContent = artistOf(t);
    $('#bar-fav').classList.toggle('on', !!t.fav);
  }
});
bus.on('library', () => { renderNav(); rerender(); if (S.cur && S.cur.remote) paintRemote(S.cur); });
bus.on('library-counts', renderNav);
bus.on('np-cover-reset', () => { if (S.cur) paintTrack(S.cur); });
bus.on('cover-ready', (id) => { views.refreshCurrentRow(); if (S.cur && S.cur.id === id) { paintTrack(S.cur); paintCoverColors(S.cur); } });
bus.on('lyrics-found', (k) => toast(k === 'none' ? T('Текст не нашёлся') : k === 'synced' ? T('Текст найден, синхронизация включена') : T('Нашёлся текст без таймингов'), k === 'none' ? '' : 'ok'));
bus.on('lyrics-error', (m) => toast(m, 'err'));
bus.on('offset', updateOffsetLabel);
bus.on('jobs', () => { views.scSync(); if (S.cur && S.cur.remote) paintRemote(S.cur); });
bus.on('remote-state', () => { if (S.cur && S.cur.remote) paintRemote(S.cur); });

const rerender = debounce(() => {
  browse.syncRows();
  if (routeNow === 'sc' || routeNow === 'wave' || routeNow === 'stats' || routeNow.startsWith('artist/') || routeNow.startsWith('scset/')) return;
  const v = $('#view'), st = v.scrollTop;
  if (routeNow === 'playlists') views.showPlaylists(); else views.showList(routeNow);
  v.scrollTop = st;
}, 350);

// ============================================================ панель плеера
function wireBar() {
  const set = (id, name) => { $('#' + id).innerHTML = icon(name); };
  $('#b-play').innerHTML = icon('play', 'ic-play') + icon('pause', 'ic-pause');
  set('b-prev', 'prev'); set('b-next', 'next'); set('b-shuffle', 'shuffle'); set('b-lyrics', 'mic'); set('b-queue', 'queue'); set('b-eq', 'eq'); set('b-sp', 'orbit');
  $('#b-fx').insertAdjacentHTML('afterbegin', icon('speed'));
  set('bar-fav', 'heart'); set('bar-dl', 'download');
  $('#bar-dl').addEventListener('click', () => { const t = S.cur; if (t && t.remote) { if (remote.libFor(t)) toast(T('Этот трек уже в библиотеке')); else remote.download(t); } }); set('np-close', 'down'); $('#settings-btn').innerHTML = icon('settings') + '<span class="nav-lbl">' + T('Настройки') + '</span>'; set('menu-btn', 'menu');
  set('search-ic', 'search'); set('search-clear', 'close'); set('q-close', 'close');
  $('#b-play').addEventListener('click', player.toggle);
  $('#b-prev').addEventListener('click', () => player.prev());
  $('#b-next').addEventListener('click', () => player.next());
  $('#b-shuffle').addEventListener('click', player.toggleShuffle);
  $('#b-repeat').addEventListener('click', player.cycleRepeat);
  $('#b-mute').addEventListener('click', player.toggleMute);
  $('#b-lyrics').addEventListener('click', () => openNP());
  $('#b-queue').addEventListener('click', () => openQueue());
  $('#q-close').addEventListener('click', () => openQueue(false));
  $('#np-close').addEventListener('click', () => openNP(false));
  $('#bar-cover').addEventListener('click', () => S.cur && openNP(true));
  $('#bar-txt').addEventListener('click', () => S.cur && openNP(true));
  $('#bar-fav').addEventListener('click', () => { const t = S.cur; if (!t) return; updateTrack(t.id, { fav: t.fav ? 0 : 1 }); renderNav(); views.refreshCurrentRow(); });
  $('#menu-btn').addEventListener('click', () => $('#side').classList.toggle('open'));
  $('#settings-btn').addEventListener('click', () => settings.openSettings());
  $('#top-actions').append(h('button', { class: 'icon-btn add-btn', type: 'button', title: T('Добавить'), 'aria-label': T('Добавить'), onclick: (e) => views.addMenu(e.currentTarget), html: icon('plus') }));

  const seek = $('#seek'), vol = $('#vol'), cur = $('#t-cur'), dur = $('#t-dur');
  let dragging = false, shown = -1, shownDur = -1, shownPx = -1, seekW = 0, seekAt = 0, seekT = 0;
  const measureSeek = () => { seekW = seek.getBoundingClientRect().width * (window.devicePixelRatio || 1); shownPx = -1; };
  window.addEventListener('resize', measureSeek); requestAnimationFrame(measureSeek);
  seek.addEventListener('input', () => { dragging = true; const d = player.durationNow(); cur.textContent = fmtTime(seek.value / 1000 * d); seek.style.setProperty('--p', seek.value / 10 + '%'); });
  seek.addEventListener('change', () => { player.seek(seek.value / 1000 * player.durationNow()); dragging = false; });
  record.mountWave($('#seek-wave'), { input: seek });
  bus.on('frame', (t) => {
    const d = player.durationNow();
    // полосу перерисовываем, только когда заливка сдвинулась хотя бы на пиксель экрана: при обычной длине трека
    // это несколько раз в секунду вместо 60, а каждая перерисовка задевает «стеклянную» панель с размытием
    // Каждое изменение полосы — новый кадр всего окна (а под ним стекло и размытие). Поэтому не чаще 4 раз в секунду:
    // за четверть секунды обычный трек сдвигает полосу меньше чем на пиксель, глазу разницы нет.
    const nowMs = performance.now();
    if (!dragging && (nowMs - seekAt > 240 || Math.abs(t - seekT) > 1.5)) {
      const f = d ? t / d : 0, px = Math.round(f * (seekW || 2000));
      if (px !== shownPx) { shownPx = px; seekAt = nowMs; seekT = t; seek.value = String(Math.round(f * 1000)); seek.style.setProperty('--p', (f * 100).toFixed(2) + '%'); }
    }
    const s = Math.floor(t);
    if (s !== shown && !dragging) { shown = s; cur.textContent = fmtTime(t); }
    // справа: длительность или сколько осталось (нажатие на время переключает)
    if (C().timeMode === 'remaining') { const left = Math.max(0, Math.ceil(d - t)); if (left !== shownDur) { shownDur = left; dur.textContent = '−' + fmtTime(left); } }
    else if (Math.floor(d) !== shownDur) { shownDur = Math.floor(d); dur.textContent = fmtTime(d); }
  });
  dur.addEventListener('click', () => { shownDur = -1; setCfg({ timeMode: C().timeMode === 'remaining' ? 'elapsed' : 'remaining' }); });
  dur.title = T('Нажмите: длительность или сколько осталось');
  // обои чуть сдвигаются за курсором (если включено): переменные --px и --py от −1 до 1, не чаще кадра
  let pxRaf = 0, pxX = 0, pxY = 0;
  window.addEventListener('pointermove', (e) => {
    if (!document.body.classList.contains('bg-parallax')) return;
    pxX = e.clientX / innerWidth * 2 - 1; pxY = e.clientY / innerHeight * 2 - 1;
    if (!pxRaf) pxRaf = requestAnimationFrame(() => { pxRaf = 0; const r = document.documentElement.style; r.setProperty('--px', pxX.toFixed(3)); r.setProperty('--py', pxY.toFixed(3)); });
  }, { passive: true });
  vol.addEventListener('input', () => player.setVolume(vol.value / 100));
  // переключатель «Общая / Трек»: чья громкость сейчас на ползунке
  const vmode = $('#b-volmode');
  vmode.addEventListener('click', () => setCfg({ volPerTrack: !C().volPerTrack }));
  vmode.addEventListener('contextmenu', (e) => { e.preventDefault(); if (player.trackHasVolume()) { player.clearTrackVolume(); toast(T('У трека снова общая громкость')); } });
  const paintVol = () => {
    const v = audio.muted ? 0 : player.level();
    const per = !!C().volPerTrack, own = per && player.trackHasVolume();
    vmode.textContent = per ? T('Трек') : T('Все');
    vmode.classList.toggle('on', per); vmode.classList.toggle('own', own);
    vmode.title = per ? (own ? T('Громкость этого трека (сохранена у него). Нажмите — общая громкость. Правый щелчок — убрать свою громкость у трека.')
      : T('Громкость у каждого трека: ползунок запомнит громкость для этого трека. Нажмите — общая громкость.'))
      : T('Общая громкость для всех треков. Нажмите — своя громкость у каждого трека (общая сохранится).');
    vol.value = String(Math.round(v * 100)); vol.style.setProperty('--p', Math.round(v * 100) + '%');
    $('#b-mute').innerHTML = icon(v === 0 ? 'vol0' : 'vol');
  };
  bus.on('volume', paintVol); paintVol();
  const paintState = () => {
    const playing = player.isPlaying();
    $('#b-play').setAttribute('aria-label', playing ? T('Пауза') : T('Играть'));
    $('#b-shuffle').classList.toggle('on', player.P.shuffle);
    const rp = player.P.repeat;
    $('#b-repeat').innerHTML = icon(rp === 'one' ? 'repeat1' : 'repeat'); $('#b-repeat').classList.toggle('on', rp !== 'off');
    $('#b-repeat').title = rp === 'off' ? T('Повтор выключен (R)') : rp === 'all' ? T('Повторять всё (R)') : T('Повторять трек (R)');
  };
  bus.on('state', paintState); paintState();

  const search = $('#search'), clear = $('#search-clear');
  const apply = debounce(() => { views.V.query = search.value; if (views.V.rebuild) views.V.rebuild(); }, 120);
  search.addEventListener('input', () => { clear.hidden = !search.value; apply(); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape' && search.value) { search.value = ''; clear.hidden = true; apply(); e.stopPropagation(); } });
  clear.addEventListener('click', () => { search.value = ''; clear.hidden = true; apply(); search.focus(); });
}

// ============================================================ «Сейчас играет»
function buildNPTools() {
  const box = $('#np-tools');
  const btn = (label, ic, fn) => h('button', { class: 'icon-btn', title: label, 'aria-label': label, html: icon(ic), onclick: fn });
  box.replaceChildren(
    // Быстрая подгонка текста без редактирования: сдвиг на 1 и 0,5 с и темп (если текст «убегает» к концу трека)
    h('div', { class: 'off-offset', id: 'off-box', title: T('Сдвиг текста относительно музыки. Клавиши [ и ] — на 1 секунду') },
      h('button', { class: 'tb', type: 'button', title: T('Текст раньше на 1 с ( [ )'), 'aria-label': T('Текст раньше на 1 секунду'), onclick: () => lyrics.nudge(-1) }, '−1'),
      h('button', { class: 'tb', type: 'button', title: T('Текст раньше на 0,5 с'), 'aria-label': T('Текст раньше на полсекунды'), onclick: () => lyrics.nudge(-0.5) }, '−½'),
      h('button', { class: 'tb val', type: 'button', id: 'off-val', title: T('Сдвиг текста. Нажмите, чтобы сбросить'), onclick: () => { const t = player.track(); if (t && t.lyr_off) lyrics.nudge(-t.lyr_off); } }, T('0.0 с')),
      h('button', { class: 'tb', type: 'button', title: T('Текст позже на 0,5 с'), 'aria-label': T('Текст позже на полсекунды'), onclick: () => lyrics.nudge(0.5) }, '+½'),
      h('button', { class: 'tb', type: 'button', title: T('Текст позже на 1 с ( ] )'), 'aria-label': T('Текст позже на 1 секунду'), onclick: () => lyrics.nudge(1) }, '+1')),
    h('div', { class: 'off-offset', id: 'tempo-box', title: T('Темп текста: быстрее, если строки отстают всё сильнее к концу, медленнее, если убегают вперёд. Shift+[ и Shift+]') },
      h('button', { class: 'tb', type: 'button', title: T('Текст медленнее на 1% (Shift+[)'), 'aria-label': T('Текст медленнее'), onclick: () => tempo(-1) }, '−%'),
      h('button', { class: 'tb val', type: 'button', id: 'tempo-val', title: T('Темп текста. Нажмите, чтобы сбросить'), onclick: () => tempo(0) }, '100%'),
      h('button', { class: 'tb', type: 'button', title: T('Текст быстрее на 1% (Shift+])'), 'aria-label': T('Текст быстрее'), onclick: () => tempo(1) }, '+%')),
    btn(T('Найти текст заново'), 'refresh', () => lyrics.findAgain()),
    btn(T('Другой вариант текста и подгонка таймкодов'), 'swap', () => { const t = player.track(); if (t) lyricsver.open(t); }),
    btn(T('Править текст'), 'edit', () => openLyricsEditor(player.track())),
    btn(T('Показать или скрыть текст'), 'mic', () => setCfg({ lyricsOn: !theme.current().lyricsOn })));
}
function updateOffsetLabel() {
  const t = player.track(), v = t ? t.lyr_off || 0 : 0, el = $('#off-val');
  if (el) { el.textContent = (v > 0 ? '+' : '') + v.toFixed(1).replace('.', DS) + T(' с'); el.classList.toggle('on', Math.abs(v) > 0.01); }
  const k = lyrics.scaleNow(), tv = $('#tempo-val');
  if (tv) { tv.textContent = Math.round(100 / k) + '%'; tv.classList.toggle('on', Math.abs(k - 1) > 0.0005); }
  const tb = $('#tempo-box'); if (tb) tb.classList.toggle('off', lyrics.LY.kind !== 'synced');
}
// Темп текста: «быстрее» — строки идут раньше и раньше к концу трека (масштаб таймкодов меньше единицы)
function tempo(dir) {
  if (lyrics.LY.kind !== 'synced') { toast(T('Темп меняется только у текста с таймингами')); return; }
  lyrics.setScale(dir === 0 ? 1 : dir > 0 ? lyrics.scaleNow() / 1.01 : lyrics.scaleNow() * 1.01);
  updateOffsetLabel();
}

function openNP(on) {
  const np = $('#np');
  const open = on == null ? !np.classList.contains('open') : on;
  if (open && !S.cur) { toast(T('Сначала выберите трек')); return; }
  np.classList.toggle('open', open);
  document.body.classList.toggle('np-open', open);
  np.classList.toggle('np-solo', !theme.current().lyricsOn);
  $('#b-lyrics').classList.toggle('on', open);
  if (open) {
    openQueue(false);
    ensureLyrics();
    requestAnimationFrame(() => { viz.fitNP(); viz.sizeCanvases(); lyrics.replay(); });  // строки появляются заново при каждом открытии экрана
    setTimeout(() => { viz.sizeCanvases(); lyrics.relayout(); }, 600);
  } else viz.clear();
  bus.emit('np', open);
}
window.addEventListener('resize', debounce(() => viz.sizeCanvases(), 150));

// ============================================================ очередь
function openQueue(on) {
  const q = $('#queue');
  const open = on == null ? !q.classList.contains('open') : on;
  q.classList.toggle('open', open); $('#b-queue').classList.toggle('on', open);
  if (open) { renderQueue(); const c = $('#q-list .q-item.cur'); if (c) c.scrollIntoView({ block: 'center' }); }
}
function renderQueue() {
  const q = $('#queue'); if (!q.classList.contains('open')) return;
  const P = player.P, list = $('#q-list');
  if (!P.queue.length) { list.replaceChildren(h('div', { class: 'j-empty' }, T('Очередь пуста. Запустите любой трек, и он появится здесь.'))); return; }
  const start = Math.max(0, P.i - 5), end = Math.min(P.queue.length, start + 300);
  const items = [];
  for (let i = start; i < end; i++) {
    const t = S.byId.get(P.queue[i]); if (!t) continue;
    const c = h('div', { class: 'cover' }); fillCover(c, t, true);
    items.push(h('div', { class: 'q-item' + (i === P.i ? ' cur' : ''), dataset: { i } }, c,
      h('div', { class: 't' }, h('b', {}, t.title), h('span', {}, artistOf(t))),
      i === P.i ? h('span') : h('button', { class: 'icon-btn sm x', 'aria-label': T('Убрать из очереди'), dataset: { x: i }, html: icon('close') })));
  }
  list.replaceChildren(...items);
  glide(list, rectOf(list.querySelector('.q-item.cur')));
}
$('#q-list').addEventListener('click', (e) => {
  const x = e.target.closest('[data-x]');
  if (x) { player.dequeue(+x.dataset.x); return; }
  const it = e.target.closest('.q-item'); if (it) player.jump(+it.dataset.i);
});
bus.on('queue', renderQueue);

// ============================================================ тексты: ручной ввод
async function openLyricsEditor(t) {
  if (!t) return;
  let cur = { text: '' };
  try { cur = await get('/api/lyrics/' + t.id); } catch (e) { /* пусто */ }
  const ta = h('textarea', { spellcheck: 'false', placeholder: T('Вставьте текст песни.\nЧтобы он прокручивался по времени, нужен формат LRC:\n[00:12.50] первая строка\n[00:17.00] вторая строка') });
  ta.value = cur.text || '';
  const file = h('input', { type: 'file', accept: '.lrc,.txt,text/plain', hidden: true });
  file.addEventListener('change', async () => { const f = file.files[0]; if (f) ta.value = await f.text(); });
  const link = h('input', { type: 'text', class: 'ly-link', placeholder: T('Ссылка на текст из LRCLIB или номер записи'), spellcheck: 'false', autocomplete: 'off' });
  const loadBtn = h('button', { class: 'btn sm primary', type: 'button', html: icon('link') + T('Загрузить по ссылке') });
  let m = null;
  const byLink = async () => {
    const url = link.value.trim();
    if (!url) { toast(T('Вставьте ссылку на текст из LRCLIB'), 'err'); link.focus(); return; }
    loadBtn.disabled = true;
    try {
      const r = await lyrics.loadByLink(t, url);
      if (m) m.close();
      if (r.applied) { views.refreshCurrentRow(); toast(T('Текст загружен: ') + r.match, 'ok'); }
      else lyricsver.open(S.byId.get(t.id) || t, { items: r.items });
    } catch (e) { toast(e.message, 'err'); loadBtn.disabled = false; }
  };
  loadBtn.addEventListener('click', byLink);
  link.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); byLink(); } });
  m = modal({
    title: T('Текст: {title}', { title: t.title }), wide: true,
    body: [
      h('div', { class: 'field' }, h('span', {}, T('Загрузить из LRCLIB по ссылке')),
        h('div', { class: 'lv-search' }, link, loadBtn),
        h('div', { class: 'hint' }, T('Подойдёт ссылка на запись или поиск lrclib.net, адрес вида /api/get/… или просто номер записи. Если запись одна, текст подставится сразу и заменит нынешний.'))),
      h('label', { class: 'field' }, T('Текст песни'), ta),
      h('div', { style: { marginTop: '.7rem' } }, h('button', { class: 'btn sm', type: 'button', onclick: () => file.click(), html: icon('upload') + T('Загрузить файл .lrc или .txt') }), file)],
    actions: [
      { label: T('Отмена') },
      { label: T('Удалить текст'), danger: true, run: async () => { await lyrics.saveManual(t.id, ''); views.refreshCurrentRow(); toast(T('Текст удалён')); } },
      { label: T('Сохранить'), primary: true, run: async () => { await lyrics.saveManual(t.id, ta.value); views.refreshCurrentRow(); toast(T('Текст сохранён'), 'ok'); } }],
  });
  if (cur.text) setTimeout(() => ta.focus(), 100);  // правка готового текста: курсор сразу в нём, а не в поле ссылки
}

// ============================================================ настройки
// берём настройки у темы, а не из S.settings: пока ждали, S.settings мог перезаписать старым ответ сервера (store.refresh)
const saveSoon = debounce(() => post('/api/settings', theme.current()).catch(() => {}), 400);
const C = () => theme.current();

function setCfg(patch) {
  S.settings = { ...theme.current(), ...patch };
  theme.applySettings(S.settings);
  saveSoon();
  onCfg(patch);
}
function onCfg(p) {
  if ('autoEco' in p) bus.emit('settings-applied');
  if ('bgStyle' in p || 'lowRam' in p || 'bgDim' in p || 'bgVer' in p) paintAmbient();
  if ('lyricsOn' in p) { $('#np').classList.toggle('np-solo', !C().lyricsOn); requestAnimationFrame(() => viz.fitNP()); }
  if ('lyricsOn' in p || 'lyricsBar' in p) ensureLyrics();
  if ('lyricsPlain' in p) lyrics.reload();
  if ('lyricsAnim' in p) lyrics.replay();  // сразу показываем, как выглядит выбранная анимация
  if ('scale' in p || 'density' in p || 'lyricsSize' in p) lyrics.relayout();
  if (Object.keys(p).some((k) => k.startsWith('eq'))) audiofx.sync();
  if (['bgPhoto', 'bgGif', 'bgKind', 'bgBlurOn', 'bgBlur', 'bgParallax'].some((k) => k in p)) paintAmbient();
  if ('timeMode' in p) bus.emit('frame', audio.currentTime, audio.duration);
  if (Object.keys(p).some((k) => k.startsWith('wp')) || 'bgStyle' in p || 'lowRam' in p || 'theme' in p || 'cA' in p || 'cB' in p || 'cFg' in p || 'dynamic' in p) wallpaper.sync();
  if (Object.keys(p).some((k) => k.startsWith('island')) || 'lowRam' in p) { island.sync(); ensureLyrics(); }
  if (Object.keys(p).some((k) => /^(ov|island|theme|c[A-Z]|dynamic|lyricsPlain|anim)/.test(k))) { overlay.sync(); if ('ovOn' in p || 'ovMode' in p) ensureLyrics(); }
  if (Object.keys(p).some((k) => k.startsWith('clip')) || 'lowRam' in p) clip.sync();
  if ('barStyle' in p || 'navLabels' in p || 'sideStyle' in p) requestAnimationFrame(() => viz.sizeCanvases());
  if (Object.keys(p).some((k) => k.startsWith('np')) || 'lowRam' in p) { npcards.sync(); requestAnimationFrame(() => { viz.fitNP(); viz.sizeCanvases(); }); }
  if (Object.keys(p).some((k) => k.startsWith('lyricsKey'))) lyrics.redraw();
  if ('beatBars' in p) beat.sync();
  if (Object.keys(p).some((k) => k.startsWith('sb'))) island.sync(true);
  if ('viz' in p || 'lowRam' in p || 'scopeStyle' in p) { viz.clear(); requestAnimationFrame(() => viz.sizeCanvases()); }
  if ('scopeStyle' in p) viz.tag((viz.SCOPES.find((x) => x[0] === p.scopeStyle) || [0, ''])[1]);
  if ('scale' in p || 'density' in p) { views.refreshCurrentRow(); viz.sizeCanvases(); }
  if ('dynamic' in p) paintCoverColors(S.cur);
  if ('volPerTrack' in p) { player.volumeModeChanged(); toast(C().volPerTrack ? T('Громкость теперь своя у каждого трека') : T('Громкость общая для всех треков')); }
  lyrics.forceSync();
}

bus.on('scope-cycle', () => {  // нажатие на экран осциллографа: следующий вид по кругу
  const i = viz.SCOPES.findIndex((x) => x[0] === C().scopeStyle);
  const next = viz.SCOPES[(i + 1) % viz.SCOPES.length][0];
  setCfg({ scopeStyle: next });
  const el = document.querySelector('#settings .seg [data-v="' + next + '"]');  // если окно настроек открыто, подсветка кнопки тоже обновится
  if (el) [...el.parentNode.children].forEach((b) => b.classList.toggle('on', b === el));
});

// Смена языка: сохраняем настройки сразу (не дожидаясь отложенной записи) и перезагружаем окно.
// Очередь и место в треке плеер сохраняет перед выгрузкой страницы и восстанавливает после.
async function setLang(v) {
  try { await post('/api/settings', theme.current()); } catch (e) { /* сохранится в браузере */ }
  location.reload();
}

async function quit() {
  if (!(await confirmBox(T('Выйти из Velvet Needle?'), T('Музыка остановится, фоновые загрузки прервутся.'), T('Выйти'), true))) return;
  try { await post('/api/shutdown'); } catch (e) { /* сервер уже закрывается */ }
  audio.pause();
  document.body.replaceChildren(h('div', { style: { display: 'grid', placeItems: 'center', height: '100vh', textAlign: 'center', padding: '2rem', background: 'var(--bg)', color: 'var(--fg)' } },
    h('div', {}, h('h1', { style: { font: '900 2.6rem var(--f-display)' } }, T('Velvet Needle остановлен')), h('p', { style: { color: 'var(--dim)', marginTop: '.6rem' } }, T('Это окно можно закрыть.')))));
  setTimeout(() => window.close(), 300);
}

// ============================================================ добавление файлов
let chain = Promise.resolve();
function stickyToast() {
  const root = $('#toasts'), span = h('span');
  const el = h('div', { class: 'toast', role: 'status' }, h('i', { class: 'dot' }), span);
  root.append(el);
  return { set: (t) => { span.textContent = t; }, close: () => { el.classList.add('out'); setTimeout(() => el.remove(), 320); } };
}
export function addFiles(files) {
  const list = [...files].filter((f) => AUDIO_RE.test(f.name));
  if (!list.length) { toast(T('Среди файлов нет аудио: нужны mp3, m4a, flac, ogg или wav'), 'err'); return; }
  chain = chain.then(async () => {
    const tt = stickyToast(); let ok = 0, fail = 0, lastErr = '';
    for (let i = 0; i < list.length; i++) {
      tt.set(T('Загружаю {i} из {n}: {name}', { i: i + 1, n: list.length, name: list[i].name }));
      try { await upload(list[i], (p) => tt.set(T('Загружаю {i} из {n}: {name} ({p}%)', { i: i + 1, n: list.length, name: list[i].name, p: Math.round(p * 100) }))); ok++; }
      catch (e) { fail++; lastErr = e.message; }
      if (i % 8 === 7) await refresh().catch(() => {});
    }
    tt.close();
    await refresh().catch(() => {}); covers.run(); startPolling();
    if (ok) toast(T('Добавлено: {n}', { n: `${ok} ${plural(ok, 'трек', 'трека', 'треков')}` }) + (fail ? T(', не удалось: {n}', { n: fail }) : ''), fail ? '' : 'ok');
    else toast(lastErr || T('Не удалось добавить файлы'), 'err');
  });
}

async function filesFromDrop(dt) {
  const out = [];
  const walk = async (entry) => {
    if (entry.isFile) out.push(await new Promise((res, rej) => entry.file(res, rej)));
    else if (entry.isDirectory) {
      const rd = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => rd.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e);
      }
    }
  };
  const entries = [...(dt.items || [])].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
  if (entries.length) for (const e of entries) await walk(e); else out.push(...dt.files);
  return out;
}

function wireDrop() {
  const drop = $('#drop');
  $('#drop-in').replaceChildren(h('span', { html: icon('upload') }), h('span', {}, T('Отпустите, чтобы добавить')));
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; drop.classList.add('on'); });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) drop.classList.remove('on'); });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; drop.classList.remove('on');
    addFiles(await filesFromDrop(e.dataTransfer));
  });
  $('#file-in').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('#dir-in').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
}

// ============================================================ клавиши
function wireHotkeys() {
  const typing = (e) => { const t = e.target; return t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && !['range', 'checkbox', 'button', 'file', 'color'].includes(t.type)); };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#modal-root').classList.contains('open')) return;
      closeMenu();
      if ($('#settings').classList.contains('open')) settings.openSettings(false);
      else if ($('#np').classList.contains('open')) openNP(false);
      else if ($('#eq-pop').classList.contains('open')) fxpanel.toggleEq(false);
      else if ($('#fx-pop').classList.contains('open')) fxpanel.toggleFx(false);
      else if ($('#queue').classList.contains('open')) openQueue(false);
      else if ($('#jobs-pop').classList.contains('open')) toggleJobs(false);
      else $('#side').classList.remove('open');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); settings.openSettings(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (routeNow === 'sc') $('#sc-q') && $('#sc-q').focus(); else $('#search').focus(); return; }
    if (typing(e) || e.altKey) return;
    const k = e.key;
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {  // [ ] — сдвиг текста, с Shift — темп
      e.preventDefault();
      const d = e.code === 'BracketRight' ? 1 : -1;
      if (e.shiftKey) tempo(d); else lyrics.nudge(d);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (k === 'ArrowRight') { e.preventDefault(); player.next(); } else if (k === 'ArrowLeft') { e.preventDefault(); player.prev(); }
      return;
    }
    if (k === ' ') { e.preventDefault(); player.toggle(); }
    else if (k === 'ArrowRight') { e.preventDefault(); player.seek(audio.currentTime + 5); }
    else if (k === 'ArrowLeft') { e.preventDefault(); player.seek(audio.currentTime - 5); }
    else if (k === 'ArrowUp') { e.preventDefault(); player.setVolume(player.level() + 0.05); }
    else if (k === 'ArrowDown') { e.preventDefault(); player.setVolume(player.level() - 0.05); }
    else if (k === 'l' || k === 'д' || k === 'L') openNP();
    else if (k === 'q' || k === 'й') openQueue();
    else if (k === 'e' || k === 'у') fxpanel.toggleEq();
    else if (k === 'f' || k === 'а') fxpanel.toggleFx();
    else if (k === 'h' || k === 'р') fxpanel.toggleSp();
    else if (k === 's' || k === 'ы' || k === 'і') player.toggleShuffle();  // і — та же клавиша в украинской раскладке
    else if (k === 'r' || k === 'к') player.cycleRepeat();
    else if (k === 'm' || k === 'ь') player.toggleMute();
    else if (k === 'n' || k === 'т') player.next();
    else if (k === 'p' || k === 'з') player.prev();
    else if (k === '/') { e.preventDefault(); $(routeNow === 'sc' ? '#sc-q' : '#search').focus(); }
  });
  document.addEventListener('mousedown', (e) => {
    const pop = $('#jobs-pop');
    if (pop.classList.contains('open') && !pop.contains(e.target) && !$('#jobs-btn').contains(e.target)) toggleJobs(false);
  });
}

// ============================================================ запуск
function fatal(msg) {
  $('#view').replaceChildren(h('div', { class: 'page' }, h('div', { class: 'notice' }, msg || T('Не удалось связаться с плеером. Запустите run.py и обновите страницу.'))));
}

async function boot() {
  translateStatic();
  try { theme.applySettings(JSON.parse(localStorage.getItem('pulsar.settings') || '{}')); } catch (e) { theme.applySettings({}); }
  ambient.init();
  // картинки обложек проявляются после загрузки (класс ready) на всех экранах, не только в списке треков
  $('#view').addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('ready'); }, true);
  // Экономия в фоне: окно свёрнуто (hidden) или не в фокусе (blur). Небольшая задержка, чтобы не мигать при коротких переключениях.
  let ecoTimer = 0;
  const bgCheck = () => {
    clearTimeout(ecoTimer);
    const away = document.hidden || !document.hasFocus();
    ecoTimer = setTimeout(() => {
      if (theme.setBackgroundEco(away)) { paintAmbient(); wallpaper.sync(); clip.sync(); npcards.sync(); viz.clear(); requestAnimationFrame(() => viz.sizeCanvases()); }
    }, away ? 1500 : 0);
  };
  window.addEventListener('blur', bgCheck); window.addEventListener('focus', bgCheck);
  document.addEventListener('visibilitychange', bgCheck);
  bus.on('settings-applied', bgCheck);
  settings.init({ setCfg, onCfg, go, quit, openQueue, rerender, setLang });
  remote.setPoller(startPolling);
  browse.setRouter(go);
  wireBar(); wireDrop(); wireHotkeys(); initJobs(); buildNPTools();
  wallpaper.init(); island.init({ openNP, isNPOpen: () => $('#np').classList.contains('open') }); clip.init(); beat.init();
  overlay.init({ setCfg, onMoved: () => { if (settings.tabNow() === 'island') settings.rebuild(); } });
  npcards.init({ menu: (t, x, y) => views.trackMenu(t, x, y, routeNow) });
  lyrics.attach();
  fxpanel.init({ setCfg, refreshRows: () => views.refreshCurrentRow() });
  lyrics.setHandlers({ edit: () => openLyricsEditor(player.track()), versions: () => { const t = player.track(); if (t) lyricsver.open(t); } });
  views.setRouter(go); views.setEditors({ lyrics: openLyricsEditor });
  try { await refresh(); } catch (e) { fatal(e.message); return; }
  theme.applySettings(S.settings);
  // язык на сервере другой, чем тот, с которым открылась страница (например, очищено хранилище браузера): перезагружаемся один раз
  if (resolveLang(S.settings) !== LANG) {
    let again = false;
    try { again = sessionStorage.getItem('pulsar.langReload') === '1'; sessionStorage.setItem('pulsar.langReload', '1'); } catch (e) { again = true; }
    if (!again) { location.reload(); return; }
  }
  try { sessionStorage.removeItem('pulsar.langReload'); } catch (e) { /* */ }
  bus.emit('settings-applied');
  audiofx.sync();
  $('#np').classList.toggle('np-solo', !theme.current().lyricsOn);
  renderNav();
  renderRoute();
  player.restore();
  record.init();
  wallpaper.sync(); island.sync(); clip.sync();
  if (theme.current().bgKindCheck) {  // фон прежней версии: какое место занял (фото или GIF), скажет сервер
    get('/api/wallpapers').then((d) => { const has = (k) => d.items.some((x) => x.id === k + '-legacy'); setCfg({ bgKind: has('gif') && !has('photo') ? 'gif' : 'photo', bgKindCheck: false }); }).catch(() => {});
  }
  covers.run();
  startPolling();
}
boot();
