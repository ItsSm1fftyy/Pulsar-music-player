// Воспроизведение, очередь, Media Session.
import { audioUrl, prepareAudio, coverUrl, get, post } from './api.js';
import { S, updateTrack, artistOf } from './store.js';
import { bus, toast, clamp, debounce } from './util.js';
import { current, isLow } from './theme.js';
import * as fx from './audiofx.js';
import * as remote from './remote.js';
import { isForeign } from './sources.js';
import { t as T } from './i18n.js';

export const audio = new Audio();
audio.preload = 'metadata';
export const P = { orig: [], queue: [], i: -1, shuffle: false, repeat: 'off', errors: 0, counted: false, resumeAt: 0, vol: 0.8, wave: false, fade: 1, loading: null };

// Громкость на слух логарифмическая, а audio.volume линейный. Куб делает нижнюю половину ползунка по-настоящему тихой:
// 50% ползунка это 12% амплитуды (−18 дБ), 25% это 1,6% (−36 дБ).
const gain = (p) => Math.pow(clamp(p, 0, 1), 3);
// Громкость: общая (P.vol) или своя у трека (t.vol), если включён режим «громкость у каждого трека».
// Своя громкость трека хранится и тогда, когда режим выключен: при включении она снова действует.
const perTrack = () => !!current().volPerTrack;
export function level() {
  const t = S.cur;
  return perTrack() && t && t.vol != null ? clamp(Number(t.vol), 0, 1) : P.vol;
}
export const trackHasVolume = () => !!(S.cur && S.cur.vol != null);
fx.init(audio, () => gain(level()) * P.fade);  // громкость идёт через аудиограф, как только он построен; fade — плавная пауза

try {
  const s = JSON.parse(localStorage.getItem('pulsar.player') || '{}');
  P.vol = s.vp != null ? clamp(s.vp, 0, 1) : s.vol != null ? Math.cbrt(clamp(s.vol, 0, 1)) : 0.8;  // старое линейное значение переводим в новую шкалу
  audio.volume = gain(P.vol); audio.muted = !!s.muted;
  P.shuffle = !!s.shuffle; P.repeat = s.repeat || 'off';
} catch (e) { /* первый запуск */ }

const saveSettings = () => { try { localStorage.setItem('pulsar.player', JSON.stringify({ vp: P.vol, muted: audio.muted, shuffle: P.shuffle, repeat: P.repeat })); } catch (e) { /* */ } };
let lastSession = 0;
function saveSession(force) {
  const now = Date.now();
  if (!force && now - lastSession < 4000) return;
  lastSession = now;
  try { localStorage.setItem('pulsar.session', JSON.stringify({ orig: P.orig, queue: P.queue, i: P.i, t: audio.currentTime })); } catch (e) { /* */ }
}

export const track = () => (P.i >= 0 ? S.byId.get(P.queue[P.i]) || null : null);
// пока трек без скачивания загружается, «играет» — значит «заиграет, как только загрузится»
export const isPlaying = () => (P.loading ? P.want : !audio.paused && !audio.ended);
// Длительность для полосы и времени. Пока трек без скачивания ещё грузится, браузер может считать длину
// по уже пришедшему куску; тогда берём длительность из данных SoundCloud.
export function durationNow() {
  const d = audio.duration, t = S.cur;
  if (t && t.remote && t.duration > 0 && (!isFinite(d) || d < t.duration - 2)) return t.duration;
  return isFinite(d) ? d : 0;
}

// Перемешивание без повторов: каждый трек ровно один раз (повторы в самом списке убираются).
// avoid: недавно сыгранные треки не ставим в начало нового круга, чтобы не было «тот же трек дважды подряд».
function shuffled(arr, avoid = []) {
  const a = [...new Set(arr)];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  const recent = new Set(avoid.slice(0, Math.floor(a.length / 2)));  // недавние уходят в конец круга, остальной порядок случайный
  return recent.size ? [...a.filter((x) => !recent.has(x)), ...a.filter((x) => recent.has(x))] : a;
}
const uniq = (arr) => [...new Set(arr)];
// для проверок: каким будет следующий круг перемешивания (без запуска треков)
export const __nextRound = () => shuffled(P.orig, P.queue.slice(-Math.max(1, Math.floor(P.orig.length / 3))).reverse());

