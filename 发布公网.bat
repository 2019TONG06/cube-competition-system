@echo off
chcp 65001 >nul
title 魔方比赛成绩系统 - 公网发布
cd /d "%~dp0"
set "NODE="
if exist "%~dp0node\node.exe" set "NODE=%~dp0node\node.exe"
if not defined NODE (
  for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
)
if not defined NODE (color 0C & echo [错误] 没有找到 Node.js，请先安装 https://nodejs.org & pause & exit /b 1)
echo.
echo   请先确认「启动系统.bat」窗口正在运行（本脚本只负责把网站发布到公网）。
echo.
"%NODE%" tunnel.js
echo.
pause
