@echo off
rem Runs uninstall.ps1 without changing the script execution policy. The install
rem folder (with this file) is removed in the background after this batch file exits.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" %*
