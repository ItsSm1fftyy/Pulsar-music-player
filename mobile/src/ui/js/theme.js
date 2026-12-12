// Оформление: темы, цвета, настройки интерфейса и цвета по обложке.
import { clamp } from './util.js';
import { T } from '../../i18n/index.js';

export const PRESETS = {
  mono: { name: T('Графит'), bg: '#0b0b0c', surface: '#17171a', fg: '#f3f3f4', dim: '#8b8b93', a: '#ffffff', b: '#a1a1aa' },
  nocturne: { name: 'Nocturne', bg: '#0d0b22', surface: '#1a1640', fg: '#f4f0ff', dim: '#9d97c7', a: '#ff5c8a', b: '#7c5cff' },
  ember: { name: 'Ember', bg: '#170e0c', surface: '#2c1b16', fg: '#fff1e8', dim: '#c4a597', a: '#ff8a3d', b: '#ff3d5a' },
  lagoon: { name: 'Lagoon', bg: '#06161a', surface: '#0e2c33', fg: '#e8fbff', dim: '#86b5bf', a: '#2ee6c5', b: '#3a8bff' },
  slate: { name: 'Slate', bg: '#14161d', surface: '#232734', fg: '#eef0f6', dim: '#9aa1b5', a: '#9fb4ff', b: '#c58bff' },
  amoled: { name: 'Amoled', bg: '#000000', surface: '#15151a', fg: '#ffffff', dim: '#a3a3ad', a: '#ff4d6d', b: '#ffb347' },
  daylight: { name: 'Daylight', bg: '#ecebff', surface: '#ffffff', fg: '#1b1740', dim: '#6a6697', a: '#5b3df5', b: '#ff4f8b', light: true },
};

export const DEFAULTS = {
  theme: 'mono', cBg: '#0b0b0c', cFg: '#f3f3f4', cA: '#ffffff', cB: '#a1a1aa',
  dynamic: false, bgStyle: 'flat', coverShape: 'rounded', radius: 14, blur: 20, glass: 88, scale: 100,
  density: 'comfortable', font: 'pulsar', grain: false, designV: 3,
  anim: 'full', animSpeed: 100, viz: 'bars', vizSens: 100, vizFps: 60, scopeStyle: 'beam',
  lyricsOn: true, lyricsBar: true, lyricsSize: 100, lyricsAlign: 'left', lyricsFill: 'words', lyricsStyle: 'light',
  lyricsBlur: true, lyricsPlain: true, lyricsAnim: 'flow', lyrics_more: true,
  auto_lyrics: true, concurrency: 2, lowRam: false, autoEco: false, browser: 'auto',
  eqOn: false, eqPreset: 'flat', eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], eqPre: 0, eqAuto: true, eqBass: 0, volPerTrack: false,
  spWidth: 0, spEcho: 0, spEchoTime: 0.32, spOrbit: 0, spOrbitSec: 8, bgDim: 45, bgVer: 0,
};

const FONTS = {
  pulsar: null,
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Iowan Old Style", "Times New Roman", serif',
  mono: 'ui-monospace, "Cascadia Mono", Consolas, "SF Mono", monospace',
  rounded: 'ui-rounded, "Nunito", "Arial Rounded MT Bold", "Segoe UI", system-ui, sans-serif',
};
const ROW = { compact: '3rem', comfortable: '3.75rem', roomy: '4.5rem' };

let base = PRESETS.nocturne;
let coverColors = null;
let cfg = { ...DEFAULTS };
const root = document.documentElement;

