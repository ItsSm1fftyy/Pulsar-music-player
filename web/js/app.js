// Запуск интерфейса: навигация, панель плеера, «Сейчас играет», очередь, настройки, перетаскивание файлов.
import { get, post, upload, coverUrl, putBlob } from './api.js';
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
import { initJobs, startPolling, toggleJobs, closeJobs } from './jobs.js';
import { modal, confirmBox, promptBox, closeMenu } from './ui.js';
import { $, $$, h, icon, fmtTime, plural, bus, toast, debounce, initials, hashColor } from './util.js';

const AUDIO_RE = /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|webm)$/i;
let routeNow = 'library';

// ============================================================ маршруты
export function go(route) {
  if (location.hash === '#/' + route) renderRoute(); else location.hash = '#/' + route;
}

function renderRoute() {
  const raw = location.hash.slice(2) || 'library';
  const [name, qs = ''] = raw.split('?');
  routeNow = name;
  $('#side').classList.remove('open');
  const isSC = name === 'sc';
  views.V.query = $('#search').value;
  $('#search-box').hidden = isSC || name === 'playlists';
  if (isSC) views.showSC(qs); else if (name === 'playlists') views.showPlaylists(); else views.showList(name);
  markNav();
}
window.addEventListener('hashchange', renderRoute);

function markNav() { $$('.nav-item').forEach((el) => el.classList.toggle('on', el.dataset.route === routeNow || (el.dataset.route === 'playlists' && routeNow.startsWith('pl/')))); }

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
    navItem('library', 'home', 'Главная'),
    navItem('sc', 'search', 'Поиск на SoundCloud'),
    navItem('playlists', 'list', 'Плейлисты', S.playlists.length || null),
    navItem('favs', 'heart', 'Мне нравится'));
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
    $('#bar-txt b').textContent = 'Ничего не играет'; $('#bar-txt span').textContent = 'Выберите трек в библиотеке';
    $('#np-title').textContent = ''; $('#np-artist').textContent = ''; $('#np-link').hidden = true;
    $('#bar-fav').classList.remove('on'); document.title = 'Pulsar';
    theme.setCoverColors(null); paintAmbient(); return;
  }
  fillCover(bc, t, true); fillCover(nc, t, false);
  $('#bar-txt b').textContent = t.title; $('#bar-txt span').textContent = artistOf(t);
  $('#np-title').textContent = t.title; $('#np-artist').textContent = artistOf(t);
  const link = $('#np-link'); link.hidden = !t.sc_url; if (t.sc_url) link.href = t.sc_url;
  $('#bar-fav').classList.toggle('on', !!t.fav);
  document.title = `${t.title} — ${artistOf(t)}`;
  paintAmbient();
}

function paintAmbient() {
  const cfg = theme.current(), t = S.cur, cb = $('#ambient .cover-bg');
  cb.style.backgroundImage = t && t.cover >= 2 && cfg.bgStyle === 'cover' && !theme.isLow() ? `url(${coverUrl(t)})` : '';
  paintBgImage();
}

// Свой фон. Анимированный GIF в режиме экономии заменяется первым кадром: браузер не перерисовывает его постоянно.
const stillCache = new Map();
async function stillFrame(url) {
  if (stillCache.has(url)) return stillCache.get(url);
  const img = new Image(); img.src = url;
  await img.decode();
  const k = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const still = await new Promise((r) => c.toBlob((b) => r(URL.createObjectURL(b)), 'image/jpeg', 0.88));
  stillCache.set(url, still);
  return still;
}
let bgPainted = '';
async function paintBgImage() {
  const cfg = theme.current(), el = $('#ambient .bg-img');
  document.documentElement.style.setProperty('--bg-dim', String((cfg.bgDim ?? 45) / 100));
  if (cfg.bgStyle !== 'image' || !cfg.bgVer) { el.style.backgroundImage = ''; bgPainted = ''; return; }
  const url = '/api/background?v=' + cfg.bgVer, low = theme.isLow(), key = url + (low ? '#still' : '');
  if (key === bgPainted) return;
  bgPainted = key;
  let src = url;
  if (low) { try { src = await stillFrame(url); } catch (e) { src = url; } }
  if (bgPainted === key) el.style.backgroundImage = `url("${src}")`;
}

function ensureLyrics() {
  const t = player.track(), cfg = theme.current();
  if (t && (cfg.lyricsOn || cfg.lyricsBar) && lyrics.LY.id !== t.id) lyrics.loadFor(t);
}

// Цвета по обложке. Раньше они брались только у обложек, уже ужатых плеером (cover = 2); пока обложка ещё
// не обработана (cover = 1, например сразу после загрузки трека), оставались цвета темы. Теперь берём и из оригинала.
function paintCoverColors(t) {
  if (!t || !t.cover || !theme.current().dynamic) { theme.setCoverColors(null); return; }
  const url = t.cover >= 2 ? coverUrl(t, true) : `/api/cover/${t.id}?raw=1&v=${t.cover}`;
  theme.extractColors(url).then((c) => { if (S.cur && S.cur.id === t.id) theme.setCoverColors(c); });
}

bus.on('track', (t) => {
  paintTrack(t);
  views.refreshCurrentRow();
  renderQueue();
  updateOffsetLabel();
  if (!t) { lyrics.loadFor(null); return; }
  const cfg = theme.current();
  if (cfg.lyricsOn || cfg.lyricsBar) lyrics.loadFor(t); else lyrics.loadFor(null);
  paintCoverColors(t);
});

