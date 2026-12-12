// Экраны: библиотека, избранное, плейлисты, SoundCloud.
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
const fxLabel = (f) => fxpanel.fxLabel(f);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const V = { route: 'library', query: '', sort: {}, vlist: null, list: [] };
let go = () => {};
export const setRouter = (fn) => { go = fn; };
let openLyricsEditor = () => {};
export const setEditors = (o) => { openLyricsEditor = o.lyrics; };

const EQ = '<span class="eq"><i></i><i></i><i></i></span>';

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
  constructor(scroller, host, makeRow) {
    this.sc = scroller; this.host = host; this.make = makeRow; this.pool = new Map(); this.n = 0; this.raf = 0;
    this.onScroll = () => { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); };
    scroller.addEventListener('scroll', this.onScroll, { passive: true });
    this.ro = new ResizeObserver(this.onScroll); this.ro.observe(scroller);
  }
  get rowH() { return parseFloat(getComputedStyle(this.host).getPropertyValue('--row-h')) * parseFloat(getComputedStyle(document.documentElement).fontSize) || 60; }
  setCount(n) { this.n = n; this.rh = this.rowH; this.host.style.height = n * this.rh + 'px'; this.reset(); }
  reset() { this.pool.forEach((el) => el.remove()); this.pool.clear(); this.paint(); }
  paint() {
    const rh = this.rowH; if (rh !== this.rh) { this.rh = rh; this.host.style.height = this.n * rh + 'px'; this.pool.forEach((el) => el.remove()); this.pool.clear(); }
    const top = this.sc.scrollTop - this.host.offsetTop, vh = this.sc.clientHeight;
    const a = Math.max(0, Math.floor(top / rh) - 4), b = Math.min(this.n - 1, Math.ceil((top + vh) / rh) + 4);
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
  added: ['Недавно добавленные', null],
  manual: ['Как в плейлисте', null],
  title: ['По названию', (a, b) => a.title.localeCompare(b.title, 'ru')],
  artist: ['По исполнителю', (a, b) => artistOf(a).localeCompare(artistOf(b), 'ru') || a.title.localeCompare(b.title, 'ru')],
  duration: ['По длительности', (a, b) => b.duration - a.duration],
  plays: ['Чаще слушаю', (a, b) => b.plays - a.plays],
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
  const fxTag = t.fx ? `<em class="fx-tag" title="Скорость и эффекты только для этого трека">${esc(fxLabel(t.fx))}</em>` : '';
  const chip = t.lyrics === 'synced' ? '<span class="chip on" title="Текст с таймингами">Текст</span>' : t.lyrics === 'plain' ? '<span class="chip" title="Текст без таймингов">Текст</span>' : '';
  return `<div class="row${cur ? ' cur' : ''}" data-i="${i}" data-id="${t.id}" style="top:${i * rh}px">
    <div class="num">${cur ? EQ : ''}<span class="n">${cur ? '' : i + 1}</span><button class="icon-btn sm pbtn" data-act="play" aria-label="${cur ? 'Пауза или играть' : 'Играть'}">${cur ? icon('play', 'i-play') + icon('pause', 'i-pause') : icon('play')}</button></div>
    ${coverHTML(t, true, 'thumb')}
    <div class="t"><b>${esc(t.title)}</b><span>${esc(artistOf(t))}${fxTag}</span></div>
    <div class="alb">${esc(t.album)}</div>
    <div>${chip}</div>
    <button class="icon-btn sm fav${t.fav ? ' on' : ''}" data-act="fav" aria-label="В избранное">${icon('heart')}</button>
    <div class="dur">${fmtTime(t.duration)}</div>
    <button class="icon-btn sm more" data-act="more" aria-label="Ещё">${icon('more')}</button></div>`;
}

