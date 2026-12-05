@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PORT=8848
if not "%~1"=="" set PORT=%~1

echo   把手机和电脑用 USB 连起来，手机开「USB 调试」，然后跑这个脚本。
echo   成功后手机浏览器打开 http://127.0.0.1:%PORT%
echo.

set ADB=adb
where adb >nul 2>nul || set ADB=C:\xiaomi17t\tools\platform-tools\adb.exe

"%ADB%" devices
"%ADB%" reverse tcp:%PORT% tcp:%PORT%
echo.
echo   反向隧道已建立：手机 127.0.0.1:%PORT%  ->  电脑 127.0.0.1:%PORT%
echo   拔线或重启 adb 后需要重新跑一次。
echo.
pause
