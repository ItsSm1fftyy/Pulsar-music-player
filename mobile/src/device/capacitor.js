// Платформа на телефоне: файлы — в папке приложения (Android/data/app.pulsar.player/files),
// сеть — через нативный HTTP Capacitor (без ограничений CORS и со своим User-Agent).
// Файлы для <audio>, <img> и fetch отдаёт MainActivity по адресу /_media/… (с поддержкой перемотки).
import { CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { NetError } from '../core/platform.js';
import { toBase64, fromBase64 } from '../core/bytes.js';
import { T } from '../i18n/index.js';

const DIR = Directory.External;
const CHUNK = 3 << 20;   // крупные данные пишем частями: через мост они идут строкой base64

const opt = (path, extra) => ({ path, directory: DIR, ...extra });
const quiet = (p) => p.then(() => true, () => false);

export const mediaUrl = (rel) => `${location.origin}/_media/${rel.split('/').map(encodeURIComponent).join('/')}`;

async function writeBytes(rel, bytes, append) {
  if (!bytes.length && !append) {
    await Filesystem.writeFile(opt(rel, { data: '', encoding: Encoding.UTF8, recursive: true }));
    return;
  }
  for (let o = 0; o < bytes.length; o += CHUNK) {
    const data = toBase64(bytes.subarray(o, o + CHUNK));
    if (o === 0 && !append) await Filesystem.writeFile(opt(rel, { data, recursive: true }));
    else await Filesystem.appendFile(opt(rel, { data }));
  }
}

const fs = {
  async read(rel) {
    // двоичные файлы быстрее читать через /_media/: без перевода в base64
    try {
      const r = await fetch(mediaUrl(rel), { cache: 'no-store' });
      if (r.status === 404) return null;
      if (r.ok) return new Uint8Array(await r.arrayBuffer());
    } catch (e) { /* ниже запасной путь */ }
    try { return fromBase64((await Filesystem.readFile(opt(rel))).data); } catch (e) { return null; }
  },
  async readText(rel) {
    try { return (await Filesystem.readFile(opt(rel, { encoding: Encoding.UTF8 }))).data; } catch (e) { return null; }
  },
  async write(rel, data) {
    if (typeof data === 'string') await Filesystem.writeFile(opt(rel, { data, encoding: Encoding.UTF8, recursive: true }));
    else await writeBytes(rel, data, false);
  },
  async append(rel, data) {
    if (typeof data === 'string') await Filesystem.appendFile(opt(rel, { data, encoding: Encoding.UTF8 }));
    else if (data.length) await writeBytes(rel, data, true);
  },
  async remove(rel) { await quiet(Filesystem.deleteFile(opt(rel))); },
  async rename(from, to) {
    // замена существующего файла: сначала убираем его (DB и настройки при сбое возьмут копию .tmp)
    await quiet(Filesystem.deleteFile(opt(to)));
    await Filesystem.rename({ from, to, directory: DIR, toDirectory: DIR });
  },
  exists: (rel) => quiet(Filesystem.stat(opt(rel))),
  async size(rel) { try { return (await Filesystem.stat(opt(rel))).size; } catch (e) { return -1; } },
  async list(dir) { try { return (await Filesystem.readdir(opt(dir))).files.map((f) => (typeof f === 'string' ? f : f.name)); } catch (e) { return []; } },
  async mkdir(dir) { if (!(await fs.exists(dir))) await quiet(Filesystem.mkdir(opt(dir, { recursive: true }))); },
  async rmdir(dir) { await quiet(Filesystem.rmdir(opt(dir, { recursive: true }))); },
};

// Сообщения Java о сбоях сети переводим на человеческий язык
function netMessage(e) {
  const m = (e && e.message) || String(e);
  if (/Unable to resolve host|UnknownHost|No address associated/i.test(m)) return T('нет интернета (адрес сервера не находится)');
  if (/timed? ?out/i.test(m)) return T('сервер долго не отвечает');
  if (/Failed to connect|Connection refused|Network is unreachable|ENETUNREACH|ECONNREFUSED/i.test(m)) return T('нет соединения с сервером');
  if (/reset|abort|unexpected end of stream|closed/i.test(m)) return T('соединение оборвалось');
  return m;
}

const http = {
  async request({ url, method = 'GET', headers = {}, json, type = 'text', timeout = 25000 }) {
    let r;
    try {
      r = await CapacitorHttp.request({ url, method, headers, ...(json ? { data: json } : {}), responseType: type === 'bytes' ? 'arraybuffer' : type === 'json' ? 'json' : 'text',
        connectTimeout: Math.min(timeout, 15000), readTimeout: timeout });
    } catch (e) { throw new NetError(netMessage(e)); }
    const h = {};
    for (const [k, v] of Object.entries(r.headers || {})) h[k.toLowerCase()] = v;
    let data = r.data;
    if (type === 'bytes') data = typeof data === 'string' ? fromBase64(data) : new Uint8Array(data || []);
    else if (type === 'json') { if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { /* оставляем текст */ } } }
    else if (typeof data !== 'string') data = data == null ? '' : JSON.stringify(data);   // JSON Capacitor разбирает сам
    return { status: r.status, headers: h, data, url: r.url || url };
  },
};

export const capacitorPlatform = () => ({ fs, http, mediaUrl });
