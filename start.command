#!/usr/bin/env sh
# Velvet Needle: запуск на macOS двойным щелчком. Нужен Python 3.8+ и Chrome или Firefox (подойдут и Brave, Vivaldi, Edge).
cd "$(dirname "$0")" || exit 1
if command -v python3 >/dev/null 2>&1; then exec python3 run.py "$@"; fi
echo "Python 3 не найден. Установите его с https://www.python.org/downloads/"
read -r _
