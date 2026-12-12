// Запуск Gradle для Android-проекта с Java из Android Studio (на PATH стоит старая Java 8).
// Пример: node tools/gradle.mjs assembleDebug
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const android = path.join(root, 'android');
const win = process.platform === 'win32';

function findJava() {
  const cands = [
    process.env.PULSAR_JAVA_HOME,
    win && 'C:\\Program Files\\Android\\Android Studio\\jbr',
    !win && '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
    !win && '/opt/android-studio/jbr',
    process.env.JAVA_HOME,
  ].filter(Boolean);
  return cands.find((p) => fs.existsSync(path.join(p, 'bin', win ? 'java.exe' : 'java')));
}

const javaHome = findJava();
if (!javaHome) {
  console.error('Не нашёл Java: установите Android Studio или укажите папку в PULSAR_JAVA_HOME');
  process.exit(1);
}
const args = process.argv.slice(2);
// полный путь в кавычках: в пути к проекту есть пробелы, а cmd не всегда ищет в текущей папке
const cmd = win ? '"' + path.join(android, 'gradlew.bat') + '"' : './gradlew';
const r = spawnSync(cmd, args.length ? args : ['assembleDebug'], {
  cwd: android,
  stdio: 'inherit',
  shell: win,
  env: { ...process.env, JAVA_HOME: javaHome },
});
process.exit(r.status ?? 1);
