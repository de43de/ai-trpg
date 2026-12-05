@echo off
cd /d "%~dp0"
title AI TRPG

set PORT=8848
set ADDR=http://127.0.0.1:%PORT%

netstat -ano | findstr "LISTENING" | findstr ":%PORT% " >nul 2>nul
if %errorlevel%==0 goto open

echo.
echo   AI TRPG - starting server ...
echo.

start "AI TRPG Server" /min cmd /c python server.py --port %PORT%

set /a N=0
:wait
ping -n 2 127.0.0.1 >nul
netstat -ano | findstr "LISTENING" | findstr ":%PORT% " >nul 2>nul
if %errorlevel%==0 goto open
set /a N+=1
if %N% lss 8 goto wait

echo   Failed to start. Check the server window for errors.
pause
exit /b 1

:open
start "" "%ADDR%"
exit
