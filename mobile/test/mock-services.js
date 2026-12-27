// Заглушки SoundCloud (сайт + api-v2 + CDN), LRCLIB, NetEase и lyrics.ovh для проверки без интернета.
// Перенос tests/mock_services.py; вместо ffmpeg тестовые файлы собираются здесь же (тихий mp3 из пустых кадров).
import http from 'node:http';

export const CID = { valid: '0123456789abcdef0123456789abcdef' };
export const CTL = { search_fail: false, calls: [] };

// Тишина в mp3: кадры MPEG1 Layer III, 64 кбит/с, 44,1 кГц, моно (по 208 байт, 1152 сэмпла)
export function mp3Frames(seconds) {
  const frame = new Uint8Array(208);
  frame.set([0xff, 0xfb, 0x50, 0xc0]);
  const n = Math.round((seconds * 44100) / 1152);
  const out = new Uint8Array(n * 208);
  for (let i = 0; i < n; i++) out.set(frame, i * 208);
  return out;
}

// Похоже на JPEG ровно настолько, насколько нужно плееру: сигнатура и размер
export function fakeJpeg(size, fill = 0x41) {
  const b = new Uint8Array(size).fill(fill);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  b.set([0xff, 0xd9], size - 2);
  return b;
}

// ---- AAC во фрагментах fMP4, как сейчас отдаёт SoundCloud (init.mp4 + data*.m4s)
const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
function mbox(type, ...parts) {
  const body = Buffer.concat(parts.map((x) => Buffer.from(x)));
  return Buffer.concat([Buffer.from(be32(body.length + 8)), Buffer.from(type, 'latin1'), body]);
}
const fbox = (type, ver, flags, ...parts) => mbox(type, [ver, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);

export function fmp4Init() {
  const esds = fbox('esds', 0, 0, [0x03, 0x19, 0, 1, 0, 0x04, 0x11, 0x40, 0x15, 0, 0, 0, 0, 2, 0x71, 0, 0, 2, 0x71, 0, 0x05, 0x02, 0x12, 0x10, 0x06, 0x01, 0x02]);
  const mp4a = mbox('mp4a', new Uint8Array(6), [0, 1], new Uint8Array(8), [0, 2], [0, 16], new Uint8Array(4), [0xac, 0x44, 0, 0], esds);
  const stbl = mbox('stbl', fbox('stsd', 0, 0, be32(1), mp4a), fbox('stts', 0, 0, be32(0)), fbox('stsc', 0, 0, be32(0)),
    fbox('stsz', 0, 0, be32(0), be32(0)), fbox('stco', 0, 0, be32(0)));
  const minf = mbox('minf', fbox('smhd', 0, 0, [0, 0, 0, 0]), mbox('dinf', fbox('dref', 0, 0, be32(1), fbox('url ', 0, 1))), stbl);
  const mdia = mbox('mdia', fbox('mdhd', 0, 0, be32(0), be32(0), be32(44100), be32(0), [0x55, 0xc4, 0, 0]),
    fbox('hdlr', 0, 0, be32(0), Buffer.from('soun'), new Uint8Array(12), Buffer.from('SoundHandler\0')), minf);
  const tkhd = fbox('tkhd', 0, 3, be32(0), be32(0), be32(1), be32(0), be32(0), new Uint8Array(8), [0, 0, 0, 0, 1, 0, 0, 0], new Uint8Array(36), be32(0), be32(0));
  const mvhd = fbox('mvhd', 0, 0, be32(0), be32(0), be32(1000), be32(0), be32(0x10000), [1, 0], new Uint8Array(10), new Uint8Array(36), new Uint8Array(24), be32(2));
  const mvex = mbox('mvex', fbox('trex', 0, 0, be32(1), be32(1), be32(1024), be32(0), be32(0)));
  return new Uint8Array(Buffer.concat([mbox('ftyp', Buffer.from('iso5'), be32(512), Buffer.from('iso6mp41')), mbox('moov', mvhd, mbox('trak', tkhd, mdia), mvex)]));
}

// Фрагмент: styp + moof (размеры сэмплов в trun, остальное по умолчанию) + mdat. data — «звук» для сверки.
export function fmp4Segment(index, frames) {
  const sizes = Array.from({ length: frames }, (_, i) => 300 + ((i * 7 + index * 13) % 50));
  const data = Buffer.concat(sizes.map((n, i) => Buffer.alloc(n, (index * frames + i) & 255)));
  const moof = (off) => mbox('moof', fbox('mfhd', 0, 0, be32(index + 1)), mbox('traf',
    fbox('tfhd', 0, 0x020028, be32(1), be32(1024), be32(0x02000000)),
    fbox('tfdt', 1, 0, be32(0), be32(index * frames * 1024)),
    fbox('trun', 0, 0x201, be32(frames), be32(off), ...sizes.map(be32))));
  const m = moof(moof(0).length + 8);
  return { bytes: new Uint8Array(Buffer.concat([mbox('styp', Buffer.from('msdh'), be32(0), Buffer.from('msdhmsix')), m, mbox('mdat', data)])), data: new Uint8Array(data) };
}

export const AAC = { init: fmp4Init(), segs: [0, 1, 2].map((i) => fmp4Segment(i, 86)) };

export const FIX = {
  tone: mp3Frames(6),
  seg0: mp3Frames(3),
  seg1: mp3Frames(3),
  cover: fakeJpeg(2000, 0x41),
  big: fakeJpeg(6000, 0x42),
};

function tracksDb(base) {
  const t = (i, title, user, dur, { policy = 'ALLOW', tcs = 'prog', art = true, album = null } = {}) => {
    const media = [];
    if (tcs === 'prog' || tcs === 'both') media.push({ url: `${base}/media/${i}/progressive`, preset: 'mp3_0_1', format: { protocol: 'progressive', mime_type: 'audio/mpeg' } });
    if (tcs === 'hls' || tcs === 'both') media.push({ url: `${base}/media/${i}/hls`, preset: 'mp3_0_1', format: { protocol: 'hls', mime_type: 'audio/mpeg' } });
    if (tcs.startsWith('aac')) {   // как у SoundCloud сейчас: адаптивный плейлист (404) и AAC двух качеств, без mp3
      const aac = 'audio/mp4; codecs="mp4a.40.2"';
      media.push({ url: `${base}/media/${i}/abr`, preset: 'abr_sq', format: { protocol: 'hls', mime_type: 'audio/mpegurl' } });
      media.push({ url: `${base}/media/${i}/aac96`, preset: 'aac_96k', format: { protocol: 'hls', mime_type: aac } });
      media.push({ url: `${base}/media/${i}/aac160`, preset: 'aac_160k', format: { protocol: 'hls', mime_type: aac } });
    }
    return { kind: 'track', id: i, title, user: { username: user, avatar_url: `${base}/art/u${i}-large.jpg` },
      full_duration: dur * 1000, duration: policy !== 'SNIP' ? dur * 1000 : 30000,
      artwork_url: art ? `${base}/art/${i}-large.jpg` : null,
      permalink_url: `https://soundcloud.com/${user.toLowerCase().replace(/ /g, '-')}/track-${i}`,
      playback_count: 1000 * i, policy, track_authorization: `auth${i}`,
      publisher_metadata: album ? { album_title: album } : {}, media: { transcodings: media } };
  };
  return {
    1001: t(1001, 'Neon Rain', 'Aria Vale', 6, { album: 'Night Tapes' }),
    1002: t(1002, 'Ghost Signal - Midnight Drive (Official Video)', 'Label X', 6, { tcs: 'hls' }),
    1003: t(1003, 'Кино - Группа крови', 'kino-archive', 6, { tcs: 'both' }),
    1004: t(1004, 'Preview Only', 'Some Artist', 200, { policy: 'SNIP' }),
    1005: t(1005, 'Blocked Track', 'Some Artist', 100, { policy: 'BLOCK' }),
    1006: t(1006, 'No Stream Neon', 'Aria Vale', 6, { tcs: 'none', art: false }),
    1007: t(1007, 'Velvet Static', 'Mono Tide', 6, { tcs: 'aac', album: 'Low Light' }),
    1008: t(1008, 'Broken Velvet', 'Mono Tide', 6, { tcs: 'aac-broken160' }),
    1009: t(1009, 'Glass Harbour', 'Lumen Drift', 6),
    1010: t(1010, 'Glass Harbour (slowed + reverb)', 'Lumen Drift', 6),
  };
}

export const LRC = [
  { id: 1, trackName: 'Neon Rain', artistName: 'Aria Vale', albumName: 'Night Tapes', duration: 6, instrumental: false,
    plainLyrics: 'Rain on the glass\nNeon in my eyes', syncedLyrics: '[00:00.50] Rain on the glass\n[00:02.00] Neon in my eyes\n[00:04.00] ♪' },
  { id: 2, trackName: 'Midnight Drive', artistName: 'Ghost Signal', albumName: '', duration: 6, instrumental: false,
    plainLyrics: "Drive all night\nDon't look back", syncedLyrics: null },
  { id: 3, trackName: 'Группа крови', artistName: 'Кино', albumName: 'Группа крови', duration: 6, instrumental: false,
    plainLyrics: 'Тёплое место', syncedLyrics: '[00:01.00] Тёплое место\n[00:03.00] Но улицы ждут' },
  { id: 5, trackName: 'Neon Rain', artistName: 'Other Band', albumName: '', duration: 200, instrumental: false,
    plainLyrics: 'WRONG SONG', syncedLyrics: '[00:01.00] WRONG SONG\n[00:05.00] WRONG' },
  { id: 4, trackName: 'Totally Unrelated Song', artistName: 'Nobody', albumName: '', duration: 300, instrumental: false,
    plainLyrics: 'la la', syncedLyrics: '[00:01.00] la la' },
  { id: 6, trackName: 'Instrumental Piece', artistName: 'Nobody', albumName: '', duration: 90, instrumental: true, plainLyrics: null, syncedLyrics: null },
  { id: 7, trackName: 'Silent Page', artistName: 'Nobody', albumName: '', duration: 90, instrumental: false, plainLyrics: '', syncedLyrics: null },
];

const NETEASE = [
  { id: 9001, name: 'Ночной город', artist: 'Тень', ms: 6000, lrc: '[00:00.00] 作词 : Тень\n[00:00.10] 作曲 : Тень\n[00:01.00] Свет фонарей\n[00:03.00] Город не спит' },
  { id: 9002, name: 'Ночной город', artist: 'Чужая группа', ms: 240000, lrc: '[00:01.00] ЧУЖОЙ\n[00:02.00] ТЕКСТ' },
  { id: 9003, name: 'Neon Rain', artist: 'Aria Vale', ms: 6000, lrc: '[00:00.50] NE line one\n[00:02.00] NE line two' },
  // как на настоящем сайте: песня есть, а вместо текста только авторы, фраза «инструментальная музыка» или ничего
  { id: 9004, name: 'Neon Rain', artist: 'Aria Vale', ms: 6000, lrc: '[00:00.00-1] 作词 : Aria Vale\n[00:00.00-1] 作曲 : Aria Vale\n' },
  { id: 9005, name: 'Neon Rain', artist: 'Aria Vale', ms: 6000, lrc: '[99:00.00]纯音乐，请欣赏' },
  { id: 9006, name: 'Neon Rain', artist: 'Aria Vale', ms: 6000, lrc: null },
  { id: 9007, name: 'Neon Rain', artist: 'Aria Vale', ms: 6000, lrc: 'простой текст\nбез таймингов' },
  { id: 9008, name: 'Neon Rain', artist: 'Aria Vale', ms: 6000, code: -460 },   // сайт ограничил запросы
];
const OVH = { 'Тень\u0000Только слова': 'Paroles de la chanson Только слова par Тень\r\nпервая строка\nвторая строка' };

// ---------------------------------------------------------------- YouTube Music и Spotify: только то, что читает плеер
const YT = [   // номер, название, исполнитель, альбом, длина, обычное видео?
  ['AAAAAAAAA01', 'Neon Rain', 'Aria Vale', 'Night Tapes', '0:06', false],
  ['AAAAAAAAA02', 'Midnight Drive (feat. Somebody)', 'Ghost Signal', 'Roads', '0:06', false],
  ['AAAAAAAAA03', 'Лунный кот', 'Нет Такого', 'Крыши', '0:06', false],
  ['AAAAAAAAA04', 'Preview Only', 'Some Artist', 'Label', '3:20', false],
  ['AAAAAAAAA05', 'Mono Tide - Velvet Static [Official Video]', 'mono uploads', '', '0:06', true],
  ['AAAAAAAAA06', 'Glass Harbour (Live)', 'Lumen Drift', 'Live', '0:06', false],
];
const YT_LISTS = { PLlist000001: ['Вечерний список', [0, 1], [2, 3, 0, 5]], OLAK5uy_album: ['', [0, 1], []] };
const SP = { trk001: ['Neon Rain', 'Aria Vale', 6000], trk002: ['Glass Harbour', 'Lumen Drift,\u00a0Mira Kell', 6000], trk003: ['Нигде нет', 'Никто', 6000],
  trk004: ['Группа крови - Remastered 2011', 'Кино', 6000] };
const runs = (text, extra = {}) => ({ runs: text ? [{ text, ...extra }] : [] });
const pics = (url, width = 544) => ({ thumbnails: [{ url, width }] });

function ytRow(i, base, kind = 'search') {
  const [vid, title, artist, album, dur, video] = YT[i];
  const watch = { navigationEndpoint: { watchEndpoint: { videoId: vid, watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: video ? 'MUSIC_VIDEO_TYPE_OMV' : 'MUSIC_VIDEO_TYPE_ATV' } } } } };
  const flex = [runs(title, watch)];
  if (kind === 'search') flex.push({ runs: [artist, ' • ', album, ' • ', dur].filter(Boolean).map((text) => ({ text })) }, runs('12M plays'));
  else if (kind === 'list') flex.push(runs(artist), runs(''));
  else flex.push(runs(''), runs('5M plays'));   // в альбоме исполнитель написан только в шапке
  const row = { flexColumns: flex.map((text) => ({ musicResponsiveListItemFlexColumnRenderer: { text } })), playlistItemData: { videoId: vid },
    thumbnail: { musicThumbnailRenderer: { thumbnail: pics(`${base}/art/yt${i}=w60-h60-l90-rj`, 60) } } };
  if (kind !== 'search') row.fixedColumns = [{ musicResponsiveListItemFixedColumnRenderer: { text: runs(dur) } }];
  return { musicResponsiveListItemRenderer: row };
}

