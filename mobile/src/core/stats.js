// Статистика прослушиваний (перенос pulsar/stats.py): топы, время по часам и дням, серии, находки, забытые любимые.
// Считается из истории (что, когда, сколько звучало, откуда включили) и библиотеки. Время местное.
import { T } from '../i18n/index.js';

export const RANGES = { week: 7, month: 30, year: 365, all: 0 };
const SOURCES = { wave: 'Моя волна', pl: 'Плейлисты', favs: 'Мне нравится', lib: 'Библиотека', find: 'Поиск и исполнители', other: 'Другое' };

// Прослушивание засчитывается, если трек звучал 30 секунд или половину длины
const counted = (r) => r.secs >= 30 || (r.dur > 0 && r.secs >= r.dur * 0.5);
// Переключили почти сразу: меньше 30 секунд и меньше трети трека
const skipped = (r) => r.secs < 30 && (r.dur <= 0 || r.secs < r.dur / 3);
const keyOf = (r) => (r.tid != null ? 't' + r.tid : r.sc_id ? 'sc' + r.sc_id : `x${(r.artist || '').toLowerCase()}|${(r.title || '').toLowerCase()}`);

function source(ctx) {
  ctx = ctx || '';
  if (ctx === 'wave' || ctx === 'favs') return ctx;
  if (ctx.startsWith('pl:')) return 'pl';
  if (['lib', 'home', 'library'].includes(ctx)) return 'lib';
  if (ctx === 'search' || ctx === 'sc' || ctx.startsWith('artist')) return 'find';
  return 'other';
}

// Дни считаются номерами (сколько суток от 1970 года по местной дате): перевод часов их не сбивает
const dayNo = (ts) => { const d = new Date(ts * 1000); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); };
const dayIso = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
const midnight = (n) => { const d = new Date(n * 86400000); return Math.floor(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime() / 1000); };
const sum = (a, f) => a.reduce((x, y) => x + f(y), 0);

// Текущая серия (дней подряд, включая сегодня или вчера) и самая длинная
function streaks(days, today) {
  if (!days.size) return [0, 0];
  const s = [...days].sort((a, b) => a - b);
  let best = 1, run = 1, cur = 0;
  for (let i = 1; i < s.length; i++) { run = s[i] - s[i - 1] === 1 ? run + 1 : 1; best = Math.max(best, run); }
  for (let d = days.has(today) ? today : today - 1; days.has(d); d--) cur += 1;
  return [cur, best];
}

const item = (r, plays, secs) => ({ tid: r.tid ?? null, sc_id: r.sc_id ?? null, title: r.title, artist: r.artist, cover: r.cover || '', plays, secs: Math.round(secs) });
const byPlays = (a, b) => b.plays - a.plays || b.secs - a.secs;

