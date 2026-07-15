@echo off
setlocal
title Claude GUI - Install

echo ============================================
echo   Claude GUI - installing dependencies
echo ============================================
echo.

REM Check Node.js
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found in PATH.
    echo Install Node.js LTS from https://nodejs.org and run again.
    pause
    exit /b 1
)

for /f "delims=" %%v in ('node -v') do echo Node.js: %%v
echo.

REM Check claude CLI
where claude >nul 2>nul
if errorlevel 1 (
    echo [WARNING] CLI 'claude' not found in PATH.
    echo The app will build, but the chat needs Claude Code installed.
    echo Install: npm install -g @anthropic-ai/claude-code
    echo.
)

cd /d "%~dp0"

echo Installing dependencies (npm install)...
echo Uses prebuilt binaries (no C++ compiler needed).
echo.
call npm install
if errorlevel 1 (
    echo.
    echo [ERROR] npm install failed.
    echo Usually a network drop - just run this file again (downloads resume).
    pause
    exit /b 1
)

echo.
echo ============================================
echo   Done! Run: start.bat
echo ============================================
pause
