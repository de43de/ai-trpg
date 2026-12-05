@echo off
title Stop AI TRPG

set PORT=8848
set FOUND=0

for /f "tokens=5" %%a in ('netstat -ano ^| findstr "LISTENING" ^| findstr ":%PORT% "') do (
    taskkill /f /pid %%a >nul 2>nul
    set FOUND=1
)

taskkill /f /fi "WINDOWTITLE eq AI TRPG Server*" >nul 2>nul

if "%FOUND%"=="1" (
    echo   Stopped the server on port %PORT%.
) else (
    echo   Nothing listening on port %PORT%.
)
ping -n 2 127.0.0.1 >nul
