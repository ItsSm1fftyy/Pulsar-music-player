// Островок поверх всех окон. Браузер поверх чужих программ рисовать не умеет, поэтому окошко держит сервер
// (pulsar/overlay.py). Отсюда уходят трек, положение и вид, обратно приходят нажатия.
// Таймеров здесь почти нет: у свёрнутого окна браузер их придерживает, а события звука и ответы сервера — нет.
import { S, artistOf } from './store.js';
import { get, post, coverUrl } from './api.js';
import * as player from './player.js';
import * as lyrics from './lyrics.js';
import { current } from './theme.js';
import { bus, hashColor, toast } from './util.js';
import { t as T } from './i18n.js';

const ID = Math.random().toString(36).slice(2, 10);  // у каждого окна плеера свой номер: нажатия придут тому, кто играет
const audio = player.audio;
let setCfg = () => {}, onMoved = () => {};
let listening = false, ver = 0, wasOn = false;
let busy = false, again = false, queued = false, sent = null, gone = false;

const on = () => !!(S.overlay && current().ovOn && !gone);
export const wantsLyrics = () => on() && current().ovMode === 'line';

// ---- обложка: маленькая картинка вместе с состоянием, чтобы серверу не ходить за ней самому
const cov = { key: '', data: '', wait: null };
function cover(t) {
  const url = t && t.cover ? (t.cover >= 2 || t.remote ? coverUrl(t, true) : `/api/cover/${t.id}?raw=1&v=${t.cover}`) : '';
  if (cov.key === url) return cov.wait;
  cov.key = url; cov.data = ''; cov.wait = null;
  if (!url) return null;
  const img = new Image();
  if (/^https?:/.test(url) && !url.startsWith(location.origin)) { img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer'; }
  cov.wait = new Promise((done) => {
    img.onload = () => {
      if (cov.key === url) {
        try {
          const c = document.createElement('canvas'), side = Math.min(img.naturalWidth, img.naturalHeight); c.width = c.height = 128;
          c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 128, 128);
          cov.data = c.toDataURL('image/jpeg', 0.9).split(',')[1] || '';
        } catch (e) { /* чужая картинка без разрешения: останется цветной кружок */ }
        cov.wait = null; send();
      }
      done();
    };
    img.onerror = () => { if (cov.key === url) cov.wait = null; done(); };
  });
  img.src = url;
  return cov.wait;
}

// ---- цвета: те же, что у островка в плеере. Стекла поверх чужих окон не бывает, вместо него полупрозрачный фон
const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
function hex(color, alpha = 1) {
  probe.canvas.width = probe.canvas.height = 1;
  probe.fillStyle = '#888'; probe.fillStyle = color; probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return '#' + [r, g, b, alpha * 255].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}
function colors(c) {
  const css = getComputedStyle(document.documentElement), v = (k) => css.getPropertyValue(k).trim();
  const look = (bg, fg, acc, a = 1) => ({ bg: hex(bg, a), fg: hex(fg), dim: hex(fg, .62), acc: hex(acc) });
  if (c.islandColor === 'accent') return look(v('--a'), v('--on-a'), v('--on-a'));
  if (c.islandColor === 'glass') return look(v('--surface'), v('--fg'), v('--a'), .72);
  if (c.islandColor === 'custom' && /^#[0-9a-f]{6}$/i.test(c.islandHex || '')) {
    const n = parseInt(c.islandHex.slice(1), 16), light = (.3 * (n >> 16) + .59 * (n >> 8 & 255) + .11 * (n & 255)) / 255 > .55;
    return look(c.islandHex, light ? '#111114' : '#f6f6f8', light ? '#111114' : '#f6f6f8');
  }
  return look('#050507', '#f5f5f7', v('--a'));
}

