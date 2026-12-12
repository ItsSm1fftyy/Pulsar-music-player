// Запросы к «серверу». На ПК это был отдельный процесс на Python, на телефоне та же логика работает
// прямо в приложении (src/core/server.js), адреса /api/… остались прежними.
import { setPlatform } from '../../core/platform.js';
import * as core from '../../core/server.js';
import { capacitorPlatform } from '../../device/capacitor.js';
import { T } from '../../i18n/index.js';

setPlatform(capacitorPlatform());

// Ушли в фон: библиотеку на диск сразу, а не через 0,4 с (систему может закрыть приложение)
document.addEventListener('visibilitychange', () => { if (document.hidden) core.flush().catch(() => {}); });

// Ответы и тела запросов копируются, как при обмене JSON: интерфейс меняет свои объекты,
// и эти изменения не должны незаметно попадать в библиотеку.
const copy = (v) => (v && typeof v === 'object' && !(v instanceof Blob) ? structuredClone(v) : v);

export async function api(method, path, body) {
  try { return copy(await core.handle(method, path, copy(body))); }
  catch (e) { throw new Error(e && e.message ? e.message : T('Ошибка')); }
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);

export async function upload(file, onProgress) {
  try { return copy(await core.upload(file, onProgress)); }
  catch (e) { throw new Error(e && e.message ? e.message : T('Ошибка')); }
}

export async function putBlob(path, blob) { await api('PUT', path, blob); }

export const audioUrl = (id) => core.audioUrl(id);
export const coverUrl = (t, small = false) => core.coverUrl(t, small);
// Обложка как есть, ещё не ужатая плеером
export const rawCoverUrl = (t) => core.rawCoverUrl(t);
export const backgroundUrl = (ver) => core.backgroundUrl(ver);
// Готовность данных: библиотека прочитана с диска
export const ready = () => core.init();