// ---- история прослушиваний: сколько трек реально звучал (часы, а не позиция: перемотка не в счёт)
let L = null;
function listenStop() { if (L && L.mark != null) { L.secs += (performance.now() - L.mark) / 1000; L.mark = null; } }
function listenFlush() {
  if (!L) return;
  listenStop();
  const t = L.t, secs = L.secs; L = null;
  if (secs < 5) return;
  const body = { ts: L_ts(t), secs: Math.round(secs * 10) / 10, dur: t.duration || 0, ctx: t._ctx || P.ctx || '',
    tid: t.remote ? null : t.id, sc_id: t.sc_id || null, title: t.title, artist: artistOf(t), cover: t.remote ? t.coverRemote || '' : '' };
  post('/api/history', body).catch(() => {});
}
const L_ts = (t) => t._listenTs || Math.floor(Date.now() / 1000);
function listenStart(t) { listenFlush(); t._listenTs = Math.floor(Date.now() / 1000); t._ctx = P.ctx || ''; L = { t, secs: 0, mark: null }; }

// Трек из очереди уже не в библиотеке (удалили в другом окне) или ему не нашлось звука: убираем все такие и берём следующий
function skipMissing(autoplay) {
  const has = (x) => { const t = S.byId.get(x); return !!t && t.found !== false; };
  P.i = P.queue.slice(0, Math.max(0, P.i)).filter(has).length;
  P.queue = P.queue.filter(has); P.orig = P.orig.filter(has);
  bus.emit('queue');
  if (P.i >= P.queue.length) {
    if (P.repeat !== 'all' || !P.queue.length) { P.i = P.queue.length - 1; audio.pause(); bus.emit('state'); return; }
    P.i = 0;
  }
  load(P.queue[P.i], autoplay);
}

function load(id, autoplay = true, startAt = 0) {
  const t = S.byId.get(id);
  if (!t || t.found === false) { skipMissing(autoplay); return; }
  if (fadingOut) stopFade();  // плавная пауза прошлого трека не должна остановить новый
  S.cur = t;
  listenStart(t);
  P.counted = false; P.resumeAt = startAt; P.want = autoplay; P.loading = null; prefetched = null;
  const url = audioUrl(id);
  if (url) audio.src = url; else loadRemote(t);
  fx.setTrack(t);  // скорость, тон и реверберация этого трека (у остальных всё как обычно)
  fx.applyVolume(); bus.emit('volume');  // у трека может быть своя громкость
  if (autoplay && url) audio.play().catch(() => {});
  paintLoading();
  bus.emit('track', t);
  setMediaSession(t);
  if (P.wave && P.i >= P.queue.length - 3) extendWave();
}

// ---- трек без скачивания: файл сначала загружается (обычно секунда-две), потом играет
const paintLoading = () => document.body.classList.toggle('buffering', !!P.loading && !!P.want);
function loadRemote(t, again = false) {
  P.loading = t.id;
  audio.pause(); audio.removeAttribute('src'); audio.load();
  prepareAudio(t.id, again).then((url) => {
    if (S.cur !== t || P.loading !== t.id) return;   // пока грузилось, включили другой
    P.loading = null; paintLoading();
    audio.src = url;
    if (P.want) audio.play().catch(() => {});
    bus.emit('remote-ready', t); bus.emit('state');
  }).catch((e) => {
    if (S.cur !== t || P.loading !== t.id) return;
    P.loading = null; paintLoading(); bus.emit('state');
    giveUp(T('«{title}» не играет: {why}', { title: t.title, why: e.message }));
  });
}
// следующий в очереди загружается заранее, чтобы между треками не было паузы
let prefetched = null;
function prefetchNext() {
  const id = P.queue[P.i + 1], t = id && S.byId.get(id);
  if (!t || !t.remote || prefetched === id) return;
  prefetched = id;
  if (!audioUrl(id)) prepareAudio(id).catch(() => {});
}

