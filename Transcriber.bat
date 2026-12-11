@echo off
rem Starts Bolo (formerly Transcriber): the installed app if present, else a local build.
set "I=%LOCALAPPDATA%\Bolo\transcriber.exe"
if not exist "%I%" set "I=%LOCALAPPDATA%\Transcriber\transcriber.exe"
set "R=%~dp0desktop\src-tauri\target\release\transcriber.exe"
set "D=%~dp0desktop\src-tauri\target\debug\transcriber.exe"
if exist "%I%" (start "" "%I%" & exit /b)
if exist "%R%" (start "" "%R%" & exit /b)
if exist "%D%" (start "" "%D%" & exit /b)
echo Transcriber is not installed. Run the installer from the GitHub release.
pause
