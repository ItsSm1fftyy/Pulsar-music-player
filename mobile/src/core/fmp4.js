// Сборка обычного .m4a из потока HLS в формате fMP4 (init.mp4 + фрагменты data*.m4s).
// SoundCloud у многих треков больше не отдаёт mp3, только AAC такими фрагментами. Склеенные как есть,
// фрагменты играют плохо: без длительности и с медленной перемоткой. Поэтому звук из каждого фрагмента
// дописывается в файл своим блоком mdat, а в конце — moov с полными таблицами сэмплов и тегами (как ID3 у mp3).
// Файл пишется по ходу загрузки: header() → segment(…) для каждого фрагмента → finish(meta).
import { ascii, concat, u32be, u64be, utf8 } from './bytes.js';
import { isPng } from './tags.js';
import { T } from '../i18n/index.js';

export class Mp4Error extends Error {}

const type4 = (b, p) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

function* boxes(b, start, end) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = u32be(b, pos), hdr = 8;
    if (size === 1) { size = u64be(b, pos + 8); hdr = 16; }
    else if (size === 0) size = end - pos;
    if (size < hdr || pos + size > end) throw new Mp4Error(T('испорченный блок ') + type4(b, pos + 4));
    yield { type: type4(b, pos + 4), start: pos, body: pos + hdr, end: pos + size };
    pos += size;
  }
}
const kids = (b, box, type) => [...boxes(b, box.body, box.end)].filter((x) => x.type === type);
const kid = (b, box, type) => kids(b, box, type)[0] || null;
function path(b, box, ...types) {
  for (const t of types) { box = box && kid(b, box, t); }
  return box;
}
const i32 = (b, p) => u32be(b, p) | 0;

// ---------------------------------------------------------------- разбор
function parseInit(b) {
  const root = { body: 0, end: b.length };
  const moov = kid(b, root, 'moov');
  if (!moov) throw new Mp4Error(T('нет заголовка moov'));
  let trak = null;
  for (const t of kids(b, moov, 'trak')) {
    const hdlr = path(b, t, 'mdia', 'hdlr');
    if (hdlr && type4(b, hdlr.body + 8) === 'soun') { trak = t; break; }
  }
  if (!trak) throw new Mp4Error(T('нет звуковой дорожки'));
  const tkhd = kid(b, trak, 'tkhd'), mdhd = path(b, trak, 'mdia', 'mdhd'), stsd = path(b, trak, 'mdia', 'minf', 'stbl', 'stsd');
  if (!tkhd || !mdhd || !stsd) throw new Mp4Error(T('неполный заголовок дорожки'));
  const trackId = u32be(b, tkhd.body + (b[tkhd.body] === 1 ? 20 : 12));
  const v1 = b[mdhd.body] === 1;
  const timescale = u32be(b, mdhd.body + (v1 ? 20 : 12));
  const lang = (b[mdhd.body + (v1 ? 32 : 20)] << 8) | b[mdhd.body + (v1 ? 33 : 21)];
  if (!timescale) throw new Mp4Error(T('нет частоты дорожки'));
  // задержка кодера (priming) из списка правок, если есть
  let mediaTime = 0;
  const elst = path(b, trak, 'edts', 'elst');
  if (elst && u32be(b, elst.body + 4) >= 1) mediaTime = b[elst.body] === 1 ? u64be(b, elst.body + 16) : i32(b, elst.body + 12);
  if (!(mediaTime > 0)) mediaTime = 0;
  const trex = { dur: 0, size: 0 };
  const mvex = kid(b, moov, 'mvex');
  for (const t of mvex ? kids(b, mvex, 'trex') : []) {
    if (u32be(b, t.body + 4) === trackId) { trex.dur = u32be(b, t.body + 12); trex.size = u32be(b, t.body + 16); }
  }
  return { trackId, timescale, lang: lang || 0x55c4, stsd: b.slice(stsd.start, stsd.end), trex, mediaTime };
}

