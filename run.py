#!/usr/bin/env python3
"""Velvet Needle — локальный музыкальный плеер. Запуск: python run.py"""
import argparse
import json
import os
import socket
import sys
import threading
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pulsar import app, config, launcher, overlay  # noqa: E402


def running_instance(port):
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/api/ping" % port, timeout=1.5) as r:
            return json.loads(r.read().decode()).get("app") == "pulsar"
    except (OSError, ValueError):
        return False


def port_free(port):
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


def main():
    ap = argparse.ArgumentParser(description="Velvet Needle — локальный плеер")
    ap.add_argument("--port", type=int, default=config.DEFAULT_PORT)
    ap.add_argument("--no-window", action="store_true", help="не открывать окно, только сервер")
    ap.add_argument("--browser", default=None, metavar="NAME",
                    help="браузер для окна: auto, chrome, firefox, brave, vivaldi, chromium, edge (по умолчанию из настроек)")
    args = ap.parse_args()

    if not port_free(args.port):
        if running_instance(args.port):
            print("Velvet Needle уже запущен — открываю окно.")
            if not args.no_window:
                launcher.open_window("http://127.0.0.1:%d/" % args.port, args.browser)
            return
        args.port = 0  # порт занят чужой программой — берём свободный

    srv = app.create_server(args.port)
    port = srv.server_address[1]
    url = "http://127.0.0.1:%d/" % port
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print("Velvet Needle работает: %s" % url)
    print("Данные: %s" % config.DATA)

    proc = None
    if not args.no_window:
        proc = launcher.open_window(url, args.browser)
        if proc is None:
            print("Окно приложения недоступно — открыт обычный браузер. Остановить: Ctrl+C или «Выход» в настройках.")
    try:
        while not app.shutdown_event.wait(0.5):
            if proc is not None and proc.poll() is not None:
                break
    except KeyboardInterrupt:
        pass
    overlay.HUB.stop()
    srv.shutdown()
    print("Velvet Needle остановлен.")


if __name__ == "__main__":
    main()
