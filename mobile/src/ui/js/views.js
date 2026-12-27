// Экраны: библиотека, избранное, плейлисты, поиск и импорт.
import { glide } from './glide.js';
import { get, post, del, patch } from './api.js';
import { S, refresh, updateTrack, artistOf } from './store.js';
import * as player from './player.js';
import { $, h, icon, fmtTime, fmtTotal, fmtCount, plural, pluralCount, bus, toast, initials, hashColor, MARK } from './util.js';
import { menu, menuAt, modal, confirmBox, promptBox } from './ui.js';
import { coverUrl, YT_SOUND } from './api.js';
import { startPolling } from './jobs.js';
import { current } from './theme.js';
import * as lyrics from './lyrics.js';
import * as lyricsver from './lyricsver.js';
import * as fxpanel from './fxpanel.js';
import * as browse from './browse.js';
import { mountRecord } from './record.js';
import * as remote from './remote.js';
import * as sources from './sources.js';
import { linkSource, openLabel } from './sources.js';
import { t as T, compare } from './i18n.js';
const fxLabel = (f) => fxpanel.fxLabel(f);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const V = { route: 'library', query: '', sort: {}, vlist: null, list: [] };
let go = () => {};
export const setRouter = (fn) => { go = fn; };
let openLyricsEditor = () => {};
export const setEditors = (o) => { openLyricsEditor = o.lyrics; };

const EQ = '<span class="eq beat"><i></i><i></i><i></i></span>';

export function coverHTML(t, small, cls = '') {
  const img = t.cover >= 2 ? `<img loading="lazy" decoding="async" alt="" src="${coverUrl(t, small)}">` : '';
  return `<div class="cover ${cls}" style="--cv:${hashColor(t.id)}"><span class="ph">${esc(initials(t.title))}</span>${img}</div>`;
}
export function remoteCover(url, cls = '', id = 0) {
  const img = url ? `<img loading="lazy" decoding="async" alt="" referrerpolicy="no-referrer" src="${esc(url)}">` : '';
  return `<div class="cover ${cls}" style="--cv:${hashColor(id)}">${img}</div>`;
}

// ============================================================ виртуальный список
class VList {
  constructor(scroller, host, makeRow, curIdx) {
    this.sc = scroller; this.host = host; this.make = makeRow; this.cur = curIdx; this.pool = new Map(); this.n = 0; this.raf = 0;
    this.onScroll = () => { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); };
    scroller.addEventListener('scroll', this.onScroll, { passive: true });
    this.ro = new ResizeObserver(this.onScroll); this.ro.observe(scroller);
  }
  get rowH() { return parseFloat(getComputedStyle(this.host).getPropertyValue('--row-h')) * parseFloat(getComputedStyle(document.documentElement).fontSize) || 60; }
  setCount(n) { this.n = n; this.rh = this.rowH; this.host.style.height = n * this.rh + 'px'; this.reset(true); }
  // instant: новый список или сортировка — подложка просто встаёт; смена трека — едет к новой строке
  reset(instant) { this.pool.forEach((el) => el.remove()); this.pool.clear(); this.paint(); this.markCur(instant); }
  markCur(instant) {
    if (!this.cur) return;
    const i = this.cur(), rh = this.rh;
    glide(this.host, i >= 0 ? { x: 0, y: i * rh, w: this.host.clientWidth, h: rh } : null, instant);
  }
  paint() {
    const rh = this.rowH; if (rh !== this.rh) { this.rh = rh; this.host.style.height = this.n * rh + 'px'; this.pool.forEach((el) => el.remove()); this.pool.clear(); this.markCur(true); }
    if (this.host.clientWidth !== this.hw) { this.hw = this.host.clientWidth; this.markCur(true); }
    const top = this.sc.scrollTop - this.host.offsetTop, vh = this.sc.clientHeight;
    // строки готовятся заранее на экран ниже видимого: список на главной начинается под разделами, прокрутка до него без пустоты
    const a = Math.max(0, Math.floor(top / rh) - 4), b = Math.min(this.n - 1, Math.ceil((top + vh * 2) / rh) + 4);
    for (const [i, el] of this.pool) if (i < a || i > b) { el.remove(); this.pool.delete(i); }
    const frag = document.createDocumentFragment();
    for (let i = a; i <= b; i++) if (!this.pool.has(i)) { const el = this.make(i, rh); this.pool.set(i, el); frag.append(el); }
    this.host.append(frag);
  }
  destroy() { cancelAnimationFrame(this.raf); this.sc.removeEventListener('scroll', this.onScroll); this.ro.disconnect(); this.pool.clear(); }
}

function htmlEl(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; }

// ============================================================ список треков
const SORTS = {
  added: [T('Недавно добавленные'), null],
  manual: [T('Как в плейлисте'), null],
  title: [T('По названию'), (a, b) => compare(a.title, b.title)],
  artist: [T('По исполнителю'), (a, b) => compare(artistOf(a), artistOf(b)) || compare(a.title, b.title)],
  duration: [T('По длительности'), (a, b) => b.duration - a.duration],
  plays: [T('Чаще слушаю'), (a, b) => b.plays - a.plays],
};

function computeList(route) {
  let base;
  if (route === 'library') base = S.tracks;
  else if (route === 'favs') base = S.tracks.filter((t) => t.fav);
  else { const pl = S.playlists.find((p) => p.id === +route.slice(3)); base = pl ? pl.tracks.map((id) => S.byId.get(id)).filter(Boolean) : []; }
  const q = V.query.trim().toLowerCase();
  if (q) base = base.filter((t) => (t.title + ' ' + t.artist + ' ' + t.album).toLowerCase().includes(q));
  const sort = V.sort[route] || (route.startsWith('pl/') ? 'manual' : 'added');
  const fn = SORTS[sort] && SORTS[sort][1];
  return fn ? base.slice().sort(fn) : base;
}

