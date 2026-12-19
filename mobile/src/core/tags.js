// Минимальное чтение тегов (ID3, FLAC, MP4) и запись ID3 без внешних библиотек (как pulsar/tags.py).
// Читает из байтов файла: на телефоне файл и так целиком в памяти, когда его добавляют.
import { ascii, concat, decode, find, equal, u32be, u32le, u24be, u64be, u32bytes, utf8 } from './bytes.js';
import { fragmentsDuration } from './fmp4.js';

const BR_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BR_V1_L2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0];
const BR_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

const syncsafe = (b, o = 0) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
const latin = (b, s, e) => decode(b.subarray(s, e), 'latin-1');

// Старые русские mp3 часто хранят cp1251 под видом latin-1
function fixLatin(raw) {
  if (raw.every((c) => c < 0x80)) return decode(raw, 'latin-1');
  const cp = decode(raw, 'windows-1251');
  const letters = [...cp].filter((c) => /\p{L}/u.test(c));
  if (letters.length && letters.filter((c) => c >= 'Ѐ' && c <= 'ӿ').length / letters.length >= 0.6) return cp;
  return decode(raw, 'latin-1');
}

function utf16(raw) {
  if (raw[0] === 0xfe && raw[1] === 0xff) return decode(raw.subarray(2), 'utf-16be');
  if (raw[0] === 0xff && raw[1] === 0xfe) return decode(raw.subarray(2), 'utf-16le');
  return decode(raw, 'utf-16le');
}

function text(b) {
  if (!b.length) return '';
  const enc = b[0], raw = b.subarray(1);
  let s;
  if (enc === 0) {
    const z = raw.indexOf(0);
    s = fixLatin(z >= 0 ? raw.subarray(0, z) : raw);
  } else if (enc === 1) s = utf16(raw);
  else if (enc === 2) s = decode(raw, 'utf-16be');
  else s = decode(raw, 'utf-8');
  return s.split('\x00')[0].trim();
}

// Достаёт картинку из тела APIC/PIC по сигнатуре, не разбирая описание
function image(b) {
  const c = [find(b, [0xff, 0xd8, 0xff], 0, 1500), find(b, [0x89, 0x50, 0x4e, 0x47], 0, 1500)].filter((i) => i >= 0);
  return c.length ? b.slice(Math.min(...c)) : null;
}

// Обратное преобразование «unsynchronisation»: после каждого FF в тег вставлен лишний ноль
function unsync(b) {
  const out = new Uint8Array(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) { out[n++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0) i++; }
  return out.subarray(0, n);
}

function id3(buf, info) {
  const ver = buf[3], flags = buf[5], size = syncsafe(buf, 6);
  let data = buf.subarray(10, 10 + size);
  if (flags & 0x80 && ver < 4) data = unsync(data);  // в 2.2 и 2.3 так закодирован весь тег: без этого обложка читалась битой
  let pos = 0;
  if (flags & 0x40 && ver >= 3 && data.length >= 4) pos = ver === 4 ? syncsafe(data, 0) : u32be(data, 0) + 4;
  const hdr = ver === 2 ? 6 : 10;
  while (pos + hdr <= data.length) {
    let fid, fsz;
    if (ver === 2) { fid = latin(data, pos, pos + 3); fsz = u24be(data, pos + 3); }
    else { fid = latin(data, pos, pos + 4); fsz = ver === 4 ? syncsafe(data, pos + 4) : u32be(data, pos + 4); }
    if (!fid.replace(/\x00/g, '') || fsz <= 0) break;
    let body = data.subarray(pos + hdr, pos + hdr + fsz);
    if (ver === 4) {  // в 2.4 — каждый кадр отдельно, у кадра может быть ещё и поле с длиной
      const ff = data[pos + 9];
      if (ff & 1) body = body.subarray(4);
      if (ff & 2) body = unsync(body);
    }
    pos += hdr + fsz;
    if ((fid === 'TIT2' || fid === 'TT2') && !info.title) info.title = text(body);
    else if ((fid === 'TPE1' || fid === 'TP1') && !info.artist) info.artist = text(body);
    else if ((fid === 'TALB' || fid === 'TAL') && !info.album) info.album = text(body);
    else if ((fid === 'APIC' || fid === 'PIC') && !info.cover) info.cover = image(body);
  }
  return 10 + size;
}

