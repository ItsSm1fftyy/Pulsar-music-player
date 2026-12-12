// Обложки из файлов бывают огромными (3000×3000 = 36 МБ в памяти после распаковки).
// Поэтому при первом показе уменьшаем их до 720 и 300 пикселей и сохраняем на сервере один раз.
// Обложки, ужатые раньше (cover = 2, маленькая копия 96–100 px — на телефоне мутная), переделываются из крупной.
import { S } from './store.js';
import { putBlob, rawCoverUrl } from './api.js';
import { bus } from './util.js';
import { T } from '../../i18n/index.js';

const failed = new Set();
let busy = false;

function toBlob(canvas, q) { return new Promise((res) => canvas.toBlob(res, 'image/jpeg', q)); }

const SMALL = 300;

async function shrink(id, smallOnly) {
  const r = await fetch(rawCoverUrl({ id, cover: smallOnly ? 2 : 1 }), { cache: 'no-store' });
  if (!r.ok) throw new Error(T('нет обложки'));
  const bmp = await createImageBitmap(await r.blob());
  const draw = (size, q) => {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    const s = Math.min(bmp.width, bmp.height), sx = (bmp.width - s) / 2, sy = (bmp.height - s) / 2;
    g.drawImage(bmp, sx, sy, s, s, 0, 0, size, size);
    return toBlob(c, q);
  };
  const side = Math.min(bmp.width, bmp.height);
  const small = await draw(Math.min(SMALL, side), 0.86);
  if (smallOnly) { bmp.close(); await putBlob(`/api/cover/${id}?s=1&final=1`, small); return; }
  const big = await draw(Math.min(720, side), 0.88);
  bmp.close();
  await putBlob(`/api/cover/${id}?s=1`, small);
  await putBlob(`/api/cover/${id}?final=1`, big);
}

export async function run() {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const t = S.tracks.find((x) => x.cover === 1 && !failed.has(x.id)) || S.tracks.find((x) => x.cover === 2 && !failed.has(x.id));
      if (!t) break;
      try { await shrink(t.id, t.cover === 2); t.cover = 3; bus.emit('cover-ready', t.id); }
      catch (e) { failed.add(t.id); }
      await new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 800 }) : setTimeout(r, 120)));
    }
  } finally { busy = false; }
}