export function trackMenu(t, x, y, route) {
  const pls = S.playlists.slice(0, 12);
  const items = [
    { label: 'Играть следующим', icon: 'queue', run: () => { player.enqueue(t.id, true); toast('Сыграет следующим'); } },
    { label: 'Добавить в очередь', icon: 'list', run: () => { player.enqueue(t.id); toast('Добавлено в очередь'); } },
    { sep: true }, { head: 'Добавить в плейлист' },
    ...pls.map((p) => ({ label: p.name, icon: 'plus', run: async () => { await post(`/api/playlists/${p.id}/add`, { ids: [t.id] }); await refresh(); toast(`Добавлено в «${p.name}»`, 'ok'); } })),
    { label: 'Новый плейлист…', icon: 'plus', run: async () => { const name = await promptBox('Новый плейлист', 'Название', '', 'Создать'); if (!name) return; await post('/api/playlists', { name, ids: [t.id] }); await refresh(); toast(`Плейлист «${name}» создан`, 'ok'); } },
  ];
  if (route && route.startsWith('pl/')) items.push({ label: 'Убрать из этого плейлиста', icon: 'close', run: async () => { await post(`/api/playlists/${route.slice(3)}/remove`, { ids: [t.id] }); await refresh(); } });
  items.push({ sep: true },
    { label: 'Найти текст заново', icon: 'refresh', run: async () => {
      toast('Ищу текст…');
      try { const d = await post(`/api/lyrics/${t.id}/find`); lyrics.invalidate(t.id); updateTrack(t.id, { lyrics: d.kind }, false); if (S.cur && S.cur.id === t.id) lyrics.reload(); toast(d.kind === 'none' ? 'Текст не нашёлся' : d.kind === 'synced' ? 'Текст найден, синхронизация включена' : 'Нашёлся текст без таймингов', d.kind === 'none' ? '' : 'ok'); }
      catch (e) { toast(e.message, 'err'); } } },
    { label: 'Другой вариант текста, подгонка…', icon: 'swap', run: () => lyricsver.open(t) },
    { label: 'Править текст…', icon: 'edit', run: () => openLyricsEditor(t) },
    { label: 'Скорость: speed up, slowed…', icon: 'speed', run: () => fxpanel.openFxModal(t) },
    t.vol != null ? { label: 'Убрать свою громкость трека', icon: 'vol', run: () => { player.clearTrackVolume(t); toast('У трека снова общая громкость'); } } : null,
    { label: 'Изменить название и исполнителя…', icon: 'edit', run: () => editTrack(t) });
  if (t.sc_url) items.push({ label: 'Открыть на SoundCloud', icon: 'link', run: () => window.open(t.sc_url, '_blank', 'noopener') });
  items.push({ sep: true }, { label: 'Удалить из библиотеки…', icon: 'trash', danger: true, run: () => removeTrack(t) });
  menu(x, y, items);
}

export function editTrack(t) {
  const ti = h('input', { type: 'text', value: t.title }), ar = h('input', { type: 'text', value: t.artist }), al = h('input', { type: 'text', value: t.album });
  modal({ title: 'Данные трека', body: [h('label', { class: 'field' }, 'Название', ti), h('label', { class: 'field' }, 'Исполнитель', ar), h('label', { class: 'field' }, 'Альбом', al)],
    actions: [{ label: 'Отмена' }, { label: 'Сохранить', primary: true, run: async () => {
      updateTrack(t.id, { title: ti.value.trim() || t.title, artist: ar.value.trim(), album: al.value.trim() });
      if (S.cur && S.cur.id === t.id) bus.emit('track', t);
      bus.emit('library'); } }] });
}

