// Тексты песен: разбор LRC, показ, синхронизация, ручной скролл.
import { get, put, post, patch } from './api.js';
import { updateTrack, refresh } from './store.js';
import { audio, track, seek } from './player.js';
import { bus, h, clamp, debounce, icon, toast } from './util.js';
import { current } from './theme.js';
import { t as T } from './i18n.js';

export const LY = { id: null, kind: 'none', lines: [], raw: [], idx: -2, lrcOff: 0, loading: false, searching: false, match: '', recDur: 0, cur: null };
const cache = new Map();
const view = () => document.getElementById('ly-view');
const box = () => document.getElementById('ly');
let els = [], manual = 0, manualTimer = 0, enterTimer = 0, openFn = () => {}, versionsFn = () => {};
// quiet: не запускать анимацию «строка загорелась» (обновление, а не новая строка); instant: двигать текст без плавного заезда
let quiet = false, instant = false;
const npOpen = () => { const np = document.getElementById('np'); return !!(np && np.classList.contains('open')); };
const staticText = () => LY.kind === 'plain' && !current().lyricsPlain;  // текст без таймингов и без прокрутки: просто читаем сверху
export const setHandlers = (o) => { openFn = o.edit || openFn; versionsFn = o.versions || versionsFn; };

const clock = (m, sec) => parseInt(m, 10) * 60 + parseFloat(String(sec).replace(':', '.'));

export function parseLRC(text) {
  const lines = []; let off = 0;
  for (const raw of text.split(/\r?\n/)) {
    const tag = raw.match(/^\s*\[(ar|ti|al|by|offset|length|re|ve):(.*)\]\s*$/i);
    if (tag) { if (tag[1].toLowerCase() === 'offset') off = (parseInt(tag[2], 10) || 0) / 1000; continue; }
    const times = [...raw.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
    if (!times.length) continue;
    const body = raw.replace(/\[[^\]]*\]/g, '');
    const t = body.replace(/<\d+:\d+(?:[.:]\d+)?>/g, '').trim();
    // «Расширенный» LRC с метками слов <мм:сс.хх>: если они есть, используем их вместо оценки
    let words = null;
    if (/<\d+:\d+(?:[.:]\d+)?>/.test(body)) {
      const parts = body.split(/<(\d+):(\d+(?:[.:]\d+)?)>/);  // [текст, мин, сек, текст, мин, сек, …]
      words = [];
      if (parts[0].trim()) words.push({ t: clock(times[0][1], times[0][2]), text: parts[0].replace(/^\s+/, '') });
      for (let i = 1; i + 2 < parts.length + 1; i += 3) if (parts[i + 2] != null && parts[i + 2] !== '') words.push({ t: clock(parts[i], parts[i + 1]), text: parts[i + 2] });
      words = words.filter((w) => w.text.trim());
      if (!words.length) words = null;
    }
    for (const m of times) {
      const t0 = clock(m[1], m[2]);
      lines.push({ t: t0, text: t, words: words ? words.map((w) => ({ t: w.t - clock(times[0][1], times[0][2]) + t0, text: w.text })) : null });
    }
  }
  lines.sort((a, b) => a.t - b.t);
  return { lines, off };
}

function plainLines(text, dur) {
  const rows = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const d = dur || audio.duration || 180, from = d * 0.07, span = d * 0.86;
  return rows.map((s, i) => ({ t: from + (span * i) / Math.max(1, rows.length), text: s }));
}

const effOff = () => (track() ? track().lyr_off || 0 : 0) - LY.lrcOff;

async function fetchLyrics(t) {
  if (cache.has(t.id)) return cache.get(t.id);
  // трек без скачивания: текст ищется по названию и исполнителю, в библиотеку ничего не пишется
  const d = t.remote ? await get(`/api/lyrics/lookup?title=${encodeURIComponent(t.title)}&artist=${encodeURIComponent(t.artist || '')}&duration=${Math.round(t.duration || 0)}`)
    : await get('/api/lyrics/' + t.id);
  if (cache.size > 6) cache.delete(cache.keys().next().value);
  cache.set(t.id, d);
  return d;
}