function rowHTML(t, i, rh) {
  const cur = S.cur && S.cur.id === t.id;
  const fxTag = t.fx ? `<em class="fx-tag" title="${T('Скорость и эффекты только для этого трека')}">${esc(fxLabel(t.fx))}</em>` : '';
  const chip = t.lyrics === 'synced' ? `<span class="chip on" title="${T('Текст с таймингами')}">${T('Текст')}</span>` : t.lyrics === 'plain' ? `<span class="chip" title="${T('Текст без таймингов')}">${T('Текст')}</span>` : '';
  return `<div class="row${cur ? ' cur' : ''}" data-i="${i}" data-id="${t.id}" style="top:${i * rh}px">
    <div class="num">${cur ? EQ : ''}<span class="n">${cur ? '' : i + 1}</span><button class="icon-btn sm pbtn" data-act="play" aria-label="${cur ? T('Пауза или играть') : T('Играть')}">${cur ? icon('play', 'i-play') + icon('pause', 'i-pause') : icon('play')}</button></div>
    ${coverHTML(t, true, 'thumb')}
    <div class="t"><b>${esc(t.title)}</b><span>${esc(artistOf(t))}<i class="sd"> · ${fmtTime(t.duration)}</i>${fxTag}</span></div>
    <div class="alb">${esc(t.album)}</div>
    <div class="ch">${chip}</div>
    <button class="icon-btn sm qb" data-act="queue" title="${T('Сыграть следующим')}" aria-label="${T('Сыграть следующим')}">${icon('queue')}</button>
    <button class="icon-btn sm fav${t.fav ? ' on' : ''}" data-act="fav" aria-label="${T('В избранное')}">${icon('heart')}</button>
    <div class="dur">${fmtTime(t.duration)}</div>
    <button class="icon-btn sm more" data-act="more" aria-label="${T('Ещё')}">${icon('more')}</button></div>`;
}

export function trackMenu(t, x, y, route) {
  const pls = S.playlists.slice(0, 12);
  const items = [
    { label: T('Играть следующим'), icon: 'queue', run: () => { player.enqueue(t.id, true); toast(T('Сыграет следующим')); } },
    { label: T('Добавить в очередь'), icon: 'list', run: () => { player.enqueue(t.id); toast(T('Добавлено в очередь')); } },
    { sep: true }, { head: T('Добавить в плейлист') },
    ...pls.map((p) => ({ label: p.name, icon: 'plus', run: async () => { await post(`/api/playlists/${p.id}/add`, { ids: [t.id] }); await refresh(); toast(T('Добавлено в «{name}»', { name: p.name }), 'ok'); } })),
    { label: T('Новый плейлист…'), icon: 'plus', run: async () => { const name = await promptBox(T('Новый плейлист'), T('Название'), '', T('Создать')); if (!name) return; await post('/api/playlists', { name, ids: [t.id] }); await refresh(); toast(T('Плейлист «{name}» создан', { name }), 'ok'); } },
  ];
  if (route && route.startsWith('pl/')) items.push({ label: T('Убрать из этого плейлиста'), icon: 'close', run: async () => { await post(`/api/playlists/${route.slice(3)}/remove`, { ids: [t.id] }); await refresh(); } });
  items.push({ sep: true },
    { label: T('Найти текст заново'), icon: 'refresh', run: async () => {
      toast(T('Ищу текст…'));
      try { const d = await post(`/api/lyrics/${t.id}/find`); lyrics.invalidate(t.id); updateTrack(t.id, { lyrics: d.kind }, false); if (S.cur && S.cur.id === t.id) lyrics.reload(); toast(d.kind === 'none' ? T('Текст не нашёлся') : d.kind === 'synced' ? T('Текст найден, синхронизация включена') : T('Нашёлся текст без таймингов'), d.kind === 'none' ? '' : 'ok'); }
      catch (e) { toast(e.message, 'err'); } } },
    { label: T('Другой вариант текста, подгонка…'), icon: 'swap', run: () => lyricsver.open(t) },
    { label: T('Править текст…'), icon: 'edit', run: () => openLyricsEditor(t) },
    { label: T('Скорость: speed up, slowed…'), icon: 'speed', run: () => fxpanel.openFxModal(t) },
    t.vol != null ? { label: T('Убрать свою громкость трека'), icon: 'vol', run: () => { player.clearTrackVolume(t); toast(T('У трека снова общая громкость')); } } : null,
    { label: T('Изменить название и исполнителя…'), icon: 'edit', run: () => editTrack(t) });
  if (t.sc_url) items.push({ label: openLabel(t.sc_url), icon: 'link', run: () => window.open(t.sc_url, '_blank', 'noopener') });
  items.push({ sep: true }, { label: T('Удалить из библиотеки…'), icon: 'trash', danger: true, run: () => removeTrack(t) });
  menu(x, y, items);
}

export function editTrack(t) {
  const ti = h('input', { type: 'text', value: t.title }), ar = h('input', { type: 'text', value: t.artist }), al = h('input', { type: 'text', value: t.album });
  modal({ title: T('Данные трека'), body: [h('label', { class: 'field' }, T('Название'), ti), h('label', { class: 'field' }, T('Исполнитель'), ar), h('label', { class: 'field' }, T('Альбом'), al)],
    actions: [{ label: T('Отмена') }, { label: T('Сохранить'), primary: true, run: async () => {
      updateTrack(t.id, { title: ti.value.trim() || t.title, artist: ar.value.trim(), album: al.value.trim() });
      if (S.cur && S.cur.id === t.id) bus.emit('track', t);
      bus.emit('library'); } }] });
}

async function removeTrack(t) {
  const ok = await confirmBox(T('Удалить трек?'), T('«{title}» исчезнет из библиотеки, файл будет удалён с диска. Файлы из подключённых папок остаются на месте.', { title: t.title }), T('Удалить'), true);
  if (!ok) return;
  await del('/api/tracks/' + t.id);
  player.forget([t.id]);
  await refresh();
  toast(T('Трек удалён'));
}

