@echo off
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 ( python run.py & goto :end )
where py >nul 2>nul
if %errorlevel%==0 ( py -3 run.py & goto :end )
echo Python 3.8 или новее не найден. Установите его с https://www.python.org/downloads/
:end
pause
