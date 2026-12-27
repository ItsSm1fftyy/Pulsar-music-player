// Новая музыка: «Моя волна», страница исполнителя и общий список треков, которые слушают без скачивания.
import { mountRecord } from './record.js';
import { get, post } from './api.js';
import { S } from './store.js';
import * as player from './player.js';
import * as remote from './remote.js';
import { $, h, icon, fmtTime, fmtCount, plural, pluralCount, bus, toast, hashColor } from './util.js';
import { t as T } from './i18n.js';
import { YT_SOUND } from './api.js';
import { isForeign } from './sources.js';
import { glide, rectOf } from './glide.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let go = () => {};
export const setRouter = (fn) => { go = fn; };

const EQ = '<span class="eq beat"><i></i><i></i><i></i></span>';

// ---- строка трека: нажатие — послушать, «+» — скачать, «×» — не нравится (только в волне)
function rowHTML(r, opts) {
  const t = remote.toTrack(r), lib = remote.libFor(t), cur = S.cur && S.cur.id === t.id;
  const state = lib ? ' done' : remote.busy(t.sc_id) ? ' busy' : '';
  const img = t.coverRemote ? `<img loading="lazy" decoding="async" alt="" referrerpolicy="no-referrer" src="${esc(t.coverRemote)}">` : '';
  const lost = isForeign(t.sc_id) ? `<em class="no-sound">${YT_SOUND ? T('не нашлось') : T('нет на SoundCloud')}</em>` : '';
  return `<div class="sc-row rr${cur ? ' cur' : ''}${t.found === false ? ' lost' : ''}" data-scid="${esc(t.sc_id)}">
    <div class="cover thumb" style="--cv:${hashColor(t.sc_id)}">${img}<span class="pl-ov">${cur ? EQ : icon('play')}</span></div>
    <div class="t"><b>${esc(t.title)}${t.snip ? `<em class="snip" title="${T('SoundCloud отдаёт только 30-секундный фрагмент')}">${T('фрагмент')}</em>` : ''}</b><span>${lost}${esc(t.artist || T('Неизвестный исполнитель'))}${opts.reason && t.reason ? `<i class="why">${esc(t.reason)}</i>` : ''}</span></div>
    <div class="plays">${r.plays ? fmtCount(r.plays) + T(' прослушиваний') : ''}</div><div class="dur">${t.duration ? fmtTime(t.duration) : ''}</div>
    ${opts.dislike ? `<button class="icon-btn sm nope" data-act="nope" title="${T('Не нравится: убрать и больше не предлагать этого исполнителя')}" aria-label="${T('Не нравится')}">${icon('thumbdown')}</button>` : ''}
    <button class="add${state}" data-act="add" title="${lib ? T('Уже в библиотеке') : T('Скачать в библиотеку')}" aria-label="${T('Скачать')}">${icon('download', 'ic-plus')}${icon('ring', 'ic-ring')}${icon('check', 'ic-ok')}</button></div>`;
}

export function remoteList(rows, opts = {}) {
  const list = h('div', { class: 'sc-list', html: rows.map((r) => rowHTML(r, opts)).join('') });
  list.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('ready'); }, true);
  list.addEventListener('click', (e) => {
    const row = e.target.closest('.sc-row'); if (!row) return;
    const r = rows.find((x) => String(x.sc_id) === row.dataset.scid); if (!r) return;
    const t = remote.toTrack(r);
    const act = e.target.closest('[data-act]');
    if (act && act.dataset.act === 'add') { const lib = remote.libFor(t); if (lib) toast(T('Этот трек уже в библиотеке')); else { remote.download(t); act.className = 'add busy'; } return; }
    if (act && act.dataset.act === 'nope') { remote.markHeard(t, true); row.classList.add('gone'); setTimeout(() => row.remove(), 280); if (S.cur && S.cur.id === t.id) player.next(); toast(t.artist ? T('Больше не предлагаю {name}', { name: t.artist }) : T('Больше не предлагаю этого исполнителя')); return; }
    if (S.cur && S.cur.id === t.id) { player.toggle(); return; }
    if (t.found === false) { toast(remote.noSound(t), 'err'); return; }
    const ids = rows.map((x) => remote.toTrack(x)).filter((x) => x.found !== false).map((x) => x.id);
    player.play(t.id, ids, { wave: !!opts.wave });
  });
  return list;
}

