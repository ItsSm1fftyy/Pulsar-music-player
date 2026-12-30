// Окно настроек: разделы слева, поиск по всем настройкам, у каждой строки свой значок.
import { get, post, del } from './api.js';
import { S } from './store.js';
import * as theme from './theme.js';
import * as audiofx from './audiofx.js';
import * as fxpanel from './fxpanel.js';
import * as viz from './viz.js';
import * as views from './views.js';
import * as remote from './remote.js';
import { startPolling, closeJobs } from './jobs.js';
import { confirmBox } from './ui.js';
import { $, h, icon, toast } from './util.js';
import { t as T, DS, LANG, LANGS, weekdayLabel, dateLabel } from './i18n.js';

let X = {};  // setCfg, onCfg, go, quit, openQueue — из app.js
export const init = (ctx) => { X = ctx; };
const C = () => theme.current();
const setCfg = (p) => X.setCfg(p);

const SAMPLE_DAY = new Date(2026, 10, 21);  // суббота, 21 ноября: образец для выбора вида даты
const TABS = [
  ['look', T('Вид'), 'palette'], ['glass', T('Стекло и кнопки'), 'glass'], ['bg', T('Обои'), 'image'], ['player', T('Плеер и главная'), 'player'], null,
  ['np', T('Сейчас играет'), 'mic'], ['island', T('Островок'), 'island'], ['lyrics', T('Тексты песен'), 'lyrics'], ['motion', T('Анимации'), 'motion'], ['viz', T('Визуализатор'), 'wave'], null,
  ['sound', T('Звук'), 'headphones'], ['wave', T('Моя волна'), 'radio'], ['lib', T('Библиотека'), 'disc'], ['sys', T('Система'), 'monitor'],
];
let tab = 'look';

// ---- элементы управления
const ic = (name) => h('i', { class: 's-ic', html: icon(name) });
function seg(key, opts, after) {
  const el = h('div', { class: 'seg', role: 'group' });
  const num = typeof opts[0][0] === 'number';
  const paint = () => [...el.children].forEach((b) => b.classList.toggle('on', String(C()[key]) === b.dataset.v));
  for (const [v, l, i] of opts) {
    el.append(h('button', { type: 'button', dataset: { v: String(v) }, html: (i ? icon(i) : '') + `<span>${l}</span>`,
      onclick: () => { setCfg({ [key]: num ? Number(v) : v }); paint(); if (after) after(v); } }));
  }
  paint(); return el;
}
function sw(key, after) {
  const b = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(!!C()[key]) });
  b.addEventListener('click', () => { const v = !C()[key]; b.setAttribute('aria-checked', String(v)); setCfg({ [key]: v }); if (after) after(v); });
  return b;
}
function range(key, min, max, step, fmt) {
  const out = h('em'), inp = h('input', { type: 'range', min, max, step, value: C()[key] });
  const paint = () => { out.textContent = fmt(+inp.value); inp.style.setProperty('--p', ((inp.value - min) / (max - min)) * 100 + '%'); };
  inp.addEventListener('input', () => { paint(); setCfg({ [key]: +inp.value }); });
  paint(); return [inp, out];
}
const lab = (i, label, out) => h('div', { class: 'lab' }, ic(i), h('span', {}, label), out || null);
const row = (i, label, desc, ctl, out) => h('div', { class: 's-row' }, lab(i, label, out), ctl, desc ? h('div', { class: 'desc' }, desc) : null);
const inline = (i, label, desc, ctl) => h('div', { class: 's-row inline' }, h('div', { class: 'txt' }, lab(i, label), desc ? h('div', { class: 'desc' }, desc) : null), ctl);
const rangeRow = (i, label, key, min, max, step, fmt, desc) => { const [inp, o] = range(key, min, max, step, fmt); return row(i, label, desc, inp, o); };
const head = (t) => h('div', { class: 's-h' }, t);
const pct = (v) => v + '%';
const px = (v) => (v ? v + ' px' : T('выкл'));
const btn = (i, label, fn, cls = '') => h('button', { class: 'btn ' + cls, type: 'button', onclick: fn, html: icon(i) + label });

// ============================================================ Вид
function tabLook() {
  const g = h('div', { class: 's-group' });
  const swatches = h('div', { class: 'swatches' });
  const inputs = {};
  const mark = () => [...swatches.children].forEach((x) => x.classList.toggle('on', x.dataset.k === C().theme));
  const entries = [...Object.entries(theme.PRESETS), ['custom', { name: T('Свои'), bg: C().cBg, a: C().cA, b: C().cB }]];
  for (const [k, p] of entries) {
    swatches.append(h('button', { type: 'button', class: 'sw', dataset: { k }, onclick: () => {
      if (k === 'custom') setCfg({ theme: k });
      else { setCfg({ theme: k, cBg: p.bg, cFg: p.fg, cA: p.a, cB: p.b }); for (const [kk, v] of [['cBg', p.bg], ['cFg', p.fg], ['cA', p.a], ['cB', p.b]]) inputs[kk].value = v; }
      mark();
    } }, h('i', { style: { background: `linear-gradient(135deg, ${p.a} 0 36%, ${p.b} 36% 68%, ${p.bg} 68%)` } }), p.name));
  }
  mark();
  const colors = h('div', { class: 'colors' });
  for (const [k, label] of [['cBg', T('Фон')], ['cFg', T('Текст')], ['cA', T('Акцент 1')], ['cB', T('Акцент 2')]]) {
    const inp = h('input', { type: 'color', value: C()[k], 'aria-label': label });
    inp.addEventListener('input', () => { setCfg({ [k]: inp.value, theme: 'custom' }); mark(); });
    inputs[k] = inp; colors.append(h('label', { class: 'color' }, inp, label));
  }
  // язык: подпись на двух языках, чтобы переключатель нашёлся, даже если выбран незнакомый язык
  const langRow = row('globe', LANG === 'en' ? 'Language' : T('Язык') + ' · Language', T('Окно перезагрузится, очередь и место в треке сохранятся.'),
    seg('lang', [['auto', T('Как в системе')], ...LANGS], (v) => X.setLang(v)));
  g.append(head(T('Язык')), langRow,
    head(T('Тема')), swatches, colors,
    inline('sparkle', T('Цвета по обложке'), T('Подсветка меняется под обложку играющего трека.'), sw('dynamic')),
    row('shapes', T('Цвет значков'), T('Значки в настройках и на боковой панели. «Как текст» подстраивается под тему.'), seg('iconColor', [['auto', T('Как текст'), 'sun'], ['white', T('Белые')], ['black', T('Чёрные')], ['accent', T('Акцентные'), 'drop']])),
    head(T('Форма и размер')),
    row('disc', T('Форма обложки'), T('В режиме «Пластинка» обложка круглая и вращается, пока играет музыка.'), seg('coverShape', [['rounded', T('Скруглённая'), 'squircle'], ['square', T('Квадрат'), 'square'], ['vinyl', T('Пластинка'), 'vinyl']])),
    inline('sparkle', T('Свечение обложки'), T('Мягкий ореол цвета обложки на экране «Сейчас играет».'), sw('coverGlow')),
    rangeRow('corner', T('Скругление углов'), 'radius', 0, 28, 1, (v) => v + ' px'),
    rangeRow('zoom', T('Масштаб интерфейса'), 'scale', 85, 125, 5, pct),
    row('rows', T('Плотность списка'), null, seg('density', [['compact', T('Компактно')], ['comfortable', T('Обычно')], ['roomy', T('Просторно')]])),
    row('type', T('Шрифт'), null, seg('font', [['pulsar', 'Geologica'], ['system', T('Система')], ['serif', T('Антиква')], ['mono', T('Моно')], ['rounded', T('Круглый')]])),
    inline('grain', T('Зернистость'), T('Тонкая плёнка поверх фона.'), sw('grain')));
  return g;
}

