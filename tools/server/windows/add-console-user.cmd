@echo off
rem add-console-user.cmd <name> [-Remove], or -List: console admin accounts
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0add-console-user.ps1" %*
if errorlevel 1 pause
