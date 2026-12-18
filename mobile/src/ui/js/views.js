// Экраны: библиотека, избранное, плейлисты, SoundCloud.
import { glide } from './glide.js';
import { get, post, del, patch } from './api.js';
import { S, refresh, updateTrack, artistOf } from './store.js';
import * as player from './player.js';
import { audio } from './player.js';
import { $, h, icon, fmtTime, fmtTotal, fmtCount, plural, bus, toast, initials, hashColor } from './util.js';
import { menu, menuAt, modal, confirmBox, promptBox } from './ui.js';
import { coverUrl } from './api.js';
import { startPolling } from './jobs.js';
import { current } from './theme.js';
import * as lyrics from './lyrics.js';
import * as lyricsver from './lyricsver.js';
import * as fxpanel from './fxpanel.js';
import * as browse from './browse.js';
import * as remote from './remote.js';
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
  destroy() { this.sc.removeEventListener('scroll', this.onScroll); this.ro.disconnect(); this.pool.clear(); }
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
  if (t.sc_url) items.push({ label: T('Открыть на SoundCloud'), icon: 'link', run: () => window.open(t.sc_url, '_blank', 'noopener') });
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
  const external = false;
  const ok = await confirmBox(T('Удалить трек?'), T(external ? '«{title}» исчезнет из библиотеки. Файлы из подключённых папок остаются на месте.' : '«{title}» исчезнет из библиотеки, файл будет удалён с диска. Файлы из подключённых папок остаются на месте.', { title: t.title }), T('Удалить'), true);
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
  const all = route === 'library' ? S.tracks : route === 'favs' ? S.tracks.filter((t) => t.fav) : pl.tracks.map((id) => S.byId.get(id)).filter(Boolean);
  const title = route === 'library' ? T('Все треки') : route === 'favs' ? T('Мне нравится') : pl.name;
  const total = all.reduce((s, t) => s + (t.duration || 0), 0);
  const page = h('div', { class: 'page' });

  const head = h('div', { class: 'head' + (route === 'library' && all.length ? ' sub' : '') });
  if (isPl && all[0]) head.append(h('div', { class: 'head-cover', html: coverHTML(all[0], false) }));
  const info = h('div', {}, h('h1', {}, title),
    h('div', { class: 'meta' }, all.length ? `${all.length} ${plural(all.length, 'трек', 'трека', 'треков')}, ${fmtTotal(total)}` : (route === 'favs' ? T('Отмечайте сердечком то, что хочется слушать снова') : T('Пока пусто'))));
  const acts = h('div', { class: 'head-actions' });
  const playAll = (shuffle) => { const ids = V.list.map((t) => t.id); if (!ids.length) return; if (shuffle !== player.P.shuffle) player.toggleShuffle(); player.play(shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0], ids); };
  if (all.length) {
    acts.append(h('button', { class: 'btn primary', onclick: () => playAll(false), html: icon('play') + T('Слушать') }),
      h('button', { class: 'btn', onclick: () => playAll(true), html: icon('shuffle') + T('Перемешать') }));
  }
  if (route === 'library') acts.append(h('button', { class: 'btn', onclick: (e) => addMenu(e.currentTarget), html: icon('plus') + T('Добавить') }));
  if (isPl) {
    if (pl.sc_url) acts.append(h('button', { class: 'btn', title: T('Скачать новые треки из исходного плейлиста'), onclick: async () => { try { await post('/api/sc/import', { url: pl.sc_url, playlist_id: pl.id }); startPolling(); toast(T('Проверяю плейлист на SoundCloud…')); } catch (e) { toast(e.message, 'err'); } }, html: icon('refresh') + T('Обновить из SoundCloud') }));
    acts.append(h('button', { class: 'btn', onclick: async () => { const n = await promptBox(T('Переименовать плейлист'), T('Название'), pl.name); if (!n) return; await patch('/api/playlists/' + pl.id, { name: n }); await refresh(); } , html: icon('edit') + T('Переименовать') }),
      h('button', { class: 'btn danger', onclick: async () => { if (!(await confirmBox(T('Удалить плейлист?'), T('Плейлист «{name}» будет удалён. Треки останутся в библиотеке.', { name: pl.name }), T('Удалить'), true))) return; await del('/api/playlists/' + pl.id); await refresh(); go('library'); }, html: icon('trash') + T('Удалить') }));
  }
  info.append(acts); head.append(info);
  // Главная: «Моя волна», исполнители, часто слушаете, недавно добавленные; ниже — все треки списком
  let home = null;
  if (route === 'library' && all.length) { home = homeSections(all, playAll); page.append(home); }
  page.append(head);

  if (!all.length) {
    page.append(emptyState(route));
    view.append(page); V.list = []; return;
  }

  const tools = h('div', { class: 'list-tools' });
  const sel = h('select', { 'aria-label': T('Сортировка'), onchange: () => { V.sort[route] = sel.value; rebuild(); } });
  const keys = isPl ? ['manual', 'title', 'artist', 'duration', 'plays'] : ['added', 'title', 'artist', 'duration', 'plays'];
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
    if (act && act.dataset.act === 'fav') { updateTrack(t.id, { fav: t.fav ? 0 : 1 }); vl.reset(); if (route === 'favs') rebuild(); bus.emit('library-counts'); return; }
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
    if (V.query && !V.list.length) host.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, T('Ничего не нашлось')), h('p', {}, T('В библиотеке нет «{q}».', { q: V.query })), h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', onclick: () => go('sc?q=' + encodeURIComponent(V.query)), html: icon('search') + T('Искать на SoundCloud') }))));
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
  if (isPl) {
    if (pl.sc_url) acts.append(act('refresh', T('Обновить из SoundCloud: докачать новые треки'), async () => { try { await post('/api/sc/import', { url: pl.sc_url, playlist_id: pl.id }); startPolling(); toast(T('Проверяю плейлист на SoundCloud…')); } catch (e) { toast(e.message, 'err'); } }));
    acts.append(act('edit', T('Переименовать'), async () => { const n = await promptBox(T('Переименовать плейлист'), T('Название'), pl.name); if (!n) return; await patch('/api/playlists/' + pl.id, { name: n }); await refresh(); }),
      act('trash', T('Удалить плейлист'), async () => { if (!(await confirmBox(T('Удалить плейлист?'), T('Плейлист «{name}» будет удалён. Треки останутся в библиотеке.', { name: pl.name }), T('Удалить'), true))) return; await del('/api/playlists/' + pl.id); await refresh(); go('playlists'); }, 'danger'));
  }
  const cover = isPl ? mosaic(pl.tracks, 'col-cover') : h('div', { class: 'col-cover like', html: icon('heart') });
  const meta = [`${all.length} ${plural(all.length, 'трек', 'трека', 'треков')}`, all.length ? fmtTotal(total) : '', isPl && pl.sc_url ? T('из SoundCloud') : ''].filter(Boolean).join(' · ');
  const side = h('aside', { class: 'col-side' },
    h('button', { class: 'col-back', type: 'button', onclick: () => go('playlists'), html: icon('chevron') + T('Назад') }),
    cover, h('h1', {}, isPl ? pl.name : T('Мне нравится')), h('div', { class: 'meta' }, meta),
    all.length ? playBtn : null, all.length ? acts : null);
  const q = h('input', { type: 'text', placeholder: isPl ? T('Поиск в плейлисте') : T('Поиск в любимых'), autocomplete: 'off', spellcheck: 'false' });
  const count = h('span', { class: 'col-count' });
  const host = h('div', { class: 'vlist col-list' });
  const main = h('section', { class: 'col-main' }, h('div', { class: 'col-head' }, h('h2', {}, T('Треки')), count),
    all.length ? h('label', { class: 'search col-search', html: icon('search') }, q) : null, all.length ? host : emptyState(route));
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

  // верхний ряд: «Моя волна» и «Продолжить»
  const last = S.cur || all.slice().sort((a, b) => (b.plays || 0) - (a.plays || 0))[0] || all[0];
  // «Моя волна» — новая музыка, похожая на библиотеку; своя библиотека вперемешку — второй кнопкой
  const wave = h('div', { class: 'card hero' },
    h('div', { class: 'hero-txt', onclick: () => go('wave') }, h('h1', {}, T('Моя волна')), h('p', {}, T('Похожие треки, которых вы ещё не слышали. Играют без скачивания.'))),
    h('div', { class: 'hero-acts' },
      h('button', { class: 'btn', title: T('Вся библиотека вперемешку: {n}', { n: `${all.length} ${plural(all.length, 'трек', 'трека', 'треков')}, ${fmtTotal(total)}` }), onclick: () => playAll(true), html: icon('shuffle') + T('Моя библиотека') }),
      h('button', { class: 'play big', 'aria-label': T('Слушать мою волну'), onclick: () => player.playWave(), html: icon('play') })));
  const cont = h('div', { class: 'card cont' }, cardCover(last, 'cont-cover'),
    h('div', { class: 'cont-txt' }, h('b', {}, S.cur ? T('Сейчас играет') : T('Слушайте сегодня')), h('span', {}, `${last.title} — ${artistOf(last)}`)),
    h('button', { class: 'btn primary sm', onclick: () => playOne(last), html: icon('play') + T('Слушать') }));
  wrap.append(h('div', { class: 'home-top' }, wave, cont));
  const cfg = current();
  // на телефоне боковой панели нет, и раздел «Статистика» открывается отсюда
  wrap.append(h('button', { class: 'card home-stats', type: 'button', onclick: () => go('stats'), html: icon('stats') + `<b>${T('Статистика')}</b>` + icon('chevron') }));
  if (cfg.homeNew) wrap.append(browse.newForYou(section));

  // исполнители
  const artists = artistsOf(all);
  if (cfg.homeArtists && artists.length >= 2) {
    const row = h('div', { class: 'scroller artists' });
    for (const a of artists) {
      const el = h('button', { class: 'artist', type: 'button', title: T('Показать треки: ') + a.name, onclick: () => { const inp = $('#search'); inp.value = a.name; inp.dispatchEvent(new Event('input')); $('#view').scrollTop = 0; } },
        cardCover(a.cover, 'round'), h('b', {}, a.name), h('span', {}, `${a.n} ${plural(a.n, 'трек', 'трека', 'треков')}`));
      row.append(el);
    }
    wrap.append(section(T('Ваши исполнители'), row));
  }

  // часто слушаете: три колонки компактных строк
  const played = all.filter((t) => t.plays > 0).sort((a, b) => b.plays - a.plays).slice(0, 9);
  if (cfg.homeFrequent && played.length >= 3) {
    const grid = h('div', { class: 'mini-grid' });
    for (const t of played) {
      const row = h('div', { class: 'mini' + (S.cur && S.cur.id === t.id ? ' cur' : ''), onclick: (e) => { if (e.target.closest('.more')) return; playOne(t); } },
        cardCover(t, 'mini-cover'),
        h('div', { class: 'mini-txt' }, h('b', {}, t.title), h('span', {}, `${artistOf(t)} · ${fmtTime(t.duration)}`)),
        h('button', { class: 'icon-btn sm more', 'aria-label': T('Ещё'), html: icon('more'), onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); trackMenu(t, r.left - 170, r.bottom + 4, 'library'); } }));
      grid.append(row);
    }
    wrap.append(section(T('Часто слушаете'), grid));
  }

  // недавно добавленные: обложки рядом
  if (cfg.homeRecent) {
    const recent = all.slice().sort((a, b) => (b.added || 0) - (a.added || 0)).slice(0, 14);
    const row = h('div', { class: 'scroller tiles' });
    for (const t of recent) row.append(h('button', { class: 'tile', type: 'button', onclick: () => playOne(t) }, cardCover(t, 'tile-cover'), h('b', {}, t.title), h('span', {}, artistOf(t))));
    wrap.append(section(T('Недавно добавленные'), row));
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
    tile(h('div', { class: 'pl-art plus', html: icon('cloud') }), T('Импорт с SoundCloud'), T('Плейлист, альбом или лайки'), () => importDialog(), 'new'),
    ...S.playlists.map((p) => tile(mosaic(p.tracks), p.name, `${p.tracks.length} ${plural(p.tracks.length, 'трек', 'трека', 'треков')}`, () => go('pl/' + p.id))));
  view.append(h('div', { class: 'page' }, h('div', { class: 'head' }, h('div', {}, h('h1', {}, T('Плейлисты')),
    h('div', { class: 'meta' }, S.playlists.length ? `${S.playlists.length} ${plural(S.playlists.length, 'плейлист', 'плейлиста', 'плейлистов')}` : T('Своих плейлистов пока нет')))), grid));
}