// ============================================================ Стекло и кнопки
function tabGlass() {
  const g = h('div', { class: 's-group' });
  g.append(head(T('Стекло')),
    row('glass', T('Стиль'), T('Жидкое стекло: блики по краям, объём и лёгкое преломление того, что под панелью. Матовое: только размытие. Сплошное: без прозрачности, легче всего для видеокарты.'),
      seg('glassStyle', [['liquid', T('Жидкое стекло'), 'drop'], ['frosted', T('Матовое'), 'blur'], ['solid', T('Сплошное'), 'square']])),
    rangeRow('sparkle', T('Блики'), 'glassShine', 0, 100, 5, pct, T('Яркость светлой кромки и отблеска на кнопках и панелях.')),
    inline('eye', T('Преломление'), T('Края панели плеера и стеклянного островка чуть искажают то, что под ними, как настоящее стекло. Работает в Chrome и Edge. Заметно нагружает видеокарту, особенно с 3D обоями.'), sw('glassRefract')),
    rangeRow('blur', T('Размытие стекла'), 'blur', 0, 40, 1, (v) => v + ' px'),
    rangeRow('layers', T('Плотность панелей'), 'glass', 20, 95, 1, pct, T('Меньше — прозрачнее.')),
    head(T('Кнопки')),
    row('play', T('Кнопка «Играть»'), null, seg('playStyle', [['accent', T('Цвет акцента'), 'drop'], ['light', T('Светлая'), 'sun'], ['glass', T('Стеклянная'), 'glass']])));
  return g;
}

// ============================================================ Обои: подразделы «Фон», «Галерея», «Настройки обоев», «3D обои»
const BG_SUBS = [['style', T('Фон'), 'layers'], ['gallery', T('Галерея'), 'image'], ['image', T('Настройки обоев'), 'settings'], ['dots', T('3D обои'), 'sphere']];
let bgSub = 'gallery';

// миниатюра 320 px из первого кадра: галерея показывает её, а не сам файл (большой GIF целиком занял бы много памяти)
async function makeThumb(id, blob) {
  try {
    const bmp = await createImageBitmap(blob, { resizeWidth: 320, resizeQuality: 'medium' });
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
    const jpg = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
    await fetch(`/api/wallpapers/${id}/thumb`, { method: 'PUT', headers: { 'X-Pulsar': '1' }, body: jpg });
    return true;
  } catch (e) { return false; }
}
async function uploadWallpaper(f) {
  const r = await fetch('/api/wallpapers', { method: 'PUT', headers: { 'X-Pulsar': '1' }, body: f });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || T('Не удалось сохранить обои'));
  await makeThumb(d.id, f);
  return d;
}
const useWallpaper = (w) => setCfg({ bgStyle: 'image', bgKind: w.kind, [w.kind === 'gif' ? 'bgGif' : 'bgPhoto']: w.id });

function gallery() {
  const wrap = h('div', { class: 's-group-in' });
  const file = h('input', { type: 'file', accept: 'image/gif,image/png,image/jpeg,image/webp', multiple: true, hidden: true });
  const grid = h('div', { class: 'wp-gallery' });
  const paint = (items) => {
    const c = C(), active = c.bgStyle === 'image' ? (c.bgKind === 'gif' ? c.bgGif : c.bgPhoto) : '';
    const tile = (w) => {
      const on = w.id === active, chosen = w.id === c.bgPhoto || w.id === c.bgGif;
      const img = h('img', { alt: '', loading: 'lazy', decoding: 'async' });
      img.addEventListener('load', () => img.classList.add('ready'));
      if (w.thumb) img.src = `/api/wallpapers/${w.id}/thumb`;
      else {  // старые обои без миниатюры: делаем её один раз из файла
        fetch('/api/wallpapers/' + w.id).then((r) => r.blob()).then((b) => makeThumb(w.id, b))
          .then((ok) => { img.src = ok ? `/api/wallpapers/${w.id}/thumb?n=1` : '/api/wallpapers/' + w.id; });
      }
      return h('div', { class: 'wp-tile' + (on ? ' on' : chosen ? ' chosen' : ''), role: 'button', tabindex: '0', title: on ? T('Стоит на обоях') : T('Поставить на обои'),
        onclick: (e) => { if (e.target.closest('.wp-del')) return; useWallpaper(w); load(); toast(w.kind === 'gif' ? T('GIF стоит на обоях') : T('Фото стоит на обоях'), 'ok'); },
        onkeydown: (e) => { if (e.key === 'Enter') e.currentTarget.click(); } },
        img, w.kind === 'gif' ? h('span', { class: 'wp-badge' }, 'GIF') : null, on ? h('span', { class: 'wp-on', html: icon('check') }) : null,
        h('button', { class: 'wp-del', type: 'button', title: T('Удалить из галереи'), 'aria-label': T('Удалить'), html: icon('trash'), onclick: async () => {
          if (!(await confirmBox(T('Удалить обои?'), T('Картинка исчезнет из галереи. Это не отменить.'), T('Удалить'), true))) return;
          await del('/api/wallpapers/' + w.id);
          if (w.id === C().bgPhoto) setCfg({ bgPhoto: '' }); if (w.id === C().bgGif) setCfg({ bgGif: '' });
          load(); toast(T('Обои удалены'));
        } }));
    };
    const photos = items.filter((w) => w.kind === 'photo'), gifs = items.filter((w) => w.kind === 'gif');
    const block = (title, list, empty) => [h('div', { class: 'wp-h' }, h('span', {}, title), h('em', {}, String(list.length))),
      list.length ? h('div', { class: 'wp-grid' }, ...list.map(tile)) : h('div', { class: 'desc wp-empty' }, empty)];
    grid.replaceChildren(...block(T('Фото'), photos, T('Здесь появятся загруженные фото.')), ...block('GIF', gifs, T('Здесь появятся загруженные GIF.')));
  };
  const load = () => get('/api/wallpapers').then((d) => paint(d.items)).catch(() => grid.replaceChildren(h('div', { class: 'desc' }, T('Не удалось открыть галерею.'))));
  file.addEventListener('change', async () => {
    const files = [...file.files]; file.value = '';
    let last = null, bad = 0;
    for (const f of files) {
      if (f.size > 40e6) { bad++; continue; }
      try { last = await uploadWallpaper(f); } catch (e) { bad++; }
    }
    if (last) { useWallpaper(last); toast(files.length > 1 ? T('Сохранено в галерею: {n}. Последнее стоит на обоях', { n: files.length - bad }) : (last.kind === 'gif' ? T('GIF сохранён и стоит на обоях') : T('Фото сохранено и стоит на обоях')), 'ok'); }
    if (bad) toast(T('Не подошло файлов: {n}. Нужны GIF, PNG, JPG или WebP до 40 МБ', { n: bad }), 'err');
    load();
  });
  wrap.append(h('div', { class: 's-row stack' }, lab('upload', T('Загрузить обои')),
    h('div', { class: 'desc' }, T('Все загруженные фото и GIF сохраняются здесь. Нажмите на любое, чтобы поставить его снова.')),
    h('div', { class: 's-btns' }, btn('upload', T('Добавить фото или GIF'), () => file.click(), 'sm primary'), file)), grid);
  load();
  return wrap;
}

