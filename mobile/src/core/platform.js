// Платформа, на которой работает логика плеера: файлы и сеть.
// На телефоне это плагины Capacitor (src/device/capacitor.js), в проверках — Node (test/node-platform.js).
//
// P.fs — файлы в папке данных приложения, пути относительные, через «/»:
//   read(rel) → Uint8Array | null          readText(rel) → string | null
//   write(rel, bytes | string)              append(rel, bytes)
//   remove(rel)  (отсутствующий файл не ошибка)
//   rename(from, to)  (заменяет существующий)
//   exists(rel) → bool                      size(rel) → число байт или -1
//   list(dir) → [имена]                     mkdir(dir)    rmdir(dir)
//
// P.http.request({ url, method, headers, json, type: 'text' | 'json' | 'bytes', timeout })   (json — объект, который уйдёт телом POST)
//   → { status, headers (ключи в нижнем регистре), data, url (адрес после переадресаций) }
//   Ошибки HTTP (4xx, 5xx) не бросает: решает вызывающий. При обрыве связи бросает NetError.
export const P = {
  fs: null,
  http: null,
  // адрес файла из папки данных для <audio>, <img> и CSS
  mediaUrl: (rel) => rel,
};

export function setPlatform(p) { Object.assign(P, p); }

export class NetError extends Error {}

// Ответ сервера с ошибкой: как HTTPError в Python
export class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP Error ${status}`);
    this.status = status;
    this.url = url;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
