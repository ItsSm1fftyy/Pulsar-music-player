// Раздел «Статистика»: сколько и что вы слушаете, когда и откуда. Данные считает сервер (/api/stats)
// по истории прослушиваний; здесь только раскладка. Всё рисуется обычной разметкой и SVG, без библиотек.
import { get, coverUrl } from './api.js';
import { S, artistOf } from './store.js';
import * as player from './player.js';
import * as remote from './remote.js';
import { $, h, icon, plural, hashColor, initials } from './util.js';
import { t as T, weekdayLabel, monthLabel, dateLabel } from './i18n.js';

const RANGES = [['week', T('Неделя')], ['month', T('Месяц')], ['year', T('Год')], ['all', T('Всё время')]];
const PERIOD = { week: T('за неделю'), month: T('за месяц'), year: T('за год'), all: T('за всё время') };
const PREV = { week: T('прошлой неделей'), month: T('прошлым месяцем'), year: T('прошлым годом') };
const WD = Array.from({ length: 7 }, (_, i) => weekdayLabel(new Date(2024, 0, 1 + i), 'short'));  // 1 января 2024 — понедельник
const MONTHS = Array.from({ length: 12 }, (_, i) => monthLabel(i));
let range = localStorage.getItem('pulsar.statsRange') || 'month';
if (!RANGES.some(([k]) => k === range)) range = 'month';

// ---------------------------------------------------------------- форматирование
function dur(s) {
  s = Math.round(s || 0);
  if (s < 60) return T('{s} с', { s });
  const m = Math.round(s / 60);
  if (m < 60) return T('{m} мин', { m });
  const hh = Math.floor(m / 60), mm = m % 60;
  if (hh < 48) return mm ? T('{h} ч {m} мин', { h: hh, m: mm }) : T('{h} ч', { h: hh });
  const d = Math.floor(hh / 24), rh = hh % 24;
  return rh ? `${d} ${plural(d, 'день', 'дня', 'дней')} ${T('{h} ч', { h: rh })}` : `${d} ${plural(d, 'день', 'дня', 'дней')}`;
}
const times = (n) => `${n} ${plural(n, 'раз', 'раза', 'раз')}`;
const dateRu = (ts) => { const d = new Date(ts * 1000); return dateLabel(d, 'long') + (d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : ''); };
function ago(ts) {
  const d = Math.round((Date.now() / 1000 - ts) / 86400);
  if (d < 45) return T('{n} назад', { n: `${d} ${plural(d, 'день', 'дня', 'дней')}` });
  const m = Math.round(d / 30);
  return m < 12 ? T('{n} назад', { n: `${m} ${plural(m, 'месяц', 'месяца', 'месяцев')}` }) : T('больше года назад');
}

// ---------------------------------------------------------------- треки и обложки
function libTrack(it) { return it.tid != null ? S.byId.get(it.tid) || null : null; }
function coverOf(it, cls, big) {
  const lt = libTrack(it);
  const c = h('div', { class: 'cover ' + cls, style: { '--cv': hashColor(it.tid ?? it.sc_id ?? it.title) } }, h('span', { class: 'ph' }, initials(it.title)));
  let src = '';
  if (lt && lt.cover >= 2) src = coverUrl(lt, !big);
  else if (it.cover) src = big ? it.cover.replace('-t200x200.', '-t500x500.') : it.cover;
  if (src) {
    const img = new Image(); img.alt = ''; img.decoding = 'async'; img.loading = 'lazy';
    if (!lt) img.referrerPolicy = 'no-referrer';
    img.onload = () => img.classList.add('ready'); img.src = src; c.append(img);
  }
  return c;
}
function trackOf(it) {
  const lt = libTrack(it);
  if (lt) return lt;
  if (it.sc_id) return remote.toTrack({ sc_id: it.sc_id, title: it.title, artist: it.artist, cover: it.cover, duration: 0 });
  return null;
}
function playFrom(list, it) {
  const ids = list.map(trackOf).filter(Boolean).map((t) => t.id);
  const t = trackOf(it);
  if (t) player.play(t.id, ids.includes(t.id) ? ids : [t.id], { ctx: 'stats' });
}