// подсветка играющего и состояние кнопки «скачать» во всех открытых списках
export function syncRows() {
  document.querySelectorAll('.sc-row.rr').forEach((row) => {
    const t = S.remote.get('sc:' + row.dataset.scid); if (!t) return;
    const cur = !!(S.cur && S.cur.id === t.id);
    if (row.classList.contains('cur') !== cur) {
      row.classList.toggle('cur', cur);
      row.querySelector('.pl-ov').innerHTML = cur ? EQ : icon('play');
    }
    row.classList.toggle('lost', t.found === false);
    const thumb = row.querySelector('.thumb');  // обложка трека из Spotify приходит вместе с проверкой звука
    if (t.coverRemote && isForeign(t.sc_id) && !thumb.querySelector('img')) { const img = new Image(); img.alt = ''; img.decoding = 'async'; img.referrerPolicy = 'no-referrer'; img.onload = () => img.classList.add('ready'); img.src = t.coverRemote; thumb.prepend(img); }
    const b = row.querySelector('.add');
    const cls = remote.libFor(t) ? 'add done' : remote.busy(t.sc_id) ? 'add busy' : 'add';
    if (b && b.className !== cls) b.className = cls;
  });
}
bus.on('track', syncRows);
bus.on('remote-state', syncRows);

function clearView() {
  const view = $('#view');
  view.textContent = ''; view.scrollTop = 0;
  return view;
}

// ============================================================ «Моя волна»
export function showWave() {
  const view = clearView();
  const page = h('div', { class: 'page wave-page' });
  const listHost = h('div', {});
  const rec = h('div', { class: 'rec-host' });
  const hero = h('div', { class: 'wave-hero' },
    h('div', { class: 'wave-txt' }, h('h1', {}, T('Моя волна')),
      h('p', {}, T('Похожие на ваши треки с SoundCloud, которых нет в библиотеке и которые вы ещё не слушали. Играют сразу, без скачивания. Понравилось — нажмите «Скачать».')),
      h('div', { class: 'head-actions' },
        h('button', { class: 'btn primary', onclick: () => player.playWave(), html: icon('play') + T('Слушать волну') }),
        h('button', { class: 'btn', onclick: () => refresh(true), html: icon('refresh') + T('Другая подборка') }))), rec);
  mountRecord(rec);
  page.append(hero, listHost);
  view.append(page);

  const paint = () => {
    if (remote.WAVE.loading && !remote.WAVE.list.length) { listHost.replaceChildren(...Array.from({ length: 6 }, () => h('div', { class: 'skeleton' }))); return; }
    if (!remote.WAVE.list.length) {
      listHost.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, T('Подборка не собралась')),
        h('p', {}, remote.WAVE.error ? T('SoundCloud не ответил: {e}', { e: remote.WAVE.error }) : T('Скачайте пару треков с SoundCloud, и волна будет подбирать похожие.')),
        h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', onclick: () => refresh(true), html: icon('refresh') + T('Попробовать снова') }))));
      return;
    }
    const rows = remote.WAVE.list.map((t) => ({ sc_id: t.sc_id, title: t.title, artist: t.artist, duration: t.duration, cover: t.coverRemote, url: t.sc_url, reason: t.reason }));
    listHost.replaceChildren(h('div', { class: 'section-title' }, T('Подборка: {n}', { n: `${rows.length} ${plural(rows.length, 'трек', 'трека', 'треков')}` })),
      remoteList(rows, { wave: true, reason: true, dislike: true }));
  };
  const refresh = (force) => { const p = remote.loadWave(force); paint(); p.then(paint); };
  const off = bus.on('wave', () => { if (document.body.contains(page)) paint(); else off(); });
  refresh(false);
}

// ============================================================ исполнитель
// ============================================================ профиль SoundCloud
const TABS = [['overview', T('Обзор')], ['tracks', T('Треки')], ['albums', T('Альбомы')], ['playlists', T('Плейлисты')], ['reposts', T('Репосты')], ['likes', T('Лайки')], ['related', T('Похожие')]];
const remoteImg = (src, cls = '') => { if (!src) return null; const img = new Image(); img.alt = ''; img.decoding = 'async'; img.referrerPolicy = 'no-referrer'; if (cls) img.className = cls; img.onload = () => img.classList.add('ready'); img.src = src; return img; };
const plays = (rows) => (shuffle) => {
  if (!rows.length) return;
  const ids = rows.map((r) => remote.toTrack(r).id);
  if (shuffle !== player.P.shuffle) player.toggleShuffle();
  player.play(shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0], ids);
};
const setSub = (x) => [x.type, x.year, x.album ? '' : `${x.count} ${plural(x.count, 'трек', 'трека', 'треков')}`].filter(Boolean).join(' · ');