function mp3Duration(file, start, total) {
  const buf = file.subarray(start, start + 8192);
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) continue;
    const b1 = buf[i + 1], b2 = buf[i + 2], b3 = buf[i + 3];
    const ver = (b1 >> 3) & 3;     // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    const layer = (b1 >> 1) & 3;   // 1 = L3, 2 = L2
    const bri = (b2 >> 4) & 15, sri = (b2 >> 2) & 3;
    if (ver === 1 || (layer !== 1 && layer !== 2) || bri === 0 || bri === 15 || sri === 3) continue;
    const sr = SR[ver][sri];
    let br, spf;
    if (ver === 3) { br = (layer === 1 ? BR_V1_L3 : BR_V1_L2)[bri] * 1000; spf = 1152; }
    else { br = BR_V2_L3[bri] * 1000; spf = layer === 1 ? 576 : 1152; }
    const mono = (b3 >> 6) === 3;
    const side = ver === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
    const tag = latin(buf, i + 4 + side, i + 8 + side);
    if ((tag === 'Xing' || tag === 'Info') && buf.length >= i + 4 + side + 12) {
      const fl = u32be(buf, i + 8 + side);
      if (fl & 1) return (u32be(buf, i + 12 + side) * spf) / sr;
    }
    if (latin(buf, i + 36, i + 40) === 'VBRI' && buf.length >= i + 50) return (u32be(buf, i + 46) * spf) / sr;
    if (br) return (Math.max(0, total - i - start) * 8) / br;
    return 0;
  }
  return 0;
}

function flac(buf, info) {
  let p = 4;
  while (p + 4 <= buf.length) {
    const last = buf[p] & 0x80, typ = buf[p] & 0x7f, ln = u24be(buf, p + 1);
    const body = buf.subarray(p + 4, p + 4 + ln);
    p += 4 + ln;
    if (typ === 0 && body.length >= 18) {
      // 20 бит частоты и 36 бит числа сэмплов, считаем без 64-битных операций
      const sr = (body[10] << 12) | (body[11] << 4) | (body[12] >> 4);
      const total = (body[13] & 0x0f) * 4294967296 + u32be(body, 14);
      if (sr) info.duration = total / sr;
    } else if (typ === 4 && body.length >= 8) {
      let q = 4 + u32le(body, 0);
      const n = u32le(body, q);
      q += 4;
      for (let k = 0; k < n; k++) {
        if (q + 4 > body.length) break;
        const cl = u32le(body, q);
        const kv = decode(body.subarray(q + 4, q + 4 + cl), 'utf-8');
        q += 4 + cl;
        const eq = kv.indexOf('=');
        const key = (eq >= 0 ? kv.slice(0, eq) : kv).toUpperCase(), v = eq >= 0 ? kv.slice(eq + 1) : '';
        if (key === 'TITLE' && !info.title) info.title = v.trim();
        else if ((key === 'ARTIST' || key === 'ALBUMARTIST') && !info.artist) info.artist = v.trim();
        else if (key === 'ALBUM' && !info.album) info.album = v.trim();
      }
    } else if (typ === 6 && !info.cover && body.length >= 8) {
      let q = 4;
      const ml = u32be(body, q); q += 4 + ml;
      const dl = u32be(body, q); q += 4 + dl + 16;
      const dn = u32be(body, q);
      if (q + 4 + dn <= body.length) info.cover = body.slice(q + 4, q + 4 + dn);
    }
    if (last) break;
  }
}

const MP4_TEXT = { '\xa9nam': 'title', '\xa9ART': 'artist', '\xa9alb': 'album' };

function mp4Items(buf, start, end, info, depth = 0) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = u32be(buf, pos);
    const name = latin(buf, pos + 4, pos + 8);
    let hdr = 8;
    if (size === 1 && pos + 16 <= end) { size = u64be(buf, pos + 8); hdr = 16; }
    if (size < hdr) break;
    const bs = pos + hdr, be = Math.min(pos + size, end);
    if (['moov', 'udta', 'ilst', 'trak'].includes(name) && depth < 6) mp4Items(buf, bs, be, info, depth + 1);
    else if (name === 'meta' && depth < 6) mp4Items(buf, bs + 4, be, info, depth + 1);
    else if (name === 'mvhd') {
      const ver = buf[bs];
      let ts = 0, du = 0;
      if (ver === 1 && be - bs >= 32) { ts = u32be(buf, bs + 20); du = u64be(buf, bs + 24); }
      else if (be - bs >= 20) { ts = u32be(buf, bs + 12); du = u32be(buf, bs + 16); }
      if (ts && du < 0xffffffff) info.duration = du / ts;   // все единицы — «длина неизвестна»
    } else if (MP4_TEXT[name] || name === 'covr') {
      if (bs + 16 <= be && latin(buf, bs + 4, bs + 8) === 'data') {
        const payload = buf.subarray(bs + 16, be);
        if (name === 'covr') info.cover = info.cover || payload.slice();
        else info[MP4_TEXT[name]] = info[MP4_TEXT[name]] || decode(payload, 'utf-8').trim();
      }
    }
    pos += size;
  }
}