// ---------------------------------------------------------------- куски страницы
function hero(d) {
  const tot = d.totals, s = tot.secs;
  const hrs = Math.floor(s / 3600), mins = Math.round((s % 3600) / 60);
  const num = hrs ? [h('b', {}, String(hrs)), h('small', {}, T('ч')), mins ? h('b', { class: 'm' }, String(mins)) : null, mins ? h('small', {}, T('мин')) : null]
    : [h('b', {}, String(Math.round(s / 60))), h('small', {}, T('мин'))];
  let delta = null;
  if (tot.prev_secs != null && PREV[d.range]) {
    if (tot.prev_secs > 60 && s > 0) {
      const pct = Math.round((s / tot.prev_secs - 1) * 100);
      delta = h('span', { class: 'st-delta ' + (pct >= 0 ? 'up' : 'down') }, T('{p}% по сравнению с {prev}', { p: (pct >= 0 ? '+' : '−') + Math.abs(pct), prev: PREV[d.range] }));
    }
  }
  const seg = h('div', { class: 'seg st-range', role: 'tablist' }, ...RANGES.map(([k, l]) => h('button', { type: 'button', class: k === range ? 'on' : '', 'aria-selected': String(k === range), onclick: () => { range = k; localStorage.setItem('pulsar.statsRange', k); show(); } }, l)));
  return h('header', { class: 'st-hero' },
    h('div', { class: 'st-hero-l' },
      h('div', { class: 'kicker' }, T('Статистика {period}', { period: PERIOD[d.range] })),
      h('div', { class: 'st-big', 'aria-label': dur(s) }, ...num),
      h('p', { class: 'st-sub' }, ...[s ? T('музыки прозвучало') : T('За этот период музыка ещё не звучала'), delta ? ' · ' : '', delta].filter(Boolean))),
    seg);
}

function facts(d) {
  const tot = d.totals;
  const items = [
    [String(tot.plays), plural(tot.plays, 'прослушивание', 'прослушивания', 'прослушиваний')],
    [String(tot.tracks), plural(tot.tracks, 'трек', 'трека', 'треков')],
    [String(tot.artists), plural(tot.artists, 'исполнитель', 'исполнителя', 'исполнителей')],
    [`${tot.days}${tot.span ? '/' + tot.span : ''}`, T('дней с музыкой')],
    [String(tot.streak), tot.streak === 1 ? T('день подряд') : T('{days} подряд, рекорд {n}', { days: plural(tot.streak, 'день', 'дня', 'дней'), n: tot.best_streak })],
  ];
  if (tot.longest && tot.longest.secs >= 600) items.push([dur(tot.longest.secs), T('самый долгий заход, {date}', { date: dateRu(tot.longest.ts) })]);
  return h('div', { class: 'st-facts' }, ...items.map(([n, l]) => h('div', { class: 'st-fact' }, h('b', {}, n), h('span', {}, l))));
}

function topTracks(d) {
  const list = d.top_tracks;
  if (!list.length) return null;
  const [first, ...rest] = list, max = first.plays || 1;
  const lead = h('button', { type: 'button', class: 'st-lead', onclick: () => playFrom(list, first) },
    coverOf(first, 'st-lead-cv', true),
    h('div', { class: 'st-lead-t' },
      h('div', { class: 'kicker' }, T('Трек периода')),
      h('h3', {}, first.title), h('div', { class: 'st-dim' }, first.artist || ''),
      h('div', { class: 'st-lead-n' }, h('b', {}, String(first.plays)), h('span', {}, `${plural(first.plays, 'раз', 'раза', 'раз')}, ${dur(first.secs)}`))),
    h('span', { class: 'st-play', html: icon('play') }));
  const rows = rest.map((it, i) => h('button', { type: 'button', class: 'st-row', onclick: () => playFrom(list, it), style: { '--w': (it.plays / max).toFixed(3) } },
    h('span', { class: 'st-n' }, String(i + 2)), coverOf(it, 'st-cv'),
    h('span', { class: 'st-tt' }, h('b', {}, it.title), h('span', {}, it.artist || '')),
    h('span', { class: 'st-c' }, times(it.plays))));
  return h('section', { class: 'st-sec st-tracks' }, h('h2', { class: 'section-title' }, T('Треки')), lead, h('div', { class: 'st-list' }, ...rows));
}

