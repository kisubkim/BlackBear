@echo off
rem Starts the Blackbear mirror and policy server in this window (settings: settings.ps1).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-server.ps1" %*
if errorlevel 1 pause