// Ждём, пока фоновый поиск на сервере запишет результат (state перестаёт быть пустым). Опрос дешёвый: читается только БД.
async function waitForServer(t, secs) {
  const end = Date.now() + secs * 1000;
  let d = await get('/api/lyrics/' + t.id);
  while (!d.state && LY.id === t.id && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 1500));
    if (LY.id !== t.id) break;
    d = await get('/api/lyrics/' + t.id);
  }
  if (d.state) updateTrack(t.id, { lyrics: d.state }, false);
  cache.delete(t.id);
  return d;
}

export async function loadFor(t) {
  LY.id = t ? t.id : null; LY.idx = -2; LY.lines = []; LY.kind = 'none'; LY.lrcOff = 0; LY.loading = !!t && !t.remote; LY.searching = false;
  manual = 0;
  if (t && t.remote) {  // трек не скачан: текст не ищем, показываем только название и обложку
    LY.loading = false; render(); bus.emit('lyrics-loaded'); return;
  }
  render(); bus.emit('lyrics-loaded');
  if (!t) return;
  try {
    let d = await fetchLyrics(t);
    if (LY.id !== t.id) return;
    if (d.kind === 'none' && t.lyrics === '' && current().auto_lyrics && !t.remote) {
      // текст ищет сервер в фоне, как только пошёл звук (см. /api/audio): здесь только ждём результат
      LY.searching = true; render();
      try { d = await waitForServer(t, 60); } catch (e) { /* нет связи — покажем кнопку */ }
      if (LY.id !== t.id) return;  // включили другой трек: его состояние не трогаем
      LY.searching = false;
    }
    apply(d, t);
  } catch (e) {
    if (LY.id !== t.id) return;
    LY.kind = 'none';
  }
  LY.loading = false;
  render(); bus.emit('lyrics-loaded');
}

const scaleOf = (t) => { const v = t && Number(t.lyr_scale); return v > 0.4 && v < 2.5 ? v : 1; };
function scaled(raw, k) {
  if (Math.abs(k - 1) < 0.0005) return raw.map((l) => ({ ...l }));
  return raw.map((l) => ({ ...l, t: l.t * k, words: l.words ? l.words.map((w) => ({ ...w, t: w.t * k })) : null }));
}

// ---- ключевое слово строки: самое «весомое» слово — длинное, не служебное, и особенно то, что повторяется в песне
// (обычно это слова припева). Выбирается в каждой строке, где есть хотя бы одно не служебное слово.
const STOP = new Set(('и а но да нет не ни в во на с со к ко у о об от до по за из под над при про для без что как так это то там тут вот уже ещё еще ' +
  'я ты он она оно мы вы они меня тебя его её ее нас вас их мне тебе ему ей нам вам им мой моя моё мое мои твой твоя твоё твое твои свой своя ' +
  'был была было были будет быть есть если когда где куда чтобы чтоб или же ли бы только всё все весь вся тоже даже очень просто себя себе ' +
  'the a an and or but to of in on at for with from by as is are was were be been am do does did not no yes i you he she it we they me my ' +
  'your his her our their this that these those so oh ooh yeah yea la na hey uh ah im i\'m you\'re it\'s don\'t can can\'t will just like ' +
  // украинские, немецкие и испанские служебные слова
  'і й та але що як це той ця ці там тут вже ще мене тебе його її нас вас їх мені тобі мій моя моє мої твій твоя твої був була було були буде бути якщо коли де чи лише все усе теж дуже ' +
  'der die das ein eine einen dem den des und oder aber zu im in am an auf mit von für ist sind war ich du er sie es wir ihr mich dich mir dir mein dein nicht kein so wie was wenn noch nur schon auch ' +
  'el la los las un una unos y o pero que de del en con por para es son era yo tú tu él ella nosotros me te se mi mis su sus no ni lo le les al como más ya muy').split(/\s+/));
