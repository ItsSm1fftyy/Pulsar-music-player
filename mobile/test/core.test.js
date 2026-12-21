// Сквозная проверка логики плеера на заглушках: npm test
// Перенос tests/test_integration.py. Проверки защиты HTTP-сервера, отдачи файлов по Range, yt-dlp и сканирования
// папки здесь не нужны: на телефоне нет сервера, файлы отдаёт Android, а yt-dlp и пути к папкам недоступны.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { setPlatform } from '../src/core/platform.js';
import { configure, MUSIC } from '../src/core/config.js';
import { handle, upload, app, audioUrl, coverUrl, previewUrl, wallpaperUrl } from '../src/core/server.js';
import * as ly from '../src/core/lyrics.js';
import * as tags from '../src/core/tags.js';
import * as ms from './mock-services.js';
import { nodePlatform } from './node-platform.js';
import { concat, ascii, equal } from '../src/core/bytes.js';
import * as sc from '../src/core/sc.js';
import { Jobs } from '../src/core/jobs.js';
import { DB } from '../src/core/db.js';
import { Settings } from '../src/core/settings.js';

const fails = [];
function check(name, cond, extra = '') {
  console.log((cond ? '  ok   ' : '  FAIL ') + name + (extra && !cond ? ' — ' + JSON.stringify(extra).slice(0, 400) : ''));
  if (!cond) fails.push(name);
}

async function call(method, p, body) {
  try { return [200, await handle(method, p, body)]; } catch (e) { return [e.code || 500, { error: e.message }]; }
}
const state = async () => (await call('GET', '/api/state'))[1];
async function waitJobs() {
  assert.ok(await app.jobs.idle(40000), 'задачи не закончились за 40 с');
  return app.jobs.views();
}
const enc = encodeURIComponent;

// Сэмплы .m4a по его таблицам (stsc/stsz/stco) — независимо от кода, который файл собирал
function m4aSamples(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const find = (s, e, type) => {
    for (let p = s; p + 8 <= e;) {
      const size = dv.getUint32(p);
      if (String.fromCharCode(...b.subarray(p + 4, p + 8)) === type) return [p + 8, p + size];
      if (size < 8) return null;
      p += size;
    }
    return null;
  };
  const stbl = ['moov', 'trak', 'mdia', 'minf', 'stbl'].reduce((r, t) => r && find(r[0], r[1], t), [0, b.length]);
  const [sz] = find(...stbl, 'stsz'), [co] = find(...stbl, 'stco'), [sc_] = find(...stbl, 'stsc');
  const n = dv.getUint32(sz + 8), sizes = Array.from({ length: n }, (_, i) => dv.getUint32(sz + 12 + i * 4));
  const nc = dv.getUint32(co + 4), offs = Array.from({ length: nc }, (_, i) => dv.getUint32(co + 8 + i * 4));
  const ents = Array.from({ length: dv.getUint32(sc_ + 4) }, (_, i) => [dv.getUint32(sc_ + 8 + i * 12), dv.getUint32(sc_ + 12 + i * 12)]);
  const parts = [];
  let si = 0;
  for (let c = 0; c < nc; c++) {
    let per = 0;
    for (const [first, spc] of ents) if (c + 1 >= first) per = spc;
    for (let k = 0, off = offs[c]; k < per; k++) { parts.push(b.subarray(off, off + sizes[si])); off += sizes[si]; si++; }
  }
  return { count: n, bytes: concat(...parts) };
}