function youtube(p, d, base) {
  if (p === 'search' && (d.params || '').startsWith('EgeK')) {
    return { contents: [{ musicResponsiveListItemRenderer: { flexColumns: ['Вечерний список', 'Мира • 73K views'].map((x) => ({ musicResponsiveListItemFlexColumnRenderer: { text: runs(x) } })),
      navigationEndpoint: { browseEndpoint: { browseId: 'VLPLlist000001' } }, thumbnail: { musicThumbnailRenderer: { thumbnail: pics(base + '/art/ytl=w544-h544') } } } }] };
  }
  if (p === 'search') {
    if (d.continuation === 'more-search') return { onResponseReceivedCommands: [ytRow(4, base), ytRow(0, base)] };
    const words = (d.query || '').toLowerCase().split(/\s+/);
    const rows = YT.flatMap((y, i) => (words.some((w) => `${y[1]} ${y[2]}`.toLowerCase().includes(w)) ? [ytRow(i, base)] : []));
    return { contents: { musicShelfRenderer: { contents: rows, continuations: words.includes('all') ? [{ nextContinuationData: { continuation: 'more-search' } }] : [] } } };
  }
  if (p === 'browse' && d.continuation) return { onResponseReceivedActions: YT_LISTS[d.continuation][2].map((i) => ytRow(i, base, 'list')) };
  if (p === 'browse') {
    const id = d.browseId || '';
    if (id === 'MPREalbum') {
      return { header: { musicResponsiveHeaderRenderer: { title: runs('Night Tapes'), straplineTextOne: runs('Aria Vale'), thumbnail: pics(base + '/art/alb=w544-h544') } },
        contents: { musicShelfRenderer: { contents: [ytRow(0, base, 'album')] } } };
    }
    const l = YT_LISTS[id.slice(2)];
    if (!l) return { contents: {} };
    const out = { contents: { musicPlaylistShelfRenderer: { contents: l[1].map((i) => ytRow(i, base, 'list')) } } };
    if (l[2].length) out.contents.musicPlaylistShelfRenderer.contents.push({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: id.slice(2) } } } });
    if (l[0]) out.header = { musicResponsiveHeaderRenderer: { title: runs(l[0]), thumbnail: pics(base + '/art/ytl=w544-h544') } };
    else out.menu = { browseEndpoint: { browseId: 'MPREalbum' } };
    return out;
  }
  const y = YT.find((x) => x[0] === d.videoId);
  return { contents: y ? [{ playlistPanelVideoRenderer: { videoId: y[0], title: runs(y[1]), lengthText: runs(y[4]), longBylineText: runs(`${y[2]} • ${y[3]} • 2020`), thumbnail: pics(base + '/art/yt=w544-h544') } }] : [] };
}

