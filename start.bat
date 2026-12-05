@echo off
chcp 65001 >nul
cd /d "%~dp0"
title AI 跑团 · 房间服务
echo.
echo   正在启动 AI 跑团房间服务...
echo.
python server.py %*
echo.
echo   服务已结束。按任意键关闭窗口。
pause >nul
