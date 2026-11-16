@echo off
rem Run as administrator: starts the server at boot (scheduled task).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-autostart.ps1" %*
if errorlevel 1 pause