const clean = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}'’-]/gu, '').replace(/’/g, "'");
export function keyWords(lines) {
  const freq = new Map();
  const toks = lines.map((l) => (l.text || '').split(/\s+/).filter(Boolean));
  for (const ws of toks) for (const w of new Set(ws.map(clean))) if (w.length > 2 && !STOP.has(w)) freq.set(w, (freq.get(w) || 0) + 1);
  lines.forEach((l, i) => {
    l.kw = -1;
    const ws = toks[i]; if (ws.length < 2) return;
    let best = -1, score = 0;
    ws.forEach((w, k) => {
      const c = clean(w); if (c.length < 3 || STOP.has(c)) return;
      const n = freq.get(c) || 1;
      const sc = Math.min(c.length, 10) + (n > 1 ? Math.min(n, 5) * 1.2 : 0) + (k === ws.length - 1 ? 0.6 : 0);
      if (sc >= score) { score = sc; best = k; }
    });
    l.kw = best;
  });
}
// случайный цвет главного слова: зависит от трека и номера строки, поэтому не мигает при перерисовке
function kwStyle(i) {
  if (current().lyricsKeyColor !== 'random') return {};
  let x = (Number(String(LY.id).replace(/\D/g, '')) || 7) * 2654435761 + i * 40503;
  x = (x ^ (x >>> 13)) >>> 0;
  return { '--kwc': `hsl(${x % 360} 88% 64%)` };
}
// строка с выделенным словом (или просто текст)
function fillLine(el, l) {
  const ws = (l.text || '').split(/(\s+)/);
  if (!current().lyricsKey || !l.text || l.kw == null || l.kw < 0 || l.words) { el.textContent = l.text || '♪'; return; }
  el.textContent = '';
  let k = 0;
  for (const part of ws) {
    if (!part) continue;
    if (/^\s+$/.test(part)) { el.append(part); continue; }
    el.append(k === l.kw ? h('span', { class: staticText() ? 'kw lit' : 'kw', style: kwStyle(+el.dataset.i) }, part) : part);
    k++;
  }
}
export function redraw() { const idx = LY.idx; render(false); LY.idx = -2; if (idx >= -1) forceSync(); }

function apply(d, t) {
  LY.kind = d.kind; LY.lines = []; LY.raw = []; LY.cur = null;
  LY.match = d.match || ''; LY.recDur = d.rec_dur || 0;
  if (t && d.scale != null) { t.lyr_scale = d.scale; t.lyr_match = d.match || ''; t.lyr_dur = d.rec_dur || 0; }  // сервер мог сам подогнать таймкоды
  if (d.kind === 'synced') { const p = parseLRC(d.text); LY.raw = p.lines; LY.lines = scaled(p.lines, scaleOf(t)); LY.lrcOff = p.off; }
  else if (d.kind === 'plain' && current().lyricsPlain) LY.lines = plainLines(d.text, t.duration);
  else if (d.kind === 'plain') LY.lines = d.text.split(/\r?\n/).map((s) => ({ t: -1, text: s.trim() })).filter((l) => l.text);
  keyWords(LY.lines);
  LY.idx = -2;
}

export function invalidate(id) { cache.delete(id); }
const reget = (t) => { cache.delete(t.id); return fetchLyrics(t); };
const gone = (t) => { const c = track(); return !c || c.id !== t.id; };  // пока ждали ответа, включили другой трек

// Пользователь выбрал вариант текста из списка LRCLIB
export async function useCandidate(c) {
  const t = track(); if (!t) return;
  const r = await post('/api/lyrics/' + t.id + '/use', { id: c.id, artist: c.artist, title: c.title, duration: c.duration });
  updateTrack(t.id, { lyrics: r.kind }, false);
  const d = await reget(t);
  if (!gone(t)) { apply(d, t); render(); forceSync(); }
  return d;
}

// Текст по ссылке LRCLIB. Одна запись применяется сразу; ссылка поиска возвращает список {applied: false, items}.
export async function loadByLink(t, url) {
  const r = await post('/api/lyrics/' + t.id + '/link', { url });
  if (!r.applied) return r;
  invalidate(t.id); updateTrack(t.id, { lyrics: r.kind }, false);
  const cur = track();
  if (cur && cur.id === t.id) { await loadFor(cur); forceSync(); }
  else await refresh();
  bus.emit('library');
  return r;
}

