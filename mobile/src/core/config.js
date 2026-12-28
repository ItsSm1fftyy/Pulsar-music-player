// Адреса внешних сервисов и общие константы (как pulsar/config.py).
// Адреса можно подменить через configure(): так проверки идут на заглушки.
export const VERSION = '1.5.0-android';

export const config = {
  SC_SITE: 'https://soundcloud.com',
  SC_API: 'https://api-v2.soundcloud.com',
  // чужие каталоги: названия и состав плейлистов (см. ext.js)
  YTM: 'https://music.youtube.com',
  SPOTIFY: 'https://open.spotify.com',
  LRC_BASE: 'https://lrclib.net',
  // дополнительные источники текстов: NetEase (с таймингами) и lyrics.ovh (без таймингов)
  NETEASE_BASE: 'https://music.163.com',
  OVH_BASE: 'https://api.lyrics.ovh',
  UA: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  UA_LRC: `VelvetNeedle/${VERSION} (local music player)`,
};

export function configure(over) {
  for (const [k, v] of Object.entries(over || {})) if (v) config[k] = String(v).replace(/\/+$/, '');
}

// Папки внутри данных приложения
export const MUSIC = 'music';
export const COVERS = 'covers';
export const LYRICS = 'lyrics';
export const TMP = 'tmp';
export const PREVIEW = 'preview';         // треки, которые слушают без скачивания
export const WALLPAPERS = 'wallpapers';   // галерея обоев
export const THUMBS = 'wallpapers/thumbs';
export const DB_FILE = 'library.json';
export const HISTORY_FILE = 'history.jsonl';   // история прослушиваний: одна запись — одна строка
export const SETTINGS_FILE = 'settings.json';
export const CID_FILE = 'sc_client_id.txt';

export const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wav', '.webm']);
export const MIME = {
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.opus': 'audio/ogg', '.wav': 'audio/wav', '.webm': 'audio/webm',
};

// Части пути: «папка/имя.mp3» → { dir, name, stem, ext }
export function splitPath(p) {
  const i = p.lastIndexOf('/');
  const name = i >= 0 ? p.slice(i + 1) : p;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : '';
  return { dir: i >= 0 ? p.slice(0, i) : '', name, stem: dot > 0 ? name.slice(0, dot) : name, ext };
}