// ---- «Моя волна»: бесконечная очередь из новых треков, следующая порция подгружается заранее
let extending = null;
function extendWave() {
  if (extending) return;
  extending = remote.moreWave(P.queue, current().waveBatch || 20).then((ts) => {
    if (!P.wave || !ts.length) return;
    const ids = ts.map((t) => t.id);
    P.queue.push(...ids); P.orig.push(...ids); bus.emit('queue');
  }).catch(() => {}).finally(() => { extending = null; });
}
export async function playWave() {
  let list = remote.WAVE.list.filter((t) => !remote.isHeard(t));
  if (!list.length) list = await remote.loadWave(true, current().waveBatch || 20);
  if (!list.length) { toast(remote.WAVE.error || T('Не удалось подобрать новую музыку: нет связи с SoundCloud'), 'err'); return false; }
  const ids = list.map((t) => t.id);
  P.shuffle = false; saveSettings(); bus.emit('state');
  play(ids[0], ids, { wave: true });
  return true;
}

// откуда включили музыку — для статистики («Плейлисты», «Моя волна», «Мне нравится»…)
function ctxNow() {
  const r = location.hash.slice(2).split('?')[0] || 'library';
  if (r.startsWith('pl/')) return 'pl:' + r.slice(3);
  if (r.startsWith('artist/')) return 'artist';
  return { library: 'lib', favs: 'favs', wave: 'wave', sc: 'search', playlists: 'lib', stats: 'stats' }[r] || r.slice(0, 20);
}
export function play(id, list, opts = {}) {
  if (list) P.wave = !!opts.wave;
  if (list) P.ctx = opts.ctx || (P.wave ? 'wave' : ctxNow());
  if (list) { P.orig = uniq(list); P.queue = P.shuffle ? [id, ...shuffled(P.orig.filter((x) => x !== id))] : P.orig.slice(); }
  else if (!P.queue.includes(id)) { P.orig.push(id); P.queue.push(id); }
  P.i = P.queue.indexOf(id);
  P.errors = 0;
  load(id);
  bus.emit('queue');
  saveSession(true);
}

export function toggle() {
  if (P.i < 0) {
    if (S.tracks.length) play(S.tracks[0].id, S.tracks.map((t) => t.id));
    return;
  }
  if (P.loading) { P.want = !P.want; paintLoading(); bus.emit('state'); return; }
  if (audio.paused || fadingOut) { if (fading() || fadingOut) fadeTo(1); if (audio.paused) audio.play().catch(() => {}); } else if (fading()) fadeTo(0, () => audio.pause()); else audio.pause();
}

// Плавная пауза: громкость уходит в ноль за четверть секунды, потом пауза; при запуске так же нарастает
const fading = () => !!current().fadePause && !document.hidden && !isLow();
let fadeTimer = 0, fadingOut = false;
function stopFade() { clearInterval(fadeTimer); fadingOut = false; P.fade = 1; fx.applyVolume(); }
function fadeTo(target, done) {
  clearInterval(fadeTimer); fadingOut = target === 0;
  if (target > 0 && audio.paused) { P.fade = 0; fx.applyVolume(); }
  const start = P.fade, t0 = performance.now(), dur = 260;
  fadeTimer = setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / dur);
    P.fade = start + (target - start) * k; fx.applyVolume();
    if (k >= 1) { clearInterval(fadeTimer); fadingOut = false; if (done) done(); if (target === 0) { P.fade = 1; setTimeout(() => fx.applyVolume(), 30); } }
  }, 16);
}

export function next(auto = false) {
  if (!P.queue.length) return;
  if (auto && P.repeat === 'one' && S.cur) {  // каждый повтор — отдельное прослушивание для статистики
    listenStart(S.cur); P.counted = false;
    audio.currentTime = 0; audio.play().catch(() => {}); return;
  }
  let n = P.i + 1;
  if (n >= P.queue.length) {
    if (P.repeat === 'all' || !auto) {
      // новый круг перемешивания: последние сыгранные треки не попадают в его начало
      if (P.shuffle) P.queue = shuffled(P.orig, P.queue.slice(-Math.max(1, Math.floor(P.orig.length / 3))).reverse());
      n = 0;
    }
    else if (!P.wave && current().waveAuto && S.tracks.length) { playWave().then((ok) => { if (!ok) { audio.pause(); bus.emit('state'); } }); return; }
    else { audio.pause(); audio.currentTime = 0; bus.emit('state'); return; }
  }
  P.i = n; load(P.queue[n]); bus.emit('queue'); saveSession(true);
}

