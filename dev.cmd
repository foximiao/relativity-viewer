@echo off
REM Double-click to run the viewer locally.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0dev.ps1" %*
echo.
pause