function bgStyleRows() {
  return [row('layers', T('Что на фоне'), T('3D шар и 3D волна из точек качаются под ритм трека, точки разбегаются от курсора. «Свои обои» — фото или GIF из галереи.'),
    seg('bgStyle', [['sphere', T('3D шар'), 'sphere'], ['wave', T('3D волна'), 'dotwave'], ['image', T('Свои обои'), 'image'], ['aurora', T('Сияние'), 'aurora'], ['gradient', T('Градиент'), 'gradient'], ['cover', T('Обложка'), 'disc'], ['flat', T('Ровный'), 'square']]))];
}
function imageRows() {
  return [
    row('swap', T('Показывать'), T('В галерее выбрано по одному фото и GIF; здесь переключается, какое из них на обоях.'), seg('bgKind', [['photo', T('Фото'), 'image'], ['gif', 'GIF', 'film']], () => { if (C().bgStyle !== 'image') setCfg({ bgStyle: 'image' }); })),
    row('zoom', T('Как вписать'), null, seg('bgFit', [['cover', T('Заполнить экран')], ['contain', T('Целиком')]])),
    inline('blur', T('Размытие обоев'), T('Мягкий расфокус: текст поверх читается легче.'), sw('bgBlurOn')),
    rangeRow('blur', T('Сила размытия'), 'bgBlur', 2, 40, 1, (v) => v + ' px'),
    rangeRow('sun', T('Затемнение'), 'bgDim', 0, 85, 5, pct),
    rangeRow('drop', T('Насыщенность'), 'bgSat', 0, 200, 10, pct),
    inline('cursor', T('Движение за курсором'), T('Обои чуть сдвигаются вслед за мышью, будто лежат глубже экрана.'), sw('bgParallax'))];
}
function dotsRows() {
  const [force, forceOut] = range('wpForce', 20, 250, 10, pct);
  return [
    row('grain', T('Точек'), null, seg('wpDensity', [['low', T('Меньше')], ['mid', T('Средне')], ['high', T('Больше')]])),
    row('shapes', T('Форма точек'), null, seg('wpShape', [['square', T('Квадраты'), 'square'], ['round', T('Круги'), 'target']])),
    rangeRow('target', T('Размер точек'), 'wpSize', 50, 220, 10, pct),
    rangeRow('wave', T('Реакция на ритм'), 'wpBeat', 0, 250, 10, (v) => (v ? v + '%' : T('выкл')), T('Насколько сильно точки качаются под музыку.')),
    rangeRow('orbit', T('Скорость вращения'), 'wpSpin', 0, 300, 10, (v) => (v ? v + '%' : T('стоит'))),
    row('drop', T('Цвет точек'), null, seg('wpColor', [['accent', T('Акцент')], ['mix', T('Два акцента')], ['fg', T('Как текст')]])),
    inline('cursor', T('Точки уходят от курсора'), T('Чем ближе курсор, тем сильнее точки расходятся, потом плавно возвращаются.'), sw('wpMouse')),
    row('cursor', T('Сила отталкивания'), null, force, forceOut),
    h('div', { class: 's-row stack' }, h('div', { class: 'desc' }, T('Шар или волну включает «Фон → Что на фоне».')))];
}

function tabBg(all) {
  const g = h('div', { class: 's-group' });
  const parts = { style: bgStyleRows, gallery: () => [gallery()], image: imageRows, dots: dotsRows };
  if (all) {  // поиск по настройкам: все подразделы подряд
    for (const [k, l] of BG_SUBS) g.append(head(l), ...parts[k]());
    return g;
  }
  const nav = h('div', { class: 's-sub', role: 'tablist' }, ...BG_SUBS.map(([k, l, i]) => h('button', { type: 'button', class: k === bgSub ? 'on' : '', dataset: { sub: k }, html: icon(i) + `<span>${l}</span>`,
    onclick: () => { bgSub = k; rebuild(); } })));
  g.append(nav, ...parts[bgSub]());
  return g;
}

// ============================================================ Плеер и главная
function tabPlayer() {
  const g = h('div', { class: 's-group' });
  g.append(head(T('Панель плеера')),
    row('player', T('Вид панели'), null, seg('barStyle', [['float', T('Парящая')], ['dock', T('Во всю ширину')]])),
    row('layers', T('Панель слева'), T('Остров — отдельная парящая панель со скруглёнными углами, как панель плеера. Сплошная — во всю высоту окна.'), seg('sideStyle', [['island', T('Остров')], ['solid', T('Сплошная')]])),
    row('seekbar', T('Полоса перемотки'), null, seg('seekStyle', [['wave', T('По громкости')], ['thin', T('Тонкая')], ['thick', T('Толстая')]])),
    row('clock', T('Время справа от полосы'), T('Нажатие на время в панели тоже переключает.'), seg('timeMode', [['elapsed', T('Длительность')], ['remaining', T('Сколько осталось')]])),
    inline('list', T('Подписи в боковой панели'), T('Рядом со значками видны названия разделов.'), sw('navLabels')),
    head(T('Главная')),
    inline('radio', T('Новое для вас'), T('Треки из «Моей волны» на главной.'), sw('homeNew', () => X.rerender())),
    inline('user', T('Ваши исполнители'), null, sw('homeArtists', () => X.rerender())),
    inline('star', T('Часто слушаете'), null, sw('homeFrequent', () => X.rerender())),
    inline('clock', T('Недавно добавленные'), null, sw('homeRecent', () => X.rerender())));
  return g;
}

