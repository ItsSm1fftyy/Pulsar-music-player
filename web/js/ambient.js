// Фон «сияние»: три цветных пятна, медленно плывущие по экрану.
// Раньше это были CSS-анимации огромных элементов: браузер перерисовывал и смешивал весь экран 60 раз в секунду,
// а вместе с ним пересчитывал размытие всех «стеклянных» панелей. Это занимало целое ядро процессора даже на паузе.
// Теперь пятна рисуются на маленьком холсте (1/8 размера окна; пятна — плавные градиенты, при растяжении картинка та же)
// и обновляются 8 раз в секунду: пятна плывут примерно на 10 пикселей в секунду, а края у них размытые на сотни пикселей,
// поэтому шаг около пикселя не виден.
// Видимость, прозрачность и то, движутся ли пятна, по-прежнему задают стили .blob (тема, «Анимации», экономный режим),
// сами элементы .blob только не рисуются.

const SCALE = 8, FPS = 8, FPS_COVERED = 3;
// Геометрия совпадает с прежними стилями: размер, положение (в vmax и долях окна), конечный сдвиг и масштаб, длительность
const BLOBS = [
  { size: 78, x: (W, H, v) => -22 * v, y: (W, H, v) => -30 * v, dx: 30, dy: 22, s: 1.15, dur: 38 },
  { size: 78, x: (W, H, v) => W - 50 * v, y: (W, H, v) => H - 44 * v, dx: -26, dy: -20, s: 0.9, dur: 46 },
  { size: 54, x: (W) => W * 0.3, y: (W, H) => H * 0.25, dx: -18, dy: 16, s: 1.25, dur: 52 },
];

// ease-in-out = cubic-bezier(.42, 0, .58, 1): находим t по x делением пополам
function easeInOut(x) {
  const bz = (t, a, b) => 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t;
  let lo = 0, hi = 1;
  for (let i = 0; i < 22; i++) { const m = (lo + hi) / 2; if (bz(m, 0.42, 0.58) < x) lo = m; else hi = m; }
  return bz((lo + hi) / 2, 0, 1);
}

const rgb = (s) => { const m = (s || '').match(/[\d.]+/g); return m && m.length >= 3 ? m.slice(0, 3).map(Number) : null; };

let cv = null, g = null, els = [], sig = '', last = 0, t0 = performance.now();

export function init() {
  const amb = document.getElementById('ambient'); if (!amb) return;
  els = [...amb.querySelectorAll('.blob')];
  cv = document.createElement('canvas'); cv.id = 'ambient-cv';
  amb.insertBefore(cv, amb.querySelector('.cover-bg'));
  g = cv.getContext('2d', { alpha: true });
  document.documentElement.classList.add('cv-ambient');
  window.addEventListener('resize', () => { sig = ''; });
  new MutationObserver(wake).observe(document.body, { attributes: true, attributeFilter: ['data-bg'] });
  wake();
}

// Следующий кадр ждём по таймеру: requestAnimationFrame подряд будил бы браузер на каждом обновлении экрана (до 144 раз
// в секунду) даже на паузе и с ровным фоном, где рисовать нечего.
let timer = 0, raf = 0;
function plan(ms) { timer = setTimeout(() => { raf = requestAnimationFrame(loop); }, ms); }
function wake() { clearTimeout(timer); cancelAnimationFrame(raf); raf = requestAnimationFrame(loop); }

function loop(now) {
  // под открытым экраном «Сейчас играет» фон виден только сквозь сильное размытие: там хватает и 3 кадров
  const bg = document.body.dataset.bg;
  if (bg !== 'aurora' && bg !== 'gradient') { if (cv.width !== 1) { sig = ''; cv.width = cv.height = 1; } return; }  // фон без пятен: холст не нужен, цикл стоит до смены фона
  const fps = document.body.classList.contains('np-open') ? FPS_COVERED : FPS;
  plan(1000 / fps - 17);
  last = now;
  draw(now);
}

function draw(now) {
  const W = window.innerWidth, H = window.innerHeight, v = Math.max(W, H) / 100;
  const cw = Math.ceil(W / SCALE), ch = Math.ceil(H / SCALE);
  const root = getComputedStyle(document.documentElement);
  const A = rgb(root.getPropertyValue('--a')), B = rgb(root.getPropertyValue('--b'));
  const speed = parseFloat(root.getPropertyValue('--speed')) || 1;
  if (!A || !B) return;
  const st = els.map((el) => { const cs = getComputedStyle(el); return { on: cs.display !== 'none', op: parseFloat(cs.opacity) || 0, anim: cs.animationName !== 'none' }; });
  const moving = st.some((x) => x.on && x.anim);
  const sec = (now - t0) / 1000;
  const phase = (b) => { if (!moving) return 0; const p = (sec * speed / b.dur) % 2; return easeInOut(p > 1 ? 2 - p : p); };
  const ph = BLOBS.map((b, i) => (st[i].anim ? phase(b) : 0));
  // ничего не изменилось с прошлого кадра — не трогаем холст (иначе браузер снова пересоберёт экран)
  const key = [W, H, A, B, st.map((x) => +x.on + ':' + x.op).join(','), ph.map((p) => p.toFixed(4)).join(',')].join('|');
  if (key === sig) return;
  sig = key;
  if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
  g.setTransform(1 / SCALE, 0, 0, 1 / SCALE, 0, 0);
  g.clearRect(0, 0, W, H);
  const colors = [A, B, A.map((c, k) => (c + B[k]) / 2)];
  BLOBS.forEach((b, i) => {
    if (!st[i].on || st[i].op <= 0) return;
    const e = ph[i], half = (b.size * v) / 2;
    const cx = b.x(W, H, v) + half + b.dx * v * e, cy = b.y(W, H, v) + half + b.dy * v * e, r = half * (1 + (b.s - 1) * e);
    const [cr, cg, cb] = colors[i].map(Math.round);
    const grad = g.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, `rgba(${cr},${cg},${cb},${st[i].op})`);
    grad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
    g.fillStyle = grad;
    g.fillRect(cx - r, cy - r, 2 * r, 2 * r);
  });
}
