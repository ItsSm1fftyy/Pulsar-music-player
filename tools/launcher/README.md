# Pulsar.exe

Маленькая программа для Windows: двойной щелчок запускает плеер без окна консоли.
Она находит установленный Python (обычные установки с python.org, лаунчер `py`, PATH) и запускает `run.py`.
Если Python нет, предлагает открыть страницу загрузки; если плеер не стартовал, показывает текст ошибки
(полный журнал: `%TEMP%\pulsar-launch.log`).

Сборка (на любой системе с Go 1.21+, интернет не нужен):

```
python mksyso.py rsrc_windows_amd64.syso i16.png i20.png i24.png i32.png i40.png i48.png i64.png i128.png i256.png
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-H windowsgui -s -w" -o Pulsar.exe .
```

PNG-картинки иконки получаются из `web/icon.svg`, например: `rsvg-convert -w 32 -h 32 web/icon.svg -o i32.png`.
`mksyso.py` упаковывает их в ресурс иконки, который Go вшивает в exe.