// ============================================================ Сейчас играет
function artPicker() {
  const grid = h('div', { class: 'wp-grid np-art-grid' });
  const file = h('input', { type: 'file', accept: 'image/gif,image/png,image/jpeg,image/webp', hidden: true });
  const paint = (items) => {
    const c = C();
    const tile = (w) => {
      const img = h('img', { alt: '', loading: 'lazy', decoding: 'async', src: w.thumb ? `/api/wallpapers/${w.id}/thumb` : `/api/wallpapers/${w.id}` });
      img.addEventListener('load', () => img.classList.add('ready'));
      return h('div', { class: 'wp-tile' + (c.npArt === 'image' && c.npArtId === w.id ? ' on' : ''), role: 'button', tabindex: '0', title: T('Поставить вместо обложки'),
        onclick: () => { setCfg({ npArt: 'image', npArtId: w.id }); load(); } }, img, w.kind === 'gif' ? h('span', { class: 'wp-badge' }, 'GIF') : null);
    };
    const cover = h('div', { class: 'wp-tile np-cover-tile' + (c.npArt !== 'image' ? ' on' : ''), role: 'button', tabindex: '0', onclick: () => { setCfg({ npArt: 'cover' }); load(); } }, h('span', { html: icon('disc') }), h('b', {}, T('Обложка трека')));
    grid.replaceChildren(cover, ...items.map(tile));
  };
  const load = () => get('/api/wallpapers').then((d) => paint(d.items)).catch(() => paint([]));
  file.addEventListener('change', async () => {
    const f = file.files[0]; file.value = ''; if (!f) return;
    try { const d = await uploadWallpaper(f); setCfg({ npArt: 'image', npArtId: d.id }); toast(T('Картинка стоит вместо обложки'), 'ok'); load(); }
    catch (e) { toast(e.message, 'err'); }
  });
  load();
  return h('div', { class: 's-row stack' }, lab('image', T('Картинка вместо обложки')),
    h('div', { class: 'desc' }, T('Своё фото или GIF на экране «Сейчас играет» для всех треков. Картинки общие с галереей обоев.')),
    h('div', { class: 's-btns' }, btn('upload', T('Загрузить фото или GIF'), () => file.click(), 'sm'), file), grid);
}

function tabNP() {
  const g = h('div', { class: 's-group' });
  g.append(head(T('Вид экрана')),
    row('layers', T('Раскладка'), T('Классика: обложка и название. Карточки: картинка и отдельная карточка плеера с кнопками. Сплошная: всё в одной карточке.'),
      seg('npLayout', [['classic', T('Классика'), 'disc'], ['cards', T('Карточки'), 'rows'], ['solid', T('Сплошная'), 'squircle']], () => rebuild())),
    C().npLayout === 'cards' ? row('swap', T('Плеер'), null, seg('npCardPos', [['below', T('Под картинкой'), 'down'], ['above', T('Над картинкой'), 'up']])) : '',
    C().npLayout === 'solid' ? row('swap', T('Картинка'), null, seg('npMediaPos', [['top', T('Сверху'), 'up'], ['bottom', T('Снизу'), 'down']])) : '',
    C().npLayout !== 'classic' ? row('drop', T('Цвет карточек'), null, seg('npCardStyle', [['glass', T('Стекло'), 'glass'], ['light', T('Светлые'), 'sun'], ['dark', T('Тёмные'), 'square']])) : '',
    C().npLayout !== 'classic' ? inline('radio', T('Плашка «Сейчас играет»'), null, sw('npChip')) : '',
    artPicker());
  const yt = h('div', { class: 's-row stack' }, h('div', { class: 'desc' }, T('Проверяю, есть ли yt-dlp…')));
  get('/api/status').then((d) => {
    if (d.ytdlp) { yt.replaceChildren(lab('check', T('yt-dlp установлен')), h('div', { class: 'desc' }, T('Версия {v}. Клипы ищутся на YouTube.', { v: d.ytdlp }))); return; }
    yt.replaceChildren(lab('download', T('Нужен yt-dlp')), h('div', { class: 'desc' }, T('Клипы ищутся через yt-dlp. Velvet Needle может поставить его сам (pip install --user yt-dlp), это около минуты.')),
      h('div', { class: 's-btns' }, btn('download', T('Установить yt-dlp'), async () => {
        try { await post('/api/ytdlp/install'); startPolling(); toast(T('Устанавливаю yt-dlp, прогресс в «Загрузках»')); } catch (e) { toast(e.message, 'err'); }
      }, 'primary')));
  }).catch(() => yt.replaceChildren(h('div', { class: 'desc' }, T('Не удалось проверить yt-dlp.'))));
  g.append(head(T('Клип на фоне')),
    inline('film', T('Искать клип и ставить на фон'), T('На экране «Сейчас играет» за обложкой и текстом идёт клип трека с YouTube, без звука и в такт с музыкой. Клип скачивается один раз и хранится у трека. Работает для треков из библиотеки.'), sw('clipOn')),
    row('hd', T('Качество'), T('Выше качество — больше файл.'), seg('clipQuality', [['360', '360p'], ['480', '480p'], ['720', '720p']])),
    rangeRow('sun', T('Затемнение клипа'), 'clipDim', 0, 85, 5, pct),
    rangeRow('blur', T('Размытие клипа'), 'clipBlur', 0, 30, 1, px),
    yt);
  return g;
}

// ============================================================ Островок
function islandColorRow() {
  const pick = h('input', { type: 'color', value: C().islandHex, 'aria-label': T('Свой цвет островка') });
  pick.addEventListener('input', () => { setCfg({ islandHex: pick.value, islandColor: 'custom' }); const b = el.querySelector('[data-v="custom"]'); [...b.parentNode.children].forEach((x) => x.classList.toggle('on', x === b)); });
  const el = h('div', { class: 's-row stack' }, lab('drop', T('Цвет')),
    seg('islandColor', [['black', T('Чёрный'), 'square'], ['glass', T('Стекло'), 'glass'], ['accent', T('Акцент'), 'sparkle'], ['custom', T('Свой'), 'drop']], (v) => { if (v === 'custom') pick.click(); }),
    h('label', { class: 'color is-pick' }, pick, T('Свой цвет')));
  return el;
}
// Место островка поверх окон: шесть мест кнопками, а мышью — куда угодно вдоль любого края
const OV_POS = [['t', 0, T('Слева сверху')], ['t', .5, T('Сверху по центру')], ['t', 1, T('Справа сверху')],
  ['b', 0, T('Слева снизу')], ['b', .5, T('Снизу по центру')], ['b', 1, T('Справа снизу')]];
