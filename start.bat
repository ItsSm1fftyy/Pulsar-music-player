@echo off
chcp 65001 >nul
rem Velvet Needle: запуск без окна консоли. Если ничего не открылось, запустите start-console.bat и посмотрите сообщение.
cd /d "%~dp0"
where pythonw >nul 2>nul
if %errorlevel%==0 (
  start "" pythonw run.py
  exit /b
)
where pyw >nul 2>nul
if %errorlevel%==0 (
  start "" pyw -3 run.py
  exit /b
)
echo Python 3.8 или новее не найден.
echo Установите его с https://www.python.org/downloads/ и отметьте галочку "Add python.exe to PATH".
pause
