@echo off
rem Starts the backend and the match servers in the background. Logs: backend\data\backend.log, agent\data\agent.log
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup\run.ps1"
if errorlevel 1 pause
