// Языки интерфейса. Ключ перевода — русская строка: t('Настройки') вернёт её на выбранном языке,
// а если перевода нет, останется русский текст. Подстановки: t('Найдено: {n}', { n: 5 }).
// Язык выбирается при загрузке страницы (из сохранённых настроек или языка системы); смена языка
// в настройках перезагружает окно, поэтому всё, что посчитано при запуске модулей, тоже переводится.
import { DICT } from './i18n/dict.js';

export const LANGS = [['ru', 'Русский'], ['uk', 'Українська'], ['en', 'English'], ['de', 'Deutsch'], ['es', 'Español']];
const CODES = LANGS.map((x) => x[0]);
const COL = { uk: 0, en: 1, de: 2, es: 3 };  // столбец в словаре; у русского столбца нет, это сам ключ
const LOCALES = { ru: 'ru-RU', uk: 'uk-UA', en: 'en-US', de: 'de-DE', es: 'es-ES' };

// язык системы: первый из списка браузера, который мы знаем; иначе английский
export function systemLang() {
  const list = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en'];
  for (const l of list) {
    const c = String(l).toLowerCase().split('-')[0];
    if (CODES.includes(c)) return c;
    if (c === 'be') return 'ru';
  }
  return 'en';
}
// настройка lang: 'auto' или код языка. У прежних версий настройки языка не было, и они были на русском:
// если настройки уже есть, а языка в них нет, остаёмся на русском.
export function resolveLang(cfg) {
  const v = cfg && cfg.lang;
  if (CODES.includes(v)) return v;
  if (v == null && cfg && Object.keys(cfg).length) return 'ru';
  return systemLang();
}
function stored() {
  try { return JSON.parse(localStorage.getItem('pulsar.settings') || '{}') || {}; } catch (e) { return {}; }
}

export const LANG = resolveLang(stored());
export const LOCALE = LOCALES[LANG];
const col = COL[LANG];

function fill(s, vars) {
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}
export function t(s, vars) {
  if (col != null) { const e = DICT[s]; if (e && e[col]) s = e[col]; }
  return fill(s, vars);
}
// Множественное число. Ключ — три русские формы («трек», «трека», «треков»). У украинского те же три формы
// (в словаре через «|»), у английского, немецкого и испанского две: одна штука и все остальные.
export function plural(n, one, few, many) {
  let forms = [one, few, many];
  if (col != null) { const e = DICT[one + '|' + few + '|' + many]; if (e && e[col]) forms = e[col].split('|'); }
  const a = Math.abs(n);
  if (forms.length === 2) return a === 1 ? forms[0] : forms[1];
  const m100 = a % 100, m10 = a % 10;
  if (m100 > 10 && m100 < 20) return forms[2];
  if (m10 > 1 && m10 < 5) return forms[1];
  return m10 === 1 ? forms[0] : forms[2];
}
// «5 треков», «1 track»
export const count = (n, one, few, many) => `${n} ${plural(n, one, few, many)}`;

// дробное число: запятая везде, кроме английского (×1,25 / ×1.25)
export const DS = LANG === 'en' ? '.' : ',';
export const dec = (x, digits) => {
  const s = Number(x).toFixed(digits);
  return LANG === 'en' ? s : s.replace('.', ',');
};

// сравнение строк по правилам языка (сортировка по названию)
const collator = new Intl.Collator(LOCALE);
export const compare = (a, b) => collator.compare(a, b);

// Дата и день недели для островка. Русский — как в прежних версиях, остальные языки через Intl.
const RU_MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const RU_MON_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const RU_DAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const RU_DAYS_LONG = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const pad = (n) => String(n).padStart(2, '0');
const fmtCache = new Map();
const intl = (opts) => {
  const k = JSON.stringify(opts);
  if (!fmtCache.has(k)) fmtCache.set(k, new Intl.DateTimeFormat(LOCALE, opts));
  return fmtCache.get(k);
};
export function weekdayLabel(d, kind) {
  if (kind !== 'long' && kind !== 'short') return '';
  if (LANG === 'ru') return kind === 'long' ? RU_DAYS_LONG[d.getDay()] : RU_DAYS[d.getDay()];
  const s = intl({ weekday: kind }).format(d).replace(/\.$/, '');
  return kind === 'short' ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
export function dateLabel(d, kind) {
  if (LANG === 'ru') {
    if (kind === 'long') return `${d.getDate()} ${RU_MONTHS[d.getMonth()]}`;
    if (kind === 'mid') return `${d.getDate()} ${RU_MON_SHORT[d.getMonth()]}`;
    if (kind === 'short') return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
    return '';
  }
  if (kind === 'long') return intl({ day: 'numeric', month: 'long' }).format(d);
  if (kind === 'mid') return intl({ day: 'numeric', month: 'short' }).format(d);
  if (kind === 'short') return intl({ day: '2-digit', month: '2-digit' }).format(d);
  return '';
}

// короткое название месяца (0 — январь) для графиков
export const monthLabel = (m) => (LANG === 'ru' ? (m === 4 ? 'май' : RU_MON_SHORT[m]) : intl({ month: 'short' }).format(new Date(2024, m, 1)).replace(/\.$/, ''));

// Переводит неизменную разметку index.html: текст и подписи (title, aria-label, placeholder).
export function translateStatic(root = document.body) {
  document.documentElement.lang = LANG;
  if (col == null) return;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walk.nextNode()) nodes.push(walk.currentNode);
  for (const n of nodes) {
    const s = n.nodeValue.trim();
    if (s && DICT[s]) n.nodeValue = n.nodeValue.replace(s, t(s));
  }
  for (const el of root.querySelectorAll('[title], [aria-label], [placeholder]')) {
    for (const a of ['title', 'aria-label', 'placeholder']) {
      const v = el.getAttribute(a);
      if (v && DICT[v]) el.setAttribute(a, t(v));
    }
  }
}