export function prev() {
  if (!P.queue.length) return;
  if (audio.currentTime > 3 || P.i <= 0) { audio.currentTime = 0; return; }
  P.i -= 1; load(P.queue[P.i]); bus.emit('queue'); saveSession(true);
}

export function jump(i) { if (i >= 0 && i < P.queue.length) { P.i = i; load(P.queue[i]); bus.emit('queue'); saveSession(true); } }
export function seek(t) { const d = durationNow(); if (d > 0) { P.resumeAt = 0; audio.currentTime = clamp(t, 0, d); bus.emit('frame', audio.currentTime, d); } }
const saveTrackVol = debounce((id, v) => updateTrack(id, { vol: v }), 400);
export function setVolume(v) {
  v = clamp(v, 0, 1);
  const t = S.cur;
  if (perTrack() && t) { t.vol = v; saveTrackVol(t.id, v); }  // запоминаем у трека, общая громкость не меняется
  else { P.vol = v; saveSettings(); }
  fx.applyVolume(); if (v > 0) audio.muted = false; bus.emit('volume');
}
// Вернуть треку общую громкость (своя удаляется)
export function clearTrackVolume(t = S.cur) {
  if (!t) return;
  t.vol = null; updateTrack(t.id, { vol: null });
  if (S.cur && S.cur.id === t.id) { fx.applyVolume(); bus.emit('volume'); }
}
// Режим поменялся в настройках: громкость пересчитывается для играющего трека
export function volumeModeChanged() { fx.applyVolume(); bus.emit('volume'); }
export function toggleMute() { audio.muted = !audio.muted; saveSettings(); bus.emit('volume'); }
export function toggleShuffle() {
  P.shuffle = !P.shuffle;
  // уже сыгранное (и текущий трек) остаётся позади, перемешивается или возвращается к порядку только то, что впереди:
  // иначе сыгранные треки снова попадали в очередь и повторялись
  const played = P.i >= 0 ? P.queue.slice(0, P.i + 1) : [];
  const rest = P.orig.filter((x) => !played.includes(x));
  P.queue = P.shuffle ? [...played, ...shuffled(rest)] : [...played, ...rest];
  P.i = played.length ? played.length - 1 : 0;
  saveSettings(); bus.emit('state'); bus.emit('queue');
}
export function cycleRepeat() { P.repeat = { off: 'all', all: 'one', one: 'off' }[P.repeat]; saveSettings(); bus.emit('state'); }

export function enqueue(id, afterCurrent = false) {
  if (P.i < 0) return play(id, [id]);
  if (afterCurrent) {
    const cur = P.queue[P.i];
    P.queue.splice(P.i + 1, 0, id);
    const oi = P.orig.indexOf(cur); P.orig.splice(oi + 1, 0, id);
  } else { P.queue.push(id); P.orig.push(id); }
  bus.emit('queue');
  saveSession(true);
}
export function dequeue(i) {
  if (i === P.i) return;
  const id = P.queue[i];
  P.queue.splice(i, 1);
  const oi = P.orig.indexOf(id); if (oi >= 0) P.orig.splice(oi, 1);
  if (i < P.i) P.i -= 1;
  bus.emit('queue');
  saveSession(true);
}
export function forget(ids) {  // трек удалён из библиотеки
  const set = new Set(ids), cur = P.queue[P.i];
  P.queue = P.queue.filter((x) => !set.has(x)); P.orig = P.orig.filter((x) => !set.has(x));
  if (set.has(cur)) { audio.pause(); audio.removeAttribute('src'); P.i = -1; S.cur = null; bus.emit('track', null); }
  else P.i = P.queue.indexOf(cur);
  bus.emit('queue');
  saveSession(true);
}

export function restore() {
  try {
    const s = JSON.parse(localStorage.getItem('pulsar.session') || 'null');
    if (!s || !s.queue || !s.queue.length) return;
    P.orig = s.orig.filter((id) => S.byId.has(id)); P.queue = s.queue.filter((id) => S.byId.has(id));
    const id = s.queue[s.i];
    if (!S.byId.has(id)) return;
    P.i = P.queue.indexOf(id);
    load(id, false, s.t || 0);
    bus.emit('queue');
  } catch (e) { /* */ }
}

