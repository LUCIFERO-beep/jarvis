@echo off
title J.A.R.V.I.S Setup
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
echo.
echo Press any key to close this window...
pause >nul
