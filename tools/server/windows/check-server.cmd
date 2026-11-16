@echo off
rem check-server.cmd [-Hash] [-Url <url>]
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-server.ps1" %*
if errorlevel 1 pause