function topArtists(d) {
  const list = d.top_artists;
  if (!list.length) return null;
  const total = list.reduce((a, x) => a + x.secs, 0) || 1, all = d.totals.secs || total;
  const pod = list.slice(0, 3).map((a, i) => h('button', { type: 'button', class: 'st-pod p' + (i + 1), onclick: () => playArtist(a) },
    h('div', { class: 'st-ava' }, a.best ? coverOf(a.best, 'st-ava-cv', i === 0) : null),
    h('b', {}, a.artist), h('span', {}, T('{p}% времени', { p: Math.round((a.secs / all) * 100) }) + ` · ${dur(a.secs)}`)));
  const rest = list.slice(3).map((a, i) => h('button', { type: 'button', class: 'st-arow', onclick: () => playArtist(a) },
    h('span', { class: 'st-n' }, String(i + 4)), h('b', {}, a.artist), h('span', { class: 'st-c' }, `${times(a.plays)} · ${dur(a.secs)}`)));
  return h('section', { class: 'st-sec st-artists' }, h('h2', { class: 'section-title' }, T('Исполнители')), h('div', { class: 'st-podium' }, ...pod), rest.length ? h('div', { class: 'st-alist' }, ...rest) : null);
}
function playArtist(a) {
  const name = a.artist.toLowerCase();
  const ids = S.tracks.filter((t) => (artistOf(t) || '').toLowerCase() === name).sort((x, y) => (y.plays || 0) - (x.plays || 0)).map((t) => t.id);
  if (ids.length) player.play(ids[0], ids, { ctx: 'stats' });
  else if (a.best) playFrom([a.best], a.best);
}

function clock(d) {
  const hs = d.hours, max = Math.max(1, ...hs), R0 = 38, R1 = 104, C = 120;
  const petals = hs.map((v, i) => {
    const a = (i / 24) * Math.PI * 2 - Math.PI / 2, r = R0 + (R1 - R0) * Math.sqrt(v / max);
    const x0 = C + Math.cos(a) * R0, y0 = C + Math.sin(a) * R0, x1 = C + Math.cos(a) * r, y1 = C + Math.sin(a) * r;
    return `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" style="opacity:${(0.25 + 0.75 * v / max).toFixed(2)}"><title>${i}:00 — ${dur(v)}</title></line>`;
  }).join('');
  const labels = [[0, '0'], [6, '6'], [12, '12'], [18, '18']].map(([i, t]) => {
    const a = (i / 24) * Math.PI * 2 - Math.PI / 2;
    return `<text x="${(C + Math.cos(a) * 116).toFixed(1)}" y="${(C + Math.sin(a) * 116 + 4).toFixed(1)}">${t}</text>`;
  }).join('');
  const peak = hs.indexOf(max);
  const part = (a, b) => hs.slice(a, b).reduce((x, y) => x + y, 0);
  const parts = [[T('ночью'), part(0, 6)], [T('утром'), part(6, 12)], [T('днём'), part(12, 18)], [T('вечером'), part(18, 24)]];
  const top = parts.reduce((a, b) => (b[1] > a[1] ? b : a));
  const sum = parts.reduce((a, b) => a + b[1], 0) || 1;
  const persona = [T('Ночная сова'), T('Жаворонок'), T('Дневной слушатель'), T('Вечерний слушатель')][parts.indexOf(top)];
  const svg = `<svg viewBox="0 0 240 240" class="st-clock-svg" role="img" aria-label="${T('Время прослушивания по часам')}"><circle cx="${C}" cy="${C}" r="${R0 - 6}" class="hub"/>${petals}${labels}<text x="${C}" y="${C - 2}" class="pk">${String(peak).padStart(2, '0')}:00</text><text x="${C}" y="${C + 14}" class="pkl">${T('чаще всего')}</text></svg>`;
  const wmax = Math.max(1, ...d.weekdays);
  const stems = h('div', { class: 'st-week' }, ...d.weekdays.map((v, i) => h('div', { class: 'st-wd' + (v === wmax ? ' top' : ''), title: dur(v) }, h('i', { style: { '--v': (v / wmax).toFixed(3) } }), h('span', {}, WD[i]))));
  return h('section', { class: 'st-sec st-when' }, h('h2', { class: 'section-title' }, T('Когда вы слушаете')),
    h('div', { class: 'st-when-grid' },
      h('div', { class: 'st-clock', html: svg }),
      h('div', { class: 'st-persona' },
        h('div', { class: 'kicker' }, T('Ваш ритм')), h('h3', {}, persona),
        h('p', {}, T('{p}% музыки звучит {when}. Пик — около {h}:00.', { p: Math.round((top[1] / sum) * 100), when: top[0], h: peak })),
        stems)));
}