bus.on('track-updated', (t) => {
  if (S.cur && S.cur.id === t.id) {
    $('#bar-txt b').textContent = t.title; $('#bar-txt span').textContent = artistOf(t);
    $('#np-title').textContent = t.title; $('#np-artist').textContent = artistOf(t);
    $('#bar-fav').classList.toggle('on', !!t.fav);
  }
});
bus.on('library', () => { renderNav(); rerender(); });
bus.on('library-counts', renderNav);
bus.on('cover-ready', (id) => { views.refreshCurrentRow(); if (S.cur && S.cur.id === id) { paintTrack(S.cur); paintCoverColors(S.cur); } });
bus.on('lyrics-found', (k) => toast(k === 'none' ? 'Текст не нашёлся' : k === 'synced' ? 'Текст найден, синхронизация включена' : 'Нашёлся текст без таймингов', k === 'none' ? '' : 'ok'));
bus.on('lyrics-error', (m) => toast(m, 'err'));
bus.on('offset', updateOffsetLabel);
bus.on('jobs', () => views.scSync());

const rerender = debounce(() => {
  if (routeNow === 'sc') return;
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
  set('bar-fav', 'heart'); set('np-close', 'down'); set('settings-btn', 'settings'); set('menu-btn', 'menu');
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
  $('#settings-btn').addEventListener('click', () => openSettings());
  $('#top-actions').append(h('button', { class: 'btn', onclick: (e) => views.addMenu(e.currentTarget), html: icon('plus') + '<span class="lbl">Добавить</span>' }));

  const seek = $('#seek'), vol = $('#vol'), cur = $('#t-cur'), dur = $('#t-dur');
  let dragging = false, shown = -1, shownDur = -1, shownPx = -1, seekW = 0;
  const measureSeek = () => { seekW = seek.getBoundingClientRect().width * (window.devicePixelRatio || 1); shownPx = -1; };
  window.addEventListener('resize', measureSeek); requestAnimationFrame(measureSeek);
  seek.addEventListener('input', () => { dragging = true; const d = audio.duration || 0; cur.textContent = fmtTime(seek.value / 1000 * d); seek.style.setProperty('--p', seek.value / 10 + '%'); });
  seek.addEventListener('change', () => { player.seek(seek.value / 1000 * (audio.duration || 0)); dragging = false; });
  bus.on('frame', (t, d) => {
    d = isFinite(d) ? d : 0;
    // полосу перерисовываем, только когда заливка сдвинулась хотя бы на пиксель экрана: при обычной длине трека
    // это несколько раз в секунду вместо 60, а каждая перерисовка задевает «стеклянную» панель с размытием
    if (!dragging) {
      const f = d ? t / d : 0, px = Math.round(f * (seekW || 2000));
      if (px !== shownPx) { shownPx = px; seek.value = String(Math.round(f * 1000)); seek.style.setProperty('--p', (f * 100).toFixed(2) + '%'); }
    }
    const s = Math.floor(t);
    if (s !== shown && !dragging) { shown = s; cur.textContent = fmtTime(t); }
    if (Math.floor(d) !== shownDur) { shownDur = Math.floor(d); dur.textContent = fmtTime(d); }
  });
  vol.addEventListener('input', () => player.setVolume(vol.value / 100));
  // переключатель «Общая / Трек»: чья громкость сейчас на ползунке
  const vmode = $('#b-volmode');
  vmode.addEventListener('click', () => setCfg({ volPerTrack: !C().volPerTrack }));
  vmode.addEventListener('contextmenu', (e) => { e.preventDefault(); if (player.trackHasVolume()) { player.clearTrackVolume(); toast('У трека снова общая громкость'); } });
  const paintVol = () => {
    const v = audio.muted ? 0 : player.level();
    const per = !!C().volPerTrack, own = per && player.trackHasVolume();
    vmode.textContent = per ? 'Трек' : 'Все';
    vmode.classList.toggle('on', per); vmode.classList.toggle('own', own);
    vmode.title = per ? (own ? 'Громкость этого трека (сохранена у него). Нажмите — общая громкость. Правый щелчок — убрать свою громкость у трека.'
      : 'Громкость у каждого трека: ползунок запомнит громкость для этого трека. Нажмите — общая громкость.')
      : 'Общая громкость для всех треков. Нажмите — своя громкость у каждого трека (общая сохранится).';
    vol.value = String(Math.round(v * 100)); vol.style.setProperty('--p', Math.round(v * 100) + '%');
    $('#b-mute').innerHTML = icon(v === 0 ? 'vol0' : 'vol');
  };
  bus.on('volume', paintVol); paintVol();
  const paintState = () => {
    const playing = player.isPlaying();
    $('#b-play').setAttribute('aria-label', playing ? 'Пауза' : 'Играть');
    $('#b-shuffle').classList.toggle('on', player.P.shuffle);
    const rp = player.P.repeat;
    $('#b-repeat').innerHTML = icon(rp === 'one' ? 'repeat1' : 'repeat'); $('#b-repeat').classList.toggle('on', rp !== 'off');
    $('#b-repeat').title = rp === 'off' ? 'Повтор выключен (R)' : rp === 'all' ? 'Повторять всё (R)' : 'Повторять трек (R)';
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
    h('div', { class: 'off-offset', id: 'off-box', title: 'Сдвиг текста относительно музыки. Клавиши [ и ] — на 1 секунду' },
      h('button', { class: 'tb', type: 'button', title: 'Текст раньше на 1 с ( [ )', 'aria-label': 'Текст раньше на 1 секунду', onclick: () => lyrics.nudge(-1) }, '−1'),
      h('button', { class: 'tb', type: 'button', title: 'Текст раньше на 0,5 с', 'aria-label': 'Текст раньше на полсекунды', onclick: () => lyrics.nudge(-0.5) }, '−½'),
      h('button', { class: 'tb val', type: 'button', id: 'off-val', title: 'Сдвиг текста. Нажмите, чтобы сбросить', onclick: () => { const t = player.track(); if (t && t.lyr_off) lyrics.nudge(-t.lyr_off); } }, '0.0 с'),
      h('button', { class: 'tb', type: 'button', title: 'Текст позже на 0,5 с', 'aria-label': 'Текст позже на полсекунды', onclick: () => lyrics.nudge(0.5) }, '+½'),
      h('button', { class: 'tb', type: 'button', title: 'Текст позже на 1 с ( ] )', 'aria-label': 'Текст позже на 1 секунду', onclick: () => lyrics.nudge(1) }, '+1')),
    h('div', { class: 'off-offset', id: 'tempo-box', title: 'Темп текста: быстрее, если строки отстают всё сильнее к концу, медленнее, если убегают вперёд. Shift+[ и Shift+]' },
      h('button', { class: 'tb', type: 'button', title: 'Текст медленнее на 1% (Shift+[)', 'aria-label': 'Текст медленнее', onclick: () => tempo(-1) }, '−%'),
      h('button', { class: 'tb val', type: 'button', id: 'tempo-val', title: 'Темп текста. Нажмите, чтобы сбросить', onclick: () => tempo(0) }, '100%'),
      h('button', { class: 'tb', type: 'button', title: 'Текст быстрее на 1% (Shift+])', 'aria-label': 'Текст быстрее', onclick: () => tempo(1) }, '+%')),
    btn('Найти текст заново', 'refresh', () => lyrics.findAgain()),
    btn('Другой вариант текста и подгонка таймкодов', 'swap', () => { const t = player.track(); if (t) lyricsver.open(t); }),
    btn('Править текст', 'edit', () => openLyricsEditor(player.track())),
    btn('Показать или скрыть текст', 'mic', () => setCfg({ lyricsOn: !theme.current().lyricsOn })));
}
function updateOffsetLabel() {
  const t = player.track(), v = t ? t.lyr_off || 0 : 0, el = $('#off-val');
  if (el) { el.textContent = (v > 0 ? '+' : '') + v.toFixed(1).replace('.', ',') + ' с'; el.classList.toggle('on', Math.abs(v) > 0.01); }
  const k = lyrics.scaleNow(), tv = $('#tempo-val');
  if (tv) { tv.textContent = Math.round(100 / k) + '%'; tv.classList.toggle('on', Math.abs(k - 1) > 0.0005); }
  const tb = $('#tempo-box'); if (tb) tb.classList.toggle('off', lyrics.LY.kind !== 'synced');
}
// Темп текста: «быстрее» — строки идут раньше и раньше к концу трека (масштаб таймкодов меньше единицы)
function tempo(dir) {
  if (lyrics.LY.kind !== 'synced') { toast('Темп меняется только у текста с таймингами'); return; }
  lyrics.setScale(dir === 0 ? 1 : dir > 0 ? lyrics.scaleNow() / 1.01 : lyrics.scaleNow() * 1.01);
  updateOffsetLabel();
}

function openNP(on) {
  const np = $('#np');
  const open = on == null ? !np.classList.contains('open') : on;
  if (open && !S.cur) { toast('Сначала выберите трек'); return; }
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
  if (!P.queue.length) { list.replaceChildren(h('div', { class: 'j-empty' }, 'Очередь пуста. Запустите любой трек, и он появится здесь.')); return; }
  const start = Math.max(0, P.i - 5), end = Math.min(P.queue.length, start + 300);
  const items = [];
  for (let i = start; i < end; i++) {
    const t = S.byId.get(P.queue[i]); if (!t) continue;
    const c = h('div', { class: 'cover' }); fillCover(c, t, true);
    items.push(h('div', { class: 'q-item' + (i === P.i ? ' cur' : ''), dataset: { i } }, c,
      h('div', { class: 't' }, h('b', {}, t.title), h('span', {}, artistOf(t))),
      i === P.i ? h('span') : h('button', { class: 'icon-btn sm x', 'aria-label': 'Убрать из очереди', dataset: { x: i }, html: icon('close') })));
  }
  list.replaceChildren(...items);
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
  const ta = h('textarea', { spellcheck: 'false', placeholder: 'Вставьте текст песни.\nЧтобы он прокручивался по времени, нужен формат LRC:\n[00:12.50] первая строка\n[00:17.00] вторая строка' });
  ta.value = cur.text || '';
  const file = h('input', { type: 'file', accept: '.lrc,.txt,text/plain', hidden: true });
  file.addEventListener('change', async () => { const f = file.files[0]; if (f) ta.value = await f.text(); });
  const link = h('input', { type: 'text', class: 'ly-link', placeholder: 'Ссылка на текст из LRCLIB или номер записи', spellcheck: 'false', autocomplete: 'off' });
  const loadBtn = h('button', { class: 'btn sm primary', type: 'button', html: icon('link') + 'Загрузить по ссылке' });
  let m = null;
  const byLink = async () => {
    const url = link.value.trim();
    if (!url) { toast('Вставьте ссылку на текст из LRCLIB', 'err'); link.focus(); return; }
    loadBtn.disabled = true;
    try {
      const r = await lyrics.loadByLink(t, url);
      if (m) m.close();
      if (r.applied) { views.refreshCurrentRow(); toast('Текст загружен: ' + r.match, 'ok'); }
      else lyricsver.open(S.byId.get(t.id) || t, { items: r.items });
    } catch (e) { toast(e.message, 'err'); loadBtn.disabled = false; }
  };
  loadBtn.addEventListener('click', byLink);
  link.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); byLink(); } });
  m = modal({
    title: `Текст: ${t.title}`, wide: true,
    body: [
      h('div', { class: 'field' }, h('span', {}, 'Загрузить из LRCLIB по ссылке'),
        h('div', { class: 'lv-search' }, link, loadBtn),
        h('div', { class: 'hint' }, 'Подойдёт ссылка на запись или поиск lrclib.net, адрес вида /api/get/… или просто номер записи. Если запись одна, текст подставится сразу и заменит нынешний.')),
      h('label', { class: 'field' }, 'Текст песни', ta),
      h('div', { style: { marginTop: '.7rem' } }, h('button', { class: 'btn sm', type: 'button', onclick: () => file.click(), html: icon('upload') + 'Загрузить файл .lrc или .txt' }), file)],
    actions: [
      { label: 'Отмена' },
      { label: 'Удалить текст', danger: true, run: async () => { await lyrics.saveManual(t.id, ''); views.refreshCurrentRow(); toast('Текст удалён'); } },
      { label: 'Сохранить', primary: true, run: async () => { await lyrics.saveManual(t.id, ta.value); views.refreshCurrentRow(); toast('Текст сохранён', 'ok'); } }],
  });
  if (cur.text) setTimeout(() => ta.focus(), 100);  // правка готового текста: курсор сразу в нём, а не в поле ссылки
}