function setTile(x) {
  const c = h('div', { class: 'cover tile-cover', style: { '--cv': hashColor(x.id) } }, remoteImg(x.cover));
  c.append(h('span', { class: 'pl-ov', html: icon('list') }));
  return h('a', { class: 'tile set-tile', href: '#/scset/' + x.id, title: x.title }, c, h('b', {}, x.title), h('span', {}, setSub(x)));
}
function userTile(u) {
  const c = h('div', { class: 'cover u-ava', style: { '--cv': hashColor(u.id) } }, remoteImg(u.avatar && u.avatar.replace('-t200x200.', '-t300x300.')));
  return h('a', { class: 'tile user-tile', href: '#/artist/' + u.id }, c, h('b', {}, u.name), h('span', {}, u.followers ? `${fmtCount(u.followers)} ${pluralCount(u.followers, 'подписчик', 'подписчика', 'подписчиков')}` : ''));
}
const shelfOf = (title, items, make, more) => items.length ? h('section', { class: 'pr-sec' },
  h('div', { class: 'pr-sec-h' }, h('h2', { class: 'section-title' }, title), more || null), h('div', { class: 'scroller tiles' }, ...items.map(make))) : null;
const emptyTab = (text) => h('div', { class: 'empty sm' }, h('p', {}, text));

