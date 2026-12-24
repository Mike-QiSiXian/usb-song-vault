@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 U盘歌库（默认端口 5178，被占用会自动顺延，窗口由程序自己打开）...
node server.js --client
pause
