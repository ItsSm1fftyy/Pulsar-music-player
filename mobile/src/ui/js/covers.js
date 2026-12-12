// Обложки из файлов бывают огромными (3000×3000 = 36 МБ в памяти после распаковки).
// Поэтому при первом показе уменьшаем их до 480 и 96 пикселей и сохраняем на сервере один раз.
import { S } from './store.js';
import { putBlob, rawCoverUrl } from './api.js';
import { bus } from './util.js';

const failed = new Set();
let busy = false;

function toBlob(canvas, q) { return new Promise((res) => canvas.toBlob(res, 'image/jpeg', q)); }

async function shrink(id) {
  const r = await fetch(rawCoverUrl({ id, cover: 1 }), { cache: 'no-store' });
  if (!r.ok) throw new Error('нет обложки');
  const bmp = await createImageBitmap(await r.blob());
  const draw = (size, q) => {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    const s = Math.min(bmp.width, bmp.height), sx = (bmp.width - s) / 2, sy = (bmp.height - s) / 2;
    g.drawImage(bmp, sx, sy, s, s, 0, 0, size, size);
    return toBlob(c, q);
  };
  const big = await draw(Math.min(480, Math.min(bmp.width, bmp.height)), 0.86);
  const small = await draw(96, 0.82);
  bmp.close();
  await putBlob(`/api/cover/${id}?s=1`, small);
  await putBlob(`/api/cover/${id}?final=1`, big);
}

export async function run() {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const t = S.tracks.find((x) => x.cover === 1 && !failed.has(x.id));
      if (!t) break;
      try { await shrink(t.id); t.cover = 2; bus.emit('cover-ready', t.id); }
      catch (e) { failed.add(t.id); }
      await new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 800 }) : setTimeout(r, 120)));
    }
  } finally { busy = false; }
}