// ============================================================ библиотека / избранное / плейлист
export function showList(route) {
  const view = $('#view');
  V.vlist && V.vlist.destroy(); V.vlist = null; V.rebuild = null;
  view.textContent = '';
  view.scrollTop = 0;
  const isPl = route.startsWith('pl/');
  const pl = isPl ? S.playlists.find((p) => p.id === +route.slice(3)) : null;
  if (isPl && !pl) { go('library'); return; }
  if (isPl || route === 'favs') { showCollection(route, pl); return; }
  const all = S.tracks;
  const total = all.reduce((s, t) => s + (t.duration || 0), 0);
  const page = h('div', { class: 'page' });

  const head = h('div', { class: 'head' + (all.length ? ' sub' : '') });
  const info = h('div', {}, h('h1', {}, T('Все треки')),
    h('div', { class: 'meta' }, all.length ? `${all.length} ${plural(all.length, 'трек', 'трека', 'треков')}, ${fmtTotal(total)}` : T('Пока пусто')));
  const acts = h('div', { class: 'head-actions' });
  const playAll = (shuffle) => { const ids = V.list.map((t) => t.id); if (!ids.length) return; if (shuffle !== player.P.shuffle) player.toggleShuffle(); player.play(shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0], ids); };
  if (all.length) {
    acts.append(h('button', { class: 'btn primary', onclick: () => playAll(false), html: icon('play') + T('Слушать') }),
      h('button', { class: 'btn', onclick: () => playAll(true), html: icon('shuffle') + T('Перемешать') }));
  }
  acts.append(h('button', { class: 'btn', onclick: (e) => addMenu(e.currentTarget), html: icon('plus') + T('Добавить') }));
  info.append(acts); head.append(info);
  // Главная: «Моя волна», исполнители, часто слушаете, недавно добавленные; ниже — все треки списком
  let home = null;
  if (all.length) { home = homeSections(all, playAll); page.append(home); }
  page.append(head);

  if (!all.length) {
    page.append(emptyState(route));
    view.append(page); V.list = []; return;
  }

  const tools = h('div', { class: 'list-tools' });
  const sel = h('select', { 'aria-label': T('Сортировка'), onchange: () => { V.sort[route] = sel.value; rebuild(); } });
  const keys = ['added', 'title', 'artist', 'duration', 'plays'];
  const curSort = V.sort[route] || keys[0];
  keys.forEach((k) => sel.append(h('option', { value: k, selected: k === curSort }, SORTS[k][0])));
  const count = h('span', {});
  tools.append(sel, count);
  const host = h('div', { class: 'vlist' });
  page.append(tools, host);
  view.append(page);

  const vl = new VList(view, host, (i, rh) => htmlEl(rowHTML(V.list[i], i, rh)), curIndex);
  V.vlist = vl;
  host.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('ready'); }, true);
  host.addEventListener('click', (e) => {
    const row = e.target.closest('.row'); if (!row) return;
    const t = V.list[+row.dataset.i]; if (!t) return;
    const act = e.target.closest('[data-act]');
    if (act && act.dataset.act === 'fav') { updateTrack(t.id, { fav: t.fav ? 0 : 1 }); vl.reset(); bus.emit('library-counts'); return; }
    if (act && act.dataset.act === 'more') { const r = act.getBoundingClientRect(); trackMenu(t, r.left - 170, r.bottom + 4, route); return; }
    if (act && act.dataset.act === 'queue') { player.enqueue(t.id, true); toast(T('«{title}» сыграет следующим', { title: t.title })); return; }
    if (S.cur && S.cur.id === t.id) { player.toggle(); return; }
    player.play(t.id, V.list.map((x) => x.id));
  });
  host.addEventListener('contextmenu', (e) => { const row = e.target.closest('.row'); if (!row) return; e.preventDefault(); trackMenu(V.list[+row.dataset.i], e.clientX, e.clientY, route); });

  function rebuild() {
    V.list = computeList(route);
    if (home) { home.hidden = !!V.query.trim(); head.classList.toggle('sub', !V.query.trim()); }
    count.textContent = V.query ? T('Найдено: {n}', { n: V.list.length }) : '';
    if (V.query && !V.list.length) host.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, T('Ничего не нашлось')), h('p', {}, T('В библиотеке нет «{q}».', { q: V.query })), h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', onclick: () => go('sc?q=' + encodeURIComponent(V.query)), html: icon('search') + T('Искать в интернете') }))));
    else { if (host.querySelector('.empty')) host.textContent = ''; vl.setCount(V.list.length); }
  }
  V.rebuild = rebuild;
  rebuild();
  const cur = S.cur && V.list.findIndex((t) => t.id === S.cur.id);
  if (cur > 6) view.scrollTop = Math.max(0, host.offsetTop + cur * vl.rowH - view.clientHeight / 3);
}

export function refreshCurrentRow() { V.vlist && V.vlist.reset(); }
const curIndex = () => (S.cur ? V.list.findIndex((t) => t.id === S.cur.id) : -1);

// ============================================================ плейлист и «Мне нравится»: слева обложка и кнопки, справа треки
export function mosaic(ids, cls = 'pl-art') {
  const ts = ids.map((id) => S.byId.get(id)).filter(Boolean).slice(0, 4);
  const m = h('div', { class: cls + (ts.length >= 4 ? ' four' : '') });
  if (!ts.length) m.append(h('span', { class: 'pl-ph', html: icon('list') }));
  else (ts.length >= 4 ? ts : ts.slice(0, 1)).forEach((t) => m.append(htmlEl(coverHTML(t, ts.length >= 4))));
  return m;
}