function calendar(d) {
  const cal = d.calendar;
  if (!cal.length) return null;
  const max = Math.max(1, ...cal.map((c) => c.secs));
  const lvl = (s) => (s <= 0 ? 0 : Math.min(4, 1 + Math.floor((s / max) * 3.999)));
  if (cal.length <= 31) {
    const cells = cal.map((c) => { const dd = new Date(c.d + 'T12:00'); return h('div', { class: 'st-day l' + lvl(c.secs), title: `${dateLabel(dd, 'mid')} — ${c.secs ? dur(c.secs) : T('тишина')}` }, h('span', {}, String(dd.getDate())), h('i', {}, WD[(dd.getDay() + 6) % 7])); });
    return h('section', { class: 'st-sec' }, h('h2', { class: 'section-title' }, T('По дням')), h('div', { class: 'st-days' + (cal.length > 7 ? ' many' : '') }, ...cells));
  }
  const grid = h('div', { class: 'st-heat' }, ...cal.map((c) => h('i', { class: 'l' + lvl(c.secs), title: `${c.d} — ${c.secs ? dur(c.secs) : T('тишина')}` })));
  const months = [];
  let last = -1;
  cal.forEach((c, i) => { const m = +c.d.slice(5, 7) - 1; if (i % 7 === 0 && m !== last) { months.push(h('span', { style: { gridColumn: String(Math.floor(i / 7) + 1) } }, MONTHS[m])); last = m; } });
  return h('section', { class: 'st-sec' }, h('h2', { class: 'section-title' }, T('Год по дням')),
    h('div', { class: 'st-heat-wrap' }, h('div', { class: 'st-heat-m' }, ...months), grid,
      h('div', { class: 'st-heat-leg' }, T('меньше'), ...[0, 1, 2, 3, 4].map((l) => h('i', { class: 'l' + l })), T('больше'))));
}

function sources(d) {
  const list = d.sources, sum = list.reduce((a, x) => a + x.secs, 0);
  if (!sum) return null;
  return h('section', { class: 'st-sec' }, h('h2', { class: 'section-title' }, T('Откуда')),
    h('div', { class: 'st-src' }, ...list.map((s, i) => h('i', { class: 'c' + i, style: { flexGrow: String(s.secs) }, title: `${T(s.name)}: ${dur(s.secs)}` }))),
    h('div', { class: 'st-src-leg' }, ...list.map((s, i) => h('span', { class: 'c' + i }, h('i'), h('b', {}, T(s.name)), ` ${Math.round((s.secs / sum) * 100)}%`))));
}

function shelf(title, note, list, sub) {
  if (!list || !list.length) return null;
  return h('section', { class: 'st-sec' }, h('h2', { class: 'section-title' }, title), note ? h('p', { class: 'st-note' }, note) : null,
    h('div', { class: 'scroller tiles' }, ...list.map((it) => h('button', { class: 'tile', type: 'button', onclick: () => playFrom(list, it) },
      (() => { const c = coverOf(it, 'tile-cover'); c.append(h('span', { class: 'pl-ov', html: icon('play') })); return c; })(),
      h('b', {}, it.title), h('span', {}, sub(it))))));
}

function playlists(d) {
  const top = d.top_playlists, info = d.library.playlist_info;
  if (!top.length && !info.length) return null;
  const max = Math.max(1, ...top.map((p) => p.secs));
  const big = info[0], long = [...info].sort((a, b) => b.secs - a.secs)[0], loved = [...info].sort((a, b) => b.plays - a.plays)[0];
  const notes = [];
  if (big && big.count) notes.push([T('Самый большой'), big.name, `${big.count} ${plural(big.count, 'трек', 'трека', 'треков')}`, big.id]);
  if (long && long.secs) notes.push([T('Самый длинный'), long.name, dur(long.secs), long.id]);
  if (loved && loved.plays) notes.push([T('Самый заслушанный'), loved.name, `${loved.plays} ${plural(loved.plays, 'прослушивание', 'прослушивания', 'прослушиваний')}`, loved.id]);
  return h('section', { class: 'st-sec' }, h('h2', { class: 'section-title' }, T('Плейлисты')),
    top.length ? h('div', { class: 'st-list' }, ...top.map((p, i) => h('a', { class: 'st-row', href: '#/pl/' + p.id, style: { '--w': (p.secs / max).toFixed(3) } },
      h('span', { class: 'st-n' }, String(i + 1)), h('span', { class: 'cover st-cv st-plcv', style: { '--cv': hashColor(p.id * 7 + 3) }, html: icon('list') }),
      h('span', { class: 'st-tt' }, h('b', {}, p.name), h('span', {}, `${p.plays} ${plural(p.plays, 'прослушивание', 'прослушивания', 'прослушиваний')}`)),
      h('span', { class: 'st-c' }, dur(p.secs))))) : h('p', { class: 'st-note' }, T('Включайте музыку из плейлистов — здесь появится, какие звучат чаще.')),
    notes.length ? h('div', { class: 'st-pl-notes' }, ...notes.map(([k, n, v, id]) => h('a', { href: '#/pl/' + id }, h('span', {}, k), h('b', {}, n), h('em', {}, v)))) : null);
}