// ============================================================ настройки
const saveSoon = debounce(() => post('/api/settings', S.settings).catch(() => {}), 400);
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
  if ('viz' in p || 'lowRam' in p || 'scopeStyle' in p) { viz.clear(); requestAnimationFrame(() => viz.sizeCanvases()); }
  if ('scopeStyle' in p) viz.tag((viz.SCOPES.find((x) => x[0] === p.scopeStyle) || [0, ''])[1]);
  if ('scale' in p || 'density' in p) { views.refreshCurrentRow(); viz.sizeCanvases(); }
  if ('dynamic' in p) paintCoverColors(S.cur);
  if ('volPerTrack' in p) { player.volumeModeChanged(); toast(C().volPerTrack ? 'Громкость теперь своя у каждого трека' : 'Громкость общая для всех треков'); }
  lyrics.forceSync();
}

bus.on('scope-cycle', () => {  // нажатие на экран осциллографа: следующий вид по кругу
  const i = viz.SCOPES.findIndex((x) => x[0] === C().scopeStyle);
  const next = viz.SCOPES[(i + 1) % viz.SCOPES.length][0];
  setCfg({ scopeStyle: next });
  const el = document.querySelector('#settings .seg [data-v="' + next + '"]');  // если окно настроек открыто, подсветка кнопки тоже обновится
  if (el) [...el.parentNode.children].forEach((b) => b.classList.toggle('on', b === el));
});