function showCollection(route, pl) {
  const view = $('#view');
  const isPl = !!pl;
  const all = isPl ? pl.tracks.map((id) => S.byId.get(id)).filter(Boolean) : S.tracks.filter((t) => t.fav);
  const total = all.reduce((x, t) => x + (t.duration || 0), 0);
  // поиск внутри плейлиста переживает обновление библиотеки (скачался трек), но не переход на другой экран
  V.query = V.colRoute === route ? V.colQ || '' : '';
  V.colRoute = route; V.colQ = V.query;
  const page = h('div', { class: 'page col-page' });
  const playAll = (shuffle) => { const ids = V.list.map((t) => t.id); if (!ids.length) return; if (shuffle !== player.P.shuffle) player.toggleShuffle(); player.play(shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0], ids); };
  const here = () => S.cur && V.list.some((t) => t.id === S.cur.id);
  const playBtn = h('button', { class: 'btn primary col-play', onclick: () => { if (here() && player.P.queue.length) player.toggle(); else playAll(false); } });
  const paintPlay = () => { const on = here() && player.isPlaying(); playBtn.innerHTML = icon(on ? 'pause' : 'play') + (on ? T('Пауза') : T('Слушать')); };
  const act = (ic, label, fn, cls = '') => h('button', { class: 'icon-btn col-act ' + cls, type: 'button', title: label, 'aria-label': label, html: icon(ic), onclick: fn });
  const acts = h('div', { class: 'col-acts' },
    act('shuffle', T('Перемешать'), () => playAll(true)),
    act('queue', T('Добавить всё в очередь'), () => { V.list.forEach((t) => player.enqueue(t.id)); toast(T('В очереди: {n}', { n: `${V.list.length} ${plural(V.list.length, 'трек', 'трека', 'треков')}` })); }));
  const from = isPl && pl.sc_url ? sources.NAME[linkSource(pl.sc_url) || 'sc'] : '';
  if (isPl) {
    if (pl.sc_url) acts.append(act('refresh', T('Обновить из {name}: докачать новые треки', { name: from }), async () => { try { await post('/api/sc/import', { url: pl.sc_url, playlist_id: pl.id }); startPolling(); toast(T('Проверяю плейлист в {name}…', { name: from })); } catch (e) { toast(e.message, 'err'); } }));
    acts.append(act('edit', T('Переименовать'), async () => { const n = await promptBox(T('Переименовать плейлист'), T('Название'), pl.name); if (!n) return; await patch('/api/playlists/' + pl.id, { name: n }); await refresh(); }),
      act('trash', T('Удалить плейлист'), async () => { if (!(await confirmBox(T('Удалить плейлист?'), T('Плейлист «{name}» будет удалён. Треки останутся в библиотеке.', { name: pl.name }), T('Удалить'), true))) return; await del('/api/playlists/' + pl.id); await refresh(); go('playlists'); }, 'danger'));
  }
  const cover = isPl ? mosaic(pl.tracks, 'col-cover') : h('div', { class: 'col-cover like', html: icon('heart') });
  const meta = [`${all.length} ${plural(all.length, 'трек', 'трека', 'треков')}`, all.length ? fmtTotal(total) : '', from ? T('из {name}', { name: from }) : ''].filter(Boolean).join(' · ');
  const side = h('aside', { class: 'col-side' },
    h('button', { class: 'col-back', type: 'button', onclick: () => go('playlists'), html: icon('chevron') + T('Назад') }),
    cover, h('h1', {}, isPl ? pl.name : T('Мне нравится')), h('div', { class: 'meta' }, meta),
    all.length ? playBtn : null, all.length ? acts : null);
  const q = h('input', { type: 'text', placeholder: isPl ? T('Поиск в плейлисте') : T('Поиск в любимых'), autocomplete: 'off', spellcheck: 'false' });
  const count = h('span', { class: 'col-count' });
  const host = h('div', { class: 'vlist col-list' });
  const main = h('section', { class: 'col-main' }, h('div', { class: 'col-head' }, h('h2', {}, T('Треки')), count),
    all.length ? h('label', { class: 'search col-search', html: icon('search') }, q) : null, all.length ? host : emptyState(route), isPl ? lostList(pl) : null);
  page.append(side, main);
  view.append(page);
  V.list = [];
  if (!all.length) return;
  const vl = new VList(view, host, (i, rh) => htmlEl(rowHTML(V.list[i], i, rh)), curIndex);
  V.vlist = vl;
  host.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('ready'); }, true);
  host.addEventListener('click', (e) => {
    const row = e.target.closest('.row'); if (!row) return;
    const t = V.list[+row.dataset.i]; if (!t) return;
    const a = e.target.closest('[data-act]');
    if (a && a.dataset.act === 'fav') { updateTrack(t.id, { fav: t.fav ? 0 : 1 }); vl.reset(); if (route === 'favs') rebuild(); bus.emit('library-counts'); return; }
    if (a && a.dataset.act === 'more') { const r = a.getBoundingClientRect(); trackMenu(t, r.left - 170, r.bottom + 4, route); return; }
    if (a && a.dataset.act === 'queue') { player.enqueue(t.id, true); toast(T('«{title}» сыграет следующим', { title: t.title })); return; }
    if (S.cur && S.cur.id === t.id) { player.toggle(); return; }
    player.play(t.id, V.list.map((x) => x.id));
  });
  host.addEventListener('contextmenu', (e) => { const row = e.target.closest('.row'); if (!row) return; e.preventDefault(); trackMenu(V.list[+row.dataset.i], e.clientX, e.clientY, route); });
  function rebuild() {
    V.list = computeList(route);
    count.textContent = V.query ? T('найдено {n}', { n: V.list.length }) : '';
    if (V.query && !V.list.length) host.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, T('Ничего не нашлось')), h('p', {}, T('Здесь нет «{q}».', { q: V.query }))));
    else { if (host.querySelector('.empty')) host.textContent = ''; vl.setCount(V.list.length); }
    paintPlay();
  }
  q.value = V.query;
  q.addEventListener('input', () => { V.query = V.colQ = q.value; rebuild(); });
  q.addEventListener('keydown', (e) => { if (e.key === 'Escape' && q.value) { q.value = ''; V.query = V.colQ = ''; rebuild(); e.stopPropagation(); } });
  V.rebuild = rebuild;
  rebuild();
  const off = [bus.on('state', () => document.body.contains(page) ? paintPlay() : off.forEach((f) => f())), bus.on('track', () => document.body.contains(page) ? paintPlay() : off.forEach((f) => f()))];
}

