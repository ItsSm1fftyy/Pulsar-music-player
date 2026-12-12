// Сборка веб-части приложения в www/: интерфейс + логика одним файлом (esbuild), стили, шрифты, иконка.
// Запуск: npm run build   (затем npx cap sync android копирует www/ в Android-проект)
import * as esbuild from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hoverOnly } from './tools/hover-css.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(root, 'src', 'ui');
const out = path.join(root, 'www');
const release = process.argv.includes('--release');

await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out, { recursive: true });
for (const item of ['index.html', 'icon.svg', 'css', 'fonts']) {
  await fs.cp(path.join(src, item), path.join(out, item), { recursive: true });
}
// подсветка при наведении — только для мыши, на телефоне она залипает после касания (см. tools/hover-css.mjs)
for (const name of await fs.readdir(path.join(out, 'css'))) {
  if (!name.endsWith('.css')) continue;
  const file = path.join(out, 'css', name);
  await fs.writeFile(file, hoverOnly(await fs.readFile(file, 'utf8')));
}

const res = await esbuild.build({
  entryPoints: [path.join(src, 'js', 'app.js')],
  outfile: path.join(out, 'js', 'app.js'),
  bundle: true,
  format: 'esm',
  target: ['chrome100'],   // WebView на Android обновляется через Play Маркет, старше 100 почти не встречается
  minify: release,
  sourcemap: release ? false : 'linked',
  legalComments: 'none',
  // в отладочной сборке плеер доступен из DevTools (chrome://inspect) как window.pulsarDebug
  define: { __PULSAR_DEBUG__: release ? 'false' : 'true' },
  logLevel: 'warning',
  metafile: true,
});
const size = Object.values(res.metafile.outputs).reduce((a, o) => a + o.bytes, 0);
console.log(`www/ собрана${release ? ' (release)' : ''}: ${(size / 1024).toFixed(0)} КБ js`);