function ovPlace() {
  const c = C(), side = c.ovEdge === 'l' || c.ovEdge === 'r';
  // угол у левого и правого края — тот же угол, что у верхнего и нижнего
  const [e, f] = side && (c.ovF === 0 || c.ovF === 1) ? [c.ovF ? 'b' : 't', c.ovEdge === 'r' ? 1 : 0] : [c.ovEdge, c.ovF];
  const el = h('div', { class: 'ov-pos', role: 'group', 'aria-label': T('Место на экране') });
  for (const [pe, pf, l] of OV_POS) {
    el.append(h('button', { type: 'button', title: l, 'aria-label': l, class: pe === e && pf === f ? 'on' : '', onclick: (ev) => {
      setCfg({ ovEdge: pe, ovF: pf }); [...el.children].forEach((b) => b.classList.toggle('on', b === ev.currentTarget));
    } }));
  }
  return el;
}
function overlayRows(all) {
  if (!S.overlay) return [];
  const rows = [head(T('Поверх всех окон')),
    inline('monitor', T('Островок на рабочем столе'), T('Маленькая плашка у края экрана, видна поверх любых программ. Наведите мышь, и появятся кнопки и перемотка. Перетащите, и она прилипнет к другому краю.'), sw('ovOn', () => { if (!all) rebuild(); }))];
  if (!C().ovOn && !all) return rows;
  return [...rows,
    row('line', T('Что показывать'), T('При наведении название, исполнитель и кнопки видны всегда.'), seg('ovMode', [['mini', T('Только обложка'), 'disc'], ['track', T('Трек'), 'music'], ['line', T('Строка песни'), 'lyrics']])),
    row('swap', T('Место на экране'), T('Или просто перетащите островок мышью.'), ovPlace()),
    row('zoom', T('Размер'), null, seg('ovSize', [['s', T('Мельче')], ['m', T('Обычный')], ['l', T('Крупнее')]])),
    rangeRow('drop', T('Непрозрачность'), 'ovOpacity', 30, 100, 2, pct, T('Цвет общий с островком в плеере, выбирается ниже. При наведении плашка становится плотной.')),
    inline('eye', T('Прятать, пока открыт плеер'), T('Островок появляется, когда вы переключились на другую программу или свернули плеер.'), sw('ovAway')),
    inline('expand', T('Прятать во весь экран'), T('Не показывать поверх игр и видео. Если это выключено, а островка в игре всё равно нет, выберите в ней режим «Полноэкранный в окне».'), sw('ovNoFull')),
    inline('tap', T('Не мешать мыши'), T('Нажатия проходят сквозь островок. Кнопки и перетаскивание тогда не работают.'), sw('ovPass'))];
}
function tabIsland(all) {
  const g = h('div', { class: 's-group' });
  g.append(head(T('Динамический островок')),
    inline('island', T('Включить островок'), T('Плашка вверху экрана. В караоке показывает время и дату. На главном экране — обложку и название трека, по нажатию раскрывается.'), sw('island')),
    inline('mic', T('В караоке'), T('Время и дата на экране «Сейчас играет». При наведении островок немного увеличивается.'), sw('islandNP')),
    inline('home', T('На главном экране'), T('Когда караоке закрыто, островок переезжает туда, где выбрано ниже, и показывает обложку и название.'), sw('islandMain')),
    ...overlayRows(all),
    head(T('Где стоит')),
    row('mic', T('В караоке'), null, seg('islandPosNP', [['tl', T('Слева сверху'), 'alignl'], ['tc', T('Сверху по центру'), 'alignc'], ['bc', T('Снизу над плеером'), 'player']])),
    row('home', T('На главном экране'), null, seg('islandPosMain', [['tc', T('Сверху по центру'), 'alignc'], ['tr', T('Справа сверху'), 'alignr'], ['bc', T('Снизу над плеером'), 'player']])),
    head(T('Вид')),
    islandColorRow(),
    row('zoom', T('Размер'), null, seg('islandSize', [['s', T('Мельче')], ['m', T('Обычный')], ['l', T('Крупнее')]])),
    inline('seekbar', T('Полоска прогресса'), T('Тонкая линия по нижнему краю показывает, сколько трека прошло.'), sw('islandProgress')),
    inline('wave', T('Эквалайзер'), T('Прыгающие полоски, пока играет музыка.'), sw('islandEq')),
    head(T('Поведение')),
    row('tap', T('Нажатие'), null, seg('islandClick', [['mini', T('Мини-текст'), 'expand'], ['karaoke', T('Открыть караоке'), 'mic']])),
    row('line', T('Вид на главном экране'), T('«Раскрывается»: по нажатию становится чуть больше и показывает три строки текста: прошлую, текущую и следующую. «Только текущая строка»: всегда обложка, название и строка, которая звучит сейчас.'),
      seg('islandMode', [['expand', T('Раскрывается'), 'expand'], ['line', T('Только текущая строка'), 'line']])),
    head(T('Верхняя панель в караоке')),
    h('div', { class: 's-row stack' }, h('div', { class: 'desc' }, T('Что показывает островок на экране «Сейчас играет». Каждую часть можно убрать.'))),
    inline('square', T('Фон у панели'), T('Выключите, и останется просто строка сверху, как строка состояния телефона.'), sw('sbBg')),
    inline('clock', T('Время'), null, sw('sbTime')),
    row('clock', T('Формат времени'), null, seg('sbTimeFmt', [['24', '14:05'], ['12', '2:05 PM']])),
    inline('clock', T('Секунды'), null, sw('islandSec')),
    row('calendar', T('День недели'), null, seg('sbWeekday', [['short', weekdayLabel(SAMPLE_DAY, 'short')], ['long', weekdayLabel(SAMPLE_DAY, 'long')], ['off', T('Нет')]])),
    row('calendar', T('Дата'), null, seg('sbDate', [['long', dateLabel(SAMPLE_DAY, 'long')], ['mid', dateLabel(SAMPLE_DAY, 'mid')], ['short', dateLabel(SAMPLE_DAY, 'short')], ['off', T('Нет')]])),
    inline('wifi', T('Сеть'), T('Значок Wi-Fi: есть ли связь и насколько она быстрая. Силу сигнала браузер не сообщает.'), sw('sbWifi')),
    inline('battery', T('Батарея'), navigator.getBattery ? T('Заряд ноутбука или планшета. Компьютер без батареи браузер показывает как заряженный на 100% и подключённый к сети.')
      : T('Этот браузер не сообщает заряд батареи (Firefox его не даёт). В Chrome и Edge значок появится.'), sw('sbBattery')),
    inline('battery', T('Проценты у батареи'), null, sw('sbBatteryPct')));
  return g;
}

