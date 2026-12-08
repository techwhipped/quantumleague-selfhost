@echo off
rem A Windows PC that only runs match servers, for a community whose backend runs elsewhere (Windows or Linux).
title Quantum League Self-Host - server machine
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup\install.ps1" -Machine %*
pause