// Фрагмент → куски звука подряд: [{ data, sizes, durs }]
function parseSegment(b, t) {
  const runs = [];
  const root = { body: 0, end: b.length };
  for (const moof of kids(b, root, 'moof')) {
    for (const traf of kids(b, moof, 'traf')) {
      const tfhd = kid(b, traf, 'tfhd');
      if (!tfhd) continue;
      const tf = u32be(b, tfhd.body) & 0xffffff;
      if (u32be(b, tfhd.body + 4) !== t.trackId) continue;
      let p = tfhd.body + 8, base = moof.start, defDur = t.trex.dur, defSize = t.trex.size;
      if (tf & 0x01) { base = u64be(b, p); p += 8; }
      if (tf & 0x02) p += 4;
      if (tf & 0x08) { defDur = u32be(b, p); p += 4; }
      if (tf & 0x10) { defSize = u32be(b, p); p += 4; }
      let next = base;
      for (const trun of kids(b, traf, 'trun')) {
        const rf = u32be(b, trun.body) & 0xffffff;
        const n = u32be(b, trun.body + 4);
        let q = trun.body + 8;
        let start = next;
        if (rf & 0x01) { start = base + i32(b, q); q += 4; }
        if (rf & 0x04) q += 4;
        const sizes = new Array(n), durs = new Array(n);
        let total = 0;
        for (let i = 0; i < n; i++) {
          durs[i] = rf & 0x100 ? u32be(b, (q += 4) - 4) : defDur;
          sizes[i] = rf & 0x200 ? u32be(b, (q += 4) - 4) : defSize;
          if (rf & 0x400) q += 4;
          if (rf & 0x800) q += 4;
          total += sizes[i];
        }
        if (q > trun.end) throw new Mp4Error(T('испорченная таблица сэмплов'));
        if (start < 0 || start + total > b.length) throw new Mp4Error(T('звук за пределами фрагмента'));
        if (n && !durs.every((d) => d > 0)) throw new Mp4Error(T('неизвестная длительность сэмплов'));
        runs.push({ data: b.subarray(start, start + total), sizes, durs });
        next = start + total;
      }
    }
  }
  return runs;
}

// Длительность нарезанного файла: в заголовке её нет, складываем длину всех кусков. 0 — файл обычный или испорчен.
export function fragmentsDuration(b) {
  try {
    const moov = kid(b, { body: 0, end: b.length }, 'moov');
    if (!moov || !kid(b, moov, 'mvex')) return 0;
    const t = parseInit(b);
    let ticks = 0;
    for (const r of parseSegment(b, t)) for (const d of r.durs) ticks += d;
    return ticks / t.timescale;
  } catch (e) { return 0; }
}