async function removeTrack(t) {
  const external = false;
  const ok = await confirmBox('Удалить трек?', `«${t.title}» исчезнет из библиотеки${external ? '' : ', файл будет удалён с диска'}. Файлы из подключённых папок остаются на месте.`, 'Удалить', true);
  if (!ok) return;
  await del('/api/tracks/' + t.id);
  player.forget([t.id]);
  await refresh();
  toast('Трек удалён');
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
  const all = route === 'library' ? S.tracks : route === 'favs' ? S.tracks.filter((t) => t.fav) : pl.tracks.map((id) => S.byId.get(id)).filter(Boolean);
  const title = route === 'library' ? 'Все треки' : route === 'favs' ? 'Мне нравится' : pl.name;
  const total = all.reduce((s, t) => s + (t.duration || 0), 0);
  const page = h('div', { class: 'page' });

  const head = h('div', { class: 'head' + (route === 'library' && all.length ? ' sub' : '') });
  if (isPl && all[0]) head.append(h('div', { class: 'head-cover', html: coverHTML(all[0], false) }));
  const info = h('div', {}, h('h1', {}, title),
    h('div', { class: 'meta' }, all.length ? `${all.length} ${plural(all.length, 'трек', 'трека', 'треков')}, ${fmtTotal(total)}` : (route === 'favs' ? 'Отмечайте сердечком то, что хочется слушать снова' : 'Пока пусто')));
  const acts = h('div', { class: 'head-actions' });
  const playAll = (shuffle) => { const ids = V.list.map((t) => t.id); if (!ids.length) return; if (shuffle !== player.P.shuffle) player.toggleShuffle(); player.play(shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0], ids); };
  if (all.length) {
    acts.append(h('button', { class: 'btn primary', onclick: () => playAll(false), html: icon('play') + 'Слушать' }),
      h('button', { class: 'btn', onclick: () => playAll(true), html: icon('shuffle') + 'Перемешать' }));
  }
  if (route === 'library') acts.append(h('button', { class: 'btn', onclick: (e) => addMenu(e.currentTarget), html: icon('plus') + 'Добавить' }));
  if (isPl) {
    if (pl.sc_url) acts.append(h('button', { class: 'btn', title: 'Скачать новые треки из исходного плейлиста', onclick: async () => { try { await post('/api/sc/import', { url: pl.sc_url, playlist_id: pl.id }); startPolling(); toast('Проверяю плейлист на SoundCloud…'); } catch (e) { toast(e.message, 'err'); } }, html: icon('refresh') + 'Обновить из SoundCloud' }));
    acts.append(h('button', { class: 'btn', onclick: async () => { const n = await promptBox('Переименовать плейлист', 'Название', pl.name); if (!n) return; await patch('/api/playlists/' + pl.id, { name: n }); await refresh(); } , html: icon('edit') + 'Переименовать' }),
      h('button', { class: 'btn danger', onclick: async () => { if (!(await confirmBox('Удалить плейлист?', `Плейлист «${pl.name}» будет удалён. Треки останутся в библиотеке.`, 'Удалить', true))) return; await del('/api/playlists/' + pl.id); await refresh(); go('library'); }, html: icon('trash') + 'Удалить' }));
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
  const sel = h('select', { 'aria-label': 'Сортировка', onchange: () => { V.sort[route] = sel.value; rebuild(); } });
  const keys = isPl ? ['manual', 'title', 'artist', 'duration', 'plays'] : ['added', 'title', 'artist', 'duration', 'plays'];
  const curSort = V.sort[route] || keys[0];
  keys.forEach((k) => sel.append(h('option', { value: k, selected: k === curSort }, SORTS[k][0])));
  const count = h('span', {});
  tools.append(sel, count);
  const host = h('div', { class: 'vlist' });
  page.append(tools, host);
  view.append(page);

  const vl = new VList(view, host, (i, rh) => htmlEl(rowHTML(V.list[i], i, rh)));
  V.vlist = vl;
  host.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('ready'); }, true);
  host.addEventListener('click', (e) => {
    const row = e.target.closest('.row'); if (!row) return;
    const t = V.list[+row.dataset.i]; if (!t) return;
    const act = e.target.closest('[data-act]');
    if (act && act.dataset.act === 'fav') { updateTrack(t.id, { fav: t.fav ? 0 : 1 }); vl.reset(); if (route === 'favs') rebuild(); bus.emit('library-counts'); return; }
    if (act && act.dataset.act === 'more') { const r = act.getBoundingClientRect(); trackMenu(t, r.left - 170, r.bottom + 4, route); return; }
    if (S.cur && S.cur.id === t.id) { player.toggle(); return; }
    player.play(t.id, V.list.map((x) => x.id));
  });
  host.addEventListener('contextmenu', (e) => { const row = e.target.closest('.row'); if (!row) return; e.preventDefault(); trackMenu(V.list[+row.dataset.i], e.clientX, e.clientY, route); });

  function rebuild() {
    V.list = computeList(route);
    if (home) { home.hidden = !!V.query.trim(); head.classList.toggle('sub', !V.query.trim()); }
    count.textContent = V.query ? `Найдено: ${V.list.length}` : '';
    if (V.query && !V.list.length) host.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Ничего не нашлось'), h('p', {}, `В библиотеке нет «${V.query}».`), h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', onclick: () => go('sc?q=' + encodeURIComponent(V.query)), html: icon('search') + 'Искать на SoundCloud' }))));
    else { if (host.querySelector('.empty')) host.textContent = ''; vl.setCount(V.list.length); }
  }
  V.rebuild = rebuild;
  rebuild();
  const cur = S.cur && V.list.findIndex((t) => t.id === S.cur.id);
  if (cur > 6) view.scrollTop = Math.max(0, host.offsetTop + cur * vl.rowH - view.clientHeight / 3);
}

