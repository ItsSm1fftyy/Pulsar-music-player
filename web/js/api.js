// Запросы к локальному серверу.
import { t as T, LANG } from './i18n.js';
// язык уходит серверу с каждым запросом: на нём приходят ошибки и названия загрузок
const HDR = { 'X-Pulsar': '1', 'X-Pulsar-Lang': LANG };
const fail = (text) => Object.assign(new Error(text), { api: true });  // пометка: текст можно показать человеку (см. app.js)

export async function api(method, path, body) {
  const opt = { method, headers: { ...HDR } };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, opt); } catch (e) { throw fail(T('Сервер плеера не отвечает. Запущена ли программа?')); }
  let data = null;
  try { data = await r.json(); } catch (e) { /* пустой ответ */ }
  if (!r.ok) throw fail((data && data.error) || T('Ошибка {n}', { n: r.status }));
  return data;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);

export function upload(file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/upload?name=' + encodeURIComponent(file.name));
    x.setRequestHeader('X-Pulsar', '1'); x.setRequestHeader('X-Pulsar-Lang', LANG);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
    x.onload = () => {
      let d = null; try { d = JSON.parse(x.responseText); } catch (e) { /* */ }
      x.status < 300 ? resolve(d) : reject(fail((d && d.error) || T('Ошибка {n}', { n: x.status })));
    };
    x.onerror = () => reject(fail(T('Сервер плеера не отвечает')));
    x.send(file);
  });
}

export async function putBlob(path, blob) {
  const r = await fetch(path, { method: 'PUT', headers: HDR, body: blob });
  if (!r.ok) throw new Error('cover upload failed');
}

// трекам, которых нет на SoundCloud, звук находится на YouTube (через yt-dlp)
export const YT_SOUND = true;
export const isRemote = (id) => typeof id === 'string' && id.startsWith('sc:');
export const audioUrl = (id) => (isRemote(id) ? `/api/sc/stream/${id.slice(3)}` : `/api/audio/${id}`);
// у трека без скачивания обложка прямо с SoundCloud: маленькая 200×200, крупная 500×500
export const coverUrl = (t, small = false) => (t.remote ? (small ? t.coverRemote : (t.coverRemote || '').replace('-t200x200.', '-t500x500.').replace('=w226-h226', '=w544-h544'))
  : `/api/cover/${t.id}?${small ? 's=1&' : ''}v=${t.cover}`);