const TABS = [['look', 'Вид', 'palette'], ['motion', 'Анимации', 'motion'], ['lyrics', 'Тексты песен', 'lyrics'], null, ['lib', 'Библиотека', 'disc'], ['sys', 'Система', 'monitor']];
let tab = 'look';

function seg(key, opts) {
  const el = h('div', { class: 'seg', role: 'group' });
  const num = typeof opts[0][0] === 'number';
  const paint = () => [...el.children].forEach((b) => b.classList.toggle('on', String(C()[key]) === b.dataset.v));
  for (const [v, l] of opts) el.append(h('button', { type: 'button', dataset: { v: String(v) }, onclick: () => { setCfg({ [key]: num ? Number(v) : v }); paint(); } }, l));
  paint(); return el;
}
function sw(key) {
  const b = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(!!C()[key]) });
  b.addEventListener('click', () => { const v = !C()[key]; b.setAttribute('aria-checked', String(v)); setCfg({ [key]: v }); });
  return b;
}
function range(key, min, max, step, fmt) {
  const out = h('em'), inp = h('input', { type: 'range', min, max, step, value: C()[key] });
  const paint = () => { out.textContent = fmt(+inp.value); inp.style.setProperty('--p', ((inp.value - min) / (max - min)) * 100 + '%'); };
  inp.addEventListener('input', () => { paint(); setCfg({ [key]: +inp.value }); });
  paint(); return [inp, out];
}
const row = (label, desc, ctl, out) => h('div', { class: 's-row' }, h('div', { class: 'lab' }, h('span', {}, label), out || null), ctl, desc ? h('div', { class: 'desc' }, desc) : null);
const inline = (label, desc, ctl) => h('div', { class: 's-row inline' }, h('div', { class: 'txt' }, h('div', { class: 'lab' }, h('span', {}, label)), desc ? h('div', { class: 'desc' }, desc) : null), ctl);
const rangeRow = (label, key, min, max, step, fmt, desc) => { const [i, o] = range(key, min, max, step, fmt); return row(label, desc, i, o); };