export function refreshCurrentRow() { V.vlist && V.vlist.reset(); }

// ============================================================ главная
// на телефоне карточка шириной в полэкрана, ей нужна крупная копия
const phone = matchMedia('(max-width: 760px)');
const cardCover = (t, cls) => htmlEl(coverHTML(t, cls !== 'big' && !phone.matches, cls));
function artistsOf(tracks) {
  const map = new Map();
  for (const t of tracks) {
    const name = artistOf(t).trim(); if (!name || name === 'Неизвестный исполнитель') continue;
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
  const wave = h('div', { class: 'card hero' },
    h('div', { class: 'hero-txt' }, h('h1', {}, 'Моя волна'), h('p', {}, `Вся библиотека вперемешку: ${all.length} ${plural(all.length, 'трек', 'трека', 'треков')}, ${fmtTotal(total)}`)),
    h('div', { class: 'hero-acts' },
      h('button', { class: 'btn', onclick: () => playAll(false), html: icon('list') + 'По порядку' }),
      h('button', { class: 'play big', 'aria-label': 'Слушать мою волну', onclick: () => playAll(true), html: icon('play') })));
  const cont = h('div', { class: 'card cont' }, cardCover(last, 'cont-cover'),
    h('div', { class: 'cont-txt' }, h('b', {}, S.cur ? 'Сейчас играет' : 'Слушайте сегодня'), h('span', {}, `${last.title} — ${artistOf(last)}`)),
    h('button', { class: 'btn primary sm', onclick: () => playOne(last), html: icon('play') + 'Слушать' }));
  wrap.append(h('div', { class: 'home-top' }, wave, cont));

  // исполнители
  const artists = artistsOf(all);
  if (artists.length >= 2) {
    const row = h('div', { class: 'scroller artists' });
    for (const a of artists) {
      const el = h('button', { class: 'artist', type: 'button', title: 'Показать треки: ' + a.name, onclick: () => { const inp = $('#search'); inp.value = a.name; inp.dispatchEvent(new Event('input')); $('#view').scrollTop = 0; } },
        cardCover(a.cover, 'round'), h('b', {}, a.name), h('span', {}, `${a.n} ${plural(a.n, 'трек', 'трека', 'треков')}`));
      row.append(el);
    }
    wrap.append(section('Ваши исполнители', row));
  }

  // часто слушаете: три колонки компактных строк
  const played = all.filter((t) => t.plays > 0).sort((a, b) => b.plays - a.plays).slice(0, 9);
  if (played.length >= 3) {
    const grid = h('div', { class: 'mini-grid' });
    for (const t of played) {
      const row = h('div', { class: 'mini' + (S.cur && S.cur.id === t.id ? ' cur' : ''), onclick: (e) => { if (e.target.closest('.more')) return; playOne(t); } },
        cardCover(t, 'mini-cover'),
        h('div', { class: 'mini-txt' }, h('b', {}, t.title), h('span', {}, `${artistOf(t)} · ${fmtTime(t.duration)}`)),
        h('button', { class: 'icon-btn sm more', 'aria-label': 'Ещё', html: icon('more'), onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); trackMenu(t, r.left - 170, r.bottom + 4, 'library'); } }));
      grid.append(row);
    }
    wrap.append(section('Часто слушаете', grid));
  }

  // недавно добавленные: обложки рядом
  const recent = all.slice().sort((a, b) => (b.added || 0) - (a.added || 0)).slice(0, 14);
  const row = h('div', { class: 'scroller tiles' });
  for (const t of recent) row.append(h('button', { class: 'tile', type: 'button', onclick: () => playOne(t) }, cardCover(t, 'tile-cover'), h('b', {}, t.title), h('span', {}, artistOf(t))));
  wrap.append(section('Недавно добавленные', row));
  return wrap;
}

