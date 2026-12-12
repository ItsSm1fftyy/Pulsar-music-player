// Перевод интерфейса. Исходный язык — русский: ключ словаря и есть русская строка,
// поэтому код читается как раньше, а без перевода показывается оригинал.
// T('Текст {0}', x) — перевод с подстановкой; plural() в util.js склоняет через tp().
// Язык выбирается до загрузки остальных модулей (строки констант переводятся при импорте),
// смена языка перезапускает страницу.
import { DICT } from './dict.js';

export const LANGS = [['auto', null], ['ru', 'Русский'], ['uk', 'Українська'], ['en', 'English'], ['de', 'Deutsch'], ['es', 'Español']];
const ORDER = ['uk', 'en', 'de', 'es'];   // порядок переводов в DICT
const KEY = 'pulsar.lang';

const store = (() => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } })();
export const choice = () => (store && store.getItem(KEY)) || 'auto';

function detect() {
  const c = choice();
  if (c !== 'auto') return c;
  if (typeof document === 'undefined') return 'ru';   // проверки на Node: русский
  const list = typeof navigator !== 'undefined' ? (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]) : [];
  for (const l of list) {
    const code = String(l || '').slice(0, 2).toLowerCase();
    if (code === 'ru' || ORDER.includes(code)) return code;
  }
  return 'en';
}

export let lang = detect();
let idx = ORDER.indexOf(lang);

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

export function setLang(code) {
  if (store) { if (code === 'auto') store.removeItem(KEY); else store.setItem(KEY, code); }
  location.reload();
}

// Готовая разметка index.html: тексты и подсказки переводятся один раз при запуске
const ATTRS = ['title', 'placeholder', 'aria-label', 'data-tip', 'alt'];
export function translateDom(root) {
  if (idx < 0 || !root) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const s = n.nodeValue, k = s.trim();
    if (k && DICT[k] && DICT[k][idx]) n.nodeValue = s.replace(k, DICT[k][idx]);
  }
  for (const el of root.querySelectorAll('*')) {
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && DICT[v.trim()] && DICT[v.trim()][idx]) el.setAttribute(a, DICT[v.trim()][idx]);
    }
  }
}

if (typeof document !== 'undefined') {
  document.documentElement.lang = lang;
  if (document.body) translateDom(document.body);
  else document.addEventListener('DOMContentLoaded', () => translateDom(document.body), { once: true });
}
