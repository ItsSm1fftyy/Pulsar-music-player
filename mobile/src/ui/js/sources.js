// Откуда трек или плейлист: SoundCloud, Spotify или YouTube Music.
import { t as T } from './i18n.js';

export const SOURCES = [['sc', 'SoundCloud'], ['sp', 'Spotify'], ['yt', 'YT Music']];
export const NAME = { sc: 'SoundCloud', sp: 'Spotify', yt: 'YouTube Music' };
const LINK = [['sc', /^(https?:\/\/)?([\w-]+\.)?(soundcloud\.com|soundcloud\.app\.goo\.gl|snd\.sc)(\/|$)/i],
  ['sp', /^(spotify:(track|album|playlist):|(https?:\/\/)?([\w-]+\.)?(spotify\.com|spotify\.link|spotify\.app\.link)(\/|$))/i],
  ['yt', /^(https?:\/\/)?([\w-]+\.)?(youtube\.com|youtu\.be)(\/|$)/i]];

// Чья это ссылка; пустая строка — это не ссылка
export const linkSource = (s) => { const hit = LINK.find(([, rx]) => rx.test(String(s || '').trim())); return hit ? hit[0] : ''; };
// Трек из чужого каталога: звук для него ещё надо найти
export const isForeign = (id) => /^(yt|sp)\./.test(String(id));
export const openLabel = (url) => { const s = linkSource(url) || 'sc'; return s === 'sc' ? T('Открыть на SoundCloud') : T('Открыть в {name}', { name: NAME[s] }); };

// Последний выбранный источник: общий для поиска и импорта
const KEY = 'pulsar.src';
let last = 'sc';
try { last = localStorage.getItem(KEY) || 'sc'; } catch (e) { /* хранилище закрыто */ }
if (!NAME[last]) last = 'sc';
export const lastSource = () => last;
export function rememberSource(s) { last = s; try { localStorage.setItem(KEY, s); } catch (e) { /* не страшно */ } }

// Переключатель источников
export function sourceSwitch(h, value, onPick) {
  const box = h('div', { class: 'seg sc-src', role: 'group', 'aria-label': T('Где искать') });
  const set = (v) => [...box.children].forEach((b) => { const on = b.dataset.v === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  for (const [k, l] of SOURCES) box.append(h('button', { type: 'button', dataset: { v: k }, onclick: () => { set(k); onPick(k); } }, l));
  set(value);
  return { box, set };
}
