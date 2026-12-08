@echo off
title Quantum League Self-Host - install
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup\install.ps1" %*
pause