// ============================================================ плейлисты
export function showPlaylists() {
  const view = $('#view');
  V.vlist && V.vlist.destroy(); V.vlist = null; V.rebuild = null; V.list = [];
  view.textContent = ''; view.scrollTop = 0;
  const favs = S.tracks.filter((t) => t.fav);
  const mosaic = (ids) => {
    const ts = ids.map((id) => S.byId.get(id)).filter(Boolean).slice(0, 4);
    const m = h('div', { class: 'pl-art' + (ts.length >= 4 ? ' four' : '') });
    if (!ts.length) m.append(h('span', { class: 'pl-ph', html: icon('list') }));
    else (ts.length >= 4 ? ts : ts.slice(0, 1)).forEach((t) => m.append(htmlEl(coverHTML(t, ts.length >= 4))));
    return m;
  };
  const tile = (art, name, sub, onclick, cls = '') => h('button', { class: 'pl-tile ' + cls, type: 'button', onclick }, art, h('b', {}, name), h('span', {}, sub));
  const grid = h('div', { class: 'pl-grid' },
    tile(h('div', { class: 'pl-art plus', html: icon('plus') }), 'Новый плейлист', 'Создать пустой', async () => {
      const name = await promptBox('Новый плейлист', 'Название', '', 'Создать'); if (!name) return;
      const r = await post('/api/playlists', { name }); await refresh(); go('pl/' + r.id);
    }, 'new'),
    tile(h('div', { class: 'pl-art like', html: icon('heart') }), 'Мне нравится', `${favs.length} ${plural(favs.length, 'трек', 'трека', 'треков')}`, () => go('favs'), 'likes'),
    tile(h('div', { class: 'pl-art plus', html: icon('cloud') }), 'Импорт с SoundCloud', 'Плейлист, альбом или лайки', () => importDialog(), 'new'),
    ...S.playlists.map((p) => tile(mosaic(p.tracks), p.name, `${p.tracks.length} ${plural(p.tracks.length, 'трек', 'трека', 'треков')}`, () => go('pl/' + p.id))));
  view.append(h('div', { class: 'page' }, h('div', { class: 'head' }, h('div', {}, h('h1', {}, 'Плейлисты'),
    h('div', { class: 'meta' }, S.playlists.length ? `${S.playlists.length} ${plural(S.playlists.length, 'плейлист', 'плейлиста', 'плейлистов')}` : 'Своих плейлистов пока нет'))), grid));
}