// Выбор своего фона: GIF, PNG, JPG или WebP до 40 МБ
function bgImageRow() {
  const file = h('input', { type: 'file', accept: 'image/gif,image/png,image/jpeg,image/webp', hidden: true });
  const info = h('div', { class: 'desc' });
  const paint = () => { info.textContent = C().bgVer ? 'Картинка загружена. GIF двигается; в режиме экономии показывается его первый кадр.' : 'Картинка не выбрана.'; };
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return;
    if (f.size > 40e6) { toast('Файл больше 40 МБ', 'err'); return; }
    try {
      await putBlob('/api/background', f);
      setCfg({ bgVer: Date.now(), bgStyle: 'image' });
      toast('Фон установлен', 'ok'); paint();
      const seg = document.querySelector('#settings .seg [data-v="image"]'); if (seg) [...seg.parentNode.children].forEach((b) => b.classList.toggle('on', b === seg));
    } catch (e) { toast('Не удалось загрузить картинку: нужен GIF, PNG, JPG или WebP', 'err'); }
    file.value = '';
  });
  const remove = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
    await fetch('/api/background', { method: 'DELETE', headers: { 'X-Pulsar': '1' } });
    setCfg({ bgVer: 0, bgStyle: C().bgStyle === 'image' ? 'aurora' : C().bgStyle }); paint(); toast('Свой фон убран');
  } }, 'Убрать');
  paint();
  const [dim, dimOut] = range('bgDim', 0, 85, 5, (v) => v + '%');
  return h('div', { class: 's-row stack' },
    h('div', { class: 'lab' }, h('span', {}, 'Своя картинка или GIF')),
    h('div', { style: { display: 'flex', gap: '.5rem', flexWrap: 'wrap' } }, h('button', { class: 'btn sm primary', type: 'button', onclick: () => file.click(), html: icon('upload') + 'Выбрать файл' }), remove, file),
    info,
    h('div', { class: 'lab', style: { marginTop: '.6rem' } }, h('span', {}, 'Затемнение картинки'), dimOut), dim);
}

function tabLook() {
  const g = h('div', { class: 's-group' });
  const swatches = h('div', { class: 'swatches' });
  const inputs = {};
  const mark = () => [...swatches.children].forEach((x) => x.classList.toggle('on', x.dataset.k === C().theme));
  const entries = [...Object.entries(theme.PRESETS), ['custom', { name: 'Свои', bg: C().cBg, a: C().cA, b: C().cB }]];
  for (const [k, p] of entries) {
    swatches.append(h('button', { type: 'button', class: 'sw', dataset: { k }, onclick: () => {
      if (k === 'custom') setCfg({ theme: k });
      else { setCfg({ theme: k, cBg: p.bg, cFg: p.fg, cA: p.a, cB: p.b }); for (const [kk, v] of [['cBg', p.bg], ['cFg', p.fg], ['cA', p.a], ['cB', p.b]]) inputs[kk].value = v; }
      mark();
    } }, h('i', { style: { background: `linear-gradient(135deg, ${p.a} 0 36%, ${p.b} 36% 68%, ${p.bg} 68%)` } }), p.name));
  }
  mark();
  const colors = h('div', { class: 'colors' });
  for (const [k, label] of [['cBg', 'Фон'], ['cFg', 'Текст'], ['cA', 'Акцент 1'], ['cB', 'Акцент 2']]) {
    const inp = h('input', { type: 'color', value: C()[k], 'aria-label': label });
    inp.addEventListener('input', () => { setCfg({ [k]: inp.value, theme: 'custom' }); mark(); });
    inputs[k] = inp; colors.append(h('label', { class: 'color' }, inp, label));
  }
  g.append(h('div', { class: 's-h' }, 'Тема'), swatches, colors,
    inline('Цвета по обложке', 'Подсветка меняется под обложку играющего трека.', sw('dynamic')),
    h('div', { class: 's-h' }, 'Оформление'),
    row('Фон', null, seg('bgStyle', [['aurora', 'Сияние'], ['gradient', 'Градиент'], ['cover', 'Обложка'], ['image', 'Своя картинка'], ['flat', 'Ровный']])),
    bgImageRow(),
    row('Форма обложки', 'В режиме «Винил» обложка вращается, пока играет музыка.', seg('coverShape', [['rounded', 'Скругл.'], ['square', 'Квадрат'], ['vinyl', 'Винил']])),
    rangeRow('Скругление углов', 'radius', 0, 28, 1, (v) => v + ' px'),
    rangeRow('Размытие стекла', 'blur', 0, 40, 1, (v) => v + ' px'),
    rangeRow('Прозрачность панелей', 'glass', 20, 95, 1, (v) => v + '%'),
    rangeRow('Масштаб интерфейса', 'scale', 85, 125, 5, (v) => v + '%'),
    row('Плотность списка', null, seg('density', [['compact', 'Компактно'], ['comfortable', 'Обычно'], ['roomy', 'Просторно']])),
    row('Шрифт', null, seg('font', [['pulsar', 'Pulsar'], ['system', 'Система'], ['serif', 'Антиква'], ['mono', 'Моно'], ['rounded', 'Круглый']])),
    inline('Зернистость', 'Тонкая плёнка поверх фона.', sw('grain')));
  return g;
}

function tabMotion() {
  const g = h('div', { class: 's-group' });
  g.append(h('div', { class: 's-h' }, 'Анимации'),
    row('Режим', '«Меньше» оставляет только переходы, «Выкл» убирает всё движение.', seg('anim', [['full', 'Все'], ['reduced', 'Меньше'], ['off', 'Выкл']])),
    rangeRow('Скорость', 'animSpeed', 50, 200, 10, (v) => v + '%'),
    h('div', { class: 's-h' }, 'Визуализатор'),
    row('Вид', 'Рисуется на экране «Сейчас играет» и только пока играет музыка.', seg('viz', [['bars', 'Столбцы'], ['wave', 'Волна'], ['ring', 'Кольцо'], ['scope', 'Осциллограф'], ['off', 'Выкл']])),
    row('Вид осциллографа', 'Луч: чёткая развёртка, картинка стоит на месте. Фосфор: тот же луч с послесвечением, как на электронно-лучевой трубке. Круг: волна, свёрнутая в кольцо. XY: левый и правый каналы друг против друга (у моно-записи получается вертикальная линия). Вид можно менять и нажатием на сам экран осциллографа.', seg('scopeStyle', viz.SCOPES)),
    rangeRow('Чувствительность', 'vizSens', 40, 200, 10, (v) => v + '%'),
    row('Частота кадров', '30 кадров заметно легче для процессора.', seg('vizFps', [[30, '30'], [60, '60']])));
  return g;
}