function library(d) {
  const L = d.library, mmax = Math.max(1, ...L.months.map((m) => m.n));
  const lines = [
    [String(L.tracks), plural(L.tracks, 'трек в библиотеке', 'трека в библиотеке', 'треков в библиотеке')],
    [dur(L.secs), T('если включить всё подряд')],
    [String(L.favs), T('в «Мне нравится»')],
    [String(L.plays), T('прослушиваний за всё время')],
  ];
  return h('section', { class: 'st-sec st-lib' }, h('h2', { class: 'section-title' }, T('Библиотека')),
    h('div', { class: 'st-facts' }, ...lines.map(([n, l]) => h('div', { class: 'st-fact' }, h('b', {}, n), h('span', {}, l)))),
    h('div', { class: 'st-months', 'aria-label': T('Сколько треков добавлено по месяцам') }, ...L.months.map((m) => h('div', { title: `${m.n} ${plural(m.n, 'трек', 'трека', 'треков')}` },
      h('i', { style: { '--v': (m.n / mmax).toFixed(3) } }), h('b', {}, m.n ? String(m.n) : ''), h('span', {}, MONTHS[+m.m.slice(5) - 1])))),
    d.first ? h('p', { class: 'st-first' }, T('С чего всё началось: '), h('b', {}, d.first.title), d.first.artist ? ` — ${d.first.artist}` : '', `, ${dateRu(d.first.ts)}.`) : null);
}

// ---------------------------------------------------------------- страница
let seq = 0;
export async function show() {
  const view = $('#view');
  view.textContent = ''; view.scrollTop = 0;
  const page = h('div', { class: 'page st' });
  page.append(h('div', { class: 'skeleton tall' }), ...Array.from({ length: 4 }, () => h('div', { class: 'skeleton' })));
  view.append(page);
  const my = ++seq;
  let d;
  try { d = await get('/api/stats?range=' + range); } catch (e) { page.replaceChildren(h('div', { class: 'notice' }, e.message)); return; }
  if (my !== seq || !document.body.contains(page)) return;
  const empty = !d.history_size;
  page.replaceChildren(...[
    hero(d),
    empty ? h('p', { class: 'st-note st-start' }, T('История прослушиваний копится с этой версии плеера: каждый трек, который прозвучал дольше пяти секунд, попадает сюда. Ниже — то, что уже известно о библиотеке.')) : null,
    d.totals.starts ? facts(d) : null,
    h('div', { class: 'st-two' }, topTracks(d), topArtists(d)),
    d.totals.secs ? clock(d) : null,
    d.totals.secs ? calendar(d) : null,
    sources(d),
    shelf(T('На повторе'), T('Что вы включали снова и снова последние 7 дней.'), d.on_repeat, (it) => times(it.plays)),
    shelf(T('Находки ({n})', { n: d.discoveries.count }), T('Впервые прозвучали в этом периоде.'), d.discoveries.items, (it) => times(it.plays)),
    shelf(T('Забытые любимые'), T('Раньше звучали часто, а последний месяц — ни разу.'), d.forgotten, (it) => `${times(it.plays)}, ${ago(it.last)}`),
    shelf(T('Чаще всего пропускаете'), T('Переключаете в первые секунды. Может, пора убрать из плейлиста?'), d.skipped, (it) => T('пропущен {n} из {all}', { n: it.skips, all: it.starts })),
    playlists(d),
    library(d)].filter(Boolean));
}