// ---- состояние → сервер
function lines() {
  const { LY } = lyrics;
  if (!wantsLyrics() || !S.cur || LY.id !== S.cur.id || (LY.kind !== 'synced' && !(LY.kind === 'plain' && current().lyricsPlain))) return [];
  const off = lyrics.effOff();
  return LY.lines.map((l) => [Math.round((l.t + off) * 100) / 100, l.text]);
}
function state() {
  const c = current(), t = S.cur;
  if (!on()) return { client: ID, on: false };
  return {
    client: ID, on: true, show: !!t, away: c.ovAway,
    play: player.isPlaying(), pos: audio.currentTime || 0, dur: player.durationNow(), rate: audio.playbackRate || 1,
    title: t ? t.title : '', artist: t ? artistOf(t) : '', cover: cov.data, cv: hex(t ? hashColor(t.sc_id || t.id) : '#333'), lines: lines(), win: document.title,
    mode: c.ovMode, size: c.ovSize, opacity: c.ovOpacity / 100, edge: c.ovEdge, f: c.ovF, mon: c.ovMon, full: c.ovNoFull, pass: c.ovPass, anim: c.anim !== 'off',
    ...colors(c), t_open: T('Открыть плеер'), t_off: T('Убрать островок'),
  };
}
async function flush() {
  queued = false;
  if (busy) { again = true; return; }
  busy = true;
  try {
    do {
      again = false;
      const w = on() && cover(S.cur);
      if (w) await Promise.race([w, new Promise((r) => setTimeout(r, 700))]);  // своя обложка готова сразу, чужую долго не ждём
      const d = state();
      sent = { at: performance.now(), pos: d.pos, play: d.play, rate: d.rate };
      await post('/api/overlay', d);
    } while (again);
  } catch (e) { sent = null; } finally { busy = false; }
}
// несколько событий подряд (новый трек, текст, заголовок окна) уходят одним запросом
function send() {
  if (!on() && !wasOn) return;
  wasOn = on();
  if (wasOn) listen();
  if (!queued) { queued = true; queueMicrotask(flush); }
}

// ---- нажатия ← сервер
const ACT = {
  prev: () => player.prev(), toggle: () => player.toggle(), next: () => player.next(), seek: (t) => player.seek(t),
  moved: (p) => { setCfg({ ovEdge: p.edge, ovF: p.f, ovMon: p.mon }); onMoved(); },
  off: () => { setCfg({ ovOn: false }); onMoved(); toast(T('Островок поверх окон выключен. Вернуть: «Настройки → Островок»')); },
};
async function listen() {
  if (listening) return;
  listening = true;
  while (on()) {
    try {
      const d = await get(`/api/overlay/events?client=${ID}&v=${ver}`);
      ver = d.v;
      for (const [what, arg] of d.cmds) if (ACT[what]) ACT[what](arg);
    } catch (e) { sent = null; await new Promise((r) => setTimeout(r, 2000)); }
  }
  listening = false;
}

export const sync = send;
export function init(o) {
  setCfg = o.setCfg; onMoved = o.onMoved;
  for (const ev of ['track', 'track-updated', 'state', 'lyrics-loaded', 'offset', 'accent', 'cover-ready', 'settings-applied']) bus.on(ev, send);
  for (const ev of ['seeked', 'ratechange', 'durationchange', 'playing', 'waiting']) audio.addEventListener(ev, send);
  // положение сервер считает сам; если звук подвис на загрузке и часы разошлись, поправляем
  audio.addEventListener('timeupdate', () => {
    if (!on() || busy) return;
    const must = sent && sent.pos + (sent.play ? (performance.now() - sent.at) / 1000 * sent.rate : 0);
    if (!sent || Math.abs(must - audio.currentTime) > 0.8) send();
  });
  // окно закрывают: островок уходит сразу, а не когда сервер заметит тишину. Обычный запрос тут не успел бы
  window.addEventListener('pagehide', () => {
    const was = on(); gone = true;  // звук ещё успеет прислать «пауза»: включать островок обратно нельзя
    if (was) fetch('/api/overlay', { method: 'POST', keepalive: true, headers: { 'X-Pulsar': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ client: ID, on: false }) }).catch(() => {});
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) { gone = false; send(); } });
}