// ============================================================ Тексты
function tabLyrics() {
  const g = h('div', { class: 's-group' });
  g.append(head(T('Текст песни')),
    inline('eye', T('Показывать текст'), T('На экране «Сейчас играет» текст идёт рядом с обложкой и прокручивается под трек.'), sw('lyricsOn')),
    inline('player', T('Строка текста в панели плеера'), T('Текущая строка под названием трека.'), sw('lyricsBar')),
    inline('search', T('Искать тексты сами'), T('Для новых треков текст ищется в LRCLIB автоматически.'), sw('auto_lyrics')),
    inline('globe', T('Искать и на других сайтах'), T('Если в LRCLIB нет текста с таймингами, Velvet Needle ищет в NetEase Cloud Music, а простой текст — в lyrics.ovh. Найденное проверяется так же строго, как текст из LRCLIB.'), sw('lyrics_more')),
    inline('lyrics', T('Прокрутка без таймингов'), T('Если у текста нет таймкодов, строки распределяются по длине трека.'), sw('lyricsPlain')),
    head(T('Вид')),
    row('motion', T('Анимация текста'), T('Как строки появляются при открытии экрана и как загорается новая. «Плавная»: мягкий выезд снизу. «Живая»: с пружинкой, слова слегка подпрыгивают. «Спокойная»: только проявление.'), seg('lyricsAnim', [['flow', T('Плавная')], ['pop', T('Живая')], ['fade', T('Спокойная')], ['off', T('Выкл')]])),
    row('sparkle', T('Подсветка текста'), T('По словам: каждое слово загорается в свой момент. Плавно: одна полоса по всей строке.'), seg('lyricsFill', [['words', T('По словам')], ['line', T('Плавно по строке')], ['off', T('Выкл')]])),
    rangeRow('blur', T('Размытие следующих строк'), 'lyricsBlurNext', 0, 8, 0.5, px, T('Строки, которые ещё не прозвучали, размыты и проясняются, когда до них доходит очередь.')),
    rangeRow('blur', T('Размытие прошлых строк'), 'lyricsBlurPast', 0, 8, 0.5, px, T('Уже спетые строки уходят в расфокус.')),
    inline('blur', T('Сильнее размывать дальние строки'), T('Чем дальше строка от текущей, тем больше размытие.'), sw('lyricsBlur')),
    row('drop', T('Цвет активной строки'), null, seg('lyricsStyle', [['light', T('Светлый'), 'sun'], ['accent', T('Акцентный'), 'drop']])),
    row('alignl', T('Выравнивание'), null, seg('lyricsAlign', [['left', T('Слева'), 'alignl'], ['center', T('По центру'), 'alignc']])),
    rangeRow('type', T('Размер текста'), 'lyricsSize', 70, 150, 5, pct),
    row('type', T('Жирность'), null, seg('lyricsWeight', [[500, T('Обычная')], [600, T('Средняя')], [800, T('Жирная')], [900, T('Очень жирная')]])),
    rangeRow('rows', T('Расстояние между строками'), 'lyricsGap', 10, 80, 2, (v) => (v / 100).toFixed(2).replace('.', DS) + ' em'),
    inline('sparkle', T('Свечение текущей строки'), T('Мягкий ореол цвета акцента вокруг строки, которая звучит.'), sw('lyricsGlow')),
    inline('type', T('Выделять главное слово строки'), T('Самое весомое слово строки загорается своим цветом в тот момент, когда его поют, и остаётся цветным в спетых строках. Выбирается длинное и не служебное слово, чаще всего из припева.'), sw('lyricsKey')),
    keyColorRow(),
    head(T('Массовый поиск')),
    h('div', { class: 's-row stack' }, lab('search', T('Найти тексты для всей библиотеки')), h('div', { class: 'desc' }, T('Для всех треков, у которых текста ещё нет. Поиск идёт в фоне.')),
      h('div', { class: 's-btns' },
        btn('mic', T('Найти недостающие'), async () => { try { const d = await post('/api/lyrics/find-missing', { retry: false }); toast(d.queued ? T('Ищу тексты: {n}', { n: d.queued }) : T('Для всех треков текст уже искали'), d.queued ? 'ok' : ''); startPolling(); } catch (e) { toast(e.message, 'err'); } }),
        btn('refresh', T('Повторить для ненайденных'), async () => { try { const d = await post('/api/lyrics/find-missing', { retry: true }); toast(T('Повторяю поиск: {n}', { n: d.queued }), 'ok'); startPolling(); } catch (e) { toast(e.message, 'err'); } }))));
  return g;
}

function keyColorRow() {
  const pick = h('input', { type: 'color', value: C().lyricsKeyHex, 'aria-label': T('Свой цвет главного слова') });
  const el = h('div', { class: 's-row stack' }, lab('drop', T('Цвет главного слова')),
    seg('lyricsKeyColor', [['accent', T('Акцент 1'), 'drop'], ['b', T('Акцент 2'), 'drop'], ['custom', T('Свой'), 'palette'], ['random', T('Случайный'), 'sparkle']], (v) => { if (v === 'custom') pick.click(); }),
    h('label', { class: 'color is-pick' }, pick, T('Свой цвет')),
    h('div', { class: 'desc' }, T('«Случайный» красит каждую строку в свой цвет. У одной песни цвета не меняются от раза к разу.')));
  pick.addEventListener('input', () => { setCfg({ lyricsKeyHex: pick.value, lyricsKeyColor: 'custom' }); const b = el.querySelector('[data-v="custom"]'); [...b.parentNode.children].forEach((x) => x.classList.toggle('on', x === b)); });
  return el;
}

// ============================================================ Анимации и визуализатор
function tabMotion() {
  const g = h('div', { class: 's-group' });
  g.append(head(T('Анимации')),
    row('motion', T('Режим'), T('«Меньше» оставляет только переходы, «Выкл» убирает всё движение.'), seg('anim', [['full', T('Все')], ['reduced', T('Меньше')], ['off', T('Выкл'), 'off']])),
    rangeRow('speed', T('Скорость'), 'animSpeed', 50, 200, 10, pct),
    inline('wave', T('Полоски под бит'), T('Полоски в островке, у играющего трека и в карточках караоке двигаются по настоящему звуку: бас, середина и верх отдельно. Стоит около 50 МБ памяти и пары процентов процессора; в режиме «Мало памяти» выключено. Выключите — полоски будут стоять.'), sw('beatBars')));
  return g;
}
function tabViz() {
  const g = h('div', { class: 's-group' });
  g.append(head(T('Визуализатор')),
    row('wave', T('Вид'), T('Рисуется на экране «Сейчас играет» и только пока играет музыка.'), seg('viz', [['bars', T('Столбцы'), 'wave'], ['mirror', T('Зеркало'), 'mirror'], ['area', T('Холм'), 'area'], ['dots', T('Точки'), 'grain'], ['wave', T('Волна'), 'motion'], ['ring', T('Кольцо'), 'disc'], ['scope', T('Осциллограф'), 'scope'], ['off', T('Выкл'), 'off']])),
    row('scope', T('Вид осциллографа'), T('Луч: чёткая развёртка, картинка стоит на месте. Фосфор: тот же луч с послесвечением. Круг: волна, свёрнутая в кольцо. XY: левый и правый каналы друг против друга. Вид меняется и нажатием на сам экран осциллографа.'), seg('scopeStyle', viz.SCOPES)),
    rangeRow('eq', T('Чувствительность'), 'vizSens', 40, 200, 10, pct),
    row('bolt', T('Частота кадров'), T('30 кадров заметно легче для процессора.'), seg('vizFps', [[30, '30'], [60, '60']])));
  return g;
}

