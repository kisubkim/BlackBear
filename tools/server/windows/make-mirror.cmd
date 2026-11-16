@echo off
rem make-mirror.cmd <folder with release files> [version]
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0make-mirror.ps1" %*
if errorlevel 1 pause