function spotify(kind, xid, base) {
  const item = (k) => ({ uri: 'spotify:track:' + k, title: SP[k][0], subtitle: SP[k][1], duration: SP[k][2] });
  const art = { image: [{ url: base + '/art/sp-small', maxWidth: 64 }, { url: base + '/art/sp-big', maxWidth: 640 }] };
  let e = null;
  if (kind === 'track' && SP[xid]) e = { name: SP[xid][0], artists: SP[xid][1].split(',').map((a) => ({ name: a.trim() })), duration: SP[xid][2], visualIdentity: art, trackList: [] };
  else if (xid === 'mix1') e = { name: 'Утро', coverArt: { sources: [{ url: base + '/art/sp-big' }] }, trackList: [...['trk001', 'trk002', 'trk003', 'trk004'].map(item), { uri: 'spotify:episode:ep1', title: 'Подкаст', subtitle: 'x', duration: 1 }] };
  else if (xid === 'none1') e = { name: 'Пусто', trackList: [item('trk003')] };
  else if (xid === 'big1') e = { name: 'Большой', trackList: Array.from({ length: 100 }, (_, i) => ({ uri: 'spotify:track:t' + String(i).padStart(5, '0'), title: 'T' + i, subtitle: 'A', duration: 1000 })) };
  else if (xid === 'alb1') e = { name: 'Glass', visualIdentity: art, trackList: [item('trk002')] };
  const pageProps = e ? { state: { data: { entity: e } } } : { status: 404 };
  return `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></html>`;
}