function emptyState(route) {
  const rings = '<div class="rings"><i></i><i></i><i></i><b>' + icon('music') + '</b></div>';
  if (route === 'favs') return h('div', { class: 'empty', html: rings + '<h2>Здесь появятся любимые</h2><p>Нажмите на сердечко у трека, и он окажется в этом списке.</p>' });
  if (route !== 'library') return h('div', { class: 'empty', html: rings + '<h2>В плейлисте пока пусто</h2><p>Если это импорт с SoundCloud, треки появятся здесь по мере загрузки. Свои треки можно добавить через меню ⋯ у любого трека.</p>' });
  return h('div', { class: 'empty' }, h('div', { html: rings }), h('h2', {}, 'Здесь пока тихо'),
    h('p', {}, 'Найдите трек на SoundCloud или добавьте музыку с телефона. Обложка и текст подтянутся сами.'),
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn primary', onclick: () => go('sc'), html: icon('search') + 'Найти на SoundCloud' }),
      h('button', { class: 'btn', onclick: () => $('#file-in').click(), html: icon('upload') + 'Добавить файлы' }),
      h('button', { class: 'btn', onclick: () => importDialog(), html: icon('cloud') + 'Импорт плейлиста' })));
}

export function addMenu(btn) {
  menuAt(btn, [
    { label: 'Файлы…', icon: 'upload', run: () => $('#file-in').click() },
    { sep: true },
    { label: 'Найти на SoundCloud', icon: 'search', run: () => go('sc') },
    { label: 'Импорт плейлиста SoundCloud…', icon: 'cloud', run: () => importDialog() },
  ]);
}

// ============================================================ SoundCloud
const SC = { q: '', results: [], loading: false, error: '', lookup: null, offset: 0, more: false, url: '' };
const isUrl = (s) => /(^https?:\/\/)?([\w-]+\.)?(soundcloud\.com|snd\.sc)\b/i.test(s.trim());

function scRow(r) {
  const known = r.lib != null;
  return `<div class="sc-row" data-scid="${esc(r.sc_id)}">
    ${remoteCover(r.cover, 'thumb', r.sc_id)}
    <div class="t"><b>${esc(r.title)}${r.snip ? '<em class="snip" title="SoundCloud отдаёт только 30-секундный фрагмент">только превью</em>' : ''}</b><span>${esc(r.artist || 'Неизвестный исполнитель')}</span></div>
    <div class="plays">${r.plays ? fmtCount(r.plays) + ' прослушиваний' : ''}</div><div class="dur">${r.duration ? fmtTime(r.duration) : ''}</div>
    <button class="add${known ? ' done' : ''}" data-act="add" title="${known ? 'Уже в библиотеке' : 'Добавить в библиотеку'}" aria-label="Добавить">${icon('plus', 'ic-plus')}${icon('ring', 'ic-ring')}${icon('check', 'ic-ok')}</button></div>`;
}