// ---- тестовые файлы с тегами (вместо ffmpeg)
function le32(n) { return new Uint8Array([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]); }
function be32(n) { return new Uint8Array([(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255]); }
function flacFile(title, artist, seconds) {
  const sr = 44100n, total = BigInt(seconds) * sr;
  const v = (sr << 44n) | (1n << 41n) | (15n << 36n) | total;   // 2 канала, 16 бит
  const info = new Uint8Array(34);
  for (let i = 0; i < 8; i++) info[10 + i] = Number((v >> BigInt(56 - i * 8)) & 255n);
  const comments = [`TITLE=${title}`, `ARTIST=${artist}`].map((s) => new TextEncoder().encode(s));
  const vendor = ascii('test');
  const vc = concat(le32(vendor.length), vendor, le32(comments.length), ...comments.flatMap((c) => [le32(c.length), c]));
  const hdr = (type, len, last) => new Uint8Array([(last ? 0x80 : 0) | type, (len >> 16) & 255, (len >> 8) & 255, len & 255]);
  return concat(ascii('fLaC'), hdr(0, 34, false), info, hdr(4, vc.length, true), vc, new Uint8Array(100));
}
function box(name, ...parts) { const body = concat(...parts); return concat(be32(body.length + 8), ascii(name), body); }
function m4aFile(title, seconds) {
  const mvhd = box('mvhd', new Uint8Array(12), be32(1000), be32(seconds * 1000), new Uint8Array(80));
  const nam = box('\xa9nam', box('data', be32(1), be32(0), new TextEncoder().encode(title)));
  const meta = box('meta', new Uint8Array(4), box('ilst', nam));
  return concat(box('ftyp', ascii('M4A '), be32(0)), box('moov', mvhd, box('udta', meta)), box('mdat', new Uint8Array(500)));
}

test('логика плеера на заглушках', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pulsar-test-'));
  const { base, srv } = await ms.start();
  configure({ SC_SITE: base, SC_API: base, LRC_BASE: base, NETEASE_BASE: base, OVH_BASE: base });
  setPlatform(nodePlatform(path.join(tmp, 'data')));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  try {
    console.log('== базовое');
    let [s, d] = await call('GET', '/api/ping');
    check('ping', d.app === 'pulsar');
    check('state пуст', (await state()).tracks.length === 0);
    [s] = await call('GET', '/api/nothing');
    check('неизвестный адрес → 404', s === 404);

    console.log('== поиск SoundCloud');
    [s, d] = await call('GET', '/api/sc/search?q=' + enc('neon'));
    const res = d.results || [];
    check('поиск вернул результаты', s === 200 && res.length >= 1, d);
    check('в результатах есть Neon Rain', res.some((r) => r.title === 'Neon Rain'));
    check('заблокированный трек скрыт', !res.some((r) => r.sc_id === '1005'));
    [s, d] = await call('GET', '/api/sc/search?q=ghost');
    const g = d.results[0];
    check('«Артист - Название» разобрано', g.artist === 'Ghost Signal' && g.title.startsWith('Midnight Drive'), g);

    console.log('== добавление трека (+ текст)');
    [s, d] = await call('POST', '/api/sc/add', { sc_id: '1001', title: 'Neon Rain', artist: 'Aria Vale', cover: res[0].cover });
    check('job создан', s === 200 && 'job' in d);
    let jobs = await waitJobs();
    let st = await state();
    const tr = st.tracks.filter((t) => t.title === 'Neon Rain');
    check('трек в библиотеке', tr.length === 1, jobs);
    if (tr.length) {
      const t = tr[0];
      check('обложка оптимизирована (cover=3)', t.cover === 3);
      check('текст синхронизированный', t.lyrics === 'synced', t);
      check('длительность ≈ 6с', Math.abs(t.duration - 6) < 0.5, t.duration);
      const file = app.db.tracks.get(t.id).file;
      const full = await fs.readFile(path.join(tmp, 'data', MUSIC, file));
      check('аудио скачано', full.length > 5000, full.length);
      const tg = tags.readTags(new Uint8Array(full), file);
      check('ID3 записан в файл', tg.title === 'Neon Rain' && tg.artist === 'Aria Vale' && tg.album === 'Night Tapes', { ...tg, cover: !!tg.cover });
      check('обложка внутри mp3', !!tg.cover);
      check('адрес аудио указывает на файл', audioUrl(t.id) === `media://${MUSIC}/${file}`, audioUrl(t.id));
      check('адрес маленькой обложки', coverUrl(t, true) === `media://covers/${t.id}_s.jpg?v=3`, coverUrl(t, true));
      const small = await fs.readFile(path.join(tmp, 'data', 'covers', `${t.id}_s.jpg`));
      const big = await fs.readFile(path.join(tmp, 'data', 'covers', `${t.id}.jpg`));
      check('маленькая обложка меньше крупной', small[0] === 0xff && small[1] === 0xd8 && small.length < big.length);
      [s, d] = await call('GET', `/api/lyrics/${t.id}`);
      check('тексты читаются', d.kind === 'synced' && d.text.includes('Rain on the glass'));
      await call('POST', '/api/sc/add', { sc_id: '1001', title: 'Neon Rain' });
      await waitJobs();
      check('повторное добавление не дублирует', (await state()).tracks.filter((x) => x.title === 'Neon Rain').length === 1);
    }

    console.log('== быстрое добавление (HLS-only, текст без таймингов)');
    [s, d] = await call('POST', '/api/sc/quickadd', { q: 'ghost signal midnight' });
    check('quickadd ok', s === 200 && d.title.startsWith('Midnight Drive'), d);
    jobs = await waitJobs();
    const t2 = (await state()).tracks.filter((t) => t.title.startsWith('Midnight Drive'));
    check('HLS скачан', t2.length === 1, jobs);
    if (t2.length) {
      check('plain-текст найден', t2[0].lyrics === 'plain', t2[0]);
      check('обложки нет → cover=3 из аватара', [0, 3].includes(t2[0].cover));
      check('длительность HLS ≈ 6с', Math.abs(t2[0].duration - 6) < 0.6, t2[0].duration);
      const f = await fs.readFile(path.join(tmp, 'data', MUSIC, app.db.tracks.get(t2[0].id).file));
      check('HLS: оба сегмента склеены', f.length >= ms.FIX.seg0.length + ms.FIX.seg1.length, f.length);
    }

    console.log('== импорт плейлиста');
    [s, d] = await call('GET', '/api/sc/lookup?url=' + enc('https://soundcloud.com/aria-vale/sets/my-set'));
    check('lookup плейлиста', s === 200 && d.kind === 'playlist' && d.count === 4 && d.title === 'My Set', d);
    check('lookup помечает известные', d.known === 2, d);
    await call('POST', '/api/sc/import', { url: 'https://soundcloud.com/aria-vale/sets/my-set' });
    jobs = await waitJobs();
    st = await state();
    const pl = st.playlists.filter((p) => p.name === 'My Set');
    check('плейлист создан', pl.length === 1, jobs);
    if (pl.length) {
      const titles = pl[0].tracks.map((i) => st.tracks.find((t) => t.id === i).title);
      check('порядок сохранён, дубли не задвоены (4 трека)', titles.length === 4 && titles[0] === 'Neon Rain' && titles[3] === 'Preview Only', titles);
      const nPl = st.playlists.length;
      await call('POST', '/api/sc/import', { url: 'https://soundcloud.com/aria-vale/sets/my-set', playlist_id: pl[0].id });
      await waitJobs();
      const st2 = await state();
      const again = st2.playlists.filter((p) => p.name === 'My Set');
      check('«Обновить из SoundCloud» не создаёт новый плейлист и не дублирует треки',
        st2.playlists.length === nPl && again.length === 1 && again[0].tracks.length === 4 && st2.tracks.length === st.tracks.length, again);
    }
    check('SNIP-трек добавлен', st.tracks.some((t) => t.title === 'Preview Only'));
    check('кириллица в названии', st.tracks.some((t) => t.title === 'Группа крови' && t.artist === 'Кино'));
    const kino = st.tracks.find((t) => t.title === 'Группа крови');
    check('текст для кириллицы', kino && kino.lyrics === 'synced', kino);
    [s, d] = await call('GET', '/api/sc/lookup?url=' + enc('https://soundcloud.com/aria-vale/likes'));
    check('лайки пользователя', s === 200 && d.count === 1, d);
    [s, d] = await call('GET', '/api/sc/lookup?url=' + enc('https://soundcloud.com/aria-vale'));
    check('треки пользователя', s === 200 && d.count === 2, d);
    [s, d] = await call('GET', '/api/sc/lookup?url=' + enc('https://soundcloud.com/aria-vale/track-1001'));
    check('ссылка на один трек', s === 200 && d.kind === 'track' && d.count === 1, d);

    console.log('== ротация client_id');
    ms.CID.valid = 'fedcba9876543210fedcba9876543210';
    [s, d] = await call('GET', '/api/sc/search?q=kino');
    check('ключ обновился сам', s === 200 && d.results.length >= 1, d);

    console.log('== ошибки SoundCloud');
    [s, d] = await call('POST', '/api/sc/add', { sc_id: '1006', title: 'No Stream Neon', artist: 'Aria Vale', url: 'https://soundcloud.com/aria-vale/track-1006' });
    jobs = await waitJobs();
    const j6 = jobs.find((j) => j.id === d.job);
    check('трек без потока: понятная ошибка, а не падение', j6 && j6.state === 'error' && j6.error.includes('нет доступного потока'), j6);
    check('трек без потока не попал в библиотеку', !(await state()).tracks.some((t) => t.title === 'No Stream Neon'));
    ms.CTL.search_fail = true;
    [s, d] = await call('GET', '/api/sc/search?q=anything');
    check('поиск упал → ошибка 502 с текстом', s === 502 && d.error.includes('500'), [s, d]);
    ms.CTL.search_fail = false;

    console.log('== AAC вместо mp3 (фрагменты fMP4 → .m4a)');
    const order = sc.plan([
      { protocol: 'hls', mime: 'audio/mpegurl', preset: 'abr_sq' }, { protocol: 'hls', mime: 'audio/mp4; codecs="mp4a.40.2"', preset: 'aac_96k' },
      { protocol: 'hls', mime: 'audio/mp4; codecs="mp4a.40.2"', preset: 'aac_160k' }, { protocol: 'hls', mime: 'audio/ogg; codecs="opus"', preset: 'opus_0_0' },
      { protocol: 'hls', mime: 'audio/mpeg', preset: 'mp3_0_1' }, { protocol: 'progressive', mime: 'audio/mpeg', preset: 'mp3_0_1' }]).map((t) => t.protocol + ':' + t.preset);
    check('порядок потоков: mp3, затем AAC от лучшего; адаптивный и opus не берём', same(order, ['progressive:mp3_0_1', 'hls:mp3_0_1', 'hls:aac_160k', 'hls:aac_96k']), order);
    let callsBefore = ms.CTL.calls.length;
    await call('POST', '/api/sc/add', { sc_id: '1007', title: 'Velvet Static', artist: 'Mono Tide' });
    jobs = await waitJobs();
    const vel = (await state()).tracks.find((t) => t.title === 'Velvet Static');
    check('трек только с AAC скачан', !!vel, jobs);
    if (vel) {
      const file = app.db.tracks.get(vel.id).file;
      check('файл сохранён как .m4a', file.endsWith('.m4a') && file.includes('[1007]'), file);
      const buf = new Uint8Array(await fs.readFile(path.join(tmp, 'data', MUSIC, file)));
      const tg = tags.readTags(buf, file);
      check('m4a: теги и обложка внутри файла', tg.title === 'Velvet Static' && tg.artist === 'Mono Tide' && tg.album === 'Low Light' && !!tg.cover, { ...tg, cover: !!tg.cover });
      check('m4a: точная длительность в заголовке', Math.abs(tg.duration - (258 * 1024) / 44100) < 0.001, tg.duration);
      const smp = m4aSamples(buf);
      const expected = concat(...ms.AAC.segs.map((x) => x.data));
      check('m4a: таблицы сэмплов указывают ровно на звук всех фрагментов', smp.count === 258 && equal(smp.bytes, expected), { count: smp.count, got: smp.bytes.length, want: expected.length });
      const used = ms.CTL.calls.slice(callsBefore);
      check('взято качество 160k, адаптивный поток с ошибкой пропущен', used.some((c) => c.includes('/1007/aac160/seg2')) && !used.some((c) => c.includes('/1007/aac96/')), used.filter((c) => c.includes('1007')));
      check('m4a: длительность в библиотеке', Math.abs(vel.duration - 6) < 0.5, vel.duration);
    }
    await call('POST', '/api/sc/add', { sc_id: '1008', title: 'Broken Velvet', artist: 'Mono Tide' });
    jobs = await waitJobs();
    check('испорченный поток 160k → скачан 96k', (await state()).tracks.some((t) => t.title === 'Broken Velvet') && ms.CTL.calls.some((c) => c.includes('/1008/aac96/seg2')), jobs);

    console.log('== свои треки');
    const mp3 = concat(tags.buildId3('Local Song', 'Some Band', 'Demo', ms.FIX.big), ms.FIX.tone);
    d = await upload(new File([mp3], 'Some Band - Local Song.mp3'));
    check('upload принят', d.track.title === 'Local Song' && d.track.artist === 'Some Band', d);
    check('обложка из тегов (нужно ужать)', d.track.cover === 1);
    check('длительность из mp3', Math.abs(d.track.duration - 6) < 0.5, d.track.duration);
    const localId = d.track.id;
    check('оригинальная обложка сохранена', (await fs.readFile(path.join(tmp, 'data', 'covers', `${localId}.jpg`))).length > 1000);
    await call('PUT', `/api/cover/${localId}?s=1`, new Blob([concat(new Uint8Array([0xff, 0xd8, 0xff]), new Uint8Array(200).fill(48))]));
    await call('PUT', `/api/cover/${localId}?final=1`, new Blob([concat(new Uint8Array([0xff, 0xd8, 0xff]), new Uint8Array(300).fill(49))]));
    check('ужатие обложек принято → cover=3', (await state()).tracks.find((t) => t.id === localId).cover === 3);
    check('старые обложки: маленькая копия большего размера', (() => { const [b, m] = sc.coverVariants('https://i1.sndcdn.com/artworks-a-large.jpg'); return b.endsWith('-t500x500.jpg') && m.endsWith('-t300x300.jpg'); })());
    try { await upload(new File([new Uint8Array([1, 2, 3])], 'virus.exe')); check('не-аудио отклонено', false); } catch (e) { check('не-аудио отклонено', e.code === 415, e.message); }
    d = await upload(new File([mp3], 'Some Band - Local Song.mp3'));
    check('файл с тем же именем не затирает прежний', d.track.id !== localId && app.db.tracks.get(d.track.id).file.includes('(2)'), app.db.tracks.get(d.track.id));
    await call('DELETE', `/api/tracks/${d.track.id}`);
    const flac = tags.readTags(flacFile('Flac One', 'FLAC Artist', 6), 'one.flac');
    check('теги: flac', flac.title === 'Flac One' && flac.artist === 'FLAC Artist' && Math.abs(flac.duration - 6) < 0.01, flac);
    const m4a = tags.readTags(m4aFile('M4A Two', 6), 'two.m4a');
    check('теги: m4a', m4a.title === 'M4A Two' && Math.abs(m4a.duration - 6) < 0.01, m4a);
    check('теги: имя файла как запасной вариант', JSON.stringify(tags.guessFromName('Plain Artist - Plain Name.mp3')) === '["Plain Artist","Plain Name"]');
    const cut = concat(ms.AAC.init, ...ms.AAC.segs.map((x) => x.bytes));
    const cutDur = tags.readTags(cut, 'cut.m4a').duration;
    check('нарезанный m4a: длина сложена из всех кусков', Math.abs(cutDur - (258 * 1024) / 44100) < 0.001, cutDur);
    const cp = tags.readTags(concat(ascii('ID3'), new Uint8Array([3, 0, 0, 0, 0, 0, 20]), ascii('TIT2'), be32(7), new Uint8Array(2),
      new Uint8Array([0, 0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])), 'x.mp3');
    check('теги: старый cp1251 вместо latin-1', cp.title === 'Привет', cp.title);
    await waitJobs();

    console.log('== подбор текста: чужой текст не подставляется');
    let r = await ly.find('Neon Rain', 'Aria Vale', '', 6);
    check('свой исполнитель → верная запись', r.kind === 'synced' && r.match === 'Aria Vale – Neon Rain' && r.id === 1, r);
    r = await ly.find('Neon Rain', 'Totally Else', '', 6);
    check('то же название, другой исполнитель → текста нет, а не чужой', r.kind === 'none', r);
    r = await ly.find('Neon Rain', 'Ария Вейл', '', 6);
    check('исполнитель записан другим алфавитом, название и длительность те же → принято', r.kind === 'synced' && r.id === 1, r);
    r = await ly.find('Neon Rain', 'Ария Вейл', '', 40);
    check('другой алфавит, но длительность не та → не принимаем', r.kind === 'none', r);
    r = await ly.find('Neon Rain', '', '', 6);
    check('исполнитель неизвестен, длительность совпала → принято', r.kind === 'synced' && r.id === 1, r);
    r = await ly.find('Neon Rain', '', '', 90);
    check('исполнитель неизвестен и длительность другая → текста нет', r.kind === 'none', r);
    r = await ly.find('Neon Rain', 'Other Band', '', 200);
    check('запись другого исполнителя берётся, если он совпал', r.kind === 'synced' && r.id === 5, r);
    r = await ly.find('Aria Vale - Neon Rain [Free DL]', 'SomeUploader', '', 6);
    check('«Артист - Название» в заголовке при чужом загрузчике', r.kind === 'synced' && r.id === 1, r);

    console.log('== speed up / slowed: метки и подгонка таймкодов');
    check('clean: «- sped up» без скобок', ly.clean('Neon Rain - sped up') === 'Neon Rain', ly.clean('Neon Rain - sped up'));
    check('clean: «(slowed + reverb)»', ly.clean('Neon Rain (slowed + reverb)') === 'Neon Rain', ly.clean('Neon Rain (slowed + reverb)'));
    check('clean: nightcore version', ly.clean('Neon Rain Nightcore Version') === 'Neon Rain', ly.clean('Neon Rain Nightcore Version'));
    check('clean: «Slow Dancing» не трогаем', ly.clean('Slow Dancing in the Dark') === 'Slow Dancing in the Dark');
    check('clean: кириллическая метка «(премьера клипа)»', ly.clean('Группа крови (Премьера клипа)') === 'Группа крови', ly.clean('Группа крови (Премьера клипа)'));
    check('clean: «ускоренная версия»', ly.clean('Группа крови - ускоренная') === 'Группа крови', ly.clean('Группа крови - ускоренная'));
    check('speed_kind', ly.speedKind('x (Sped Up)') === 'up' && ly.speedKind('x slowed') === 'down' && ly.speedKind('Slow Dancing') === null && ly.speedKind('nightcore - x') === 'up');
    check('auto_scale: ускоренная версия', ly.autoScale('Neon Rain (sped up)', 4.8, 6) === 0.8);
    check('auto_scale: замедленная версия', Math.abs(ly.autoScale('Neon Rain slowed', 7.5, 6) - 1.25) < 1e-6);
    check('auto_scale: без метки не трогает', ly.autoScale('Neon Rain', 4.8, 6) === 1);
    check('auto_scale: нелепое отношение игнорируется', ly.autoScale('x sped up', 1.0, 60) === 1);
    r = await ly.find('Neon Rain (sped up)', 'Aria Vale', '', 4.8);
    check('ускоренная версия находит текст оригинала', r.kind === 'synced' && r.id === 1 && r.duration === 6, r);

    await call('POST', '/api/sc/add', { sc_id: '1001', title: 'Neon Rain' });
    await waitJobs();
    let nr = (await state()).tracks.find((t) => t.title === 'Neon Rain');
    check('после добавления масштаб 1 и запись известна', nr.lyr_scale === 1 && nr.lyr_match === 'Aria Vale – Neon Rain' && Math.abs(nr.lyr_dur - 6) < 0.1, nr);
    [s, d] = await call('GET', `/api/lyrics/${nr.id}`);
    check('ответ с текстом содержит запись и масштаб', d.match === 'Aria Vale – Neon Rain' && d.scale === 1 && d.rec_dur > 5, d);
    [s, d] = await call('GET', `/api/lyrics/${nr.id}/candidates`);
    const ids = d.items.map((c) => c.id);
    check('варианты: свой первым и помечен ok', d.items.length && d.items[0].id === 1 && d.items[0].ok, d.items);
    check('варианты: запись другого исполнителя есть, но не ok', ids.includes(5) && !d.items.find((c) => c.id === 5).ok, d.items);
    [s, d] = await call('GET', `/api/lyrics/${nr.id}/candidates?q=${enc('totally unrelated')}`);
    check('ручной запрос находит произвольную запись', d.items.some((c) => c.id === 4), d.items);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/use`, { id: 5 });
    let d2 = (await call('GET', `/api/lyrics/${nr.id}`))[1];
    check('выбор варианта подменяет текст и запись', d.kind === 'synced' && d2.text.includes('WRONG') && d2.match === 'Other Band – Neon Rain', d2);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/use`, { id: 999 });
    check('несуществующий вариант → ошибка', s === 400, [s, d]);
    await call('POST', `/api/lyrics/${nr.id}/use`, { id: 1 });
    await call('PATCH', `/api/tracks/${nr.id}`, { title: 'Neon Rain (sped up)', duration: 4.8 });
    await call('POST', `/api/lyrics/${nr.id}/find`);
    nr = (await state()).tracks.find((t) => t.id === nr.id);
    check('у sped up версии таймкоды сжаты автоматически', nr.lyrics === 'synced' && nr.lyr_scale === 0.8, nr);
    await call('PATCH', `/api/tracks/${nr.id}`, { lyr_scale: 5 });
    nr = (await state()).tracks.find((t) => t.id === nr.id);
    check('масштаб ограничен диапазоном 0.5–2', nr.lyr_scale === 2, nr.lyr_scale);
    await call('PATCH', `/api/tracks/${nr.id}`, { title: 'Neon Rain', duration: 6, lyr_scale: 1 });
    await call('PUT', `/api/lyrics/${nr.id}`, { text: '[00:01.00] a\n[00:02.00] b' });
    nr = (await state()).tracks.find((t) => t.id === nr.id);
    check('ручная правка текста не сбрасывает масштаб и помечает «вручную»', nr.lyr_match === 'вручную' && nr.lyr_scale === 1, nr);
    await call('POST', `/api/lyrics/${nr.id}/use`, { id: 1 });

    console.log('== текст по ссылке LRCLIB');
    const P = ly.parseLink;
    check('ссылка: /api/get/<номер>', same(P('https://lrclib.net/api/get/123'), { kind: 'id', id: 123 }));
    check('ссылка: просто номер и #номер', same(P('42'), { kind: 'id', id: 42 }) && same(P(' #42 '), { kind: 'id', id: 42 }));
    check('ссылка без https:// и с www', same(P('lrclib.net/api/get/7'), { kind: 'id', id: 7 }) && P('www.lrclib.net/api/get/7').id === 7);
    check('ссылка: страница записи с номером в конце', P('https://lrclib.net/db/555').id === 555 && P('https://lrclib.net/track/9/').id === 9);
    const gl = P('https://lrclib.net/api/get?track_name=Neon%20Rain&artist_name=Aria+Vale&album_name=Night&duration=6&evil=1');
    check('ссылка /api/get: берутся только известные параметры', gl.kind === 'get' && same(gl.params, { track_name: 'Neon Rain', artist_name: 'Aria Vale', album_name: 'Night', duration: '6' }), gl);
    check('ссылка: /api/search?q=', same(P('https://lrclib.net/api/search?q=neon%20rain'), { kind: 'search', params: { q: 'neon rain' } }));
    check('ссылка: /search/<запрос> и /search?q=', same(P('https://lrclib.net/search/Neon%20Rain').params, { q: 'Neon Rain' }) && same(P('https://lrclib.net/search?q=x').params, { q: 'x' }));
    check('ссылка: любой адрес lrclib.net с ?q=', same(P('https://lrclib.net/?q=abc'), { kind: 'search', params: { q: 'abc' } }));
    for (const [bad, why] of [['https://evil.example/api/get/1', 'чужой сайт'], ['https://lrclib.net.evil.example/api/get/1', 'похожий домен'],
      ['https://evil.example/?u=lrclib.net/api/get/1', 'адрес внутри параметра'], ['ftp://lrclib.net/api/get/1', 'не http'],
      ['javascript:alert(1)', 'javascript'], ['', 'пусто'], ['https://lrclib.net/', 'нет номера и запроса'],
      ['https://lrclib.net/api/get?track_name=x', 'нет исполнителя'], ['привет', 'обычный текст']]) {
      try { P(bad); check('ссылка отклонена: ' + why, false, bad); } catch (e) { check('ссылка отклонена: ' + why, e instanceof ly.LinkError, e.message); }
    }
    check('looks_like_link отличает адрес от названия', ly.looksLikeLink('https://lrclib.net/x') && ly.looksLikeLink('lrclib.net/search/a') && !ly.looksLikeLink('Neon Rain') && !ly.looksLikeLink('1999'));

    let before = ms.CTL.calls.length;
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: 'https://evil.example/api/get/5' });
    check('чужой сайт → 400, запросов нет', s === 400 && d.error.includes('LRCLIB') && ms.CTL.calls.length === before, [s, d]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: base + '/api/get/5' });
    d2 = (await call('GET', `/api/lyrics/${nr.id}`))[1];
    check('ссылка на запись применяется сразу', s === 200 && d.applied && d.kind === 'synced' && d2.text.includes('WRONG') && d2.match === 'Other Band – Neon Rain', [d, d2]);
    nr = (await state()).tracks.find((t) => t.id === nr.id);
    check('после загрузки по ссылке запись и длительность сохранены', nr.lyr_match === 'Other Band – Neon Rain' && Math.abs(nr.lyr_dur - 200) < 0.1, nr);
    before = ms.CTL.calls.length;
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: 'https://lrclib.net/api/get/1' });
    d2 = (await call('GET', `/api/lyrics/${nr.id}`))[1];
    check('адрес lrclib.net уходит на сервер из настроек', s === 200 && d.applied && d2.text.includes('Rain on the glass') && same(ms.CTL.calls.slice(before), ['/api/get/1']), [d, ms.CTL.calls.slice(before)]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: '5' });
    check('просто номер записи', s === 200 && d.applied && d.match === 'Other Band – Neon Rain', [s, d]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: base + '/api/get?track_name=Midnight+Drive&artist_name=Ghost+Signal' });
    d2 = (await call('GET', `/api/lyrics/${nr.id}`))[1];
    check('ссылка /api/get с названием и исполнителем', s === 200 && d.applied && d.kind === 'plain' && d2.text.includes('Drive all night') && d2.kind === 'plain', [d, d2]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: base + '/api/search?q=neon' });
    check('ссылка поиска даёт список и ничего не меняет', s === 200 && d.applied === false && [1, 5].every((i) => d.items.some((c) => c.id === i)), [s, d]);
    d2 = (await call('GET', `/api/lyrics/${nr.id}`))[1];
    check('список из ссылки не подменил текст', d2.text.includes('Drive all night'), d2);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: base + '/api/get/6' });
    check('инструментал → понятная ошибка', s === 400 && d.error.toLowerCase().includes('инструментал'), [s, d]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: base + '/api/get/7' });
    check('запись без текста → ошибка', s === 400 && d.error.includes('нет текста'), [s, d]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: base + '/api/get/999' });
    check('несуществующая запись → ошибка', s === 400 && d.error.includes('нет'), [s, d]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, { url: base + '/api/search?q=zzzqqq' });
    check('поиск без результатов → ошибка', s === 400 && d.error.includes('ничего'), [s, d]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/link`, {});
    check('пустая ссылка → ошибка', s === 400, [s, d]);
    [s, d] = await call('POST', '/api/lyrics/999999/link', { url: '1' });
    check('ссылка для несуществующего трека → 404', s === 404, [s, d]);
    d2 = (await call('GET', `/api/lyrics/${nr.id}`))[1];
    check('после ошибок текст не потерян', d2.text.includes('Drive all night'), d2);
    await call('POST', `/api/lyrics/${nr.id}/use`, { id: 1 });

    console.log('== другие сайты: NetEase и lyrics.ovh');
    r = await ly.find('Ночной город', 'Тень', '', 6, '', true);
    check('нет в LRCLIB → найдено в NetEase с таймингами', r.kind === 'synced' && r.id === 'ne:9001' && r.match.includes('(NetEase)'), r);
    check('служебные строки NetEase (作词/作曲) убраны', !r.text.includes('作') && r.text.includes('Свет фонарей'), r.text);
    check('без more другие сайты не опрашиваются', (await ly.find('Ночной город', 'Тень', '', 6)).kind === 'none');
    r = await ly.find('Ночной город', 'Совсем другой', '', 6, '', true);
    check('чужой исполнитель в NetEase не подставляется', r.kind === 'none', r);
    r = await ly.find('Только слова', 'Тень', '', 100, '', true);
    check('простой текст из lyrics.ovh, служебная строка убрана', r.kind === 'plain' && r.text.startsWith('первая строка') && r.match.includes('lyrics.ovh'), r);
    r = await ly.find('Neon Rain', 'Aria Vale', '', 6, '', true);
    check('если в LRCLIB есть текст с таймингами, он и остаётся', r.id === 1, r);
    r = await ly.find('Midnight Drive', 'Ghost Signal', '', 6, '', true);
    check('в LRCLIB только простой текст, других вариантов нет → остаётся простой', r.kind === 'plain' && r.id === 2, r);
    [s, d] = await call('GET', `/api/lyrics/${nr.id}/candidates`);
    const ne = new Map(d.items.filter((c) => c.source === 'NetEase').map((c) => [c.id, c.synced]));
    check('записей NetEase без текста в списке нет (только авторы, инструментал, пусто)', !['ne:9004', 'ne:9005', 'ne:9006'].some((k) => ne.has(k)), [...ne]);
    check('у записей NetEase видно, есть ли тайминги', ne.get('ne:9003') === true && ne.get('ne:9007') === false, [...ne]);
    check('если NetEase не ответил, вариант остаётся без пометки', ne.has('ne:9008') && ne.get('ne:9008') === null, [...ne]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/use`, { id: 'ne:9008' });
    check('NetEase не ответил → об этом и сказано, а не «нет текста»', s === 502 && d.error.includes('NetEase'), [s, d]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/use`, { id: 'ne:9005' });
    check('фраза «инструментальная музыка» не сохраняется как текст', s === 400, [s, d]);
    [s, d] = await call('POST', `/api/lyrics/${nr.id}/use`, { id: 'ne:9003', artist: 'Aria Vale', title: 'Neon Rain', duration: 6 });
    d2 = (await call('GET', `/api/lyrics/${nr.id}`))[1];
    check('выбор варианта NetEase подставляет его текст', s === 200 && d.kind === 'synced' && d2.text.includes('NE line one') && d2.match === 'Aria Vale – Neon Rain (NetEase)', [s, d, d2]);
    await call('POST', `/api/lyrics/${nr.id}/use`, { id: 1 });

    console.log('== сбой сети при загрузке');
    {
      const q = new Jobs(() => 2); q.netDelays = [0.05, 0.05];
      const netFail = () => { const e = new Error('Нет связи с SoundCloud: нет интернета'); e.net = true; e.expected = true; return e; };
      let calls = 0;
      const a = q.add('download', 'сеть вернулась', async () => { calls += 1; if (calls < 3) throw netFail(); return 7; });
      const b = q.add('download', 'сети так и нет', async () => { throw netFail(); });
      await q.idle(5000);
      check('после сбоя сети загрузка повторяется сама и проходит', a.state === 'done' && a.result === 7 && calls === 3, a.view());
      check('если сеть не вернулась, задача с ошибкой после всех повторов', b.state === 'error' && b.netTries === 2, b.view());
      let ok = false;
      const c = q.add('download', 'кнопка повторить', async () => { if (!ok) { ok = true; throw new Error('сломалось'); } return 1; });
      await q.idle(5000);
      check('ошибка не сети сразу остаётся ошибкой', c.state === 'error' && c.netTries === 0, c.view());
      check('«Повторить» перезапускает задачу с ошибкой', q.retry(c.id) && (await q.idle(5000)) && c.state === 'done', c.view());
    }

    console.log('== прослушивание без скачивания');
    const onDisk = async (rel) => fs.access(path.join(tmp, 'data', rel)).then(() => true, () => false);
    const libSize = (await state()).tracks.length;
    check('до загрузки адреса у трека нет', !previewUrl('1007'));
    [s, d] = await call('POST', '/api/sc/preview', { sc_id: '1007' });
    check('трек загружается во временный файл', s === 200 && previewUrl('1007').includes('preview/1007.m4a') && await onDisk('preview/1007.m4a'), [s, d]);
    check('рядом лежит обложка для уведомления', await onDisk('preview/1007.jpg'));
    check('в библиотеку он при этом не попадает', (await state()).tracks.length === libSize);
    [s, d] = await call('POST', '/api/sc/preview', { sc_id: '1005' });
    check('закрытый трек — понятная ошибка, а не тишина', s !== 200 && !!d.error && !previewUrl('1005'), [s, d]);

    console.log('== «Моя волна»');
    [s, d] = await call('GET', '/api/wave?n=10');
    const own = new Set((await state()).tracks.map((t) => t.sc_id).filter(Boolean));
    check('в волне нет треков из библиотеки и закрытых', s === 200 && d.tracks.every((t) => !own.has(t.sc_id) && t.sc_id !== '1005'), d);

    console.log('== исполнитель и плейлист SoundCloud');
    [s, d] = await call('GET', '/api/sc/users?q=aria');
    check('поиск исполнителей', s === 200 && d.results[0].id === '777' || d.results[0].id === 777, d);
    [s, d] = await call('GET', '/api/sc/user/777');
    check('профиль', s === 200 && JSON.stringify(d).includes('Aria Vale'), d);
    for (const [tab, key] of [['tracks', 'tracks'], ['popular', 'tracks'], ['albums', 'sets'], ['playlists', 'sets'], ['reposts', 'tracks'], ['likes', 'tracks'], ['related', 'users']]) {
      [s, d] = await call('GET', `/api/sc/user/777/${tab}`);
      check(`вкладка «${tab}» не пустая`, s === 200 && d[key].length > 0, d);
    }
    [s, d] = await call('GET', '/api/sc/playlist/52');
    check('плейлист открывается целиком', s === 200 && d.tracks.length === 2, d);

    console.log('== история и статистика');
    const ts = Math.floor(Date.now() / 1000);
    check('меньше 5 секунд не записывается', (await call('POST', '/api/history', { tid: nr.id, title: 'Neon Rain', secs: 3, dur: 6, ts }))[1].ok === false);
    for (let i = 0; i < 3; i++) await call('POST', '/api/history', { tid: nr.id, title: 'Neon Rain', artist: 'Aria Vale', secs: 100, dur: 100, ctx: 'lib', ts: ts - i });
    [s, d] = await call('GET', '/api/stats?range=all');
    check('время и прослушивания посчитаны', s === 200 && d.totals.secs === 300 && d.totals.plays === 3, d.totals);
    await app.db.flush();
    check('история на диске, по строке на прослушивание', (await fs.readFile(path.join(tmp, 'data', 'history.jsonl'), 'utf8')).trim().split('\n').length === 3);

    console.log('== галерея обоев');
    [s, d] = await call('PUT', '/api/wallpapers', ms.FIX.big);
    const wid = d.id;
    check('обои добавлены', s === 200 && !!wallpaperUrl(wid) && (await call('GET', '/api/wallpapers'))[1].items.length === 1, [s, d]);
    [s] = await call('PUT', `/api/wallpapers/${wid}/thumb`, ms.FIX.cover);
    check('миниатюра сохранена', s === 200 && wallpaperUrl(wid, true) !== wallpaperUrl(wid));
    check('не картинка не принимается', (await call('PUT', '/api/wallpapers', ascii('hello world, not an image')))[0] !== 200);
    await call('DELETE', `/api/wallpapers/${wid}`);
    check('обои удалены', (await call('GET', '/api/wallpapers'))[1].items.length === 0 && !(await fs.readdir(path.join(tmp, 'data', 'wallpapers'), { recursive: true })).some((n) => n.includes(wid)));

    console.log('== обрывы и испорченные файлы');
    check('мобильная ссылка ведёт на основной сайт', await sc.followShort('https://m.soundcloud.com/a/b?x=1') === 'https://soundcloud.com/a/b?x=1');
    const had = (await state()).tracks.length;
    ms.CTL.cut = 1;
    await call('POST', '/api/sc/add', { sc_id: '2004', title: 'Low Orbit', artist: 'Okra Tide' });
    let cutJobs = await waitJobs();
    ms.CTL.cut = 0;
    check('обрезанный файл не попадает в библиотеку', (await state()).tracks.length === had && cutJobs[cutJobs.length - 1].state === 'error', cutJobs[cutJobs.length - 1]);
    {
      const tag = (ver, flags, ff, body) => {
        const fr = concat(ascii('APIC'), new Uint8Array(ver === 4 ? [0, 0, body.length >> 7, body.length & 127] : [0, 0, body.length >> 8, body.length & 255]), new Uint8Array([0, ff]), body);
        const whole = flags ? stuff(fr) : fr;
        return concat(ascii('ID3'), new Uint8Array([ver, 0, flags, 0, 0, whole.length >> 7, whole.length & 127]), whole, ms.FIX.tone);
      };
      const stuff = (b) => { const o = []; b.forEach((x, i) => { o.push(x); if (x === 0xff && (b[i + 1] === 0 || b[i + 1] >= 0xe0)) o.push(0); }); return new Uint8Array(o); };
      const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array(20).fill([1, 0xff, 0, 2]).flat(), 0xff, 0xd9]);
      const pic = concat(new Uint8Array([0]), ascii('image/jpeg'), new Uint8Array([0, 3, 0]), jpg);
      check('ID3v2.3 с unsynchronisation: обложка целая', equal(tags.readTags(tag(3, 0x80, 0, pic), 'a.mp3').cover, jpg));
      check('ID3v2.4 с unsynchronisation: обложка целая', equal(tags.readTags(tag(4, 0, 3, concat(new Uint8Array(4), stuff(pic))), 'a.mp3').cover, jpg));
      check('обычный тег читается как раньше', equal(tags.readTags(tag(3, 0, 0, pic), 'a.mp3').cover, jpg));
    }
    {
      await app.db.flush();
      const lib = path.join(tmp, 'data', 'library.json'), good = await fs.readFile(lib, 'utf8'), count = JSON.parse(good).tracks.length;
      await fs.writeFile(lib, good.slice(0, 50)); await fs.writeFile(lib + '.tmp', good);
      let db = new DB(); await db.load();
      check('испорченная библиотека читается из временной копии', db.tracks.size === count, db.tracks.size);
      await fs.rm(lib + '.tmp');
      db = new DB(); await db.load();
      check('без копии приложение открывается с пустой библиотекой, старый файл отложен', db.tracks.size === 0 && (await fs.readFile(lib.replace('.json', '.broken.json'), 'utf8')) === good.slice(0, 50));
      await fs.writeFile(lib, good);
      const sf = path.join(tmp, 'data', 'settings.json'), was = await fs.readFile(sf, 'utf8').catch(() => null);
      const st1 = new Settings();
      await Promise.all(Array.from({ length: 12 }, (_, i) => st1.replace({ n: i })));
      check('одновременные сохранения настроек: остаётся последнее', JSON.parse(await fs.readFile(sf, 'utf8')).n === 11);
      await fs.rename(sf, sf + '.tmp');
      const st2 = new Settings(); await st2.load();
      check('настройки читаются из временной копии', st2.get('n') === 11);
      await fs.rm(sf + '.tmp');
      if (was !== null) await fs.writeFile(sf, was);
    }

    console.log('== плейлисты и сохранение на диск');
    [s, d] = await call('POST', '/api/playlists', { name: 'Мой', ids: [nr.id, localId] });
    const pid = d.id;
    await call('POST', `/api/playlists/${pid}/add`, { ids: [987654] });
    await call('POST', `/api/playlists/${pid}/order`, { ids: [localId, nr.id] });
    await call('PATCH', `/api/playlists/${pid}`, { name: 'Мой плейлист' });
    st = await state();
    const mine = st.playlists.find((p) => p.id === pid);
    check('плейлист: порядок и название', mine && mine.name === 'Мой плейлист' && same(mine.tracks, [localId, nr.id]), mine);
    await call('PATCH', `/api/tracks/${nr.id}`, { fav: true, fx: { rate: 1.25, pitch: true, reverb: 0 }, vol: 0.5 });
    await app.db.flush();
    const saved = JSON.parse(await fs.readFile(path.join(tmp, 'data', 'library.json'), 'utf8'));
    const sv = saved.tracks.find((t) => t.id === nr.id);
    check('библиотека записана на диск', saved.tracks.length === st.tracks.length && sv.fav === 1 && sv.fx.rate === 1.25 && sv.vol === 0.5, sv);
    await call('DELETE', `/api/tracks/${localId}`);
    check('удалённый трек убран из плейлиста', !(await state()).playlists.find((p) => p.id === pid).tracks.includes(localId));
    check('файлы удалённого трека стёрты', !(await fs.readdir(path.join(tmp, 'data', 'covers'))).some((n) => n.startsWith(localId + '.') || n.startsWith(localId + '_')));
    await call('POST', '/api/settings', { theme: 'mono', concurrency: 3 });
    check('настройки сохраняются', JSON.parse(await fs.readFile(path.join(tmp, 'data', 'settings.json'), 'utf8')).concurrency === 3);
  } finally {
    await app.db.flush();
    srv.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
  console.log(fails.length ? `\nНе прошло: ${fails.length}` : '\nВсе проверки прошли');
  assert.deepEqual(fails, []);
});
