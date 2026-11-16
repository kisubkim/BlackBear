@echo off
rem publish-policy.cmd <signed policy> [policy-signing.json] [-Force]
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0publish-policy.ps1" %*
if errorlevel 1 pause