// ============================================================ Звук
function tabSound() {
  const g = h('div', { class: 's-group' });
  g.append(head(T('Громкость')),
    inline('vol', T('Громкость у каждого трека'), T('Ползунок запоминает громкость для играющего трека. То же, что переключатель «Все / Трек» рядом с громкостью.'), sw('volPerTrack')),
    inline('fade', T('Плавная пауза'), T('Звук затихает за четверть секунды перед паузой и так же плавно возвращается.'), sw('fadePause')),
    head(T('Эффекты')),
    inline('eq', T('Эквалайзер включён'), T('Десять полос, пресеты и супер бас-буст. Настраивается в панели эквалайзера.'), sw('eqOn', () => fxpanel.refreshEq())),
    h('div', { class: 's-row stack' }, lab('headphones', T('Панели звука')), h('div', { class: 'desc' }, T('Эквалайзер (E) и пространство (H): 8D, эхо, широкая сцена и положение источника звука вокруг головы.')),
      h('div', { class: 's-btns' }, btn('eq', T('Эквалайзер'), () => { openSettings(false); fxpanel.toggleEq(true); }), btn('orbit', T('Пространство'), () => { openSettings(false); fxpanel.toggleSp(true); }))));
  return g;
}

// ============================================================ Моя волна
function tabWave() {
  const g = h('div', { class: 's-group' });
  g.append(head(T('Моя волна')),
    inline('radio', T('Продолжать волной'), T('Когда очередь из библиотеки закончилась, дальше играет «Моя волна».'), sw('waveAuto')),
    row('list', T('Треков за раз'), T('Сколько новых треков подбирается в одной порции.'), seg('waveBatch', [[10, '10'], [20, '20'], [30, '30']])),
    h('div', { class: 's-row stack' }, lab('refresh', T('Прослушанное')), h('div', { class: 'desc' }, T('Волна не предлагает то, что вы уже слушали. Можно начать с чистого листа; исполнители с «не нравится» останутся скрыты.')),
      h('div', { class: 's-btns' }, btn('refresh', T('Забыть прослушанное'), async () => {
        try { const d = await post('/api/wave/reset'); remote.WAVE.ts = 0; toast(T('Забыто треков: {n}', { n: d.cleared }), 'ok'); } catch (e) { toast(e.message, 'err'); }
      }), btn('thumbdown', T('Вернуть скрытых исполнителей'), async () => {
        try { const d = await post('/api/wave/reset', { dislikes: true }); remote.WAVE.ts = 0; toast(T('Снова в подборке: {n}', { n: d.cleared }), 'ok'); } catch (e) { toast(e.message, 'err'); }
      }))));
  return g;
}

// ============================================================ Библиотека
function tabLib() {
  const g = h('div', { class: 's-group' });
  const path = h('input', { type: 'text', placeholder: T('C:\\Музыка или /home/user/Music'), spellcheck: 'false' });
  g.append(head(T('Загрузка с SoundCloud')),
    row('download', T('Одновременные загрузки'), T('Больше загрузок идут быстрее, но сильнее нагружают сеть и диск.'), seg('concurrency', [[1, '1'], [2, '2'], [3, '3'], [4, '4']])),
    h('div', { class: 's-row stack' }, lab('cloud', T('Плейлисты и поиск')), h('div', { class: 'desc' }, T('Плейлист, альбом или лайки по ссылке. Или найти отдельные треки поиском.')), h('div', { class: 's-btns' },
      btn('cloud', T('Импорт плейлиста'), () => { openSettings(false); views.importDialog(); }),
      btn('search', T('Поиск'), () => { openSettings(false); X.go('sc'); }))),
    head(T('Свои треки')),
    h('div', { class: 's-row stack' }, lab('upload', T('Файлы с компьютера')), h('div', { class: 'desc' }, T('Перетащите файлы или папку в окно плеера. Файлы копируются в папку Velvet Needle.')),
      h('div', { class: 's-btns' },
        btn('upload', T('Добавить файлы'), () => $('#file-in').click()),
        btn('folder', T('Открыть папку с музыкой'), async () => { try { const d = await post('/api/open-folder'); toast(T('Папка с музыкой: ') + d.path, '', 6000); } catch (e) { toast(e.message, 'err'); } }))),
    h('div', { class: 's-row stack' }, lab('folder', T('Подключить папку без копирования')),
      h('div', { class: 'desc' }, T('Укажите путь к папке с музыкой. Файлы останутся на месте, Velvet Needle только добавит их в библиотеку.')),
      h('div', { class: 's-inrow' }, h('label', { class: 'field' }, path),
        btn('folder', T('Подключить'), async () => {
          if (!path.value.trim()) { toast(T('Укажите путь к папке'), 'err'); return; }
          try { await post('/api/scan', { path: path.value.trim() }); toast(T('Сканирую папку…'), 'ok'); startPolling(); } catch (e) { toast(e.message, 'err'); }
        }))));
  return g;
}