export async function showArtist(id) {
  const view = clearView();
  const page = h('div', { class: 'page prof' });
  page.append(h('div', { class: 'skeleton tall' }), ...Array.from({ length: 5 }, () => h('div', { class: 'skeleton' })));
  view.append(page);
  let d;
  try { d = await get('/api/sc/user/' + encodeURIComponent(id)); } catch (e) { page.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
  if (!document.body.contains(page)) return;
  const u = d.user, top = d.tracks;
  const cache = new Map();
  const tab = (name) => {
    if (!cache.has(name)) {
      cache.set(name, get(`/api/sc/user/${encodeURIComponent(id)}/${name}`).catch((e) => ({ tracks: [], sets: [], users: [], error: e.message }))
        .then((r) => { if (r.error) cache.delete(name); return r; }));  // неудачу не запоминаем: вкладку можно открыть ещё раз
    }
    return cache.get(name);
  };

  // ---- шапка
  const banner = h('div', { class: 'pr-banner' + (u.banner ? '' : ' soft') }, remoteImg(u.banner || u.avatar_big || u.avatar, 'pr-bimg'));
  const ava = h('div', { class: 'cover pr-ava', style: { '--cv': hashColor(u.id) } }, remoteImg(u.avatar_big || u.avatar));
  const place = [u.city, u.country].filter(Boolean).join(', ');
  const sub = [u.full_name && u.full_name !== u.name ? u.full_name : '', place, u.since ? T('на SoundCloud с {y}', { y: u.since }) : ''].filter(Boolean).join(' · ');
  const nums = [[u.followers, 'подписчик', 'подписчика', 'подписчиков'], [u.tracks, 'трек', 'трека', 'треков'], [u.playlists, 'плейлист', 'плейлиста', 'плейлистов'], [u.followings, 'подписка', 'подписки', 'подписок']]
    .filter(([n]) => n > 0).map(([n, a, b, c]) => h('span', {}, h('b', {}, fmtCount(n)), ' ' + pluralCount(n, a, b, c)));
  const bio = u.bio ? h('p', { class: 'pr-bio' }, u.bio) : null;
  const bioMore = bio ? h('button', { class: 'pr-more', type: 'button', onclick: (e) => { bio.classList.toggle('open'); e.currentTarget.textContent = bio.classList.contains('open') ? T('Свернуть') : T('Показать полностью'); } }, T('Показать полностью')) : null;
  const head = h('header', { class: 'pr-head' }, banner,
    h('div', { class: 'pr-id' }, ava,
      h('div', { class: 'pr-name' },
        h('h1', {}, u.name, u.verified ? h('span', { class: 'pr-ok', title: T('Подтверждённый аккаунт'), html: icon('check') }) : null),
        sub ? h('div', { class: 'pr-sub' }, sub) : null,
        nums.length ? h('div', { class: 'pr-nums' }, ...nums) : null)),
    bio, bioMore,
    h('div', { class: 'head-actions pr-acts' },
      h('button', { class: 'btn primary', onclick: () => plays(top)(false), html: icon('play') + T('Слушать') }),
      h('button', { class: 'btn', onclick: () => plays(top)(true), html: icon('shuffle') + T('Перемешать') }),
      u.url ? h('button', { class: 'btn', onclick: () => window.open(u.url, '_blank', 'noopener'), html: icon('link') + T('Открыть на SoundCloud') }) : null));

  // ---- вкладки
  const nav = h('nav', { class: 'pr-tabs', role: 'tablist' });
  const body = h('div', { class: 'pr-body' });
  const btns = TABS.map(([k, label]) => h('button', { type: 'button', role: 'tab', dataset: { k }, onclick: () => open(k) }, label));
  nav.append(...btns);
  let cur = '';
  async function open(k) {
    if (k === cur) return;
    cur = k;
    btns.forEach((b) => { b.classList.toggle('on', b.dataset.k === k); b.setAttribute('aria-selected', String(b.dataset.k === k)); });
    glide(nav, rectOf(nav.querySelector('button.on')));
    body.replaceChildren(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }));
    const content = await render(k);
    if (cur === k && document.body.contains(body)) body.replaceChildren(...[content].flat().filter(Boolean));
  }
  async function render(k) {
    if (k === 'overview') {
      const [al, pl, rp, rel] = await Promise.all(['albums', 'playlists', 'reposts', 'related'].map(tab));
      const pop = top.slice(0, 6);
      return [
        pop.length ? h('section', { class: 'pr-sec' }, h('div', { class: 'pr-sec-h' }, h('h2', { class: 'section-title' }, T('Популярное')), top.length > 6 ? h('button', { class: 'btn sm', onclick: () => open('tracks'), html: T('Все треки') + icon('chevron') }) : null), remoteList(pop)) : null,
        shelfOf(T('Альбомы'), al.sets, setTile, al.sets.length > 6 ? h('button', { class: 'btn sm', onclick: () => open('albums'), html: T('Все') + icon('chevron') }) : null),
        shelfOf(T('Плейлисты'), pl.sets, setTile, pl.sets.length > 6 ? h('button', { class: 'btn sm', onclick: () => open('playlists'), html: T('Все') + icon('chevron') }) : null),
        rp.tracks.length ? h('section', { class: 'pr-sec' }, h('div', { class: 'pr-sec-h' }, h('h2', { class: 'section-title' }, T('Репосты')), h('button', { class: 'btn sm', onclick: () => open('reposts'), html: T('Все') + icon('chevron') })), remoteList(rp.tracks.slice(0, 4))) : null,
        shelfOf(T('Похожие исполнители'), rel.users, userTile),
        !pop.length && !al.sets.length && !pl.sets.length ? emptyTab(T('У исполнителя пока нет треков, которые можно послушать.')) : null,
      ];
    }
    const r = await tab(k === 'tracks' ? 'tracks' : k);
    if (k === 'tracks') {
      const rows = r.tracks.length ? r.tracks : top;
      return rows.length ? [h('div', { class: 'pr-tools' }, h('span', {}, T('{n}, новые сверху', { n: `${rows.length} ${plural(rows.length, 'трек', 'трека', 'треков')}` })), h('button', { class: 'btn sm', onclick: () => plays(rows)(false), html: icon('play') + T('Слушать по порядку') })), remoteList(rows)] : emptyTab(r.error || T('Треков нет.'));
    }
    if (k === 'albums' || k === 'playlists') return r.sets.length ? h('div', { class: 'set-grid' }, ...r.sets.map(setTile)) : emptyTab(r.error || (k === 'albums' ? T('Альбомов нет.') : T('Плейлистов нет.')));
    if (k === 'related') return r.users.length ? h('div', { class: 'set-grid users' }, ...r.users.map(userTile)) : emptyTab(r.error || T('SoundCloud не знает похожих исполнителей.'));
    // репосты и лайки: треки списком, плейлисты полкой
    const parts = [r.sets.length ? shelfOf(k === 'likes' ? T('Плейлисты и альбомы') : T('Плейлисты'), r.sets, setTile) : null,
      r.tracks.length ? h('section', { class: 'pr-sec' }, h('h2', { class: 'section-title' }, T('Треки')), remoteList(r.tracks)) : null].filter(Boolean);
    return parts.length ? parts : emptyTab(r.error || (k === 'likes' ? T('Лайки скрыты или их нет.') : T('Репостов нет.')));
  }
  page.replaceChildren(head, nav, body);
  // «Показать полностью» — только если описание и правда не влезло в три строки
  if (bio) requestAnimationFrame(() => { if (bio.scrollHeight <= bio.clientHeight + 2) bioMore.remove(); });
  open('overview');
  new ResizeObserver(() => glide(nav, rectOf(nav.querySelector('button.on')), true)).observe(nav);
}