// ============================================================ главная
// на телефоне карточка шириной в полэкрана, ей нужна крупная копия
const phone = matchMedia('(max-width: 760px)');
const cardCover = (t, cls) => htmlEl(coverHTML(t, cls !== 'big' && !phone.matches, cls));
function artistsOf(tracks) {
  const map = new Map();
  for (const t of tracks) {
    const name = artistOf(t).trim(); if (!name || name === T('Неизвестный исполнитель')) continue;
    const k = name.toLowerCase();
    const a = map.get(k) || { name, n: 0, plays: 0, cover: null };
    a.n += 1; a.plays += t.plays || 0;
    if (!a.cover || (t.cover >= 2 && a.cover.cover < 2)) a.cover = t;
    map.set(k, a);
  }
  return [...map.values()].sort((x, y) => y.n - x.n || y.plays - x.plays).slice(0, 16);
}
function section(title, body, extra) {
  return h('section', { class: 'h-sec' }, h('div', { class: 'h-sec-head' }, h('h2', {}, title), extra || null), body);
}
function homeSections(all, playAll) {
  const ids = all.map((t) => t.id);
  const playOne = (t) => { if (S.cur && S.cur.id === t.id) player.toggle(); else player.play(t.id, ids); };
  const wrap = h('div', { class: 'home' });
  const total = all.reduce((s, t) => s + (t.duration || 0), 0);
  const artists = artistsOf(all), cfg = current();

  // «Моя волна» — новая музыка, похожая на библиотеку; своя библиотека вперемешку — второй кнопкой. Справа живая пластинка.
  const rec = h('div', { class: 'rec-host' });
  wrap.append(h('div', { class: 'hero' },
    h('div', { class: 'hero-txt' }, h('h1', {}, T('Моя волна')),
      h('p', {}, artists.length >= 2 ? T('Новые треки, похожие на {a} и {b}. Играют без скачивания.', { a: artists[0].name, b: artists[1].name }) : T('Похожие треки, которых вы ещё не слышали. Играют без скачивания.')),
      h('div', { class: 'hero-acts' },
        h('button', { class: 'btn primary lg', type: 'button', onclick: () => player.playWave(), html: icon('play') + T('Слушать волну') }),
        h('button', { class: 'btn lg', type: 'button', title: T('Вся библиотека вперемешку: {n}', { n: `${all.length} ${plural(all.length, 'трек', 'трека', 'треков')}, ${fmtTotal(total)}` }), onclick: () => playAll(true), html: icon('shuffle') + T('Моя библиотека') }))),
    rec));
  mountRecord(rec);
  if (cfg.homeNew) wrap.append(browse.newForYou(section));

  const two = h('div', { class: 'home-two' });
  if (cfg.homeArtists && artists.length >= 2) {
    two.append(section(T('Ваши исполнители'), h('div', { class: 'rows' }, ...artists.slice(0, 5).map((a) =>
      h('button', { class: 'line', type: 'button', title: T('Показать треки: ') + a.name, onclick: () => { const inp = $('#search'); inp.value = a.name; inp.dispatchEvent(new Event('input')); $('#view').scrollTop = 0; } },
        cardCover(a.cover, 'round'), h('span', { class: 'line-txt' }, h('b', {}, a.name)), h('em', {}, `${a.n} ${plural(a.n, 'трек', 'трека', 'треков')}`))))));
  }
  const played = all.filter((t) => t.plays > 0).sort((a, b) => b.plays - a.plays).slice(0, 5);
  if (cfg.homeFrequent && played.length >= 3) {
    const rows = played.map((t, i) => h('div', { class: 'line num', dataset: { id: t.id }, role: 'button', tabindex: '0',
      onclick: (e) => { if (e.target.closest('.more')) return; playOne(t); }, onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) playOne(t); } },
      h('i', {}, String(i + 1)), cardCover(t, ''), h('span', { class: 'line-txt' }, h('b', {}, t.title), h('span', {}, artistOf(t))),
      h('button', { class: 'icon-btn sm more', 'aria-label': T('Ещё'), html: icon('more'), onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); trackMenu(t, r.left - 170, r.bottom + 4, 'library'); } }),
      h('em', {}, fmtTime(t.duration))));
    const mark = () => rows.forEach((r) => r.classList.toggle('cur', !!S.cur && String(S.cur.id) === r.dataset.id));
    mark();
    const off = bus.on('track', () => { if (document.body.contains(wrap)) mark(); else off(); });
    two.append(section(T('Часто слушаете'), h('div', { class: 'rows' }, ...rows)));
  }
  if (two.children.length) wrap.append(two);

  if (cfg.homeRecent) {
    const recent = all.slice().sort((a, b) => (b.added || 0) - (a.added || 0)).slice(0, 6);
    wrap.append(section(T('Недавно добавленные'), h('div', { class: 'tiles-row' }, ...recent.map((t) =>
      h('button', { class: 'tile', type: 'button', onclick: () => playOne(t) }, cardCover(t, 'tile-cover'), h('b', {}, t.title), h('span', {}, artistOf(t)))))));
  }
  return wrap;
}

// ============================================================ плейлисты
export function showPlaylists() {
  const view = $('#view');
  V.vlist && V.vlist.destroy(); V.vlist = null; V.rebuild = null; V.list = [];
  view.textContent = ''; view.scrollTop = 0;
  const favs = S.tracks.filter((t) => t.fav);
  const tile = (art, name, sub, onclick, cls = '') => h('button', { class: 'pl-tile ' + cls, type: 'button', onclick }, art, h('b', {}, name), h('span', {}, sub));
  const grid = h('div', { class: 'pl-grid' },
    tile(h('div', { class: 'pl-art plus', html: icon('plus') }), T('Новый плейлист'), T('Создать пустой'), async () => {
      const name = await promptBox(T('Новый плейлист'), T('Название'), '', T('Создать')); if (!name) return;
      const r = await post('/api/playlists', { name }); await refresh(); go('pl/' + r.id);
    }, 'new'),
    tile(h('div', { class: 'pl-art like', html: icon('heart') }), T('Мне нравится'), `${favs.length} ${plural(favs.length, 'трек', 'трека', 'треков')}`, () => go('favs'), 'likes'),
    tile(h('div', { class: 'pl-art plus', html: icon('cloud') }), T('Импорт плейлиста'), T('SoundCloud, Spotify, YT Music'), () => importDialog(), 'new'),
    ...S.playlists.map((p) => tile(mosaic(p.tracks), p.name, `${p.tracks.length} ${plural(p.tracks.length, 'трек', 'трека', 'треков')}`, () => go('pl/' + p.id))));
  view.append(h('div', { class: 'page' }, h('div', { class: 'head' }, h('div', {}, h('h1', {}, T('Плейлисты')),
    h('div', { class: 'meta' }, S.playlists.length ? `${S.playlists.length} ${plural(S.playlists.length, 'плейлист', 'плейлиста', 'плейлистов')}` : T('Своих плейлистов пока нет')))), grid));
}

// Треки импорта из Spotify или YouTube Music, которым не нашлось звука: видны внизу плейлиста
function lostList(pl) {
  const lost = pl.missing || [];
  if (!lost.length) return null;
  return h('section', { class: 'pl-lost' }, h('h3', {}, T('Не нашлось: {n}', { n: `${lost.length} ${plural(lost.length, 'трек', 'трека', 'треков')}` })),
    h('p', {}, YT_SOUND ? T('Этих треков плеер не нашёл ни на SoundCloud, ни на YouTube. Нажмите на трек, чтобы поискать его вручную.') : T('Этих треков нет на SoundCloud. Нажмите на трек, чтобы поискать его вручную.')),
    ...lost.map((x) => h('button', { type: 'button', onclick: () => go(`sc?src=sc&q=${encodeURIComponent(`${x.artist.split(',')[0]} ${x.title}`.trim())}`) }, h('b', {}, x.title), h('span', {}, x.artist))));
}

function emptyState(route) {
  const rings = '<div class="rings">' + MARK + '</div>';
  if (route === 'favs') return h('div', { class: 'empty', html: rings + `<h2>${T('Здесь появятся любимые')}</h2><p>${T('Нажмите на сердечко у трека, и он окажется в этом списке.')}</p>` });
  if (route !== 'library') return h('div', { class: 'empty', html: rings + `<h2>${T('В плейлисте пока пусто')}</h2><p>${T('Если это импорт, треки появятся здесь по мере загрузки. Свои треки можно добавить через меню ⋯ у любого трека.')}</p>` });
  return h('div', { class: 'empty' }, h('div', { html: rings }), h('h2', {}, T('Здесь пока тихо')),
    h('p', {}, T('Найдите трек в поиске или добавьте музыку с телефона. Обложка и текст подтянутся сами.')),
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn primary', onclick: () => go('sc'), html: icon('search') + T('Найти музыку') }),
      h('button', { class: 'btn', onclick: () => $('#file-in').click(), html: icon('upload') + T('Добавить файлы') }),
      h('button', { class: 'btn', onclick: () => importDialog(), html: icon('cloud') + T('Импорт плейлиста') })));
}

