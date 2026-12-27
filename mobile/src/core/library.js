// Логика библиотеки: файлы, обложки, тексты, добавление с SoundCloud (перенос pulsar/core.py).
import { P } from './platform.js';
import { MUSIC, COVERS, LYRICS, TMP, splitPath } from './config.js';
import * as lyrics from './lyrics.js';
import * as sc from './sc.js';
import * as ext from './ext.js';
import * as tags from './tags.js';
import { Previews } from './discover.js';
import { Cancelled } from './jobs.js';
import { utf8 } from './bytes.js';
import { T } from '../i18n/index.js';

// Ошибка из-за данных пользователя (как ValueError в Python): интерфейс показывает её как есть
export class UserError extends Error {
  constructor(msg, code = 400) { super(msg); this.code = code; this.expected = true; }
}

function strip(s, chars) {
  let a = 0, b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

export function sanitize(name, limit = 110) {
  name = strip(name.replace(/[\\/:*?"<>|\x00-\x1f]/g, ''), ' .');
  name = name.replace(/\s+/g, ' ');
  return strip(Array.from(name).slice(0, limit).join(''), ' .') || 'track';
}

export async function uniquePath(folder, filename) {
  const { stem, ext } = splitPath(filename);
  let p = `${folder}/${filename}`;
  for (let n = 2; await P.fs.exists(p); n++) p = `${folder}/${stem} (${n})${ext}`;
  return p;
}

const SYNCED_RX = /^\s*\[\d+:\d+(?:[.:]\d+)?\]/gm;

export class Library {
  constructor(db, settings, jobs) {
    this.db = db;
    this.settings = settings;
    this.jobs = jobs;
    this.expandCache = new Map();
    this.previews = new Previews();
    this.asked = new Set();   // треки, для которых фоновый поиск текста в этом запуске уже был
  }

  // ---------------------------------------------------------- пути (относительно папки данных)
  audioRel(track) { return `${MUSIC}/${track.file}`; }

  async coverRel(tid, small = false) {
    if (small) {
      const p = `${COVERS}/${tid}_s.jpg`;
      if (await P.fs.exists(p)) return p;
    }
    const p = `${COVERS}/${tid}.jpg`;
    return (await P.fs.exists(p)) ? p : null;
  }

  async lyricsRel(tid) {
    for (const ext of ['lrc', 'txt']) {
      const p = `${LYRICS}/${tid}.${ext}`;
      if (await P.fs.exists(p)) return p;
    }
    return null;
  }

  // ---------------------------------------------------------- свои файлы
  // rel — уже записанный файл в music/, bytes — его содержимое (теги читаются из памяти)
  async importBytes(rel, bytes, known = null) {
    const file = rel.slice(MUSIC.length + 1);
    const dupe = this.db.findDupe({ file });
    if (dupe) return [dupe, false];
    const t = known || tags.readTags(bytes, file);
    const [guessArtist, guessTitle] = tags.guessFromName(file);
    const tid = this.db.addTrack({ title: t.title || guessTitle, artist: t.artist || guessArtist, album: t.album,
      duration: t.duration, file, cover: 0, source: 'local' });
    if (t.cover) await this.writeCover(tid, t.cover, null);
    return [this.db.track(tid), true];
  }

  // small = null — оригинал без ужатия (интерфейс сам сделает лёгкие копии)
  async writeCover(tid, main, small) {
    await P.fs.write(`${COVERS}/${tid}.jpg`, main);
    if (small) await P.fs.write(`${COVERS}/${tid}_s.jpg`, small);
    this.db.updateTrack(tid, { cover: small ? 3 : 1 });
  }

  // ---------------------------------------------------------- тексты
  async findLyrics(tid, force = true) {
    const tr = this.db.track(tid);
    if (!tr) throw new UserError(T('Трек не найден'));
    if (!force && (tr.lyrics === 'synced' || tr.lyrics === 'plain')) return { kind: tr.lyrics, text: (await this.readLyrics(tid)).text };
    const res = await lyrics.find(tr.title, tr.artist, tr.album, tr.duration, '', !!this.settings.get('lyrics_more', true));
    if (res.kind === 'synced' || res.kind === 'plain') await this.storeFound(tr, res);
    else this.db.updateTrack(tid, { lyrics: 'none', lyr_match: '', lyr_dur: 0, lyr_scale: 1 });
    return res;
  }

  // Сохраняет найденный текст и сведения о том, что это за запись и как подогнать таймкоды
  async storeFound(tr, res) {
    const scale = lyrics.autoScale(tr.title, tr.duration, res.duration);
    await this.saveLyrics(tr.id, res.text, res.kind, { match: res.match, dur: res.duration || 0, scale });
  }

  // Пользователь выбрал вариант текста из списка (LRCLIB или NetEase)
  async useLyrics(tid, rid, meta = null) {
    const tr = this.db.track(tid);
    if (!tr) throw new UserError(T('Трек не найден'));
    const res = await lyrics.fetchRecord(rid, meta);
    if (!res) throw new UserError(typeof rid === 'string' ? T('Такого текста нет') : T('В LRCLIB нет такого текста'));
    await this.storeFound(tr, res);
    return res;
  }

  // Текст по ссылке LRCLIB. Одна запись применяется сразу, ссылка поиска возвращает список для выбора.
  async linkLyrics(tid, text) {
    const tr = this.db.track(tid);
    if (!tr) throw new UserError(T('Трек не найден'));
    const got = await lyrics.fromLink(text, tr.title, tr.artist, tr.duration);
    if (got.mode === 'list') return { applied: false, items: got.items };
    await this.storeFound(tr, got.res);
    return { applied: true, kind: got.res.kind, match: got.res.match };
  }

  // meta = null: текст правили руками, масштаб и сдвиг остаются как были
  async saveLyrics(tid, text, kind = null, meta = null) {
    text = (text || '').replace(/\r\n/g, '\n').trim();
    for (const ext of ['lrc', 'txt']) await P.fs.remove(`${LYRICS}/${tid}.${ext}`);
    if (!text) {
      this.db.updateTrack(tid, { lyrics: 'none', lyr_match: '', lyr_dur: 0, lyr_scale: 1 });
      return 'none';
    }
    if (kind === null) kind = (text.match(SYNCED_RX) || []).length >= 2 ? 'synced' : 'plain';
    await P.fs.write(`${LYRICS}/${tid}.${kind === 'synced' ? 'lrc' : 'txt'}`, text);
    if (meta === null) this.db.updateTrack(tid, { lyrics: kind, lyr_match: T('вручную') });
    else this.db.updateTrack(tid, { lyrics: kind, lyr_match: meta.match, lyr_dur: meta.dur, lyr_scale: meta.scale });
    return kind;
  }

  async readLyrics(tid) {
    const p = await this.lyricsRel(tid);
    const tr = this.db.track(tid) || {};
    const state = tr.lyrics || '';   // '' — поиск ещё не закончился или не начинался
    if (!p) return { kind: 'none', text: '', match: '', rec_dur: 0, scale: 1, state };
    return { kind: p.endsWith('.lrc') ? 'synced' : 'plain', text: (await P.fs.readText(p)) || '',
      match: tr.lyr_match || '', rec_dur: tr.lyr_dur || 0, scale: tr.lyr_scale ?? 1, state };
  }

  // Трек включили, а текст к нему ещё не искали: ищем в фоне, один раз за запуск
  lyricsOnPlay(tid) {
    const tr = this.db.track(tid);
    if (!tr || tr.lyrics || this.asked.has(tid) || !this.settings.get('auto_lyrics', true)) return;
    this.queueLyrics(tid);
  }

  queueLyrics(tid) {
    const tr = this.db.track(tid);
    if (!tr) return null;
    this.asked.add(tid);
    return this.jobs.add('lyrics', T('Текст: {0}', tr.title), async (job) => {
      job.stage = T('Ищу текст');
      const res = await this.findLyrics(tid, false);
      job.stage = { synced: T('Текст найден'), plain: T('Найден текст без таймингов') }[res.kind] || T('Текста нет');
    });
  }

  // ---------------------------------------------------------- SoundCloud, YouTube Music, Spotify
  searchRaw(q, limit = 24, offset = 0) { return sc.search(q, limit, offset); }

  // Найденные треки для интерфейса: lib — номер трека, если он уже в библиотеке
  viewAll(rows) {
    return rows.map((n) => {
      const dupe = this.db.findDupe({ scId: n.sc_id || null, scUrl: n.url || null });
      return { ...sc.publicView(n), lib: dupe ? dupe.id : null };
    });
  }

  async scSearch(q, limit = 24, offset = 0) { return this.viewAll(await this.searchRaw(q, limit, offset)); }

  // Есть ли на SoundCloud треки из других каталогов: { ключ: { none, sc, lib, cover } }. Что не удалось проверить, того в ответе нет.
  // У треков в плейлисте Spotify обложек нет, поэтому показываем обложку найденного трека.
  async extCheck(keys) {
    const rows = [], out = {};
    for (const k of keys) try { rows.push(await ext.meta(k)); } catch (e) { if (!(e instanceof sc.SCError)) throw e; }
    const state = await ext.resolveAll(rows);
    for (const n of rows) {
      if (!state.has(n.sc_id)) continue;
      const r = state.get(n.sc_id), dupe = this.db.findDupe({ scId: r ? r.sc_id : null, scUrl: n.url });
      out[n.sc_id] = { none: !r, sc: r ? r.sc_id : null, lib: dupe ? dupe.id : null, cover: n.cover_url || !r ? '' : sc.publicView(r).cover };
    }
    return out;
  }

  async scExpand(url) {
    const now = Date.now();
    for (const [k, [ts]] of [...this.expandCache]) if (now - ts > 600000) this.expandCache.delete(k);
    if (this.expandCache.has(url)) return this.expandCache.get(url)[1];
    const res = ext.sourceOf(url) ? await ext.expand(url) : await sc.expand(url);
    if (this.expandCache.size >= 3) this.expandCache.delete(this.expandCache.keys().next().value);
    this.expandCache.set(url, [now, res]);
    return res;
  }

  enqueueSc(info, playlistId = null, pos = null) {
    const label = info.artist ? `${info.artist} – ${info.title}` : info.title;
    return this.jobs.add('download', label, (job) => this.addSc(job, info, playlistId, pos), { sc_id: info.sc_id, playlist: playlistId });
  }

  // Импорт плейлиста. С playlistId докачивает новые треки в уже существующий плейлист.
  enqueueImport(url, name = null, playlistId = null) {
    return this.jobs.add('import', T('Импорт: {0}', url.replace(/^https?:\/\/(www\.)?(soundcloud\.com\/)?/, '').slice(0, 60)), async (job) => {
      job.stage = T('Читаю плейлист');
      const res = await this.scExpand(url);
      const tracks = res.tracks;
      if (!tracks.length) throw new UserError(T('В плейлисте нет доступных треков'));
      if (playlistId !== null && !this.db.playlist(playlistId)) throw new UserError(T('Плейлист не найден'));
      job.title = T('Импорт: {0}', (name || res.title).slice(0, 60));
      const foreign = !!ext.sourceOf(url), lost = foreign ? await this.extMissing(job, tracks) : new Set();
      job.check();
      if (lost.size === tracks.length && playlistId === null) throw new UserError(T('Ни один трек из этого плейлиста не нашёлся на SoundCloud'));
      const pid = playlistId !== null ? playlistId : this.db.addPlaylist((name || res.title).trim() || T('Плейлист'), url);
      if (foreign) this.db.setMissing(pid, tracks.filter((n) => lost.has(n.sc_id)).map((n) => ({ title: n.title, artist: n.artist, url: n.url })));
      job.meta.playlist = pid; job.meta.missing = lost.size;
      let put = 0;
      for (let i = 0; i < tracks.length; i++) {
        if (job.cancelled()) break;
        if (lost.has(tracks[i].sc_id)) continue;
        put += 1;
        job.progress = (i + 1) / tracks.length;
        job.stage = T('В очередь: {0} из {1}', i + 1, tracks.length);
        this.enqueueSc(tracks[i], pid, playlistId !== null ? null : i);
      }
      job.stage = lost.size ? T('Поставлено в загрузку: {0}. Не нашлось: {1}', put, lost.size) : T('Поставлено в загрузку: {0}', put);
      return pid;
    });
  }

  // Плейлист из другого каталога: ищет каждый трек на SoundCloud. Возвращает ключи тех, которых там нет.
  async extMissing(job, tracks) {
    const todo = tracks.filter((n) => !this.db.findDupe({ scUrl: n.url }));
    const state = await ext.resolveAll(todo, (i) => { job.progress = i / todo.length; job.stage = T('Ищу треки: {0} из {1}', i, todo.length); }, () => job.cancelled());
    return new Set([...state].filter(([, r]) => r === null).map(([k]) => k));
  }

  // Файл пропал или испорчен: скачать заново оттуда же в ту же запись (лайки, плейлисты и текст остаются)
  redownload(tid) {
    const tr = this.db.track(tid), src = tr && (ext.keyOf(tr.sc_url) || tr.sc_id);
    if (!src) throw new UserError(T('Это ваш файл, скачать его заново неоткуда'));
    const info = { sc_id: src, duration: tr.duration, url: tr.sc_url || '', title: tr.title, artist: tr.artist || '', album: tr.album || '', cover_url: '' };
    return this.jobs.add('download', T('Заново: {0}', tr.title), (job) => this.addSc(job, info, null, null, tid), { sc_id: src });
  }

  // Файл, где за mp3-тегом спрятан другой формат: тег отрезаем, расширение ставим настоящее. true, если исправлено.
  async repairFormat(tid) {
    const tr = this.db.track(tid), rel = tr && this.audioRel(tr);
    if (!tr || !rel.toLowerCase().endsWith('.mp3')) return false;
    const bytes = await P.fs.read(rel), found = bytes && tags.foreignBehindId3(bytes);
    if (!found) return false;
    const fixed = await uniquePath(MUSIC, splitPath(tr.file).stem + found.ext);
    await P.fs.write(fixed + '.part', bytes.subarray(found.skip));
    await P.fs.rename(fixed + '.part', fixed);
    this.db.updateTrack(tid, { file: fixed.slice(MUSIC.length + 1) });
    await P.fs.remove(rel);
    return true;
  }

  async addSc(job, info, playlistId = null, pos = null, replace = null) {
    const find = (scId, scUrl) => (replace === null ? this.db.findDupe({ scId: scId || null, scUrl: scUrl || null }) : null);
    const key = ext.isKey(info.sc_id) ? info.sc_id : null;   // трек из YouTube Music или Spotify
    let dupe = find(key ? null : info.sc_id, key ? ext.pageUrl(key) : info.url);
    if (key && !dupe) {
      job.stage = T('Ищу, откуда скачать');
      info = await ext.audioInfo(info);
      dupe = find(info.sc_id, null);
    }
    if (dupe) {
      job.meta.dupe = true;
      if (playlistId !== null) this.db.playlistAdd(playlistId, dupe.id, pos);
      job.stage = T('Уже в библиотеке');
      return dupe.id;
    }

    info = { ...info };
    if (info.sc_id) {
      job.stage = T('Читаю данные трека');
      try {  // свежие метаданные и токен доступа: данные из очереди могли устареть
        const fr = sc.normTrack(await sc.api(`/tracks/${info.sc_id}`));
        if (key && info.album) fr.album = info.album;
        for (const k of ['album', 'policy', 'auth', 'transcodings', 'uploader']) info[k] = (Array.isArray(fr[k]) ? fr[k].length : fr[k]) ? fr[k] : info[k];
        for (const k of ['duration', 'cover_url', 'url', 'artist']) info[k] = info[k] || fr[k];
      } catch (e) { if (!(e instanceof sc.SCError)) throw e; }
    }
    job.check();

    let coverBig = null, coverSmall = null;
    const [big, small] = sc.coverVariants(info.cover_url);
    if (big) {
      try {
        coverBig = await sc.fetchBytes(big);
        try { coverSmall = await sc.fetchBytes(small); } catch (e) { coverSmall = coverBig; }
      } catch (e) { coverBig = coverSmall = null; }
    }

    const title = info.title, artist = info.artist || '';
    const stem = sanitize(artist ? `${artist} - ${title}` : title);
    const tag = key || info.sc_id || String(Math.floor(Date.now() / 1000));
    const base = `${MUSIC}/${stem} [${tag}]`;
    const part = base + '.part';
    job.stage = T('Скачиваю');
    job.progress = 0;
    let suffix;
    try {
      if (!(info.transcodings && info.transcodings.length) && !info.sc_id) throw new sc.SCError(T('нет данных о потоке'));
      const heard = replace === null ? (key && this.previews.ready(key)) || (info.sc_id && this.previews.ready(info.sc_id)) : null;
      const bytes = heard && await P.fs.read(heard);
      if (bytes && bytes.length) {   // трек уже слушали без скачивания: файл есть, сеть не нужна
        job.stage = T('Из прослушанного');
        suffix = splitPath(heard).ext;
        await P.fs.write(part, bytes);
      } else suffix = await sc.download(info, part, { title, artist, album: info.album || '', cover: coverBig }, (f) => { job.progress = f; }, () => job.cancelled());   // теги пишутся в сам файл
    } catch (e) {
      await P.fs.remove(part);
      throw e;
    }
    const dest = base + suffix;
    await P.fs.rename(part, dest);

    let dur = info.duration || 0;
    if (!dur || info.policy === 'SNIP') {
      const bytes = await P.fs.read(dest);
      dur = (bytes && tags.readTags(bytes, dest).duration) || dur;
    }
    if (replace !== null) {
      const old = this.db.track(replace);
      if (!old) { await P.fs.remove(dest); return null; }
      this.db.updateTrack(replace, { file: dest.slice(MUSIC.length + 1), duration: dur });
      if (this.audioRel(old) !== dest) await P.fs.remove(this.audioRel(old));
      job.stage = T('Готово: файл скачан заново');
      return replace;
    }
    let tid;
    dupe = find(info.sc_id, info.url);
    if (dupe) {   // тот же трек успел скачаться в другой задаче
      await P.fs.remove(dest);
      tid = dupe.id;
    } else {
      tid = this.db.addTrack({ title, artist, album: info.album || '', duration: dur, file: dest.slice(MUSIC.length + 1),
        cover: 0, source: key ? { yt: 'ytmusic', sp: 'spotify' }[key.slice(0, 2)] : 'soundcloud', sc_id: info.sc_id || null, sc_url: info.url || null });
      if (coverBig) await this.writeCover(tid, coverBig, coverSmall);
    }
    if (playlistId !== null) this.db.playlistAdd(playlistId, tid, pos);
    // текст ищет отдельная задача: слушать можно сразу, не дожидаясь поиска
    if (this.settings.get('auto_lyrics', true) && !dupe) this.queueLyrics(tid);
    job.stage = T('Готово');
    return tid;
  }

  // ---------------------------------------------------------- удаление
  async deleteTrack(tid, deleteFile = true) {
    const tr = this.db.track(tid);
    if (!tr) return;
    if (deleteFile) await P.fs.remove(this.audioRel(tr));
    for (const p of [`${COVERS}/${tid}.jpg`, `${COVERS}/${tid}_s.jpg`, `${LYRICS}/${tid}.lrc`, `${LYRICS}/${tid}.txt`]) await P.fs.remove(p);
    this.db.deleteTrack(tid);
  }

  // Недокачанные файлы после закрытия приложения посреди загрузки
  async cleanupLeftovers() {
    try {
      for (const n of await P.fs.list(MUSIC)) if (n.endsWith('.part')) await P.fs.remove(`${MUSIC}/${n}`);
      await this.previews.load();
      for (const n of await P.fs.list(TMP)) await P.fs.rmdir(`${TMP}/${n}`).catch(() => P.fs.remove(`${TMP}/${n}`));
    } catch (e) { /* не страшно */ }
  }
}

export { Cancelled, utf8 };
