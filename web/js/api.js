// Запросы к локальному серверу.
const HDR = { 'X-Pulsar': '1' };

export async function api(method, path, body) {
  const opt = { method, headers: { ...HDR } };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, opt); } catch (e) { throw new Error('Сервер плеера не отвечает. Запущена ли программа?'); }
  let data = null;
  try { data = await r.json(); } catch (e) { /* пустой ответ */ }
  if (!r.ok) throw new Error((data && data.error) || `Ошибка ${r.status}`);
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
    x.setRequestHeader('X-Pulsar', '1');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
    x.onload = () => {
      let d = null; try { d = JSON.parse(x.responseText); } catch (e) { /* */ }
      x.status < 300 ? resolve(d) : reject(new Error((d && d.error) || `Ошибка ${x.status}`));
    };
    x.onerror = () => reject(new Error('Сервер плеера не отвечает'));
    x.send(file);
  });
}

export async function putBlob(path, blob) {
  const r = await fetch(path, { method: 'PUT', headers: HDR, body: blob });
  if (!r.ok) throw new Error('cover upload failed');
}

export const audioUrl = (id) => `/api/audio/${id}`;
export const coverUrl = (t, small = false) => `/api/cover/${t.id}?${small ? 's=1&' : ''}v=${t.cover}`;
