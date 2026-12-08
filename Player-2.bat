@echo off
rem A second player on this PC, for testing: its own launcher, its own account.
set "QL_LAUNCHER_DATA=%LOCALAPPDATA%\QuantumLeague-SelfHost-2"
if exist "%~dp0dist\launcher-next\QuantumLeague-SelfHost.exe" (start "" "%~dp0dist\launcher-next\QuantumLeague-SelfHost.exe") else start "" "%~dp0dist\launcher\QuantumLeague-SelfHost.exe"