function handler(req, res) {
  const u = new URL(req.url, 'http://x');
  const q = Object.fromEntries(u.searchParams);
  const p = u.pathname;
  const base = `http://${req.headers.host}`;
  CTL.calls.push(p);
  const db = tracksDb(base);
  const out = (code, body, ctype = 'application/json') => {
    const data = body instanceof Uint8Array ? Buffer.from(body) : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(code, { 'Content-Type': ctype, 'Content-Length': data.length });
    res.end(data);
  };
  let m;
  if (req.method === 'POST') {
    let body = '';
    req.on('data', (x) => { body += x; });
    req.on('end', () => (CTL.yt_fail ? out(CTL.yt_fail, {}) : p.startsWith('/youtubei/v1/') ? out(200, youtube(p.split('/').pop(), JSON.parse(body), base)) : out(404, {})));
    return undefined;
  }
  if ((m = /^\/embed\/(\w+)\/(\w+)$/.exec(p))) return out(200, spotify(m[1], m[2], base), 'text/html');
  // ---- сайт
  if (p === '/') return out(200, '<html><script crossorigin src="/assets/a.js"></script><script crossorigin src="/assets/b.js"></script></html>', 'text/html');
  if (p === '/assets/a.js') return out(200, 'var x=1;', 'application/javascript');
  if (p === '/assets/b.js') return out(200, `var e={api:"x",client_id:"${CID.valid}",z:1};`, 'application/javascript');
  // ---- CDN и обложки
  if (p.startsWith('/art/')) return out(200, p.includes('t500x500') ? FIX.big : FIX.cover, 'image/jpeg');
  if (/^\/cdn\/\d+\.mp3$/.test(p)) {
    if (CTL.cut > 0) {   // обрыв: обещан весь файл, отдана половина, дальше пусто
      const from = Number((/bytes=(\d+)/.exec(req.headers.range || '') || [])[1] || 0), half = FIX.tone.length >> 1;
      const part = from < half ? FIX.tone.subarray(from, half) : new Uint8Array(0);
      res.writeHead(206, { 'Content-Type': 'audio/mpeg', 'Content-Range': `bytes ${from}-${from + Math.max(0, part.length - 1)}/${FIX.tone.length}`, 'Content-Length': part.length });
      if (!part.length) CTL.cut -= 1;
      return res.end(part);
    }
    return out(200, FIX.tone, 'audio/mpeg');
  }
  if (/^\/cdn\/\d+\.m3u8$/.test(p)) return out(200, '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:3,\n/cdn/seg0.mp3\n#EXTINF:3,\n/cdn/seg1.mp3\n#EXT-X-ENDLIST\n', 'application/vnd.apple.mpegurl');
  if ((m = /^\/cdn\/seg(\d)\.mp3$/.exec(p))) return out(200, FIX['seg' + m[1]], 'audio/mpeg');
  if ((m = /^\/cdn\/(\d+)\/(aac96|aac160)\/index\.m3u8$/.exec(p))) {
    const segs = AAC.segs.map((x, i) => `#EXTINF:2.0,\nseg${i}.m4s?sig=abc`).join('\n');
    return out(200, `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:2\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MAP:URI="${base}/cdn/${m[1]}/${m[2]}/init.mp4?sig=abc"\n${segs}\n#EXT-X-ENDLIST\n`, 'application/vnd.apple.mpegurl');
  }
  if ((m = /^\/cdn\/(\d+)\/(aac96|aac160)\/init\.mp4$/.exec(p))) {
    if (m[1] === '1008' && m[2] === 'aac160') return out(200, new Uint8Array(400).fill(7), 'video/mp4');   // испорченный заголовок
    return out(200, AAC.init, 'video/mp4');
  }
  if ((m = /^\/cdn\/(\d+)\/(aac96|aac160)\/seg(\d)\.m4s$/.exec(p))) return out(200, AAC.segs[Number(m[3])].bytes, 'video/iso.segment');
  // ---- LRCLIB
  if ((m = /^\/api\/get\/(\d+)$/.exec(p))) {
    const c = LRC.find((x) => x.id === Number(m[1]));
    return c ? out(200, c) : out(404, { code: 404, name: 'NotFound' });
  }
  if (p === '/api/get') {
    const c = LRC.find((x) => x.trackName.toLowerCase() === (q.track_name || '').toLowerCase() && x.artistName.toLowerCase() === (q.artist_name || '').toLowerCase());
    return c ? out(200, c) : out(404, { code: 404, name: 'NotFound' });
  }
  if (p === '/api/search') {
    const tn = (q.track_name || '').toLowerCase(), qq = (q.q || '').toLowerCase();
    let rows = LRC.filter((c) => { const name = c.trackName.toLowerCase(); return (tn && (tn.includes(name) || name.includes(tn))) || (qq && (qq.includes(name) || name.includes(qq))); });
    if (tn === 'unrelated') rows = [LRC[3]];
    return out(200, rows);
  }
  // ---- NetEase и lyrics.ovh
  if (p === '/api/search/get') {
    const qq = (q.s || '').toLowerCase();
    const rows = NETEASE.filter((n) => qq.includes(n.name.toLowerCase()));
    return out(200, { code: 200, result: { songs: rows.map((n) => ({ id: n.id, name: n.name, artists: [{ name: n.artist }], album: { name: '' }, duration: n.ms })), songCount: rows.length } });
  }
  if (p === '/api/song/lyric') {
    const n = NETEASE.find((x) => String(x.id) === q.id);
    if (n && n.code) return out(200, { code: n.code, msg: 'Cheating' });
    if (n && n.lrc === null) return out(200, { code: 200, uncollected: true, lrc: { lyric: '' } });
    return out(200, n ? { code: 200, lrc: { lyric: n.lrc } } : { code: 200, nolyric: true });
  }
  if ((m = /^\/v1\/([^/]+)\/([^/]+)$/.exec(p))) {
    const key = decodeURIComponent(m[1]) + '\u0000' + decodeURIComponent(m[2]);
    return OVH[key] ? out(200, { lyrics: OVH[key] }) : out(404, { error: 'No lyrics found' });
  }
  // ---- SoundCloud API
  if (/^\/(search|resolve|tracks|users|media|stream|playlists)/.test(p)) {
    if (q.client_id !== CID.valid) return out(401, { error: 'bad client_id' });
    if (p === '/search/tracks') {
      if (CTL.search_fail) return out(500, { error: 'boom' });
      const words = (q.q || '').toLowerCase().split(/\s+/).filter(Boolean);
      const hits = Object.values(db).filter((t) => words.some((w) => (t.title + ' ' + t.user.username).toLowerCase().includes(w)));
      const off = Number(q.offset || 0), lim = Number(q.limit || 20);
      return out(200, { collection: hits.slice(off, off + lim), next_href: null });
    }
    if (p === '/resolve') {
      const url = q.url;
      if (url.endsWith('/sets/my-set')) {
        return out(200, { kind: 'playlist', title: 'My Set', artwork_url: `${base}/art/1001-large.jpg`,
          tracks: [db[1001], { id: 1002, kind: 'track' }, { id: 1003, kind: 'track' }, { id: 1004, kind: 'track' }, { id: 1005, kind: 'track' }] });
      }
      if (url.endsWith('/aria-vale')) return out(200, { kind: 'user', id: 777, username: 'Aria Vale', avatar_url: '' });
      const mm = /track-(\d+)$/.exec(url);
      if (mm && db[mm[1]]) return out(200, db[mm[1]]);
      return out(404, { error: 'nf' });
    }
    if (p === '/tracks') return out(200, (q.ids || '').split(',').filter(Boolean).map(Number).filter((i) => db[i]).map((i) => db[i]));
    if ((m = /^\/tracks\/(\d+)$/.exec(p))) return db[m[1]] ? out(200, db[m[1]]) : out(404, {});
    if ((m = /^\/users\/777\/(tracks|likes)$/.exec(p))) {
      const items = m[1] === 'likes' ? [{ kind: 'like', track: db[1002] }] : [db[1001], db[1003]];
      return out(200, { collection: items, next_href: null });
    }
    // ---- профиль исполнителя, похожее, плейлисты (версия 1.2)
    if (/^\/tracks\/\d+\/related$/.test(p)) return out(200, { collection: [db[1003], db[1004], db[1005], db[1007]], next_href: null });
    const user = { kind: 'user', id: 777, username: 'Aria Vale', permalink_url: 'https://soundcloud.com/aria-vale', avatar_url: `${base}/art/u-large.jpg`, followers_count: 1200, track_count: 2, playlist_count: 1, verified: true, description: 'bio' };
    const set = (id, title, extra) => ({ kind: 'playlist', id, title, user, track_count: 2, duration: 12000, artwork_url: `${base}/art/1001-large.jpg`, permalink_url: `https://soundcloud.com/aria-vale/sets/${id}`, tracks: [db[1001], { id: 1003, kind: 'track' }], ...extra });
    if (p === '/search/users') return out(200, { collection: [user], next_href: null });
    if (p === '/users/777') return out(200, user);
    if (p === '/users/777/toptracks') return out(200, { collection: [db[1003], db[1001]], next_href: null });
    if (p === '/users/777/albums') return out(200, { collection: [set(51, 'Night Tapes', { set_type: 'album', is_album: true })], next_href: null });
    if (p === '/users/777/playlists_without_albums') return out(200, { collection: [set(52, 'Mix')], next_href: null });
    if (p === '/users/777/relatedartists') return out(200, { collection: [{ ...user, id: 778, username: 'Mono Tide' }], next_href: null });
    if (p === '/stream/users/777/reposts') return out(200, { collection: [{ type: 'track-repost', track: db[1002] }, { type: 'playlist-repost', playlist: set(53, 'Repost set') }], next_href: null });
    if ((m = /^\/playlists\/(\d+)$/.exec(p))) return m[1] === '52' ? out(200, set(52, 'Mix')) : out(404, {});
    if ((m = /^\/media\/(\d+)\/(progressive|hls|abr|aac96|aac160)$/.exec(p))) {
      if (q.track_authorization !== `auth${m[1]}`) return out(401, { error: 'auth' });
      if (m[2] === 'abr') return out(404, { error: 'nf' });
      if (m[2].startsWith('aac')) return out(200, { url: `${base}/cdn/${m[1]}/${m[2]}/index.m3u8` });
      return out(200, { url: `${base}/cdn/${m[1]}.${m[2] === 'progressive' ? 'mp3' : 'm3u8'}` });
    }
  }
  return out(404, { error: 'unknown ' + p });
}

export function start() {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${srv.address().port}`, srv }));
  });
}