// Подгонка таймкодов под другую версию трека (speed up, slowed, другой мастеринг). Хранится у самого трека.
const saveScale = debounce((id, v) => patch('/api/tracks/' + id, { lyr_scale: v }).catch(() => {}), 500);
export function setScale(v) {
  const t = track(); if (!t || LY.kind !== 'synced') return;
  v = Math.round(clamp(v, 0.5, 2) * 10000) / 10000;
  updateTrack(t.id, { lyr_scale: v }, false); saveScale(t.id, v);
  LY.lines = scaled(LY.raw, v); keyWords(LY.lines); LY.cur = null; LY.idx = -2;
  render(false); forceSync(); bus.emit('offset');
}
export const scaleNow = () => scaleOf(track());
export function fitToTrack() {  // длительность записи в базе / длительность трека
  const t = track(); if (!t || !LY.recDur || !(audio.duration || t.duration)) return false;
  setScale((audio.duration || t.duration) / LY.recDur); return true;
}
export async function reload() { const t = track(); if (t) { invalidate(t.id); await loadFor(t); } }

export async function findAgain() {
  const t = track(); if (!t) return;
  if (t.remote) { toast(T('Текст можно найти заново и поправить, когда трек скачан')); return; }
  LY.searching = true; render();
  try {
    const f = await post('/api/lyrics/' + t.id + '/find');
    updateTrack(t.id, { lyrics: f.kind }, false);
    const d = f.kind === 'none' ? f : await reget(t);
    if (gone(t)) return;
    apply(d, t); bus.emit('lyrics-found', d.kind);
  } catch (e) {
    if (gone(t)) return;
    bus.emit('lyrics-error', e.message);
  }
  LY.searching = false; render(); forceSync();
}

export async function saveManual(id, text) {
  const d = await put('/api/lyrics/' + id, { text });
  invalidate(id); updateTrack(id, { lyrics: d.kind }, false);
  if (track() && track().id === id) await loadFor(track());
}

export function nudge(delta) {
  const t = track(); if (!t) return;
  const v = Math.round(clamp((t.lyr_off || 0) + delta, -30, 30) * 10) / 10;
  updateTrack(t.id, { lyr_off: v }, false);
  saveOffset(t.id, v);
  LY.idx = -2; forceSync(); bus.emit('offset', v);
}
const saveOffset = debounce((id, v) => patch('/api/tracks/' + id, { lyr_off: v }).catch(() => {}), 500);

function render(animate = true) {
  bus.emit('offset');  // подписи сдвига и темпа на экране «Сейчас играет»
  const b = box(); if (!b) return;
  els = []; LY.cur = null; manual = 0; clearTimeout(manualTimer); clearTimeout(enterTimer);
  b.style.transform = ''; b.style.paddingTop = '0px'; b.classList.remove('enter');
  b.textContent = '';
  const old = view().parentElement.querySelector('.ly-badge'); if (old) old.remove();
  const t = track();
  if (!t) return;
  if (LY.loading || LY.searching) {
    b.append(h('div', { class: 'ly-off', style: { height: view().clientHeight + 'px' } }, h('h3', {}, LY.searching ? T('Ищу текст…') : T('Загружаю…')), h('p', {}, T('Ищу в базе LRCLIB по названию и исполнителю.'))));
    return;
  }
  if (!LY.lines.length && t.remote) {
    b.append(h('div', { class: 'ly-off', style: { height: view().clientHeight + 'px' } },
      h('h3', {}, T('Текст появится после скачивания')), h('p', {}, T('Для треков без скачивания текст не ищется.'))));
    return;
  }
  if (!LY.lines.length) {
    b.append(h('div', { class: 'ly-off', style: { height: view().clientHeight + 'px' } },
      h('h3', {}, T('Текста пока нет')),
      h('p', {}, T('В базе не нашлось текста для этого трека. Можно поискать ещё раз, загрузить по ссылке LRCLIB или вставить свой, в том числе в формате LRC с таймкодами.')),
      h('div', { class: 'row-btns', style: { display: 'flex', gap: '.6rem', flexWrap: 'wrap', justifyContent: 'center' } },
        h('button', { class: 'btn primary', onclick: findAgain, html: icon('refresh') + T('Найти снова') }),
        h('button', { class: 'btn', onclick: () => openFn(), html: icon('edit') + T('Вставить текст или ссылку') }))));
    return;
  }
  const frag = document.createDocumentFragment();
  LY.lines.forEach((l, i) => {
    const el = h('span', { class: 'ly' + (l.text ? '' : ' gap'), dataset: { i } });
    fillLine(el, l);
    frag.append(el); els.push(el);
  });
  b.append(frag);
  // плашка живёт вне прокручиваемого текста, иначе она уезжает вверх вместе со строками
  const badge = (text, title) => view().parentElement.append(h('button', { class: 'ly-badge', title, onclick: () => versionsFn() }, text));
  if (LY.kind === 'plain' && current().lyricsPlain) badge(T('Тайминги приблизительные'), T('Выбрать другой текст или версию'));
  else if (LY.kind === 'plain') badge(T('Текст без таймингов'), T('Выбрать другой текст или версию'));
  else if (LY.kind === 'synced' && LY.recDur && Math.abs(scaleNow() - 1) < 0.02) {
    const d = (audio.duration || t.duration || 0) - LY.recDur;
    if (Math.abs(d) > 3 && isFinite(d)) badge(T(d < 0 ? 'Текст рассчитан на трек на {n} с длиннее' : 'Текст рассчитан на трек на {n} с короче', { n: Math.abs(Math.round(d)) }), T('Возможно, это другая версия трека: открыть настройку текста'));
  }
  settle(animate);
}

