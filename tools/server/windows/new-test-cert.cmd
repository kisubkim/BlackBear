@echo off
rem Run as administrator: self-signed certificate for tests only.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0new-test-cert.ps1" %*
if errorlevel 1 pause
