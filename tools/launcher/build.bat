@echo off
rem Собирает "Velvet Needle.exe" в папке плеера. Компилятор C# входит в Windows 10 и 11.
cd /d "%~dp0"
set CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
"%CSC%" /nologo /codepage:65001 /optimize+ /target:winexe /platform:anycpu /win32icon:icon.ico /win32manifest:launcher.manifest "/out:..\..\Velvet Needle.exe" launcher.cs