// Отступ сверху равен расстоянию от верха окна до «рабочей линии» (40% высоты). Тогда первую строку можно
// поставить на эту линию, а не прижимать к краю, где её скрывает затемнение.
// Свою линию окно может задать переменной --ly-line (доля высоты): на телефоне текст идёт фоном и строка стоит под обложкой.
const lineAt = (v) => parseFloat(getComputedStyle(v).getPropertyValue('--ly-line')) || 0.4;
function layout() {
  const v = view(), b = box(); if (!v || !b) return;
  b.style.paddingTop = els.length && !staticText() ? Math.round(v.clientHeight * lineAt(v)) + 'px' : '0px';
}

const lyAnim = () => document.body.dataset.lyanim || 'flow';

// Ставит строки на место без «заезда». С enter запускает волну появления: строки одна за другой, от верха окна вниз.
function settle(enter) {
  const b = box(); if (!b || !els.length) return;
  layout();
  if (enter) { clearTimeout(enterTimer); b.classList.remove('enter'); }
  if (enter && npOpen() && lyAnim() !== 'off') {
    const a = staticText() ? 0 : Math.max(0, indexAt(audio.currentTime || 0));
    els.forEach((el, i) => el.style.setProperty('--e', clamp(i - Math.max(0, a - 2), 0, 9)));  // верхняя видимая строка стартует сразу
    void b.offsetWidth;  // перезапуск CSS-анимации
    b.classList.add('enter');
    enterTimer = setTimeout(() => b.classList.remove('enter'), 2000);
  }
  if (npOpen()) { LY.idx = -2; quiet = instant = true; onFrame(audio.currentTime || 0); quiet = instant = false; }
}
export const replay = () => settle(true);
export const relayout = () => settle(false);