// ============================================================ альбом или плейлист SoundCloud без импорта
export async function showSet(id) {
  const view = clearView();
  const page = h('div', { class: 'page prof' });
  page.append(h('div', { class: 'skeleton tall' }), ...Array.from({ length: 5 }, () => h('div', { class: 'skeleton' })));
  view.append(page);
  let d;
  try { d = await get('/api/sc/playlist/' + encodeURIComponent(id)); } catch (e) { page.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
  if (!document.body.contains(page)) return;
  const x = d.set, rows = d.tracks;
  const total = rows.reduce((a, r) => a + (r.duration || 0), 0) || x.duration;
  const cover = h('div', { class: 'cover set-cover', style: { '--cv': hashColor(x.id) } }, remoteImg(x.cover_big || x.cover));
  const meta = [x.artist ? h('a', { href: '#/artist/' + x.artist_id }, x.artist) : null, x.year, `${rows.length || x.count} ${plural(rows.length || x.count, 'трек', 'трека', 'треков')}`, total >= 60 ? fmtLong(total) : '']
    .filter(Boolean).flatMap((v, i) => (i ? [' · ', v] : [v]));
  const importBtn = h('button', { class: 'btn', html: icon('download') + T('В библиотеку'), onclick: async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { await post('/api/sc/import', { url: x.url, name: x.title }); toast(T('Скачиваю «{title}»: появится в плейлистах', { title: x.title }), 'ok'); } catch (err) { toast(err.message, 'err'); b.disabled = false; }
  } });
  page.replaceChildren(...[
    h('header', { class: 'head set-head' }, cover,
      h('div', {}, h('div', { class: 'kicker' }, T('{type} на SoundCloud', { type: x.type })), h('h1', {}, x.title), h('div', { class: 'meta' }, ...meta),
        h('div', { class: 'head-actions' },
          h('button', { class: 'btn primary', onclick: () => plays(rows)(false), html: icon('play') + T('Слушать') }),
          h('button', { class: 'btn', onclick: () => plays(rows)(true), html: icon('shuffle') + T('Перемешать') }),
          x.url ? importBtn : null,
          x.url ? h('button', { class: 'btn', onclick: () => window.open(x.url, '_blank', 'noopener'), html: icon('link') + T('Открыть на SoundCloud') }) : null))),
    x.desc ? h('p', { class: 'pr-bio set-desc' }, x.desc) : null,
    rows.length ? remoteList(rows) : h('div', { class: 'empty' }, h('h2', {}, T('Треков нет')), h('p', {}, T('В этом плейлисте нет треков, доступных для прослушивания.')))].filter(Boolean));
}
function fmtLong(s) { const m = Math.round(s / 60); return m < 60 ? T('{m} мин', { m }) : T('{h} ч {m} мин', { h: Math.floor(m / 60), m: m % 60 }); }

// ============================================================ главная: «Новое для вас»
export function newForYou(section) {
  const host = h('div', { class: 'tiles-row nfy' });
  const box = section(T('Новое для вас'), host, h('button', { class: 'link-btn', type: 'button', onclick: () => go('wave'), html: T('Вся подборка') + icon('chevron') }));
  const paint = () => {
    const list = remote.WAVE.list.filter((t) => !remote.isHeard(t)).slice(0, 6);
    box.hidden = !list.length;
    host.replaceChildren(...list.map((t) => {
      const c = h('div', { class: 'cover tile-cover', style: { '--cv': hashColor(t.sc_id) } });
      if (t.coverRemote) { const img = new Image(); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.onload = () => img.classList.add('ready'); img.src = t.coverRemote; c.append(img); }
      c.append(h('span', { class: 'pl-ov', html: icon('play') }));
      return h('button', { class: 'tile', type: 'button', title: t.reason || '', onclick: () => {
        const ids = list.map((x) => x.id);
        if (S.cur && S.cur.id === t.id) player.toggle(); else player.play(t.id, ids, { wave: true });
      } }, c, h('b', {}, t.title), h('span', {}, t.artist || ''));
    }));
  };
  box.hidden = true;
  remote.loadWave(false).then(paint);
  const off = bus.on('wave', () => { if (document.body.contains(box)) paint(); else off(); });
  return box;
}