// ---------------------------------------------------------------- запись
const u8 = (...v) => new Uint8Array(v);
const u16 = (n) => u8((n >> 8) & 255, n & 255);
const u32 = (n) => u8((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const u64 = (n) => concat(u32(Math.floor(n / 4294967296)), u32(n % 4294967296));
const zeros = (n) => new Uint8Array(n);

function box(type, ...parts) {
  const body = concat(...parts);
  return concat(u32(body.length + 8), ascii(type), body);
}
const full = (type, ver, flags, ...parts) => box(type, u8(ver, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...parts);
const MATRIX = concat(u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000));

function ilst(meta) {
  const item = (name, kind, payload) => box(name, box('data', u32(kind), u32(0), payload));
  const items = [];
  if (meta.title) items.push(item('\xa9nam', 1, utf8(meta.title)));
  if (meta.artist) items.push(item('\xa9ART', 1, utf8(meta.artist)));
  if (meta.album) items.push(item('\xa9alb', 1, utf8(meta.album)));
  if (meta.cover && meta.cover.length) items.push(item('covr', isPng(meta.cover) ? 14 : 13, meta.cover));
  if (!items.length) return new Uint8Array(0);
  const hdlr = full('hdlr', 0, 0, u32(0), ascii('mdir'), ascii('appl'), zeros(9));
  return box('udta', full('meta', 0, 0, hdlr, box('ilst', ...items)));
}

export class M4aWriter {
  constructor(init) {
    try { this.t = parseInit(init); } catch (e) { throw e instanceof Mp4Error ? e : new Mp4Error(e.message); }
    this.pos = 0;
    this.chunks = [];   // [смещение звука в файле, сэмплов]
    this.sizes = [];
    this.durs = [];
  }

  header() {
    const f = box('ftyp', ascii('M4A '), u32(0x200), ascii('M4A '), ascii('mp42'), ascii('isom'));
    this.pos = f.length;
    return f;
  }

  // Звук фрагмента одним блоком mdat: дописывается в конец файла
  segment(bytes) {
    let runs;
    try { runs = parseSegment(bytes, this.t); } catch (e) { throw e instanceof Mp4Error ? e : new Mp4Error(e.message); }
    const out = [];
    for (const r of runs) {
      if (!r.sizes.length) continue;
      const m = concat(u32(r.data.length + 8), ascii('mdat'), r.data);
      this.chunks.push([this.pos + 8, r.sizes.length]);
      this.pos += m.length;
      for (let i = 0; i < r.sizes.length; i++) { this.sizes.push(r.sizes[i]); this.durs.push(r.durs[i]); }
      out.push(m);
    }
    return out.length === 1 ? out[0] : concat(...out);
  }

  get duration() { return this.durs.reduce((a, d) => a + d, 0) / this.t.timescale; }

  // Заголовок moov с таблицами сэмплов и тегами: последний блок файла
  finish(meta = {}) {
    if (!this.sizes.length) throw new Mp4Error(T('в потоке нет звука'));
    const t = this.t, ts = t.timescale;
    const total = this.durs.reduce((a, d) => a + d, 0);
    const shown = Math.max(0, total - t.mediaTime);
    const big = shown > 0xffffffff;
    const dur = (n) => (big ? u64(n) : u32(n));
    const ver = big ? 1 : 0;
    const times = big ? concat(u64(0), u64(0)) : concat(u32(0), u32(0));

    const mvhd = full('mvhd', ver, 0, times, u32(ts), dur(shown), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2));
    const tkhd = full('tkhd', ver, 3, times, u32(1), u32(0), dur(shown), zeros(8), u16(0), u16(0), u16(0x100), u16(0), MATRIX, u32(0), u32(0));
    const edts = t.mediaTime
      ? box('edts', full('elst', ver, 0, u32(1), dur(shown), big ? u64(t.mediaTime) : u32(t.mediaTime), u32(0x10000)))
      : new Uint8Array(0);
    const mdhd = full('mdhd', ver, 0, times, u32(ts), dur(total), u16(t.lang), u16(0));
    const hdlr = full('hdlr', 0, 0, u32(0), ascii('soun'), zeros(12), ascii('SoundHandler\0'));
    const smhd = full('smhd', 0, 0, u16(0), u16(0));
    const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));

    const stts = [];
    for (let i = 0; i < this.durs.length;) {
      let j = i;
      while (j < this.durs.length && this.durs[j] === this.durs[i]) j++;
      stts.push(u32(j - i), u32(this.durs[i]));
      i = j;
    }
    const stsc = [];
    this.chunks.forEach(([, n], i) => { if (i === 0 || this.chunks[i - 1][1] !== n) stsc.push(u32(i + 1), u32(n), u32(1)); });
    const sizes = new Uint8Array(this.sizes.length * 4);
    this.sizes.forEach((s, i) => sizes.set(u32(s), i * 4));
    const wide = this.chunks.some(([o]) => o > 0xffffffff);
    const offs = concat(...this.chunks.map(([o]) => (wide ? u64(o) : u32(o))));

    const stbl = box('stbl', t.stsd,
      full('stts', 0, 0, u32(stts.length / 2), ...stts),
      full('stsc', 0, 0, u32(stsc.length / 3), ...stsc),
      full('stsz', 0, 0, u32(0), u32(this.sizes.length), sizes),
      full(wide ? 'co64' : 'stco', 0, 0, u32(this.chunks.length), offs));
    const trak = box('trak', tkhd, edts, box('mdia', mdhd, hdlr, box('minf', smhd, dinf, stbl)));
    return box('moov', mvhd, trak, ilst(meta));
  }
}
