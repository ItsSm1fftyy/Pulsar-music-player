// Запросы к «серверу». На ПК это был отдельный процесс на Python, на телефоне та же логика работает
// прямо в приложении (src/core/server.js), адреса /api/… остались прежними.
import { setPlatform } from '../../core/platform.js';
import * as core from '../../core/server.js';
import { capacitorPlatform } from '../../device/capacitor.js';
import { t as T } from './i18n.js';

setPlatform(capacitorPlatform());

// Ушли в фон: библиотеку на диск сразу, а не через 0,4 с (систему может закрыть приложение)
document.addEventListener('visibilitychange', () => { if (document.hidden) core.flush().catch(() => {}); });

// Ответы и тела запросов копируются, как при обмене JSON: интерфейс меняет свои объекты,
// и эти изменения не должны незаметно попадать в библиотеку.
const fail = (e) => Object.assign(new Error(e && e.message ? e.message : T('Ошибка')), { api: true });  // пометка: текст можно показать человеку (см. app.js)
const copy = (v) => (v && typeof v === 'object' && !(v instanceof Blob) ? structuredClone(v) : v);

export async function api(method, path, body) {
  try { return copy(await core.handle(method, path, copy(body))); }
  catch (e) { throw fail(e); }
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);

export async function upload(file, onProgress) {
  try { return copy(await core.upload(file, onProgress)); }
  catch (e) { throw fail(e); }
}

export const putBlob = (path, blob) => api('PUT', path, blob);

// Трек без скачивания: номер вида 'sc:123'. Играть его можно, когда файл загружен (prepareAudio); до этого адрес пустой.
// трекам, которых нет на SoundCloud, на телефоне звук взять неоткуда (yt-dlp есть только на ПК)
export const YT_SOUND = false;
export const isRemote = (id) => typeof id === 'string' && id.startsWith('sc:');
export const audioUrl = (id) => (isRemote(id) ? core.previewUrl(id.slice(3)) : core.audioUrl(id));
export async function prepareAudio(id, again = false) {
  await post('/api/sc/preview', { sc_id: id.slice(3), again });
  return audioUrl(id);
}
// обложка такого трека для уведомления Android: файл рядом со звуком
export const previewArt = (t) => `preview/${t.sc_id}.jpg`;
// у трека без скачивания обложка прямо с SoundCloud: маленькая 200×200, крупная 500×500
export const coverUrl = (t, small = false) => (t.remote ? (small ? t.coverRemote : (t.coverRemote || '').replace('-t200x200.', '-t500x500.').replace('=w226-h226', '=w544-h544')) : core.coverUrl(t, small));
// Обложка как есть, ещё не ужатая плеером
export const rawCoverUrl = (t) => core.rawCoverUrl(t);
// Обои из галереи: сам файл или миниатюра
export const wallpaperUrl = (id, thumb = false) => core.wallpaperUrl(id, thumb);
// Всё, что ещё не записано, — на диск
export const flush = () => core.flush();
// Готовность данных: библиотека прочитана с диска
export const ready = () => core.init();