export function addMenu(btn) {
  menuAt(btn, [
    { label: T('Файлы…'), icon: 'upload', run: () => $('#file-in').click() },
    { sep: true },
    { label: T('Найти музыку'), icon: 'search', run: () => go('sc') },
    { label: T('Импорт плейлиста…'), icon: 'cloud', run: () => importDialog() },
  ]);
}

// ============================================================ поиск: SoundCloud, Spotify (по ссылкам), YouTube Music
const SC = { run: 0, paint: () => {}, paintMiss: () => {}, q: '', results: [], users: [], lists: [], loading: false, error: '', lookup: null, offset: 0, more: false, url: '', tab: 'all', words: '', back: null, lost: 0, noYt: false };
const PLACE = { sc: T('Трек, исполнитель или ссылка'), sp: 'https://open.spotify.com/…', yt: T('Трек, плейлист или ссылка') };
const ABOUT = {
  sc: T('Треки и исполнители на SoundCloud. Нажмите на трек, чтобы послушать без скачивания. Кнопка со стрелкой скачивает его в библиотеку.'),
  sp: T('Вставьте ссылку на трек, альбом или плейлист Spotify: «Поделиться» → «Копировать ссылку». Вход не нужен.'),
  yt: T('Треки и плейлисты YouTube Music. Вход не нужен, ссылки тоже подходят.'),
};
const SOUND = YT_SOUND ? T('Звук берётся с SoundCloud, а если трека там нет, то с YouTube.') : T('Звук берётся с SoundCloud. Треки, которых там нет, отмечены.');

function artistCard(u) {
  const c = h('div', { class: 'cover round', style: { '--cv': hashColor(u.id) } });
  if (u.avatar) { const img = new Image(); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.onload = () => img.classList.add('ready'); img.src = u.avatar; c.append(img); }
  return h('button', { class: 'artist', type: 'button', title: T('Открыть исполнителя ') + u.name, onclick: () => go('artist/' + u.id) }, c,
    h('b', {}, u.name), h('span', {}, u.followers ? `${fmtCount(u.followers)} ${pluralCount(u.followers, 'подписчик', 'подписчика', 'подписчиков')}` : T('Исполнитель')));
}

// Плейлист YouTube Music: плитка в поиске и в окне импорта
function listTile(p, onclick) {
  const c = h('div', { class: 'cover tile-cover', style: { '--cv': hashColor(p.url) } });
  if (p.cover) { const img = new Image(); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.onload = () => img.classList.add('ready'); img.src = p.cover; c.append(img); }
  c.append(h('span', { class: 'pl-ov', html: icon('list') }));
  return h('button', { class: 'tile', type: 'button', title: p.title, onclick }, c, h('b', {}, p.title), h('span', {}, p.sub));
}

// yt-dlp ещё не стоит: без него трекам, которых нет на SoundCloud, звук взять неоткуда
function ytdlpOffer() {
  const btn = h('button', { class: 'btn', type: 'button', html: icon('download') + T('Установить yt-dlp'), onclick: async () => {
    btn.disabled = true;
    try { await post('/api/ytdlp/install'); startPolling(); toast(T('Устанавливаю yt-dlp, прогресс в «Загрузках»')); } catch (e) { btn.disabled = false; toast(e.message, 'err'); }
  } });
  return btn;
}