function mp4(buf, info) {
  const total = buf.length;
  let pos = 0;
  while (pos + 8 <= total) {
    let size = u32be(buf, pos);
    const name = latin(buf, pos + 4, pos + 8);
    if (size === 1) size = u64be(buf, pos + 8);
    else if (size === 0) size = total - pos;
    if (size < 8) break;
    if (name === 'moov') {
      mp4Items(buf.subarray(pos, pos + size), 0, Math.min(size, total - pos), info);
      info.duration = Math.max(info.duration, fragmentsDuration(buf));
      break;
    }
    pos += size;
  }
}

// bytes — содержимое файла (Uint8Array), name — имя файла (для mp3 без тегов)
export function readTags(bytes, name = '') {
  const info = { title: '', artist: '', album: '', duration: 0, cover: null };
  try {
    const head = bytes.subarray(0, 12);
    if (latin(head, 0, 3) === 'ID3') {
      const end = id3(bytes, info);
      info.duration = mp3Duration(bytes, end, bytes.length);
    } else if (latin(head, 0, 4) === 'fLaC') flac(bytes, info);
    else if (latin(head, 4, 8) === 'ftyp') mp4(bytes, info);
    else if (name.toLowerCase().endsWith('.mp3')) info.duration = mp3Duration(bytes, 0, bytes.length);
  } catch (e) { /* испорченный файл: что успели прочитать */ }
  return info;
}

// «Артист - Название.mp3» → [артист, название]
export function guessFromName(name) {
  const base = name.split('/').pop();
  const dot = base.lastIndexOf('.');
  const stem = (dot > 0 ? base.slice(0, dot) : base).replace(/_/g, ' ').trim();
  for (const sep of [' - ', ' – ', ' — ']) {
    const i = stem.indexOf(sep);
    if (i >= 0) {
      const a = stem.slice(0, i).trim(), b = stem.slice(i + sep.length).trim();
      if (a && b) return [a, b];
    }
  }
  return ['', stem];
}

// Расширение по содержимому, а не по имени. null — не узнали.
export function sniffExt(b) {
  const s = (a, z) => latin(b, a, z);
  if (s(0, 4) === 'OggS') return latin(b, 0, 200).includes('OpusHead') ? '.opus' : '.ogg';
  if (s(4, 8) === 'ftyp') return '.m4a';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return '.webm';
  if (s(0, 4) === 'fLaC') return '.flac';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WAVE') return '.wav';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return '.aac';   // ADTS: у mp3 в этих битах слой ≠ 0
  if (s(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return '.mp3';
  return null;
}

// Файл начинается с ID3, а за ним не mp3 (старые версии для ПК так сохраняли AAC). Плеер такой файл не открывает.
// Возвращает { skip, ext } или null.
export function foreignBehindId3(b) {
  if (b.length < 10 || latin(b, 0, 3) !== 'ID3') return null;
  const skip = 10 + syncsafe(b, 6) + (b[5] & 0x10 ? 10 : 0);
  if (skip >= b.length) return null;
  const ext = sniffExt(b.subarray(skip, skip + 256));
  return ext && ext !== '.mp3' ? { skip, ext } : null;
}

export const isPng = (data) => !!data && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;

// ID3v2.3: чтобы скачанные файлы выглядели нормально и в других плеерах
export function buildId3(title, artist, album, cover = null) {
  const frame = (fid, body) => concat(ascii(fid), u32bytes(body.length), new Uint8Array(2), body);
  const txt = (s) => {
    const u = new Uint8Array(3 + s.length * 2);
    u[0] = 1; u[1] = 0xff; u[2] = 0xfe;   // UTF-16 с меткой порядка байтов, как s.encode("utf-16") в Python
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); u[3 + i * 2] = c & 255; u[4 + i * 2] = c >> 8; }
    return u;
  };
  const frames = [];
  if (title) frames.push(frame('TIT2', txt(title)));
  if (artist) frames.push(frame('TPE1', txt(artist)));
  if (album) frames.push(frame('TALB', txt(album)));
  if (cover) frames.push(frame('APIC', concat(new Uint8Array([0]), utf8(isPng(cover) ? 'image/png' : 'image/jpeg'), new Uint8Array([0, 3, 0]), cover)));
  if (!frames.length) return new Uint8Array(0);
  const all = concat(...frames), n = all.length;
  return concat(ascii('ID3'), new Uint8Array([3, 0, 0, (n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]), all);
}

export { equal };