function emptyState(route) {
  const rings = '<div class="rings"><i></i><i></i><i></i><b>' + icon('music') + '</b></div>';
  if (route === 'favs') return h('div', { class: 'empty', html: rings + `<h2>${T('Здесь появятся любимые')}</h2><p>${T('Нажмите на сердечко у трека, и он окажется в этом списке.')}</p>` });
  if (route !== 'library') return h('div', { class: 'empty', html: rings + `<h2>${T('В плейлисте пока пусто')}</h2><p>${T('Если это импорт с SoundCloud, треки появятся здесь по мере загрузки. Свои треки можно добавить через меню ⋯ у любого трека.')}</p>` });
  return h('div', { class: 'empty' }, h('div', { html: rings }), h('h2', {}, T('Здесь пока тихо')),
    h('p', {}, T('Найдите трек на SoundCloud или добавьте музыку с телефона. Обложка и текст подтянутся сами.')),
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn primary', onclick: () => go('sc'), html: icon('search') + T('Найти на SoundCloud') }),
      h('button', { class: 'btn', onclick: () => $('#file-in').click(), html: icon('upload') + T('Добавить файлы') }),
      h('button', { class: 'btn', onclick: () => importDialog(), html: icon('cloud') + T('Импорт плейлиста') })));
}

export function addMenu(btn) {
  menuAt(btn, [
    { label: T('Файлы…'), icon: 'upload', run: () => $('#file-in').click() },
    { sep: true },
    { label: T('Найти на SoundCloud'), icon: 'search', run: () => go('sc') },
    { label: T('Импорт плейлиста SoundCloud…'), icon: 'cloud', run: () => importDialog() },
  ]);
}