export function showSC(params = '') {
  const view = $('#view'); V.vlist && V.vlist.destroy(); V.vlist = null;
  view.textContent = ''; view.scrollTop = 0;
  const qs = new URLSearchParams(params);
  let src = sources.NAME[qs.get('src')] ? qs.get('src') : linkSource(SC.url) || sources.lastSource();
  const page = h('div', { class: 'page' });
  const input = h('input', { type: 'text', value: SC.q || SC.url || SC.words, autocomplete: 'off', spellcheck: 'false', id: 'sc-q' });
  const form = h('form', { class: 'sc-form', onsubmit: (e) => { e.preventDefault(); run(input.value, e.submitter && e.submitter.dataset.quick === '1'); } },
    h('label', { class: 'search', html: icon('search') }, input),
    h('button', { class: 'btn primary', type: 'submit', html: icon('search') + T('Найти') }),
    h('button', { class: 'btn', type: 'button', onclick: () => importDialog(input.value, src), html: icon('cloud') + T('Импорт плейлиста') }));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(input.value, true); } });
  const sw = sources.sourceSwitch(h, src, (s) => { setSrc(s); const text = input.value.trim(); if (text && !linkSource(text)) run(text, false); else { if (text) input.value = ''; reset(); paint(); input.focus(); } });
  const about = h('p', {}), hint = h('div', { class: 'hint' });
  const setSrc = (s) => { src = s; sources.rememberSource(s); sw.set(s); paintHead(); };
  const paintHead = () => {
    input.placeholder = PLACE[src];
    about.textContent = src === 'sc' ? ABOUT.sc : `${ABOUT[src]} ${SOUND}`;
    hint.hidden = src === 'sp';
    hint.innerHTML = T('Enter ищет. {ctrl}+{enter} сразу скачивает лучший результат.', { ctrl: '<kbd>Ctrl</kbd>', enter: '<kbd>Enter</kbd>' });
  };
  paintHead();
  page.append(h('div', { class: 'sc-hero' }, h('h1', {}, T('Поиск')), sw.box, about, form, hint));
  const out = h('div', { id: 'sc-out' });
  page.append(out); view.append(page);
  const missBox = h('div', { class: 'sc-miss' });
  SC.paintMiss = paintMiss; SC.paint = paint;  // ответ мог прийти, когда страницу уже открыли заново: рисуем на той, что видна
  paint();
  if (!SC.results.length) setTimeout(() => input.focus(), 50);
  const initial = qs.get('q');
  if (initial && (initial !== SC.q || qs.get('src'))) { input.value = initial; run(initial, false); }

  function reset() {
    SC.run += 1;
    Object.assign(SC, { error: '', lookup: null, results: [], users: [], lists: [], loading: false, offset: 0, more: false, q: '', url: '', words: '', lost: 0, noYt: false, back: null });
  }

  function tabBar(items) {
    if (!items.some(([k]) => k === SC.tab)) SC.tab = 'all';
    const tabs = h('div', { class: 'seg sc-tabs', role: 'tablist' });
    for (const [k, l] of items) tabs.append(h('button', { type: 'button', class: k === SC.tab ? 'on' : '', dataset: { v: k }, onclick: () => { SC.tab = k; paint(); } }, l));
    return tabs;
  }

  function paintMiss() {
    missBox.textContent = '';
    if (!SC.lost) return;
    const n = `${SC.lost} ${plural(SC.lost, 'трек', 'трека', 'треков')}`;
    missBox.append(h('p', {}, !YT_SOUND || SC.noYt ? T('Нет на SoundCloud: {n}.', { n }) + (SC.noYt ? ' ' + T('С yt-dlp плеер возьмёт их с YouTube.') : '') : T('Не нашлось: {n}.', { n })));
    if (SC.noYt) missBox.append(ytdlpOffer());
  }

  function paint() {
    out.textContent = '';
    if (SC.loading) { out.append(h('div', { class: 'section-title' }, T('Ищу…')), ...Array.from({ length: 6 }, () => h('div', { class: 'skeleton' }))); return; }
    if (SC.back) out.append(h('button', { class: 'link-btn sc-back', type: 'button', onclick: goBack, html: icon('chevron') + T('К результатам поиска') }));
    if (SC.error) out.append(h('div', { class: 'notice' }, SC.error));
    if (SC.words) {
      const other = (s) => h('button', { class: 'btn' + (s === 'yt' ? ' primary' : ''), type: 'button', onclick: () => { setSrc(s); run(SC.words, false); }, html: icon('search') + esc(T('Искать в {name}', { name: sources.NAME[s] })) });
      out.append(h('div', { class: 'empty' }, h('h2', {}, T('Spotify ищет только по ссылке')), h('p', {}, T('По словам он без аккаунта не ищет. Поищите «{q}» в другом месте:', { q: SC.words })), h('div', { class: 'row-btns' }, other('yt'), other('sc'))));
      return;
    }
    if (SC.lookup && SC.lookup.kind !== 'track') {
      const L = SC.lookup;
      out.append(h('div', { class: 'pl-card glass' }, h('div', { html: remoteCover(L.cover, '', 1) }),
        h('div', {}, h('h3', {}, L.title), h('p', {}, `${L.count} ${plural(L.count, 'трек', 'трека', 'треков')}${L.known ? T(', из них уже в библиотеке: {n}', { n: L.known }) : ''}`, L.note ? h('br') : null, L.note || null),
          h('button', { class: 'btn primary', onclick: () => doImport(SC.url, L.title), html: icon('cloud') + T('Импортировать {n}', { n: L.count - L.known || L.count }) }))));
    }
    const rows = SC.lookup ? SC.lookup.tracks : SC.results;
    const showUsers = !SC.lookup && SC.users.length && SC.tab !== 'tracks';
    const showLists = !SC.lookup && SC.lists.length && SC.tab !== 'tracks';
    const showTracks = SC.lookup || (SC.tab !== 'artists' && SC.tab !== 'lists');
    if (!SC.lookup && (SC.results.length || SC.users.length || SC.lists.length)) {
      out.append(tabBar(src === 'yt' ? [['all', T('Всё')], ['tracks', T('Треки')], ['lists', T('Плейлисты')]] : [['all', T('Всё')], ['tracks', T('Треки')], ['artists', T('Исполнители')]]));
    }
    if (showUsers) {
      const strip = h('div', { class: SC.tab === 'artists' ? 'artist-grid' : 'scroller artists' }, ...SC.users.map(artistCard));
      out.append(h('div', { class: 'section-title' }, T('Исполнители')), strip);
    }
    if (showLists) out.append(h('div', { class: 'section-title' }, T('Плейлисты')), h('div', { class: SC.tab === 'lists' ? 'set-grid' : 'scroller tiles' }, ...SC.lists.map((p) => listTile(p, () => openList(p)))));
    if (showTracks && rows.length) {
      out.append(h('div', { class: 'section-title' }, SC.lookup ? (SC.lookup.kind === 'track' ? T('Трек') : T('Треки в плейлисте')) : T('Треки')), missBox);
      paintMiss();
      out.append(browse.remoteList(rows));
      if (SC.more && !SC.lookup) out.append(h('div', { style: { marginTop: '1rem' } }, h('button', { class: 'btn', onclick: more, html: icon('down') + T('Показать ещё') })));
    } else if (SC.q && !SC.error && !SC.lookup && !SC.users.length && !SC.lists.length) out.append(h('div', { class: 'empty' }, h('h2', {}, T('Ничего не найдено')), h('p', {}, T('Попробуйте другое написание, только название или имя исполнителя. Можно вставить прямую ссылку на трек.'))));
  }

  // плейлист из результатов: открываем его здесь же, а вернуться можно без нового поиска
  function openList(p) {
    const back = { src, q: SC.q, results: SC.results, lists: SC.lists, offset: SC.offset, more: SC.more, tab: SC.tab };
    input.value = p.url;
    run(p.url, false, back);
  }
  function goBack() {
    const b = SC.back; reset();
    setSrc(b.src); delete b.src; Object.assign(SC, b); input.value = SC.q;
    paint(); sound(SC.results);
  }

  // треки Spotify и YouTube Music: пока список на экране, узнаём, каким из них есть откуда взять звук
  function sound(rows) {
    const my = SC.run;
    remote.check(rows, () => my === SC.run, (d) => {
      SC.lost = rows.filter((r) => remote.toTrack(r).found === false).length; SC.noYt = YT_SOUND && !d.ytdlp;
      SC.paintMiss();
    });
  }

  async function run(text, quick, back = null) {
    text = text.trim(); if (!text) return;
    const link = linkSource(text);
    if (link && link !== src) setSrc(link);
    reset(); SC.back = back;
    if (!link && src === 'sp') { SC.words = text; paint(); return; }
    const my = SC.run, late = () => my !== SC.run;  // пока искали, запрос поменялся
    SC.loading = true;
    paint();
    try {
      if (link) {
        SC.url = text;
        const found = await get('/api/sc/lookup?url=' + encodeURIComponent(text));
        if (late()) return;
        SC.lookup = found;
        if (quick && SC.lookup.kind === 'track') { SC.loading = false; SC.paint(); return remote.download(remote.toTrack(SC.lookup.tracks[0])); }
      } else {
        SC.q = text;
        const q = encodeURIComponent(text), yt = src === 'yt';
        if (quick) { const d = await post('/api/sc/quickadd', { q: text, src }); startPolling(); toast(T('Скачиваю «{title}»…', { title: (d.artist ? d.artist + ' – ' : '') + d.title })); }
        const [d, u] = await Promise.all([get(`/api/sc/search?src=${src}&q=${q}`), get(yt ? '/api/yt/playlists?q=' + q : '/api/sc/users?q=' + q).catch(() => ({ results: [] }))]);
        if (late()) return;
        SC.results = d.results; SC[yt ? 'lists' : 'users'] = u.results || []; SC.more = d.more; SC.offset = d.results.length;
      }
    } catch (e) { if (late()) return; SC.error = e.message; }
    SC.loading = false; SC.paint();
    sound(SC.lookup ? SC.lookup.tracks : SC.results);
  }

  async function more(ev) {
    const my = SC.run; ev.currentTarget.disabled = true;  // второе нажатие принесло бы те же треки ещё раз
    try { const d = await get(`/api/sc/search?src=${src}&q=${encodeURIComponent(SC.q)}&offset=${SC.offset}`); if (my !== SC.run) return; SC.results.push(...d.results); SC.offset += d.results.length; SC.more = d.more; SC.paint(); sound(SC.results); }
    catch (e) { toast(e.message, 'err'); SC.paint(); }
  }
}