// Новый интерфейс (designV 3) один раз ставит тему «Графит» и спокойный фон. Остальные настройки не трогаются,
// прежние темы и фоны остаются в списке и выбираются вручную.
const DESIGN_KEYS = ['theme', 'cBg', 'cFg', 'cA', 'cB', 'bgStyle', 'grain', 'glass', 'blur', 'dynamic'];
export function mergeSettings(saved) {
  const m = { ...DEFAULTS, ...(saved || {}) };
  if (saved && Object.keys(saved).length && (saved.designV || 0) < DEFAULTS.designV) {
    for (const k of DESIGN_KEYS) m[k] = DEFAULTS[k];
    m.designV = DEFAULTS.designV;
  }
  // раньше «заливка строки» была переключателем, теперь три режима
  if (m.lyricsFill === true || m.lyricsFill === 1) m.lyricsFill = 'words';
  else if (!['words', 'line', 'off'].includes(m.lyricsFill)) m.lyricsFill = m.lyricsFill ? 'words' : 'off';
  if (!['flow', 'pop', 'fade', 'off'].includes(m.lyricsAnim)) m.lyricsAnim = 'flow';
  if (!['bars', 'wave', 'ring', 'scope', 'off'].includes(m.viz)) m.viz = 'bars';
  if (!['beam', 'phosphor', 'circle', 'xy'].includes(m.scopeStyle)) m.scopeStyle = 'beam';
  return m;
}

const hex2rgb = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const rgb2hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
function lum([r, g, b]) { const f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); }
function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; let h = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60;
  }
  return [h, s, l];
}
function hsl2hex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return rgb2hex(f(0) * 255, f(8) * 255, f(4) * 255);
}

function tokens() {
  if (cfg.theme === 'custom') {
    const bg = hex2rgb(cfg.cBg), fg = hex2rgb(cfg.cFg);
    const mix = (p) => rgb2hex(...bg.map((v, i) => v + (fg[i] - v) * p));
    return { bg: cfg.cBg, surface: mix(.09), fg: cfg.cFg, dim: mix(.6), a: cfg.cA, b: cfg.cB, light: lum(bg) > .5 };
  }
  return PRESETS[cfg.theme] || PRESETS.nocturne;
}

function paintAccent() {
  const light = !!base.light;
  let a = base.a, b = base.b;
  if (cfg.dynamic && coverColors && coverColors.mono) {
    // бесцветная обложка: два близких приглушённых тона (второй чуть темнее/светлее), чтобы градиенты не пропали
    const [h, s] = rgb2hsl(...hex2rgb(coverColors[0])), ss = clamp(s, .06, .2);
    a = hsl2hex(h, ss, light ? .3 : .8); b = hsl2hex(h + 20, ss, light ? .44 : .62);
  } else if (cfg.dynamic && coverColors) [a, b] = coverColors.map((h) => tune(h, light));
  root.style.setProperty('--a', a);
  root.style.setProperty('--b', b);
  const on = lum(hex2rgb(a)) > .45 && lum(hex2rgb(b)) > .35 ? '#10101a' : '#ffffff';
  root.style.setProperty('--on-a', on);
}

// Цвета с обложки делаем яркими и читаемыми на выбранной теме
function tune(hex, light) {
  const [h, s, l] = rgb2hsl(...hex2rgb(hex));
  return hsl2hex(h, clamp(s, .55, .95), light ? clamp(l, .36, .5) : clamp(l, .52, .68));
}

// Экономия в фоне: пока окно свёрнуто или не в фокусе, действует режим экономии, сам выбор пользователя не меняется
let bgEco = false;
export const isLow = () => !!cfg.lowRam || bgEco;
export const inBackgroundEco = () => bgEco;
export function setBackgroundEco(on) {
  on = !!on && !!cfg.autoEco;
  if (on === bgEco) return false;
  bgEco = on;
  applySettings(cfg);
  return true;
}

