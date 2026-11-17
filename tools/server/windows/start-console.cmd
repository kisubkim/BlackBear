@echo off
rem start-console.cmd: the operations console (web page) in this window. Settings: settings.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-console.ps1" %*
if errorlevel 1 pause
