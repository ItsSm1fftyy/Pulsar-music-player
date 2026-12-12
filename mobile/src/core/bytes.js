// Работа с байтами: base64 (так данные идут через мост Capacitor), склейка, поиск, текст.

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Int16Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) B64_INDEX[B64.charCodeAt(i)] = i;

export function toBase64(u8) {
  if (typeof u8.toBase64 === 'function') return u8.toBase64();
  let out = '';
  const n = u8.length;
  let i = 0;
  const parts = [];
  for (; i + 2 < n; i += 3) {
    const v = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
    out += B64[v >> 18] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + B64[v & 63];
    if (out.length > 65536) { parts.push(out); out = ''; }
  }
  if (i < n) {
    const v = (u8[i] << 16) | ((i + 1 < n ? u8[i + 1] : 0) << 8);
    out += B64[v >> 18] + B64[(v >> 12) & 63] + (i + 1 < n ? B64[(v >> 6) & 63] : '=') + '=';
  }
  parts.push(out);
  return parts.join('');
}

export function fromBase64(s) {
  s = String(s || '').replace(/[\s]/g, '');
  if (typeof Uint8Array.fromBase64 === 'function') {
    try { return Uint8Array.fromBase64(s); } catch (e) { /* ниже ручной разбор */ }
  }
  const clean = s.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0, buf = 0, bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i);
    const v = c < 128 ? B64_INDEX[c] : -1;
    if (v < 0) continue;
    buf = (buf << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (buf >> bits) & 255; }
  }
  return o === out.length ? out : out.subarray(0, o);
}

export function concat(...parts) {
  const list = parts.filter(Boolean);
  const n = list.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of list) { out.set(p, o); o += p.length; }
  return out;
}

export const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);

// Позиция последовательности needle в hay[start:end] (как bytes.find в Python), иначе -1
export function find(hay, needle, start = 0, end = hay.length) {
  end = Math.min(end, hay.length);
  outer: for (let i = Math.max(0, start); i + needle.length <= end; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

export function equal(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const enc = new TextEncoder();
export const utf8 = (s) => enc.encode(s);

const decoders = {};
export function decode(bytes, codec = 'utf-8') {
  if (codec === 'latin-1') {  // ISO-8859-1 в точности, а не windows-1252, как у TextDecoder('latin1')
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return s;
  }
  if (!decoders[codec]) decoders[codec] = new TextDecoder(codec, { fatal: false });
  return decoders[codec].decode(bytes);
}

export function u32be(b, o) { return ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]); }
export function u32le(b, o) { return ((b[o + 3] << 24) >>> 0) + ((b[o + 2] << 16) | (b[o + 1] << 8) | b[o]); }
export function u24be(b, o) { return (b[o] << 16) | (b[o + 1] << 8) | b[o + 2]; }
// 64-битное целое как число (точно до 2^53, для размеров и длительностей хватает)
export function u64be(b, o) { return u32be(b, o) * 4294967296 + u32be(b, o + 4); }

export function u32bytes(n) { return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]); }