export function compute(db, rng = 'month', nowTs = null) {
  const now = Math.floor(nowTs || Date.now() / 1000);
  const nDays = RANGES[rng] ?? 30;
  const today = dayNo(now);
  const since = nDays ? midnight(today - nDays + 1) : 0;
  const prevSince = nDays ? midnight(today - 2 * nDays + 1) : 0;

  const tracks = db.tracks;
  const hist = db.history.map((r) => {   // у треков библиотеки — нынешние название и исполнитель (их могли поправить)
    const t = r.tid != null ? tracks.get(r.tid) : null;
    return t ? { ...r, title: t.title, artist: t.artist || r.artist } : r;
  });
  const rows = hist.filter((r) => r.ts >= since);
  const prev = nDays ? hist.filter((r) => r.ts >= prevSince && r.ts < since) : [];

  // ---- итоги
  const secs = sum(rows, (r) => r.secs);
  const plays = rows.filter(counted);
  const days = new Map(), allSecs = new Map(), allDays = new Set();
  for (const r of rows) { const d = dayNo(r.ts); days.set(d, (days.get(d) || 0) + r.secs); }
  for (const r of hist) { const d = dayNo(r.ts); allSecs.set(d, (allSecs.get(d) || 0) + r.secs); if (r.secs >= 20) allDays.add(d); }
  const [streak, bestStreak] = streaks(allDays, today);

  // самый долгий заход: прослушивания с перерывами меньше 15 минут
  let longest = { secs: 0, ts: 0 }, start = 0, end = null, run = 0;
  for (const r of rows) {
    if (end !== null && r.ts - end < 900) run += r.secs; else { start = r.ts; run = r.secs; }
    end = r.ts + r.secs;
    if (run > longest.secs) longest = { secs: Math.round(run), ts: start };
  }

  // ---- топы
  const by = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    let e = by.get(k);
    if (!e) { e = { r, plays: 0, secs: 0, starts: 0, skips: 0 }; by.set(k, e); }
    e.r = r;   // самая свежая запись: название и обложка актуальные
    e.secs += r.secs; e.starts += 1;
    if (counted(r)) e.plays += 1;
    if (skipped(r)) e.skips += 1;
  }
  if (rng === 'all') {   // прослушивания до появления истории хранятся только счётчиком у трека
    for (const t of tracks.values()) {
      const k = 't' + t.id, e = by.get(k);
      if (!t.plays || (e && e.plays >= t.plays)) continue;
      if (e) e.plays = t.plays;
      else by.set(k, { r: { tid: t.id, sc_id: t.sc_id, title: t.title, artist: t.artist, cover: '' }, plays: t.plays, secs: t.plays * (t.duration || 180), starts: 0, skips: 0 });
    }
  }
  const view = (e) => item(e.r, e.plays, e.secs);
  const topTracks = [...by.values()].filter((e) => e.plays > 0).sort(byPlays).slice(0, 10).map(view);

  const arts = new Map();
  for (const e of by.values()) {
    const name = (e.r.artist || '').trim();
    if (!name) continue;
    const k = name.toLowerCase();
    const a = arts.get(k) || { artist: name, plays: 0, secs: 0, tracks: 0, best: null, bp: -1 };
    a.plays += e.plays; a.secs += e.secs; a.tracks += 1;
    if (e.plays > a.bp) { a.best = view(e); a.bp = e.plays; }
    arts.set(k, a);
  }
  const topArtists = [...arts.values()].filter((a) => a.plays > 0).sort((a, b) => b.secs - a.secs || b.plays - a.plays).slice(0, 10)
    .map(({ bp, ...a }) => ({ ...a, secs: Math.round(a.secs) }));

  // ---- откуда слушали
  const src = {}, pls = new Map();
  for (const r of rows) {
    const s = source(r.ctx);
    src[s] = (src[s] || 0) + r.secs;
    if (s !== 'pl') continue;
    const pid = Number(r.ctx.slice(3));
    if (!Number.isInteger(pid)) continue;
    const p = pls.get(pid) || { id: pid, name: (db.playlist(pid) || {}).name || T('Удалённый плейлист'), secs: 0, plays: 0 };
    p.secs += r.secs; if (counted(r)) p.plays += 1;
    pls.set(pid, p);
  }
  const sources = Object.entries(src).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([key, v]) => ({ key, name: T(SOURCES[key]), secs: Math.round(v) }));
  const topPlaylists = [...pls.values()].sort((a, b) => b.secs - a.secs).slice(0, 6).map((p) => ({ ...p, secs: Math.round(p.secs) }));

  // ---- часы, дни недели (с понедельника), календарь
  const hours = Array(24).fill(0), week = Array(7).fill(0);
  for (const r of rows) { const d = new Date(r.ts * 1000); hours[d.getHours()] += r.secs; week[(d.getDay() + 6) % 7] += r.secs; }
  const calendar = [];
  if (nDays && nDays <= 30) for (let d = today - nDays + 1; d <= today; d++) calendar.push({ d: dayIso(d), secs: Math.round(days.get(d) || 0) });
  else {   // год: сетка по неделям, 53 недели до сегодняшнего дня
    const wd = (new Date(now * 1000).getDay() + 6) % 7;
    for (let d = today - wd - 52 * 7; d <= today; d++) calendar.push({ d: dayIso(d), secs: Math.round(allSecs.get(d) || 0) });
  }

  // ---- находки, на повторе, забытые, пропускаемые
  const seen = new Map();
  for (const r of hist) {
    const k = keyOf(r), e = seen.get(k) || { first: r.ts, plays: 0 };
    e.last = r.ts; e.r = r; if (counted(r)) e.plays += 1;
    seen.set(k, e);
  }
  const fresh = [...by].filter(([k, e]) => e.plays > 0 && (seen.get(k) ? seen.get(k).first : 0) >= since).map(([, e]) => e).sort(byPlays);
  const rep = new Map();
  for (const r of hist) {
    if (r.ts < now - 7 * 86400 || !counted(r)) continue;
    const k = keyOf(r), e = rep.get(k) || { r, plays: 0, secs: 0 };
    e.plays += 1; e.secs += r.secs; rep.set(k, e);
  }
  const onRepeat = [...rep.values()].filter((e) => e.plays >= 2).sort((a, b) => b.plays - a.plays).slice(0, 5).map(view);
  const forgotten = [...seen.values()].filter((e) => e.plays >= 3 && e.last < now - 30 * 86400).sort((a, b) => b.plays - a.plays).slice(0, 6)
    .map((e) => ({ ...item(e.r, e.plays, 0), last: e.last }));
  const skips = [...by.values()].filter((e) => e.starts >= 3 && e.skips / e.starts >= 0.5)
    .sort((a, b) => b.skips / b.starts - a.skips / a.starts || b.starts - a.starts).slice(0, 5).map((e) => ({ ...view(e), starts: e.starts, skips: e.skips }));

  // ---- библиотека
  const lib = [...tracks.values()], nowD = new Date(now * 1000), months = [];
  for (let i = 11; i >= 0; i--) {
    const a = new Date(nowD.getFullYear(), nowD.getMonth() - i, 1), b = new Date(nowD.getFullYear(), nowD.getMonth() - i + 1, 1);
    const m = `${a.getFullYear()}-${String(a.getMonth() + 1).padStart(2, '0')}`;
    months.push({ m, n: lib.filter((t) => (t.added || 0) >= a / 1000 && (t.added || 0) < b / 1000).length });
  }
  const playlistInfo = db.playlists().map((p) => ({ id: p.id, name: p.name, count: p.tracks.length,
    secs: Math.round(sum(p.tracks, (i) => (tracks.get(i) || {}).duration || 0)), plays: sum(p.tracks, (i) => (tracks.get(i) || {}).plays || 0) }))
    .sort((a, b) => b.count - a.count);

  const first = hist[0] || null;
  return {
    range: rng, since, now,
    totals: {
      secs: Math.round(secs), plays: plays.length, starts: rows.length,
      tracks: new Set(plays.map(keyOf)).size, artists: new Set(plays.filter((r) => r.artist).map((r) => r.artist.toLowerCase())).size,
      days: [...days.values()].filter((v) => v >= 60).length, span: nDays || (first ? Math.max(1, today - dayNo(first.ts) + 1) : 0),
      prev_secs: nDays ? Math.round(sum(prev, (r) => r.secs)) : null,
      streak, best_streak: bestStreak, longest, skips: rows.filter(skipped).length,
    },
    first: first ? { ...item(first, 0, 0), ts: first.ts } : null,
    top_tracks: topTracks, top_artists: topArtists, top_playlists: topPlaylists, sources,
    hours: hours.map(Math.round), weekdays: week.map(Math.round), calendar,
    discoveries: { count: fresh.length, items: fresh.slice(0, 6).map(view) },
    on_repeat: onRepeat, forgotten, skipped: skips,
    library: { tracks: lib.length, favs: lib.filter((t) => t.fav).length, secs: Math.round(sum(lib, (t) => t.duration || 0)), playlists: db.pls.size,
      plays: sum(lib, (t) => t.plays || 0), months, playlist_info: playlistInfo },
    history_size: hist.length,
  };
}
