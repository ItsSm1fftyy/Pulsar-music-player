// Настройки интерфейса лежат в одном JSON. Логика знает только пару ключей,
// остальное хранит как есть, чтобы интерфейс мог добавлять новые опции.
import { P } from './platform.js';
import { SETTINGS_FILE } from './config.js';

export class Settings {
  constructor() { this.data = {}; }

  async load() {
    try {
      const raw = await P.fs.readText(SETTINGS_FILE);
      const d = raw ? JSON.parse(raw) : null;
      if (d && typeof d === 'object' && !Array.isArray(d)) this.data = d;
    } catch (e) { /* испорченный файл: начинаем с пустых настроек */ }
  }

  get(key, def) { return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : def; }

  all() { return { ...this.data }; }

  async replace(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    const raw = JSON.stringify(obj);
    if (raw.length > 200000) return;
    this.data = obj;
    await P.fs.write(SETTINGS_FILE + '.tmp', raw);
    await P.fs.rename(SETTINGS_FILE + '.tmp', SETTINGS_FILE);
  }
}
