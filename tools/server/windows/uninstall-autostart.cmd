@echo off
rem Run as administrator: removes the scheduled task.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall-autostart.ps1" %*
if errorlevel 1 pause
