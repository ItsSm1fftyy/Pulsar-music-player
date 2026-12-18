// Перевод интерфейса. Исходный язык — русский: ключ словаря и есть русская строка,
// поэтому код читается как раньше, а без перевода показывается оригинал.
// T('Текст {0}', x) — перевод с подстановкой.
// Это слова логики и оболочки (core/, device/); у самого интерфейса свой словарь — ui/js/i18n.js.
// Язык выбирается до загрузки остальных модулей, смена языка перезапускает страницу.
import { DICT } from './dict.js';

const ORDER = ['uk', 'en', 'de', 'es'];   // порядок переводов в DICT

// Выбор хранится в настройках интерфейса (pulsar.settings → lang). pulsar.lang — место, где он лежал до версии 1.2.

const store = (() => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } })();
export function choice() {
  if (!store) return 'auto';
  let v = null;
  try { v = (JSON.parse(store.getItem('pulsar.settings') || '{}') || {}).lang; } catch (e) { /* испорченная запись */ }
  return v || store.getItem('pulsar.lang') || 'auto';
}

export function systemLang() {
  if (typeof document === 'undefined') return 'ru';   // проверки на Node: русский
  const list = typeof navigator !== 'undefined' ? (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]) : [];
  for (const l of list) {
    const code = String(l || '').slice(0, 2).toLowerCase();
    if (code === 'be') return 'ru';
    if (code === 'ru' || ORDER.includes(code)) return code;
  }
  return 'en';
}

export const langOf = (c) => (c === 'ru' || ORDER.includes(c) ? c : systemLang());
export const lang = langOf(choice());
const idx = ORDER.indexOf(lang);

const fill = (s, args) => (s.indexOf('{') < 0 ? s : s.replace(/\{\{|\}\}|\{(\d+)\}/g, (m, n) => (m === '{{' ? '{' : m === '}}' ? '}' : String(args[n]))));

export function T(key, ...args) {
  const e = idx >= 0 ? DICT[key] : null;
  return fill((e && e[idx]) || key, args);
}

// Склонение: ключ — русские формы через «|». Русский и украинский: одна/несколько/много, остальные: одна/много.
const slav = (n, f) => { const a = Math.abs(n) % 100, b = a % 10; return a > 10 && a < 20 ? f[2] : b > 1 && b < 5 ? f[1] : b === 1 ? f[0] : f[2]; };
export function tp(n, one, few, many) {
  const ru = [one, few, many];
  const e = idx >= 0 ? DICT[ru.join('|')] : null;
  const f = e && e[idx] ? e[idx].split('|') : null;
  if (!f) return slav(n, ru);
  if (lang === 'uk') return slav(n, f.length === 3 ? f : [f[0], f[1], f[1]]);
  return Math.abs(n) === 1 ? f[0] : f[f.length - 1];
}