// ============================================================ Система
const BR = { chrome: 'Chrome', firefox: 'Firefox', brave: 'Brave', vivaldi: 'Vivaldi', chromium: 'Chromium', edge: 'Edge' };
function tabSys() {
  const g = h('div', { class: 's-group' });
  const kv = h('dl', { class: 'kv' }, h('dt', {}, T('Статус')), h('dd', {}, T('Загружаю…')));
  const brHost = h('div', { class: 's-row' }, h('div', { class: 'desc' }, T('Ищу установленные браузеры…')));
  get('/api/status').then((d) => {
    const act = d.browsers.active;
    const rows = [[T('Версия'), d.version], [T('Память сервера'), d.rss_mb + T(' МБ')], [T('Треков'), d.tracks], ['Python', d.python], ['yt-dlp', d.ytdlp || T('не установлен')], [T('Окно'), act ? (BR[act] || act) : T('обычная вкладка браузера')], [T('Аудиограф'), audiofx.describe()], [T('Данные'), d.data]];
    kv.replaceChildren(...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))]));
    const opts = [['auto', T('Авто')], ...d.browsers.found.map((b) => [b.id, b.label])];
    const note = !d.browsers.found.length ? T('Подходящий браузер не найден: Velvet Needle откроется в обычной вкладке. Установите Chrome или Firefox.')
      : T('Авто выбирает Chrome, затем Firefox, и берёт Edge, только если больше ничего не установлено. Применится при следующем запуске Velvet Needle.') + ' ' + T('Меньше всего памяти занимает окно в Edge: в замерах около 220 МБ, в Firefox около 380.');
    brHost.replaceChildren(lab('monitor', T('Браузер для окна')), seg('browser', opts), h('div', { class: 'desc' }, note));
  }).catch(() => { brHost.replaceChildren(h('div', { class: 'desc' }, T('Не удалось получить список браузеров.'))); });
  g.append(head(T('Окно приложения')), brHost,
    head(T('Производительность')),
    inline('leaf', T('Экономия в фоне'), T('Пока окно плеера свёрнуто или вы работаете в другом окне, автоматически включается режим экономии. Как только вернётесь к плееру, всё снова как было. Музыка при этом не прерывается.'), sw('autoEco')),
    inline('chip', T('Режим экономии памяти'), T('Отключает размытие, фоновую анимацию, 3D обои, клипы и визуализатор. Меньше нагрузка на видеокарту и процессор.'), sw('lowRam')),
    head(T('О программе')), kv,
    head(T('Горячие клавиши')),
    h('dl', { class: 'kv' },
      ...[[T('Пробел'), T('играть и пауза')], ['← →', T('перемотка на 5 с')], ['Ctrl + ← →', T('предыдущий и следующий')], ['↑ ↓', T('громкость')], ['L', T('экран «Сейчас играет»')], ['Q', T('очередь')],
        ['S / R', T('перемешать / повтор')], ['E', T('эквалайзер')], ['F', T('скорость трека')], ['H', T('пространство')], ['M', T('без звука')], ['/', T('поиск')], ['Ctrl + ,', T('настройки')]].flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    head(T('Служебное')),
    h('div', { class: 's-row' }, h('div', { class: 's-btns' },
      btn('refresh', T('Сбросить настройки'), async () => { if (!(await confirmBox(T('Сбросить настройки?'), T('Внешний вид и параметры вернутся к стандартным. Треки и плейлисты не изменятся.'), T('Сбросить')))) return; S.settings = { lang: C().lang }; theme.applySettings(S.settings); post('/api/settings', S.settings).catch(() => {}); X.onCfg({ bgStyle: 1, lyricsOn: 1, eqOn: 1, island: 1, clipOn: 1 }); fxpanel.refreshEq(); rebuild(); }),
      btn('power', T('Выйти из Velvet Needle'), () => X.quit(), 'danger'))));
  return g;
}

const BUILDERS = { look: tabLook, glass: tabGlass, bg: tabBg, player: tabPlayer, np: tabNP, island: tabIsland, lyrics: tabLyrics, motion: tabMotion, viz: tabViz, sound: tabSound, wave: tabWave, lib: tabLib, sys: tabSys };

let body = null, items = [], query = null, pill = null;
// подложка выбранного раздела одна на всё меню и переезжает к нажатому разделу
function movePill(instant) {
  if (!pill) return;
  const b = items.find((x) => x.classList.contains('on'));
  if (!b) { pill.classList.add('off'); return; }
  if (instant || pill.classList.contains('off')) pill.classList.add('jump');
  pill.classList.remove('off');
  pill.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
  pill.style.width = b.offsetWidth + 'px'; pill.style.height = b.offsetHeight + 'px';
  if (pill.classList.contains('jump')) { void pill.offsetWidth; pill.classList.remove('jump'); }
}
function show(k, instant) {
  tab = k; items.forEach((b) => b.classList.toggle('on', b.dataset.k === k));
  movePill(instant);
  body.replaceChildren(BUILDERS[k]()); body.scrollTop = 0;
}
// перестроить текущий раздел (например, когда от выбора зависят соседние строки), сохранив прокрутку
export function rebuild() {
  if (!body || !$('#settings').classList.contains('open')) return;
  if (query && query.value.trim()) return;
  const st = body.scrollTop; body.replaceChildren(BUILDERS[tab]()); body.scrollTop = st;
}

function build() {
  const root = $('#settings');
  body = h('div', { class: 's-body' });
  const nav = h('nav', { class: 's-nav', role: 'tablist' });
  pill = h('i', { class: 's-pill off', 'aria-hidden': 'true' });
  nav.append(pill);
  const q = h('input', { type: 'text', placeholder: T('Поиск'), spellcheck: 'false', 'aria-label': T('Поиск по настройкам') });
  query = q;
  nav.append(h('label', { class: 's-search', html: icon('search') }, q));
  items = [];
  for (const t of TABS) {
    if (!t) { nav.append(h('hr')); continue; }
    const [k, l, i] = t;
    const b = h('button', { class: 's-tab', role: 'tab', dataset: { k }, onclick: () => { q.value = ''; show(k); }, html: `<i class="s-ic">${icon(i)}</i>` }, l);
    items.push(b); nav.append(b);
  }
  // поиск: все разделы сразу, видны только подходящие строки и их заголовки
  q.addEventListener('input', () => {
    const v = q.value.trim().toLowerCase();
    if (!v) { show(tab); return; }
    items.forEach((b) => b.classList.remove('on')); movePill();
    const groups = TABS.filter(Boolean).map(([k, l]) => { const g = BUILDERS[k](true); g.prepend(h('div', { class: 's-title' }, l)); return g; });
    let any = false;
    for (const g of groups) {
      let hd = null, hdShown = false, groupShown = false;
      for (const el of [...g.children]) {
        if (el.classList.contains('s-title')) continue;
        if (el.classList.contains('s-h')) { hd = el; hdShown = false; el.hidden = true; continue; }
        const hit = el.textContent.toLowerCase().includes(v);
        el.hidden = !hit;
        if (hit) { groupShown = true; if (hd && !hdShown) { hd.hidden = false; hdShown = true; } }
      }
      g.hidden = !groupShown; any = any || groupShown;
    }
    body.replaceChildren(...groups, any ? '' : h('div', { class: 's-none' }, T('Ничего не нашлось по запросу «{q}»', { q: q.value.trim() })));
    body.scrollTop = 0;
  });
  root.replaceChildren(h('header', {}, h('span', {}, T('Настройки')), h('button', { class: 'icon-btn', 'aria-label': T('Закрыть'), html: icon('close'), onclick: () => openSettings(false) })),
    h('div', { class: 's-wrap' }, nav, body));
  show(BUILDERS[tab] ? tab : 'look', true);
  // окно поменяло размер (масштаб, шрифт, узкий экран) — ставим подложку на место без анимации
  new ResizeObserver(() => movePill(true)).observe(nav);
}

document.addEventListener('pointerdown', (e) => {  // щелчок мимо окна настроек закрывает его
  const el = $('#settings');
  if (el && el.classList.contains('open') && !el.contains(e.target) && !e.target.closest('#modal-root, .menu, #toasts, #settings-btn')) openSettings(false);
});

export function openSettings(on) {
  const el = $('#settings');
  const open = on == null ? !el.classList.contains('open') : on;
  if (open) { build(); closeJobs(); if (X.openQueue) X.openQueue(false); }
  el.classList.toggle('open', open);
  document.body.classList.toggle('s-open', open);
}
export const isOpen = () => $('#settings').classList.contains('open');
export const tabNow = () => tab;
export function showTab(k) { tab = k; if (isOpen()) build(); }
export const apply = (p) => X.setCfg(p);  // для проверок и внешних вызовов: то же, что переключить настройку руками
