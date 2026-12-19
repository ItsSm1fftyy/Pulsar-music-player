// Настройки интерфейса лежат в одном JSON. Логика знает только пару ключей,
// остальное хранит как есть, чтобы интерфейс мог добавлять новые опции.
import { P } from './platform.js';
import { SETTINGS_FILE } from './config.js';

export class Settings {
  constructor() { this.data = {}; this._saving = Promise.resolve(); }

  async load() {
    // .tmp — на случай, если сохранение прервалось между записью и переименованием
    for (const f of [SETTINGS_FILE, SETTINGS_FILE + '.tmp']) {
      try {
        const d = JSON.parse((await P.fs.readText(f)) || 'null');
        if (d && typeof d === 'object' && !Array.isArray(d)) { this.data = d; return; }
      } catch (e) { /* испорченный файл: пробуем следующий, иначе пустые настройки */ }
    }
  }

  get(key, def) { return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : def; }

  all() { return { ...this.data }; }

  replace(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return this._saving;
    const raw = JSON.stringify(obj);
    if (raw.length > 200000) return this._saving;
    this.data = obj;
    // записи идут строго друг за другом: две одновременные путали временный файл
    this._saving = this._saving.catch(() => {}).then(async () => {
      await P.fs.write(SETTINGS_FILE + '.tmp', raw);
      await P.fs.rename(SETTINGS_FILE + '.tmp', SETTINGS_FILE);
    });
    return this._saving;
  }
}