function tabLyrics() {
  const g = h('div', { class: 's-group' });
  g.append(h('div', { class: 's-h' }, 'Текст песни'),
    inline('Показывать текст', 'На экране «Сейчас играет» текст идёт рядом с обложкой и прокручивается под трек.', sw('lyricsOn')),
    inline('Строка текста в панели плеера', 'Текущая строка под названием трека.', sw('lyricsBar')),
    inline('Искать тексты сами', 'Для новых треков текст ищется в LRCLIB автоматически.', sw('auto_lyrics')),
    inline('Искать и на других сайтах', 'Если в LRCLIB нет текста с таймингами, Pulsar ищет в NetEase Cloud Music, а простой текст — в lyrics.ovh. Найденное проверяется так же строго, как текст из LRCLIB.', sw('lyrics_more')),
    inline('Прокрутка без таймингов', 'Если у текста нет таймкодов, строки распределяются по длине трека.', sw('lyricsPlain')),
    h('div', { class: 's-h' }, 'Вид'),
    row('Анимация текста', 'Как строки появляются при открытии экрана и как загорается новая. «Плавная»: мягкий выезд снизу. «Живая»: с пружинкой, слова слегка подпрыгивают. «Спокойная»: только проявление. Если анимации выключены в разделе «Анимации», этот выбор не действует.', seg('lyricsAnim', [['flow', 'Плавная'], ['pop', 'Живая'], ['fade', 'Спокойная'], ['off', 'Выкл']])),
    row('Подсветка текста', 'По словам: каждое слово загорается в свой момент (в базе тайминги только у строк, поэтому время слов оценивается по слогам). Плавно: одна полоса по всей строке.', seg('lyricsFill', [['words', 'По словам'], ['line', 'Плавно по строке'], ['off', 'Выкл']])),
    inline('Размывать дальние строки', null, sw('lyricsBlur')),
    row('Цвет активной строки', null, seg('lyricsStyle', [['light', 'Светлый'], ['accent', 'Акцентный']])),
    row('Выравнивание', null, seg('lyricsAlign', [['left', 'Слева'], ['center', 'По центру']])),
    rangeRow('Размер текста', 'lyricsSize', 70, 150, 5, (v) => v + '%'),
    h('div', { class: 's-h' }, 'Массовый поиск'),
    h('div', { class: 's-row stack' }, h('div', { class: 'desc' }, 'Найти тексты для всех треков, у которых их ещё нет. Поиск идёт в фоне.'),
      h('div', { class: 's-btns' },
        h('button', { class: 'btn', onclick: async () => { try { const d = await post('/api/lyrics/find-missing', { retry: false }); toast(d.queued ? `Ищу тексты: ${d.queued}` : 'Для всех треков текст уже искали', d.queued ? 'ok' : ''); startPolling(); } catch (e) { toast(e.message, 'err'); } }, html: icon('mic') + 'Найти недостающие' }),
        h('button', { class: 'btn', onclick: async () => { try { const d = await post('/api/lyrics/find-missing', { retry: true }); toast(`Повторяю поиск: ${d.queued}`, 'ok'); startPolling(); } catch (e) { toast(e.message, 'err'); } }, html: icon('refresh') + 'Повторить для ненайденных' }))));
  return g;
}

function tabLib() {
  const g = h('div', { class: 's-group' });
  const path = h('input', { type: 'text', placeholder: 'C:\\Музыка или /home/user/Music', spellcheck: 'false' });
  g.append(h('div', { class: 's-h' }, 'Загрузка с SoundCloud'),
    row('Одновременные загрузки', 'Больше загрузок идут быстрее, но сильнее нагружают сеть и диск.', seg('concurrency', [[1, '1'], [2, '2'], [3, '3'], [4, '4']])),
    h('div', { class: 's-row stack' }, h('div', { class: 'desc' }, 'Плейлист, альбом или лайки по ссылке. Или найти отдельные треки поиском.'), h('div', { class: 's-btns' },
      h('button', { class: 'btn', onclick: () => { openSettings(false); views.importDialog(); }, html: icon('cloud') + 'Импорт плейлиста' }),
      h('button', { class: 'btn', onclick: () => { openSettings(false); go('sc'); }, html: icon('search') + 'Поиск на SoundCloud' }))),
    h('div', { class: 's-h' }, 'Свои треки'),
    h('div', { class: 's-row stack' }, h('div', { class: 'desc' }, 'Перетащите файлы или папку в окно плеера. Файлы копируются в папку Pulsar.'),
      h('div', { class: 's-btns' },
        h('button', { class: 'btn', onclick: () => $('#file-in').click(), html: icon('upload') + 'Добавить файлы' }),
        h('button', { class: 'btn', onclick: async () => { try { const d = await post('/api/open-folder'); toast('Папка с музыкой: ' + d.path, '', 6000); } catch (e) { toast(e.message, 'err'); } }, html: icon('folder') + 'Открыть папку с музыкой' }))),
    h('div', { class: 's-row stack' }, h('div', { class: 'lab' }, h('span', {}, 'Подключить папку без копирования')),
      h('div', { class: 'desc' }, 'Укажите путь к папке с музыкой. Файлы останутся на месте, Pulsar только добавит их в библиотеку.'),
      h('div', { class: 's-inrow' }, h('label', { class: 'field' }, path),
      h('button', { class: 'btn', onclick: async () => {
        if (!path.value.trim()) { toast('Укажите путь к папке', 'err'); return; }
        try { await post('/api/scan', { path: path.value.trim() }); toast('Сканирую папку…', 'ok'); startPolling(); } catch (e) { toast(e.message, 'err'); }
      }, html: icon('folder') + 'Подключить' }))));
  return g;
}