export function showSC(params = '') {
  const view = $('#view'); V.vlist && V.vlist.destroy(); V.vlist = null;
  view.textContent = ''; view.scrollTop = 0;
  const qs = new URLSearchParams(params);
  const page = h('div', { class: 'page' });
  const input = h('input', { type: 'text', placeholder: 'Трек, исполнитель или ссылка', value: SC.q || SC.url, autocomplete: 'off', spellcheck: 'false', id: 'sc-q' });
  const form = h('form', { class: 'sc-form', onsubmit: (e) => { e.preventDefault(); run(input.value, e.submitter && e.submitter.dataset.quick === '1'); } },
    h('label', { class: 'search', html: icon('search') }, input),
    h('button', { class: 'btn primary', type: 'submit', html: icon('search') + 'Найти' }),
    h('button', { class: 'btn', type: 'button', onclick: () => importDialog(input.value), html: icon('cloud') + 'Импорт плейлиста' }));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(input.value, true); } });
  page.append(h('div', { class: 'sc-hero' }, h('h1', {}, 'SoundCloud'),
    h('p', {}, 'Введите название или вставьте ссылку на трек или плейлист. Трек скачается в библиотеку, а обложка и текст песни найдутся сами.'),
    form, h('div', { class: 'hint', html: 'Enter ищет. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> сразу добавляет лучший результат.' })));
  const out = h('div', { id: 'sc-out' });
  page.append(out); view.append(page);
  view.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('ready'); }, true);
  out.addEventListener('click', onClick);
  paint();
  if (!SC.results.length) setTimeout(() => input.focus(), 50);
  const initial = qs.get('q');
  if (initial && initial !== SC.q) { input.value = initial; run(initial, false); }

  function paint() {
    out.textContent = '';
    if (SC.loading) { out.append(h('div', { class: 'section-title' }, 'Ищу…'), ...Array.from({ length: 6 }, () => h('div', { class: 'skeleton' }))); return; }
    if (SC.error) out.append(h('div', { class: 'notice' }, SC.error));
    if (SC.lookup && SC.lookup.kind !== 'track') {
      const L = SC.lookup;
      out.append(h('div', { class: 'pl-card glass' }, h('div', { html: remoteCover(L.cover, '', 1) }),
        h('div', {}, h('h3', {}, L.title), h('p', {}, `${L.count} ${plural(L.count, 'трек', 'трека', 'треков')}${L.known ? `, из них уже в библиотеке: ${L.known}` : ''}`),
          h('button', { class: 'btn primary', onclick: () => doImport(SC.url, L.title), html: icon('cloud') + `Импортировать ${L.count - L.known || L.count}` }))));
    }
    const rows = SC.lookup ? SC.lookup.tracks : SC.results;
    if (rows.length) {
      out.append(h('div', { class: 'section-title' }, SC.lookup ? (SC.lookup.kind === 'track' ? 'Трек' : 'Треки в плейлисте') : 'Результаты'));
      const list = h('div', { class: 'sc-list', html: rows.map(scRow).join('') });
      out.append(list);
      if (SC.more) out.append(h('div', { style: { marginTop: '1rem' } }, h('button', { class: 'btn', onclick: more, html: icon('down') + 'Показать ещё' })));
      scSync();
    } else if (SC.q && !SC.error && !SC.lookup) out.append(h('div', { class: 'empty' }, h('h2', {}, 'Ничего не найдено'), h('p', {}, 'Попробуйте другое написание, только название или имя исполнителя. Можно вставить прямую ссылку на трек.')));
  }

  async function run(text, quick) {
    text = text.trim(); if (!text) return;
    SC.error = ''; SC.lookup = null; SC.results = []; SC.loading = true; SC.offset = 0; SC.more = false; SC.q = ''; SC.url = '';
    paint();
    try {
      if (isUrl(text)) {
        SC.url = text;
        SC.lookup = await get('/api/sc/lookup?url=' + encodeURIComponent(text));
        if (quick && SC.lookup.kind === 'track') { SC.loading = false; paint(); return add(SC.lookup.tracks[0]); }
      } else {
        SC.q = text;
        if (quick) { const d = await post('/api/sc/quickadd', { q: text }); startPolling(); toast(`Добавляю «${d.artist ? d.artist + ' – ' : ''}${d.title}»…`); SC.loading = false; }
        const d = await get('/api/sc/search?q=' + encodeURIComponent(text));
        SC.results = d.results; SC.more = d.results.length >= 24; SC.offset = d.results.length;
      }
    } catch (e) { SC.error = e.message; }
    SC.loading = false; paint();
  }

  async function more() {
    try { const d = await get(`/api/sc/search?q=${encodeURIComponent(SC.q)}&offset=${SC.offset}`); SC.results.push(...d.results); SC.offset += d.results.length; SC.more = d.results.length >= 24; paint(); }
    catch (e) { toast(e.message, 'err'); }
  }

  function onClick(e) {
    const btn = e.target.closest('[data-act="add"]'); if (!btn) return;
    const id = btn.closest('.sc-row').dataset.scid;
    const r = (SC.lookup ? SC.lookup.tracks : SC.results).find((x) => x.sc_id === id);
    if (r) add(r);
  }
}

