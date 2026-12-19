#!/usr/bin/env sh
# Velvet Needle: запуск на Linux. Нужен Python 3.8+ и Chrome или Firefox (подойдут и Chromium, Brave, Vivaldi, Edge).
cd "$(dirname "$0")" || exit 1
if command -v python3 >/dev/null 2>&1; then exec python3 run.py "$@"; fi
echo "Python 3 не найден. Установите его пакетным менеджером, например: sudo apt install python3"
exit 1