const BR = { chrome: 'Chrome', firefox: 'Firefox', brave: 'Brave', vivaldi: 'Vivaldi', chromium: 'Chromium', edge: 'Edge' };
function tabSys() {
  const g = h('div', { class: 's-group' });
  const kv = h('dl', { class: 'kv' }, h('dt', {}, 'Статус'), h('dd', {}, 'Загружаю…'));
  const brHost = h('div', { class: 's-row' }, h('div', { class: 'desc' }, 'Ищу установленные браузеры…'));
  get('/api/status').then((d) => {
    const act = d.browsers.active;
    const rows = [['Версия', d.version], ['Память сервера', d.rss_mb + ' МБ'], ['Треков', d.tracks], ['Python', d.python], ['yt-dlp', d.ytdlp || 'не установлен'], ['Окно', act ? (BR[act] || act) : 'обычная вкладка браузера'], ['Аудиограф', audiofx.describe()], ['Данные', d.data]];
    kv.replaceChildren(...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))]));
    const opts = [['auto', 'Авто'], ...d.browsers.found.map((b) => [b.id, b.label])];
    const note = !d.browsers.found.length ? 'Подходящий браузер не найден: Pulsar откроется в обычной вкладке. Установите Chrome или Firefox.'
      : 'Авто выбирает Chrome, затем Firefox, и берёт Edge, только если больше ничего не установлено. Применится при следующем запуске Pulsar.';
    brHost.replaceChildren(h('div', { class: 'lab' }, h('span', {}, 'Браузер для окна')), seg('browser', opts), h('div', { class: 'desc' }, note));
  }).catch(() => { brHost.replaceChildren(h('div', { class: 'desc' }, 'Не удалось получить список браузеров.')); });
  g.append(h('div', { class: 's-h' }, 'Окно приложения'), brHost,
    h('div', { class: 's-h' }, 'Производительность'),
    inline('Экономия в фоне', 'Пока окно плеера свёрнуто или вы работаете в другом окне, автоматически включается режим экономии. Как только вернётесь к плееру, всё снова как было. Музыка при этом не прерывается.', sw('autoEco')),
    inline('Режим экономии памяти', 'Отключает размытие, фоновую анимацию и визуализатор. Меньше нагрузка на видеокарту и процессор, окно занимает на десятки мегабайт меньше.', sw('lowRam')),
    h('div', { class: 's-h' }, 'О программе'), kv,
    h('div', { class: 's-h' }, 'Горячие клавиши'),
    h('dl', { class: 'kv' },
      ...[['Пробел', 'играть и пауза'], ['← →', 'перемотка на 5 с'], ['Ctrl + ← →', 'предыдущий и следующий'], ['↑ ↓', 'громкость'], ['L', 'экран «Сейчас играет»'], ['Q', 'очередь'],
        ['S / R', 'перемешать / повтор'], ['E', 'эквалайзер'], ['F', 'скорость трека'], ['M', 'без звука'], ['/', 'поиск'], ['Ctrl + ,', 'настройки']].flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    h('div', { class: 's-h' }, 'Служебное'),
    h('div', { class: 's-row' }, h('div', { class: 's-btns' },
      h('button', { class: 'btn', onclick: async () => { if (!(await confirmBox('Сбросить настройки?', 'Внешний вид и параметры вернутся к стандартным. Треки и плейлисты не изменятся.', 'Сбросить'))) return; S.settings = {}; theme.applySettings({}); post('/api/settings', {}).catch(() => {}); onCfg({ bgStyle: 1, lyricsOn: 1, eqOn: 1 }); fxpanel.refreshEq(); buildSettings(); }, html: icon('refresh') + 'Сбросить настройки' }),
      h('button', { class: 'btn danger', onclick: quit, html: icon('close') + 'Выйти из Pulsar' }))));
  return g;
}

