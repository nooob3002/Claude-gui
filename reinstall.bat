@echo off
setlocal
title Claude GUI - Clean Reinstall

cd /d "%~dp0"

echo Cleaning previous (broken) install...
if exist "node_modules" (
    rmdir /s /q "node_modules"
)
if exist "package-lock.json" (
    del /q "package-lock.json"
)

echo Clearing npm cache...
call npm cache clean --force >nul 2>nul

echo.
echo Reinstalling with mirrors (.npmrc)...
echo This downloads Electron from npmmirror - more stable.
echo.
call npm install
if errorlevel 1 (
    echo.
    echo [ERROR] Install still failing.
    echo Try running this file again - downloads resume on retry.
    pause
    exit /b 1
)

echo.
echo ============================================
echo   Done! Run: start.bat
echo ============================================
pause
