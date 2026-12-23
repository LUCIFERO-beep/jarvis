@echo off
title J.A.R.V.I.S
cd /d "%~dp0"
if exist "%~dp0JARVIS.exe" (
  start "" "%~dp0JARVIS.exe"
  exit /b 0
)
if not exist "%~dp0logs" mkdir "%~dp0logs"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.5 or newer is required: https://nodejs.org
  pause
  exit /b 1
)
echo Starting J.A.R.V.I.S on http://127.0.0.1:7700 ...
start "" "http://127.0.0.1:7700"
node src\server.js
pause
