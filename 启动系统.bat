@echo off
chcp 65001 >nul
title 魔方比赛成绩系统
cd /d "%~dp0"
set "NODE="
if exist "%~dp0node\node.exe" set "NODE=%~dp0node\node.exe"
if not defined NODE (
  for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
)
if not defined NODE (
  color 0C
  echo.
  echo   [错误] 没有找到 Node.js 运行环境。
  echo   请到 https://nodejs.org 下载安装 Node.js（18 及以上）后再试。
  echo.
  pause
  exit /b 1
)
echo.
echo   ============================================
echo     魔方比赛成绩系统  正在启动...
echo     关闭本窗口 = 停止服务
echo   ============================================
echo.
start "" /b cmd /c "timeout /t 3 >nul & start "" http://localhost:5173/ & timeout /t 2 >nul & start "" http://localhost:5173/screen"
"%NODE%" server.js
echo.
echo   服务已停止。
pause