async function add(r) {
  try {
    await post('/api/sc/add', { sc_id: r.sc_id, title: r.title, artist: r.artist, duration: r.duration, cover: r.cover, url: r.url, snip: r.snip });
    const b = document.querySelector(`.sc-row[data-scid="${CSS.escape(r.sc_id)}"] .add`); if (b) b.className = 'add busy';
    startPolling();
  } catch (e) { toast(e.message, 'err'); }
}

// Подсветка кнопок «+» по состоянию задач
export function scSync() {
  const rows = document.querySelectorAll('.sc-row[data-scid]'); if (!rows.length) return;
  const byId = new Map();
  for (const j of S.jobs) if (j.kind === 'download' && j.sc_id) byId.set(String(j.sc_id), j);
  rows.forEach((row) => {
    const j = byId.get(row.dataset.scid), b = row.querySelector('.add');
    if (j && (j.state === 'queued' || j.state === 'running')) b.className = 'add busy';
    else if (j && j.state === 'done') { b.className = 'add done'; const r = (SC.lookup ? SC.lookup.tracks : SC.results).find((x) => x.sc_id === row.dataset.scid); if (r) r.lib = j.track; }
    else if (j && j.state === 'error') b.className = 'add';
  });
}

async function doImport(url, name) {
  try {
    await post('/api/sc/import', { url, name });
    startPolling();
    toast(`Плейлист «${name}» добавляется. Треки появятся по мере загрузки.`, 'ok', 5000);
  } catch (e) { toast(e.message, 'err'); }
}

export function importDialog(prefill = '') {
  const url = h('input', { type: 'text', placeholder: 'https://soundcloud.com/…/sets/…', value: isUrl(prefill) ? prefill : '', spellcheck: 'false' });
  const name = h('input', { type: 'text', placeholder: 'Как назвать плейлист' });
  const info = h('div', {});
  let looked = null;
  const check = async (btn) => {
    info.textContent = ''; looked = null;
    if (!url.value.trim()) { info.append(h('p', {}, 'Вставьте ссылку.')); return false; }
    info.append(h('p', {}, 'Читаю плейлист…'));
    try {
      const d = await get('/api/sc/lookup?url=' + encodeURIComponent(url.value.trim()));
      looked = d; if (!name.value) name.value = d.title;
      info.textContent = '';
      info.append(h('div', { class: 'pl-card glass', style: { margin: 0 } }, h('div', { html: remoteCover(d.cover, '', 1) }), h('div', {}, h('h3', {}, d.title),
        h('p', { style: { margin: '.25rem 0 0' } }, `${d.count} ${plural(d.count, 'трек', 'трека', 'треков')}${d.known ? `, уже в библиотеке: ${d.known}` : ''}`))));
      return true;
    } catch (e) { info.textContent = ''; info.append(h('div', { class: 'notice', style: { margin: 0 } }, e.message)); return false; }
  };
  const m = modal({ title: 'Импорт плейлиста', wide: true,
    body: [h('p', {}, 'Вставьте ссылку на плейлист (/sets/…), профиль исполнителя или раздел «Понравилось» (/likes). Все треки скачаются в фоне, порядок сохранится.'),
      h('label', { class: 'field' }, 'Ссылка', url), info, h('label', { class: 'field' }, 'Название в Pulsar', name)],
    actions: [{ label: 'Отмена' }, { label: 'Проверить', id: 'check', run: async () => { await check(); const b = m.btns.go; b.hidden = !looked; return false; } },
      { label: 'Импортировать', primary: true, id: 'go', run: async () => { if (!looked && !(await check())) return false; await doImport(url.value.trim(), name.value.trim() || looked.title); } }] });
  m.btns.go.hidden = true;
  url.addEventListener('keydown', async (e) => { if (e.key === 'Enter') { e.preventDefault(); await check(); m.btns.go.hidden = !looked; } });
  if (url.value) check().then(() => { m.btns.go.hidden = !looked; });
}
