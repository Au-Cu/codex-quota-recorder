@echo off
setlocal
cd /d "%~dp0"
node "src\app.js" --no-open
