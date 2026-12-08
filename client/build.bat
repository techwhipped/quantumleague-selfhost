@echo off
rem Builds QLClient.dll and QLStart.exe. Needs the Visual Studio C++ Build Tools.
setlocal
set "PATH=%SystemRoot%\System32;%SystemRoot%;%SystemRoot%\System32\WindowsPowerShell\v1.0"
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set "VS=%%i"
call "%VS%\VC\Auxiliary\Build\vcvars64.bat" >nul 2>nul
cd /d "%~dp0"
if not exist out mkdir out
cl /nologo /O2 /MT /LD /EHsc /W3 /DUNICODE QLClient.cpp /Fo:out\ /Fe:out\QLClient.dll /link /NOLOGO user32.lib kernel32.lib || exit /b 1
cl /nologo /O2 /MT /EHsc /W3 /DUNICODE QLStart.cpp /Fo:out\ /Fe:out\QLStart.exe /link /NOLOGO || exit /b 1
echo built