export function applySettings(next) {
  cfg = mergeSettings(next);
  base = tokens();
  root.dataset.boot = cfg.theme;
  const st = root.style;
  st.setProperty('--bg', base.bg); st.setProperty('--surface', base.surface);
  st.setProperty('--fg', base.fg); st.setProperty('--dim', base.dim);
  root.dataset.light = base.light ? '1' : '0';
  if (!cfg.autoEco) bgEco = false;
  const low = !!cfg.lowRam || bgEco;
  st.setProperty('--radius', cfg.radius + 'px');
  st.setProperty('--blur', cfg.blur + 'px');
  st.setProperty('--glass', cfg.glass + '%');
  st.setProperty('--scale', String(cfg.scale / 100));
  st.setProperty('--speed', String(cfg.animSpeed / 100));
  st.setProperty('--row-h', ROW[cfg.density] || ROW.comfortable);
  st.setProperty('--ly-size', String(cfg.lyricsSize / 100));
  const f = FONTS[cfg.font];
  st.setProperty('--f-text', f || '"Pulsar Text", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif');
  st.setProperty('--f-display', f || '"Pulsar Display", "Pulsar Text", system-ui, sans-serif');
  root.dataset.anim = low && cfg.anim === 'full' ? 'reduced' : cfg.anim;
  root.dataset.low = low ? '1' : '0';
  const b = document.body;
  b.dataset.bg = cfg.bgStyle;
  b.dataset.grain = cfg.grain ? '1' : '0';
  b.dataset.cover = cfg.coverShape;
  b.dataset.lyalign = cfg.lyricsAlign;
  b.dataset.lyfill = cfg.lyricsFill;
  b.dataset.viz = cfg.viz;
  b.dataset.scope = cfg.scopeStyle;
  b.dataset.lystyle = cfg.lyricsStyle;
  b.dataset.lyblur = cfg.lyricsBlur && !low ? '1' : '0';
  b.dataset.lyanim = low && cfg.lyricsAnim !== 'off' ? 'fade' : cfg.lyricsAnim;  // в экономном режиме только проявление, без движения
  paintAccent();
  try { localStorage.setItem('pulsar.settings', JSON.stringify(cfg)); } catch (e) { /* без хранилища тоже работает */ }
  return cfg;
}

export function setCoverColors(colors) { coverColors = colors; paintAccent(); }
export const current = () => cfg;
export const isLight = () => !!base.light;

// ---- цвета по обложке
const cache = new Map();
let cv, cx;
export function extractColors(url) {
  if (cache.has(url)) return Promise.resolve(cache.get(url));
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      try {
        cv = cv || document.createElement('canvas'); cv.width = cv.height = 32;
        cx = cx || cv.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0, 32, 32);
        const px = cx.getImageData(0, 0, 32, 32).data;
        const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
        let chroma = 0, lsum = 0, gr = 0, gg = 0, gb = 0;
        const n = px.length / 4;
        for (let i = 0; i < px.length; i += 4) {
          const [h, s, l] = rgb2hsl(px[i], px[i + 1], px[i + 2]);
          const c = s * (1 - Math.abs(2 * l - 1));
          chroma += c; lsum += l; gr += px[i]; gg += px[i + 1]; gb += px[i + 2];
          if (c < 0.04) continue;  // серые пиксели не голосуют за оттенок (у них «оттенок» — случайный, обычно красный)
          const w = c + 0.02;
          const k = bins[Math.floor(h / 30) % 12];
          k.w += w; k.r += px[i] * w; k.g += px[i + 1] * w; k.b += px[i + 2] * w;
        }
        // Чёрно-белая или почти бесцветная обложка: раньше из неё выжимался яркий случайный цвет (часто похожий
        // на цвета темы, будто подстройка не сработала). Теперь акцент приглушённый, «серебряный», с лёгким оттенком обложки.
        if (chroma / n < 0.07) {
          const avg = rgb2hex(gr / n, gg / n, gb / n);
          const res = [avg, avg]; res.mono = true; res.light = lsum / n;
          if (cache.size > 80) cache.delete(cache.keys().next().value);
          cache.set(url, res); resolve(res); img.src = ''; return;
        }
        const sorted = bins.map((k, i) => ({ ...k, i })).filter((k) => k.w > 0).sort((x, y) => y.w - x.w);
        const col = (k) => rgb2hex(k.r / k.w, k.g / k.w, k.b / k.w);
        const first = sorted[0];
        let second = sorted.find((k) => { const d = Math.abs(k.i - first.i); return Math.min(d, 12 - d) >= 2 && k.w > first.w * .22; });
        const c1 = col(first);
        let c2;
        if (second) c2 = col(second);
        else { const [h, s, l] = rgb2hsl(...hex2rgb(c1)); c2 = hsl2hex(h + 42, s, l); }
        const res = [c1, c2];
        if (cache.size > 80) cache.delete(cache.keys().next().value);
        cache.set(url, res);
        resolve(res);
      } catch (e) { resolve(null); }
      img.src = '';
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
