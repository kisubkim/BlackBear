@echo off
rem Run as administrator: serves the mirror and policy folders with IIS.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-iis.ps1" %*
if errorlevel 1 pause