function buildSettings() {
  const root = $('#settings');
  const body = h('div', { class: 's-body' });
  const builders = { look: tabLook, motion: tabMotion, lyrics: tabLyrics, lib: tabLib, sys: tabSys };
  const nav = h('nav', { class: 's-nav', role: 'tablist' });
  const q = h('input', { type: 'text', placeholder: 'Поиск', spellcheck: 'false', 'aria-label': 'Поиск по настройкам' });
  nav.append(h('label', { class: 's-search', html: icon('search') }, q));
  const items = [];
  for (const t of TABS) {
    if (!t) { nav.append(h('hr')); continue; }
    const [k, l, ic] = t;
    const b = h('button', { class: 's-tab', role: 'tab', dataset: { k }, onclick: () => { q.value = ''; show(k); }, html: icon(ic) }, l);
    items.push(b); nav.append(b);
  }
  const show = (k) => { tab = k; items.forEach((b) => b.classList.toggle('on', b.dataset.k === k)); body.replaceChildren(builders[k]()); body.scrollTop = 0; };
  // поиск: все разделы сразу, видны только подходящие строки и их заголовки
  q.addEventListener('input', () => {
    const v = q.value.trim().toLowerCase();
    if (!v) { show(tab); return; }
    items.forEach((b) => b.classList.remove('on'));
    const groups = TABS.filter(Boolean).map(([k, l]) => { const g = builders[k](); g.prepend(h('div', { class: 's-title' }, l)); return g; });
    let any = false;
    for (const g of groups) {
      let head = null, headShown = false, groupShown = false;
      for (const el of [...g.children]) {
        if (el.classList.contains('s-title')) continue;
        if (el.classList.contains('s-h')) { head = el; headShown = false; el.hidden = true; continue; }
        const hit = el.textContent.toLowerCase().includes(v);
        el.hidden = !hit;
        if (hit) { groupShown = true; if (head && !headShown) { head.hidden = false; headShown = true; } }
      }
      g.hidden = !groupShown; any = any || groupShown;
    }
    body.replaceChildren(...groups, any ? '' : h('div', { class: 's-none' }, `Ничего не нашлось по запросу «${q.value.trim()}»`));
    body.scrollTop = 0;
  });
  root.replaceChildren(h('header', {}, h('span', {}, 'Настройки'), h('button', { class: 'icon-btn', 'aria-label': 'Закрыть', html: icon('close'), onclick: () => openSettings(false) })),
    h('div', { class: 's-wrap' }, nav, body));
  show(tab);
}
document.addEventListener('pointerdown', (e) => {  // щелчок мимо окна настроек закрывает его
  const el = $('#settings');
  if (el && el.classList.contains('open') && !el.contains(e.target) && !e.target.closest('#modal-root, .menu, #toasts, #settings-btn')) openSettings(false);
});
function openSettings(on) {
  const el = $('#settings');
  const open = on == null ? !el.classList.contains('open') : on;
  if (open) { buildSettings(); closeJobs(); openQueue(false); }
  el.classList.toggle('open', open);
  document.body.classList.toggle('s-open', open);
}

async function quit() {
  if (!(await confirmBox('Выйти из Pulsar?', 'Музыка остановится, фоновые загрузки прервутся.', 'Выйти', true))) return;
  try { await post('/api/shutdown'); } catch (e) { /* сервер уже закрывается */ }
  audio.pause();
  document.body.replaceChildren(h('div', { style: { display: 'grid', placeItems: 'center', height: '100vh', textAlign: 'center', padding: '2rem', background: 'var(--bg)', color: 'var(--fg)' } },
    h('div', {}, h('h1', { style: { font: '900 2.6rem var(--f-display)' } }, 'Pulsar остановлен'), h('p', { style: { color: 'var(--dim)', marginTop: '.6rem' } }, 'Это окно можно закрыть.'))));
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
  if (!list.length) { toast('Среди файлов нет аудио: нужны mp3, m4a, flac, ogg или wav', 'err'); return; }
  chain = chain.then(async () => {
    const tt = stickyToast(); let ok = 0, fail = 0, lastErr = '';
    for (let i = 0; i < list.length; i++) {
      tt.set(`Загружаю ${i + 1} из ${list.length}: ${list[i].name}`);
      try { await upload(list[i], (p) => tt.set(`Загружаю ${i + 1} из ${list.length}: ${list[i].name} (${Math.round(p * 100)}%)`)); ok++; }
      catch (e) { fail++; lastErr = e.message; }
      if (i % 8 === 7) await refresh().catch(() => {});
    }
    tt.close();
    await refresh().catch(() => {}); covers.run(); startPolling();
    if (ok) toast(`Добавлено: ${ok} ${plural(ok, 'трек', 'трека', 'треков')}${fail ? `, не удалось: ${fail}` : ''}`, fail ? '' : 'ok');
    else toast(lastErr || 'Не удалось добавить файлы', 'err');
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
  $('#drop-in').replaceChildren(h('span', { html: icon('upload') }), h('span', {}, 'Отпустите, чтобы добавить'));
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
      if ($('#settings').classList.contains('open')) openSettings(false);
      else if ($('#np').classList.contains('open')) openNP(false);
      else if ($('#eq-pop').classList.contains('open')) fxpanel.toggleEq(false);
      else if ($('#fx-pop').classList.contains('open')) fxpanel.toggleFx(false);
      else if ($('#queue').classList.contains('open')) openQueue(false);
      else if ($('#jobs-pop').classList.contains('open')) toggleJobs(false);
      else $('#side').classList.remove('open');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); openSettings(); return; }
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
    else if (k === 's' || k === 'ы') player.toggleShuffle();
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
  $('#view').replaceChildren(h('div', { class: 'page' }, h('div', { class: 'notice' }, msg || 'Не удалось связаться с плеером. Запустите run.py и обновите страницу.')));
}

async function boot() {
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
      if (theme.setBackgroundEco(away)) { paintAmbient(); viz.clear(); requestAnimationFrame(() => viz.sizeCanvases()); }
    }, away ? 1500 : 0);
  };
  window.addEventListener('blur', bgCheck); window.addEventListener('focus', bgCheck);
  document.addEventListener('visibilitychange', bgCheck);
  bus.on('settings-applied', bgCheck);
  wireBar(); wireDrop(); wireHotkeys(); initJobs(); buildNPTools();
  lyrics.attach();
  fxpanel.init({ setCfg, refreshRows: () => views.refreshCurrentRow() });
  lyrics.setHandlers({ edit: () => openLyricsEditor(player.track()), versions: () => { const t = player.track(); if (t) lyricsver.open(t); } });
  views.setRouter(go); views.setEditors({ lyrics: openLyricsEditor });
  try { await refresh(); } catch (e) { fatal(e.message); return; }
  theme.applySettings(S.settings);
  bus.emit('settings-applied');
  audiofx.sync();
  $('#np').classList.toggle('np-solo', !theme.current().lyricsOn);
  renderNav();
  renderRoute();
  player.restore();
  covers.run();
  startPolling();
}
boot();