// ============================================================ поиск: треки и исполнители SoundCloud
const SC = { q: '', results: [], users: [], loading: false, error: '', lookup: null, offset: 0, more: false, url: '', tab: 'all' };
const isUrl = (s) => /(^https?:\/\/)?([\w-]+\.)?(soundcloud\.com|snd\.sc)\b/i.test(s.trim());

function artistCard(u) {
  const c = h('div', { class: 'cover round', style: { '--cv': hashColor(u.id) } });
  if (u.avatar) { const img = new Image(); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.onload = () => img.classList.add('ready'); img.src = u.avatar; c.append(img); }
  return h('button', { class: 'artist', type: 'button', title: T('Открыть исполнителя ') + u.name, onclick: () => go('artist/' + u.id) }, c,
    h('b', {}, u.name), h('span', {}, u.followers ? `${fmtCount(u.followers)} ${plural(u.followers, 'подписчик', 'подписчика', 'подписчиков')}` : T('Исполнитель')));
}

export function showSC(params = '') {
  const view = $('#view'); V.vlist && V.vlist.destroy(); V.vlist = null;
  view.textContent = ''; view.scrollTop = 0;
  const qs = new URLSearchParams(params);
  const page = h('div', { class: 'page' });
  const input = h('input', { type: 'text', placeholder: T('Трек, исполнитель или ссылка'), value: SC.q || SC.url, autocomplete: 'off', spellcheck: 'false', id: 'sc-q' });
  const form = h('form', { class: 'sc-form', onsubmit: (e) => { e.preventDefault(); run(input.value, e.submitter && e.submitter.dataset.quick === '1'); } },
    h('label', { class: 'search', html: icon('search') }, input),
    h('button', { class: 'btn primary', type: 'submit', html: icon('search') + T('Найти') }),
    h('button', { class: 'btn', type: 'button', onclick: () => importDialog(input.value), html: icon('cloud') + T('Импорт плейлиста') }));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(input.value, true); } });
  const tabs = h('div', { class: 'seg sc-tabs', role: 'tablist' });
  for (const [k, l] of [['all', T('Всё')], ['tracks', T('Треки')], ['artists', T('Исполнители')]]) tabs.append(h('button', { type: 'button', dataset: { v: k }, onclick: () => { SC.tab = k; paint(); } }, l));
  page.append(h('div', { class: 'sc-hero' }, h('h1', {}, T('Поиск')),
    h('p', {}, T('Треки и исполнители на SoundCloud. Нажмите на трек, чтобы послушать без скачивания. Кнопка со стрелкой скачивает его в библиотеку.')),
    form, h('div', { class: 'hint', html: T('Enter ищет. {ctrl}+{enter} сразу скачивает лучший результат.', { ctrl: '<kbd>Ctrl</kbd>', enter: '<kbd>Enter</kbd>' }) })));
  const out = h('div', { id: 'sc-out' });
  page.append(out); view.append(page);
  paint();
  if (!SC.results.length) setTimeout(() => input.focus(), 50);
  const initial = qs.get('q');
  if (initial && initial !== SC.q) { input.value = initial; run(initial, false); }

  function paint() {
    out.textContent = '';
    if (SC.loading) { out.append(h('div', { class: 'section-title' }, T('Ищу…')), ...Array.from({ length: 6 }, () => h('div', { class: 'skeleton' }))); return; }
    if (SC.error) out.append(h('div', { class: 'notice' }, SC.error));
    if (SC.lookup && SC.lookup.kind !== 'track') {
      const L = SC.lookup;
      out.append(h('div', { class: 'pl-card glass' }, h('div', { html: remoteCover(L.cover, '', 1) }),
        h('div', {}, h('h3', {}, L.title), h('p', {}, `${L.count} ${plural(L.count, 'трек', 'трека', 'треков')}${L.known ? T(', из них уже в библиотеке: {n}', { n: L.known }) : ''}`),
          h('button', { class: 'btn primary', onclick: () => doImport(SC.url, L.title), html: icon('cloud') + T('Импортировать {n}', { n: L.count - L.known || L.count }) }))));
    }
    const rows = SC.lookup ? SC.lookup.tracks : SC.results;
    const showUsers = !SC.lookup && SC.users.length && SC.tab !== 'tracks';
    const showTracks = SC.lookup || SC.tab !== 'artists';
    if (!SC.lookup && (SC.results.length || SC.users.length)) {
      [...tabs.children].forEach((b) => b.classList.toggle('on', b.dataset.v === SC.tab));
      out.append(tabs);
    }
    if (showUsers) {
      const strip = h('div', { class: SC.tab === 'artists' ? 'artist-grid' : 'scroller artists' }, ...SC.users.map(artistCard));
      out.append(h('div', { class: 'section-title' }, T('Исполнители')), strip);
    }
    if (showTracks && rows.length) {
      out.append(h('div', { class: 'section-title' }, SC.lookup ? (SC.lookup.kind === 'track' ? T('Трек') : T('Треки в плейлисте')) : T('Треки')));
      out.append(browse.remoteList(rows));
      if (SC.more && !SC.lookup) out.append(h('div', { style: { marginTop: '1rem' } }, h('button', { class: 'btn', onclick: more, html: icon('down') + T('Показать ещё') })));
    } else if (SC.q && !SC.error && !SC.lookup && !SC.users.length) out.append(h('div', { class: 'empty' }, h('h2', {}, T('Ничего не найдено')), h('p', {}, T('Попробуйте другое написание, только название или имя исполнителя. Можно вставить прямую ссылку на трек.'))));
  }

  async function run(text, quick) {
    text = text.trim(); if (!text) return;
    SC.error = ''; SC.lookup = null; SC.results = []; SC.users = []; SC.loading = true; SC.offset = 0; SC.more = false; SC.q = ''; SC.url = '';
    paint();
    try {
      if (isUrl(text)) {
        SC.url = text;
        SC.lookup = await get('/api/sc/lookup?url=' + encodeURIComponent(text));
        if (quick && SC.lookup.kind === 'track') { SC.loading = false; paint(); return remote.download(remote.toTrack(SC.lookup.tracks[0])); }
      } else {
        SC.q = text;
        if (quick) { const d = await post('/api/sc/quickadd', { q: text }); startPolling(); toast(T('Скачиваю «{title}»…', { title: (d.artist ? d.artist + ' – ' : '') + d.title })); SC.loading = false; }
        const [d, u] = await Promise.all([get('/api/sc/search?q=' + encodeURIComponent(text)), get('/api/sc/users?q=' + encodeURIComponent(text)).catch(() => ({ results: [] }))]);
        SC.results = d.results; SC.users = u.results || []; SC.more = d.results.length >= 24; SC.offset = d.results.length;
      }
    } catch (e) { SC.error = e.message; }
    SC.loading = false; paint();
  }

  async function more() {
    try { const d = await get(`/api/sc/search?q=${encodeURIComponent(SC.q)}&offset=${SC.offset}`); SC.results.push(...d.results); SC.offset += d.results.length; SC.more = d.results.length >= 24; paint(); }
    catch (e) { toast(e.message, 'err'); }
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

export function importDialog(prefill = '') {
  const url = h('input', { type: 'text', placeholder: 'https://soundcloud.com/…/sets/…', value: isUrl(prefill) ? prefill : '', spellcheck: 'false' });
  const name = h('input', { type: 'text', placeholder: T('Как назвать плейлист') });
  const info = h('div', {});
  let looked = null;
  const check = async (btn) => {
    info.textContent = ''; looked = null;
    if (!url.value.trim()) { info.append(h('p', {}, T('Вставьте ссылку.'))); return false; }
    info.append(h('p', {}, T('Читаю плейлист…')));
    try {
      const d = await get('/api/sc/lookup?url=' + encodeURIComponent(url.value.trim()));
      looked = d; if (!name.value) name.value = d.title;
      info.textContent = '';
      info.append(h('div', { class: 'pl-card glass', style: { margin: 0 } }, h('div', { html: remoteCover(d.cover, '', 1) }), h('div', {}, h('h3', {}, d.title),
        h('p', { style: { margin: '.25rem 0 0' } }, `${d.count} ${plural(d.count, 'трек', 'трека', 'треков')}${d.known ? T(', уже в библиотеке: {n}', { n: d.known }) : ''}`))));
      return true;
    } catch (e) { info.textContent = ''; info.append(h('div', { class: 'notice', style: { margin: 0 } }, e.message)); return false; }
  };
  const m = modal({ title: T('Импорт плейлиста'), wide: true,
    body: [h('p', {}, T('Вставьте ссылку на плейлист (/sets/…), профиль исполнителя или раздел «Понравилось» (/likes). Все треки скачаются в фоне, порядок сохранится.')),
      h('label', { class: 'field' }, T('Ссылка'), url), info, h('label', { class: 'field' }, T('Название в Pulsar'), name)],
    actions: [{ label: T('Отмена') }, { label: T('Проверить'), id: 'check', run: async () => { await check(); const b = m.btns.go; b.hidden = !looked; return false; } },
      { label: T('Импортировать'), primary: true, id: 'go', run: async () => { if (!looked && !(await check())) return false; await doImport(url.value.trim(), name.value.trim() || looked.title); } }] });
  m.btns.go.hidden = true;
  url.addEventListener('keydown', async (e) => { if (e.key === 'Enter') { e.preventDefault(); await check(); m.btns.go.hidden = !looked; } });
  if (url.value) check().then(() => { m.btns.go.hidden = !looked; });
}
