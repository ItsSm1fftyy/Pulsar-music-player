// YouTube Music и Spotify: ссылки, подбор звука, скачивание, импорт (как tests/test_sources.py на ПК)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { setPlatform } from '../src/core/platform.js';
import { configure } from '../src/core/config.js';
import { handle, app, previewUrl, init, reset, flush } from '../src/core/server.js';
import * as ext from '../src/core/ext.js';
import * as sc from '../src/core/sc.js';
import * as ms from './mock-services.js';
import { DICT } from '../src/i18n/dict.js';
import { nodePlatform } from './node-platform.js';

const fails = [];
function ok(name, cond, extra = '') {
  console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond ? '' : ' — ' + JSON.stringify(extra).slice(0, 400)));
  if (!cond) fails.push(name);
}
async function call(method, p, body) { try { return [200, await handle(method, p, body)]; } catch (e) { return [e.code || 500, { error: e.message }]; } }
const get = async (p) => (await call('GET', p))[1], post = async (p, b) => (await call('POST', p, b))[1];
const lookup = (url) => get('/api/sc/lookup?url=' + encodeURIComponent(url));
const wait = async () => { assert.ok(await app.jobs.idle(20000), 'задачи не закончились'); return app.jobs.views(); };

test('YouTube Music и Spotify', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'velvet-src-')), { base, srv } = await ms.start();
  configure({ SC_SITE: base, SC_API: base, LRC_BASE: base, NETEASE_BASE: base, OVH_BASE: base, YTM: base, SPOTIFY: base });
  setPlatform(nodePlatform(dir));
  sc.forgetClientId();

  console.log('== чья ссылка');
  for (const [url, want] of [['https://music.youtube.com/watch?v=AAAAAAAAA01', 'yt'], ['youtu.be/AAAAAAAAA01', 'yt'], ['https://open.spotify.com/intl-de/track/x?si=1', 'sp'], ['spotify:album:alb1', 'sp'],
    ['https://soundcloud.com/a/b', null], ['https://notyoutube.com/x', null], ['https://evil.example/open.spotify.com/track/1', null], ['просто слова', null]]) ok(`${url} → ${want}`, ext.sourceOf(url) === want, ext.sourceOf(url));

  console.log('== тот же трек, а не ремикс и не кавер');
  const t = (title, artist, duration = 200, uploader = artist) => ({ title, artist, duration, uploader });
  for (const [w, g] of [[t('Numb', 'Linkin Park'), t('Numb', 'Linkin Park', 201)], [t('In the End (Official Video)', 'Linkin Park'), t('In The End [HD]', 'LINKIN PARK', 200, 'kolya')],
    [t('Low (feat. T-Pain)', 'Flo Rida, T-Pain'), t('Low (feat T-Pain)', 'Flo Rida')], [t('Numb - Remastered 2011', 'Linkin Park'), t('Numb', 'Linkin Park')],
    [t('Группа крови', 'Кино'), t('Группа крови (премьера клипа 1988)', 'Кино', 200, 'arhiv')], [t('Umbrella', 'Rihanna, JAŸ-Z'), t('Umbrella ft. Jay-Z', 'Rihanna')],
    [t('How to Save a Life', 'The Fray'), t('The Fray', 'How To Save A Life', 201, 'm4cite')], [t('Yellow', 'Coldplay', 267), t('Yellow', 'Coldplay', 273, 'Coldplay')],
    [t('Ёлка (при участии Баста)', 'Йод'), t('Елка', 'Йод')]]) ok(`тот же: ${w.artist} – ${w.title} = ${g.artist} – ${g.title}`, ext.score(w, g) !== null);
  for (const [w, g] of [[t('Numb', 'Linkin Park'), t('Numb (DJ X Remix)', 'Linkin Park')], [t('Numb', 'Linkin Park'), t('Numb (linkin Park / Play Along)', 'Vitor Freitas')],
    [t('Bad Romance', 'Lady Gaga'), t('Bad Romance (Lady Gaga)', 'LOWDOWN')], [t('Viva La Vida', 'Coldplay'), t('Coldplay Tribute (Viva La Vida)', 'Viva La Vida')],
    [t('Numb', 'Linkin Park'), t('Numb (slowed + reverb)', 'Linkin Park')], [t('Numb', 'Linkin Park'), t('Numb', 'Linkin Park', 150)], [t('Numb (Live)', 'Linkin Park'), t('Numb', 'Linkin Park')],
    [t('Numb', 'Linkin Park'), t('Numb', 'Usher')], [t('Yellow', 'Coldplay', 267), t('Yellow', 'Coldplay', 273, 'someone')], [t('Группа крови', 'Кино'), t('Группа крови (кавер)', 'Кино')]]) {
    ok(`другой: ${w.artist} – ${w.title} ≠ ${g.artist} – ${g.title} (${g.duration} с)`, ext.score(w, g) === null, ext.score(w, g));
  }

  console.log('== поиск');
  let d = await get('/api/sc/search?src=yt&q=neon');
  const r = d.results[0];
  ok('название, исполнитель, длина, обложка', r.sc_id === 'yt.AAAAAAAAA01' && r.title === 'Neon Rain' && r.artist === 'Aria Vale' && r.duration === 6 && r.cover.endsWith('=w226-h226-l90-rj') && d.more === false, d);
  d = await get('/api/sc/search?src=yt&q=salt%20all');
  ok('вторая страница, повторов нет', d.results.map((x) => x.sc_id).join() === 'yt.AAAAAAAAA05,yt.AAAAAAAAA01', d);
  ok('у обычного видео исполнитель из названия', d.results[0].artist === 'Mono Tide', d.results[0]);
  d = await get('/api/yt/playlists?q=x');
  ok('плейлисты', d.results[0].title === 'Вечерний список' && d.results[0].url.endsWith('list=PLlist000001'), d);
  ms.CTL.yt_fail = 403;
  ok('ошибка сайта словами', (await get('/api/sc/search?src=yt&q=other')).error === 'YouTube Music вернул ошибку 403');
  ms.CTL.yt_fail = 0;
  ok('обычный поиск как прежде', (await get('/api/sc/search?q=neon')).results.some((x) => x.sc_id === '1001'));

  console.log('== есть ли звук');
  await lookup('https://open.spotify.com/playlist/mix1');
  d = await post('/api/sc/check', { ids: ['yt.AAAAAAAAA01', 'yt.AAAAAAAAA02', 'yt.AAAAAAAAA04', 'yt.AAAAAAAAA06', 'sp.trk002', 'sp.trk003', '123', '../x'] });
  const i = d.items;
  ok('на SoundCloud', i['yt.AAAAAAAAA01'].sc === '1001' && i['yt.AAAAAAAAA02'].sc === '1002' && i['sp.trk002'].sc === '1009', i);
  ok('фрагмент, чужая версия и неизвестный трек не годятся', i['yt.AAAAAAAAA04'].none && i['yt.AAAAAAAAA06'].none && i['sp.trk003'].none, i);
  ok('обложка трека Spotify берётся у найденного', i['sp.trk002'].cover.includes('1009') && !i['yt.AAAAAAAAA01'].cover, i);
  ok('чужие номера не проверяются', Object.keys(i).length === 6 && d.ytdlp === false, d);

  console.log('== прослушивание и скачивание');
  ok('загружается для прослушивания', (await post('/api/sc/preview', { sc_id: 'yt.AAAAAAAAA05' })).ok && previewUrl('yt.AAAAAAAAA05').endsWith('preview/yt.AAAAAAAAA05.m4a'), previewUrl('yt.AAAAAAAAA05'));
  ok('чего нет, того нет', (await post('/api/sc/preview', { sc_id: 'sp.trk003' })).error === 'Трека нет на SoundCloud');
  ok('плохой номер не проходит', (await post('/api/sc/preview', { sc_id: 'yt.../../x' })).error === 'Не указан трек');
  const calls = ms.CTL.calls.length;
  await post('/api/sc/add', { sc_id: 'yt.AAAAAAAAA05', title: 'Velvet Static', artist: 'Mono Tide', duration: 6 });
  await post('/api/sc/add', { sc_id: 'yt.AAAAAAAAA01', title: 'Neon Rain', artist: 'Aria Vale', duration: 6, url: r.url, cover: r.cover });
  await wait();
  const lib = () => get('/api/state').then((s) => s.tracks);
  let tr = Object.fromEntries((await lib()).map((x) => [x.title, x]));
  ok('номер SoundCloud, адрес YouTube Music, альбом, источник', tr['Neon Rain'].sc_id === '1001' && tr['Neon Rain'].sc_url === r.url && tr['Neon Rain'].album === 'Night Tapes' && tr['Neon Rain'].source === 'ytmusic', tr['Neon Rain']);
  ok('обложка есть', Object.values(tr).every((x) => x.cover), tr);
  ok('прослушанное не скачивается второй раз', !ms.CTL.calls.slice(calls).some((x) => x.includes('/cdn/1007/')));
  await post('/api/sc/add', { sc_id: 'sp.trk001', title: 'Neon Rain', artist: 'Aria Vale', duration: 6 });
  ok('тот же трек из Spotify не дублируется', (await wait()).pop().dupe && (await lib()).length === 2);
  await fs.rm(path.join(dir, 'music', app.db.track(tr['Neon Rain'].id).file));
  ok('потерянный файл можно вернуть', (await get(`/api/audio/${tr['Neon Rain'].id}/check`)).sc === true);
  await post(`/api/tracks/${tr['Neon Rain'].id}/redownload`, {}); await wait();
  ok('файл скачан заново в ту же запись', (await get(`/api/audio/${tr['Neon Rain'].id}/check`)).exists && (await lib()).length === 2);
  d = await post('/api/sc/quickadd', { q: 'midnight', src: 'yt' }); await wait();
  ok('быстрое добавление', d.title.startsWith('Midnight Drive') && (await lib()).some((x) => x.sc_id === '1002'), d);

  console.log('== ссылки');
  d = await lookup('https://music.youtube.com/playlist?list=PLlist000001&si=x');
  ok('плейлист целиком, без повторов', d.title === 'Вечерний список' && d.tracks.map((x) => x.sc_id.slice(-2)).join() === '01,02,03,04,06' && d.src === 'yt' && d.known === 2, d);
  d = await lookup('https://music.youtube.com/playlist?list=OLAK5uy_album');
  ok('альбом: название и исполнитель со страницы альбома', d.title === 'Night Tapes' && d.tracks[0].artist === 'Aria Vale' && d.count === 1, d);
  d = await lookup('https://youtu.be/AAAAAAAAA02?si=x');
  ok('один трек', d.kind === 'track' && d.tracks[0].title.startsWith('Midnight Drive') && d.tracks[0].duration === 6, d);
  ok('трек с радио — это трек', (await lookup('https://www.youtube.com/watch?v=AAAAAAAAA02&list=RDAMVMAAAAAAAAA02')).kind === 'track');
  ok('трек из плейлиста — это плейлист', (await lookup('https://music.youtube.com/watch?v=AAAAAAAAA02&list=PLlist000001')).kind === 'playlist');
  ok('личный плейлист', (await lookup('https://music.youtube.com/playlist?list=LM')).error.includes('личный'));
  ok('пустой или закрытый плейлист', (await lookup('https://music.youtube.com/playlist?list=PLnone')).error.startsWith('Плейлист пуст'));
  ok('канал — не плейлист', (await lookup('https://www.youtube.com/@someone')).error.includes('не похожа'));
  d = await lookup('https://open.spotify.com/intl-de/playlist/mix1?si=1');
  ok('плейлист Spotify без подкастов', d.title === 'Утро' && d.count === 4 && d.src === 'sp' && d.note === '' && d.tracks[1].artist === 'Lumen Drift, Mira Kell', d);
  d = await lookup('spotify:playlist:big1');
  ok('сотня треков — предупреждение', d.count === 100 && d.note.includes('100'), d.note);
  d = await lookup('https://open.spotify.com/album/alb1');
  ok('альбом Spotify', d.title === 'Glass' && d.tracks[0].cover.endsWith('/art/sp-big'), d);
  ok('нет такого', (await lookup('https://open.spotify.com/track/zzz')).error === 'Не найдено: проверьте ссылку');
  ok('исполнитель Spotify — не плейлист', (await lookup('https://open.spotify.com/artist/abc')).error.includes('не похожа'));

  console.log('== импорт плейлиста');
  await post('/api/sc/import', { url: 'https://open.spotify.com/playlist/mix1', name: 'Утро' });
  const jobs = await wait(), st = await get('/api/state'), pl = st.playlists[0], by = new Map(st.tracks.map((x) => [x.id, x]));
  ok('порядок сохранён', pl.tracks.map((x) => by.get(x).title).join('|') === 'Neon Rain|Glass Harbour|Группа крови - Remastered 2011', pl.tracks.map((x) => by.get(x).title));
  ok('ненайденное записано в плейлист', JSON.stringify(pl.missing) === JSON.stringify([{ title: 'Нигде нет', artist: 'Никто', url: 'https://open.spotify.com/track/trk003' }]), pl);
  const imp = jobs.filter((j) => j.kind === 'import').pop();
  ok('задача говорит, сколько не нашлось', imp.missing === 1 && imp.stage.includes('Не нашлось: 1') && imp.title === 'Импорт: Утро', imp);
  await post('/api/sc/import', { url: 'https://open.spotify.com/playlist/mix1', playlist_id: pl.id }); await wait();
  const again = (await get('/api/state')).playlists;
  ok('обновление ничего не дублирует', again.length === 1 && again[0].tracks.join() === pl.tracks.join() && again[0].missing.length === 1, again);
  await post('/api/sc/import', { url: 'https://open.spotify.com/playlist/none1' });
  ok('ничего не нашлось: плейлист не создаётся', (await wait()).pop().error.startsWith('Ни один трек') && (await get('/api/state')).playlists.length === 1);
  await flush(); reset(); await init();
  ok('список ненайденных и прослушанное переживают перезапуск', (await get('/api/state')).playlists[0].missing.length === 1 && previewUrl('yt.AAAAAAAAA05') !== '', previewUrl('yt.AAAAAAAAA05'));

  console.log('== переводы');
  const src = (await Promise.all(['ext', 'library', 'server', 'sc', 'discover'].map((f) => fs.readFile(new URL(`../src/core/${f}.js`, import.meta.url), 'utf8')))).join('\n');
  const keys = [...src.matchAll(/(?<![\w$])T\('((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'")).filter((k) => /[а-яё]/i.test(k));
  ok('все сообщения переведены', keys.every((k) => DICT[k] && DICT[k].length === 4), keys.filter((k) => !DICT[k]));

  srv.close(); srv.closeAllConnections();
  await fs.rm(dir, { recursive: true, force: true });
  assert.deepEqual(fails, []);
});
