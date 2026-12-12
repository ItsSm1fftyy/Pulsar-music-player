// Новая музыка: «Моя волна», страница исполнителя и общий список треков, которые слушают без скачивания.
import { get } from './api.js';
import { S } from './store.js';
import * as player from './player.js';
import * as remote from './remote.js';
import { $, h, icon, fmtTime, fmtCount, plural, bus, toast, hashColor } from './util.js';
import { t as T } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let go = () => {};
export const setRouter = (fn) => { go = fn; };

const EQ = '<span class="eq"><i></i><i></i><i></i></span>';

// ---- строка трека: нажатие — послушать, «+» — скачать, «×» — не нравится (только в волне)
function rowHTML(r, opts) {
  const t = remote.toTrack(r), lib = remote.libFor(t), cur = S.cur && S.cur.id === t.id;
  const state = lib ? ' done' : remote.busy(t.sc_id) ? ' busy' : '';
  const img = t.coverRemote ? `<img loading="lazy" decoding="async" alt="" referrerpolicy="no-referrer" src="${esc(t.coverRemote)}">` : '';
  return `<div class="sc-row rr${cur ? ' cur' : ''}" data-scid="${esc(t.sc_id)}">
    <div class="cover thumb" style="--cv:${hashColor(t.sc_id)}">${img}<span class="pl-ov">${cur ? EQ : icon('play')}</span></div>
    <div class="t"><b>${esc(t.title)}${t.snip ? `<em class="snip" title="${T('SoundCloud отдаёт только 30-секундный фрагмент')}">${T('фрагмент')}</em>` : ''}</b><span>${esc(t.artist || T('Неизвестный исполнитель'))}${opts.reason && t.reason ? `<i class="why">${esc(t.reason)}</i>` : ''}</span></div>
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
    const ids = rows.map((x) => remote.toTrack(x).id);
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
  const hero = h('div', { class: 'wave-hero' },
    h('div', { class: 'wave-orb', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
    h('div', { class: 'wave-txt' }, h('h1', {}, T('Моя волна')),
      h('p', {}, T('Похожие на ваши треки с SoundCloud, которых нет в библиотеке и которые вы ещё не слушали. Играют сразу, без скачивания. Понравилось — нажмите «Скачать».')),
      h('div', { class: 'head-actions' },
        h('button', { class: 'btn primary', onclick: () => player.playWave(), html: icon('play') + T('Слушать волну') }),
        h('button', { class: 'btn', onclick: () => refresh(true), html: icon('refresh') + T('Другая подборка') }))));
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
export async function showArtist(id) {
  const view = clearView();
  const page = h('div', { class: 'page' });
  page.append(h('div', { class: 'skeleton tall' }), ...Array.from({ length: 5 }, () => h('div', { class: 'skeleton' })));
  view.append(page);
  let d;
  try { d = await get('/api/sc/user/' + encodeURIComponent(id)); } catch (e) { page.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
  if (!document.body.contains(page)) return;
  const u = d.user, rows = d.tracks;
  const avatar = h('div', { class: 'cover art-ava', style: { '--cv': hashColor(u.id) } });
  if (u.avatar) { const img = new Image(); img.alt = ''; img.referrerPolicy = 'no-referrer'; img.onload = () => img.classList.add('ready'); img.src = u.avatar.replace('-t200x200.', '-t500x500.'); avatar.append(img); }
  const playAll = (shuffle) => {
    if (!rows.length) return;
    const ids = rows.map((r) => remote.toTrack(r).id);
    if (shuffle !== player.P.shuffle) player.toggleShuffle();
    player.play(shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0], ids);
  };
  const meta = [u.followers ? `${fmtCount(u.followers)} ${plural(u.followers, 'подписчик', 'подписчика', 'подписчиков')}` : '', u.city].filter(Boolean).join(', ');
  page.replaceChildren(h('div', { class: 'head art-head' }, avatar,
    h('div', {}, h('div', { class: 'kicker' }, T('Исполнитель на SoundCloud')), h('h1', {}, u.name), h('div', { class: 'meta' }, meta || T('Популярные треки')),
      h('div', { class: 'head-actions' },
        h('button', { class: 'btn primary', onclick: () => playAll(false), html: icon('play') + T('Слушать') }),
        h('button', { class: 'btn', onclick: () => playAll(true), html: icon('shuffle') + T('Перемешать') }),
        u.url ? h('button', { class: 'btn', onclick: () => window.open(u.url, '_blank', 'noopener'), html: icon('link') + T('Открыть на SoundCloud') }) : null))),
  rows.length ? h('div', { class: 'section-title' }, T('Популярное')) : h('div', { class: 'empty' }, h('h2', {}, T('Треков нет')), h('p', {}, T('У исполнителя нет треков, доступных для прослушивания.'))),
  rows.length ? remoteList(rows) : '');
}

// ============================================================ главная: «Новое для вас»
export function newForYou(section) {
  const host = h('div', { class: 'scroller tiles nfy' });
  const box = section(T('Новое для вас'), host, h('button', { class: 'btn sm', onclick: () => go('wave'), html: T('Вся подборка') + icon('chevron') }));
  const paint = () => {
    const list = remote.WAVE.list.filter((t) => !remote.isHeard(t)).slice(0, 14);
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