// ---- события аудио
audio.addEventListener('play', () => { P.want = true; });
audio.addEventListener('play', () => { document.body.classList.add('playing'); document.body.classList.remove('paused'); startLoop(); bus.emit('state'); });
audio.addEventListener('pause', () => { if (!audio.error && !P.loading) P.want = false; });
audio.addEventListener('pause', () => { document.body.classList.remove('playing'); document.body.classList.add('paused'); bus.emit('state'); saveSession(true); });
audio.addEventListener('ended', () => { noteDuration(true); next(true); });
audio.addEventListener('timeupdate', () => {
  if (document.hidden || !running) bus.emit('frame', audio.currentTime, audio.duration);
  const t = track();
  if (t && !P.counted && audio.currentTime > Math.min(30, (audio.duration || 60) / 2)) { P.counted = true; if (!t.remote) updateTrack(t.id, { played: true, plays: t.plays + 1 }); }
  if (t && t.remote && audio.currentTime > 3) remote.markHeard(t);  // прослушанное больше не попадёт в волну
  if (audio.currentTime > 2) prefetchNext();
  saveSession(false);
});
// Треки SoundCloud нарезаны на куски, общей длины в файле нет. Браузер сначала называет длину пришедшего начала
// (10–80 секунд) и только потом полную. Поэтому в библиотеку идёт лишь большее значение, чем записано,
// а меньшее — когда файл доигран до конца и длина известна точно.
const saveDuration = debounce((t) => updateTrack(t.id, { duration: t.duration }), 1000);  // пока длина растёт, не пишем
function noteDuration(played = false) {
  const t = track(), d = audio.duration, was = t ? t.duration || 0 : 0;
  if (!t || !isFinite(d) || !(d > was + 1.5 || (played && !t.remote && d > 0 && d < was - 1.5))) return;
  updateTrack(t.id, { duration: d }, false);
  saveDuration(t);
}
function onDuration() {
  if (P.resumeAt > 0 && P.resumeAt < audio.duration) { audio.currentTime = P.resumeAt; P.resumeAt = 0; }
  noteDuration();
  bus.emit('frame', audio.currentTime, audio.duration);
  updatePosition();
}
audio.addEventListener('loadedmetadata', onDuration);
audio.addEventListener('durationchange', onDuration);
audio.addEventListener('playing', () => { P.errors = 0; if (L && L.t === S.cur && L.mark == null) L.mark = performance.now(); });
audio.addEventListener('waiting', listenStop);
audio.addEventListener('pause', listenStop);
window.addEventListener('pagehide', listenFlush);
// Приложение свернули на паузе: система может закрыть его без предупреждения, поэтому записываем прослушанное сразу
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || !audio.paused || !L || L.secs < 5) return;
  const t = L.t; listenFlush(); L = { t, secs: 0, mark: null }; t._listenTs = Math.floor(Date.now() / 1000);
});