function indexAt(time) {
  const L = LY.lines; if (!L.length || L[0].t < 0) return -1;
  const x = time - effOff();
  let lo = 0, hi = L.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (L[m].t <= x) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

function paintClasses(idx, activate) {
  for (let i = 0; i < els.length; i++) {
    const d = Math.abs(i - idx);
    const el = els[i];
    // «a» запускает анимацию загорания строки; у уже горящей строки класс сохраняется, чтобы анимация не прерывалась
    const lit = i === idx && (activate || (el.classList.contains('now') && el.classList.contains('a')));
    const cls = i === idx ? (lit ? 'ly now a' : 'ly now') : i < idx ? 'ly past' : 'ly';
    const full = cls + (LY.lines[i].text ? '' : ' gap');
    if (el.className !== full) el.className = full;
    if (d > 0 && d < 6 && idx >= 0) el.dataset.d = d; else delete el.dataset.d;
    if (i !== idx) el.style.removeProperty('--p');
  }
}

// ---- подсветка по словам. В LRCLIB таймкоды только у строк, поэтому время слов оцениваем по слогам.
const VOW = /[aeiouyаеёиоуыэюяіїє]+/gi;
const syl = (w) => { const m = w.match(VOW); return Math.max(1, m ? m.length : 1); };
const PAUSE = /[,;:.!?…—–]["')\]]*$/;

export function wordTimes(line, nextT) {
  if (line.words && line.words.length) {  // метки слов есть в самом файле
    const ws = line.words, last = ws[ws.length - 1].t;
    const end = nextT != null ? Math.min(nextT, last + 2.5) : last + 2.5;
    return ws.map((w, k) => ({ t0: w.t, t1: k + 1 < ws.length ? ws[k + 1].t : end, text: w.text }));
  }
  const words = line.text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const wt = words.map(syl), pz = words.map((w, k) => (k < words.length - 1 && PAUSE.test(w) ? 0.6 : 0));
  const total = wt.reduce((a, b) => a + b, 0) + pz.reduce((a, b) => a + b, 0);
  const nominal = total * 0.27 + 0.2;  // сколько строка обычно поётся
  const gap = nextT != null ? nextT - line.t : null;
  // строку растягиваем на весь промежуток до следующей, но не бесконечно: после неё может быть проигрыш
  const dur = gap == null ? nominal * 1.5 : Math.min(gap * 0.94, nominal * 2.4);
  let acc = 0;
  return words.map((w, k) => { const t0 = line.t + (dur * acc) / total; acc += wt[k]; const t1 = line.t + (dur * acc) / total; acc += pz[k]; return { t0, t1, text: w }; });
}

function unsplit() {
  const c = LY.cur; if (!c) return;
  const el = els[c.idx], l = LY.lines[c.idx];
  if (el && l) { fillLine(el, l); el.classList.remove('split'); }
  LY.cur = null;
}
function split(idx) {
  const l = LY.lines[idx], el = els[idx];
  if (!l || !l.text || !el) return;
  const wt = wordTimes(l, LY.lines[idx + 1] ? LY.lines[idx + 1].t : null);
  if (!wt.length) return;
  el.textContent = ''; el.classList.add('split');
  // слова — inline-block (чтобы приподниматься), а пробел на краю такого блока схлопывается: ставим пробелы между словами сами.
  // Без пробелов остаются только соседние слоги из расширенного LRC.
  const spans = wt.map((w, k) => {
    const key = !l.words && k === l.kw && current().lyricsKey;
    const sp = h('span', { class: 'w' + (key ? ' kw' : ''), dataset: key ? { kw: '1' } : {}, style: key ? kwStyle(idx) : {} }, l.words ? w.text.trim() : w.text);
    el.append(sp);
    if (k < wt.length - 1) {
      const gap = !l.words || /\s$/.test(w.text) || /^\s/.test(wt[k + 1].text);
      if (gap) el.append(' ');
    }
    return sp;
  });
  LY.cur = { idx, wt, spans, k: -2, p: -1 };
}
function paintWords(x) {
  const c = LY.cur; if (!c) return;
  let k = -1;
  for (let j = c.wt.length - 1; j >= 0; j--) if (c.wt[j].t0 <= x) { k = j; break; }
  if (k !== c.k) {
    c.spans.forEach((sp, j) => { sp.className = (j < k ? 'w on' : j === k ? 'w now' : 'w') + (sp.dataset.kw ? ' kw' : ''); if (j !== k) sp.style.removeProperty('--p'); });
    c.k = k; c.p = -1;
  }
  if (k >= 0) {
    // шаг 3%: заливка всё равно плавная, а строка со свечением перерисовывается втрое реже
    const w = c.wt[k], p = Math.min(100, Math.round(clamp((x - w.t0) / Math.max(0.05, w.t1 - w.t0), 0, 1) * 34) * 3);
    if (p !== c.p) { c.p = p; c.spans[k].style.setProperty('--p', p + '%'); }
  }
}

// Насколько поднять текст, чтобы строка idx оказалась на рабочей линии (40% высоты окна)
function targetY(idx) {
  const v = view(); if (!v || !els.length || staticText()) return 0;
  const el = els[clamp(idx, 0, els.length - 1)];
  return Math.max(0, el.offsetTop + el.offsetHeight / 2 - v.clientHeight * lineAt(v));
}
function scrollTo(idx, jump) {
  const b = box(); if (!b || !els.length) return;
  if (jump) b.style.transition = 'none';
  b.style.transform = `translateY(${-targetY(idx) - manual}px)`;
  if (jump) { void b.offsetHeight; b.style.transition = ''; }
}

export function forceSync() { LY.idx = -2; if (!audio.paused || audio.currentTime) { quiet = true; onFrame(audio.currentTime); } }

export function onFrame(time) {
  const q = quiet, jump = instant; quiet = instant = false;
  const np = document.getElementById('np');
  const open = np && np.classList.contains('open');
  const idx = LY.kind === 'plain' && !current().lyricsPlain ? -1 : indexAt(time);
  const changed = idx !== LY.idx;
  if (changed) {
    LY.idx = idx;
    bus.emit('ly-line', idx);
    const mini = document.getElementById('mini-ly');
    if (mini) {
      const txt = idx >= 0 && LY.lines[idx] && LY.lines[idx].text;
      if (current().lyricsBar && LY.kind !== 'none' && txt) { mini.hidden = false; mini.textContent = txt; mini.style.animation = 'none'; void mini.offsetWidth; mini.style.animation = ''; }
      else mini.hidden = true;
    }
  }
  if (!open || !els.length) return;
  const mode = LY.kind === 'synced' ? current().lyricsFill : 'off';
  if (changed) {
    unsplit();
    // после перемотки назад «загоревшее» слово снова становится будущим — гасим
    if (!staticText()) for (const e of els) { const k = e.querySelector('.kw.lit'); if (k) k.classList.remove('lit'); }
    paintClasses(idx, !q && !box().classList.contains('enter'));
    if (!manual) scrollTo(idx, jump);
    if (idx >= 0 && mode === 'words') split(idx);
  } else if (idx >= 0 && mode === 'words' && !LY.cur) split(idx);  // режим включили, пока строка уже горела
  if (idx < 0) return;
  const x = time - effOff();
  if (mode !== 'words' && current().lyricsKey) litKey(idx, x);
  if (mode === 'words') paintWords(x);
  else if (mode === 'line') {
    const l = LY.lines[idx], n = LY.lines[idx + 1];
    const span = Math.min(n ? n.t - l.t : 6, Math.max(1.2, l.text.length * 0.075));
    els[idx].style.setProperty('--p', clamp((x - l.t) / span, 0, 1) * 100 + '%');
  }
}

function litKey(idx, x) {
  const l = LY.lines[idx], el = els[idx];
  if (!l || l.kw == null || l.kw < 0 || !el) return;
  if (l.kwT == null) { const wt = wordTimes(l, LY.lines[idx + 1] ? LY.lines[idx + 1].t : null); l.kwT = wt[l.kw] ? wt[l.kw].t0 : l.t; }
  const kw = el.querySelector('.kw'); if (!kw) return;
  const on = x >= l.kwT;
  if (kw.classList.contains('lit') !== on) kw.classList.toggle('lit', on);
}

export function attach() {
  const v = view();
  v.addEventListener('click', (e) => {
    const el = e.target.closest('.ly'); if (!el || LY.kind !== 'synced') return;
    seek(LY.lines[+el.dataset.i].t + effOff());
  });
  v.addEventListener('wheel', (e) => {
    if (!els.length) return;
    e.preventDefault();
    const b = box(), auto = targetY(LY.idx);
    // не даём уехать за край: вверх до первой строки, вниз до последней
    const max = staticText() ? Math.max(0, b.offsetHeight - v.clientHeight * 0.85) : Math.max(0, b.offsetHeight - v.clientHeight * 0.4 - 48);
    manual = clamp(manual + e.deltaY, -auto, max - auto);
    b.style.transform = `translateY(${-auto - manual}px)`;
    clearTimeout(manualTimer);
    if (!staticText()) manualTimer = setTimeout(() => { manual = 0; scrollTo(LY.idx); }, 2600);
  }, { passive: false });
  window.addEventListener('resize', () => { layout(); if (!manual && els.length) scrollTo(LY.idx, true); });
  bus.on('frame', onFrame);
}
