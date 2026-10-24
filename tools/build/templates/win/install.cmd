@echo off
rem Runs install.ps1 without changing the machine's script execution policy.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