// ---- ошибки воспроизведения: сначала пробуем восстановиться сами, сообщение — только если не вышло
// 1) обрыв потока или сбой посреди трека — тихо открываем тот же трек с того же места;
// 2) файл библиотеки — спрашиваем сервер: AAC под видом mp3 он чинит на месте, пропавший файл из SoundCloud
//    предлагаем скачать заново; 3) только потом сообщение с настоящей причиной и переход к следующему.
const ERR_NAME = { 2: T('обрыв загрузки'), 3: T('ошибка декодирования'), 4: T('формат не открылся') };
let rec = { id: null, tries: 0 };
function reopen(id, at) {
  if (S.cur && S.cur.remote) { P.resumeAt = at; loadRemote(S.cur, true); paintLoading(); return; }   // файл в кэше негодный: загружаем заново
  audio.src = audioUrl(id) + '?r=' + Date.now();
  P.resumeAt = at;
  if (P.want) audio.play().catch(() => {});
}
function giveUp(msg, action) {
  toast(msg, 'err', 5200, action);
  P.errors += 1;
  if (P.errors < Math.min(5, P.queue.length) && P.queue.length > 1) setTimeout(() => next(true), 700);
}
audio.addEventListener('error', async () => {
  const t = track(), e = audio.error, code = e ? e.code : 0;
  if (!t || code === 1 || P.loading) return;  // загрузку прервали сами (сменили трек)
  const at = audio.currentTime || P.resumeAt || 0;
  post('/api/log/playback', { id: t.id, code, msg: e && e.message, what: t.remote ? 'stream' : 'file' }).catch(() => {});
  if (rec.id !== t.id) rec = { id: t.id, tries: 0 };
  rec.tries += 1;
  if (t.remote && isForeign(t.sc_id)) {  // трек из Spotify или YouTube Music: может быть, его просто неоткуда взять
    await remote.check([t]);
    if (track() !== t) return;
    if (t.found === false) return giveUp(remote.noSound(t));
  }
  if (rec.tries === 1 && (code !== 4 || t.remote)) return reopen(t.id, at);
  if (t.remote) return giveUp(T('«{title}» не играет: файл не открылся', { title: t.title }));
  let r = null;
  try { r = await get(`/api/audio/${t.id}/check`); } catch (err) { /* сервер не ответил */ }
  if (track() !== t) return;  // пока ждали ответа, включили другой трек
  if (r && r.fixed && rec.tries <= 3) { toast(T('«{title}»: файл был сохранён в неверном формате — исправлено', { title: t.title }), 'ok'); return reopen(t.id, at); }
  const again = r && r.sc ? { label: T('Скачать заново'), run: () => post(`/api/tracks/${t.id}/redownload`).then(() => toast(T('Скачиваю заново, трек появится через пару секунд'), 'ok')).catch((x) => toast(x.message, 'err')) } : null;
  if (!r) return giveUp(T('«{title}» не играет: файл не открылся', { title: t.title }));
  if (!r.exists) return giveUp(T('Файла «{title}» нет в памяти телефона', { title: t.title }), again);
  if (!r.size) return giveUp(T('Файл «{title}» пустой', { title: t.title }), again);
  const why = ERR_NAME[code] ? ` (${ERR_NAME[code]})` : '';
  giveUp(T('Не удалось прочитать файл «{title}»', { title: t.title }) + why + (r.real && r.real !== r.ext ? T(': внутри {real}, а не {ext}', { real: r.real.toUpperCase(), ext: r.ext.toUpperCase() }) : ''), again);
});
audio.addEventListener('seeked', updatePosition);
audio.addEventListener('ratechange', updatePosition);
audio.addEventListener('volumechange', () => bus.emit('volume'));
window.addEventListener('beforeunload', () => saveSession(true));

// Один цикл отрисовки на всё: полоса, текст, визуализатор. Только пока играет и окно видно.
let running = false, lastFrame = 0;
function startLoop() {
  if (running) return;
  running = true;
  const step = (now) => {
    if (audio.paused || document.hidden) { running = false; return; }
    // 60 кадров нужны только экрану «Сейчас играет» (текст по словам, визуализатор). На главном экране кадр
    // двигает полосу перемотки на пару пикселей в секунду и прогресс островка: хватает 8 кадров.
    const np = document.body.classList.contains('np-open');
    // в караоке 60 кадров только с визуализатором (его частота в настройках), тексту по словам хватает 30
    const c = current(), viz = c.viz !== 'off' && !isLow();
    const gap = 1000 / (np ? (viz ? (c.vizFps || 60) : 30) : 8);
    if (now - lastFrame >= gap - 2) { lastFrame = now; bus.emit('frame', audio.currentTime, audio.duration); }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !audio.paused) startLoop(); });

// ---- Media Session: медиаклавиши и плашка ОС
function setMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title, artist: artistOf(t), album: t.album || '',
    artwork: t.cover ? [{ src: new URL(coverUrl(t), location.href).href, sizes: '500x500' }] : [],
  });
}
function updatePosition() {
  if (!('mediaSession' in navigator) || !isFinite(audio.duration)) return;
  try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: audio.currentTime, playbackRate: audio.playbackRate || 1 }); } catch (e) { /* */ }
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  const set = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) { /* */ } };
  set('play', () => audio.play()); set('pause', () => audio.pause());
  set('previoustrack', () => prev()); set('nexttrack', () => next());
  set('seekto', (d) => seek(d.seekTime)); set('seekbackward', () => seek(audio.currentTime - 10)); set('seekforward', () => seek(audio.currentTime + 10));
}
