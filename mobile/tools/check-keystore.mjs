// Перед релизной сборкой: есть ли android/keystore.properties и файл ключа. После: где лежит готовый APK.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const android = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'android');
const props = path.join(android, 'keystore.properties');
const apk = path.join(android, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');

if (process.argv.includes('--done')) {
  console.log(fs.existsSync(apk) ? '\nГотово, подписанный APK: ' + apk : '\nAPK не найден: ' + apk);
  process.exit(fs.existsSync(apk) ? 0 : 1);
}
const fail = (msg) => { console.error('\n' + msg + '\n'); process.exit(1); };
if (!fs.existsSync(props)) fail('Нет android/keystore.properties. Скопируйте android/keystore.properties.example в keystore.properties и впишите путь к ключу и пароль.');
const vals = Object.fromEntries(fs.readFileSync(props, 'utf8').split(/\r?\n/).filter((l) => /^\s*[^#\s][^=]*=/.test(l))
  .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
for (const k of ['storeFile', 'storePassword', 'keyAlias']) if (!vals[k]) fail('В keystore.properties не заполнено: ' + k);
if (/(^|[^\\])\\([^\\]|$)/.test(vals.storeFile)) fail('В пути к ключу одиночные обратные косые черты \\ — Java их не поймёт. Замените их на / (например C:/Users/имя/pulsar-release.jks).');
if (vals.storePassword === 'ВПИШИ_ПАРОЛЬ') fail('В keystore.properties вместо ВПИШИ_ПАРОЛЬ впишите свой пароль и сохраните файл.');
const store = path.resolve(android, 'app', vals.storeFile.replace(/\\\\/g, '/'));
if (!fs.existsSync(store)) fail('Не найден файл ключа: ' + store);
