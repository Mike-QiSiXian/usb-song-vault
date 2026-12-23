@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 U盘歌库...
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:5178"
node server.js
pause
