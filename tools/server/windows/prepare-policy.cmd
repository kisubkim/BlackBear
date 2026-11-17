@echo off
rem prepare-policy.cmd <policy.json> <key folder> [-Version N] [-Expires YYYY-MM-DD] [-Publish]
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0prepare-policy.ps1" %*
if errorlevel 1 pause