// состояние кнопок «скачать» по задачам загрузки
export function scSync() { browse.syncRows(); }

async function doImport(url, name) {
  try {
    await post('/api/sc/import', { url, name });
    startPolling();
    toast(T('Плейлист «{name}» добавляется. Треки появятся по мере загрузки.', { name }), 'ok', 5000);
  } catch (e) { toast(e.message, 'err'); }
}

const IMPORT = {
  sc: { place: 'https://soundcloud.com/…/sets/…', text: T('Вставьте ссылку на плейлист (/sets/…), профиль исполнителя или раздел «Понравилось» (/likes). Все треки скачаются в фоне, порядок сохранится.') },
  sp: { place: 'https://open.spotify.com/playlist/…', text: T('Вставьте ссылку на плейлист или альбом Spotify: «Поделиться» → «Копировать ссылку». Без входа видны первые 100 треков плейлиста.') },
  yt: { place: T('Ссылка или название плейлиста'), text: T('Вставьте ссылку на плейлист или альбом YouTube Music либо напишите название: плеер поищет среди открытых плейлистов.') },
};

export function importDialog(prefill = '', from = '') {
  let src = linkSource(prefill) || from || sources.lastSource();
  let looked = null, turn = 0;
  const url = h('input', { type: 'text', value: linkSource(prefill) ? prefill : '', spellcheck: 'false', autocomplete: 'off' });
  const name = h('input', { type: 'text', placeholder: T('Как назвать плейлист') });
  const about = h('p', {}), info = h('div', { class: 'imp-info' });
  info.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('ready'); }, true);
  const setSrc = (s) => { src = s; sources.rememberSource(s); sw.set(s); url.placeholder = IMPORT[s].place; about.textContent = s === 'sc' ? IMPORT.sc.text : `${IMPORT[s].text} ${SOUND}`; };
  const forget = () => { turn += 1; looked = null; info.textContent = ''; if (m) m.btns.go.hidden = true; };
  const sw = sources.sourceSwitch(h, src, (s) => { if (linkSource(url.value) !== s) url.value = ''; name.value = ''; forget(); setSrc(s); url.focus(); });
  let m = null;
  const say = (text, bad) => { info.textContent = ''; info.append(bad ? h('div', { class: 'notice', style: { margin: 0 } }, text) : h('p', {}, text)); };

  const check = async () => {
    forget();
    const my = turn, late = () => my !== turn, text = url.value.trim(), link = linkSource(text);
    if (!text) { say(T('Вставьте ссылку.')); return false; }
    if (link && link !== src) setSrc(link);
    try {
      if (!link && src === 'yt') {  // слова вместо ссылки: предлагаем найденные плейлисты
        say(T('Ищу…'));
        const d = await get('/api/yt/playlists?q=' + encodeURIComponent(text));
        if (late()) return false;
        if (!d.results.length) { say(T('Ничего не найдено')); return false; }
        info.textContent = '';
        info.append(h('div', { class: 'scroller tiles' }, ...d.results.map((p) => listTile(p, () => { url.value = p.url; name.value = ''; check(); }))));
        return false;
      }
      if (!link && src === 'sp') { say(T('Это не похоже на ссылку Spotify.'), true); return false; }
      say(T('Читаю плейлист…'));
      const d = await get('/api/sc/lookup?url=' + encodeURIComponent(text));
      if (late()) return false;
      looked = d; if (!name.value) name.value = d.title;
      const found = h('p', { class: 'imp-found' });
      info.textContent = '';
      info.append(h('div', { class: 'pl-card glass', style: { margin: 0 } }, h('div', { html: remoteCover(d.cover, '', 1) }), h('div', {}, h('h3', {}, d.title),
        h('p', { style: { margin: '.25rem 0 0' } }, `${d.count} ${plural(d.count, 'трек', 'трека', 'треков')}${d.known ? T(', уже в библиотеке: {n}', { n: d.known }) : ''}`), found)));
      m.btns.go.hidden = false;
      const shown = d.tracks.length;
      if (d.src !== 'sc') remote.check(d.tracks, () => !late() && document.body.contains(info), (r, done) => {
        const lost = d.tracks.filter((x) => remote.toTrack(x).found === false).length, tail = d.count > shown ? T(' (проверены первые {n})', { n: shown }) : '';
        found.textContent = done < shown ? T('Проверяю, что найдётся: {i} из {n}', { i: done, n: shown }) : lost ? T('Не нашлось: {n}. Список будет внизу плейлиста.', { n: lost }) + tail : T('Все треки нашлись') + tail;
        if (done >= shown && lost && YT_SOUND && !r.ytdlp) info.append(h('div', { class: 'sc-miss' }, h('p', {}, T('С yt-dlp плеер возьмёт их с YouTube.')), ytdlpOffer()));
      });
      return true;
    } catch (e) { if (!late()) say(e.message, true); return false; }
  };
  setSrc(src);
  m = modal({ title: T('Импорт плейлиста'), wide: true,
    body: [sw.box, about, h('label', { class: 'field' }, T('Ссылка'), url), info, h('label', { class: 'field' }, T('Название в Velvet Needle'), name)],
    actions: [{ label: T('Отмена'), run: () => { turn += 1; } }, { label: T('Проверить'), id: 'check', run: async () => { await check(); return false; } },
      { label: T('Импортировать'), primary: true, id: 'go', run: async () => { if (!looked && !(await check())) return false; await doImport(url.value.trim(), name.value.trim() || looked.title); } }] });
  m.btns.go.hidden = true;
  url.addEventListener('input', () => { const s = linkSource(url.value); if (s && s !== src) setSrc(s); if (looked) { forget(); name.value = ''; } });
  url.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); check(); } });
  if (url.value) check();
}
