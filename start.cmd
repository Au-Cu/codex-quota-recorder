@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 Node.js。请先安装 Node.js 18 或更高版本。
  echo https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules\@openai\codex\bin\codex.js" (
  echo 首次运行，正在安装官方 Codex 运行依赖……
  call npm install --omit=dev
  if errorlevel 1 (
    echo [错误] 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)

node "src\app.js" --open
if errorlevel 1 pause
