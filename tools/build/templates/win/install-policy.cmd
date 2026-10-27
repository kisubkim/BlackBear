@echo off
rem Run as administrator: install-policy.cmd <policy.json> [policy-signing.json]
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-policy.ps1" %*
