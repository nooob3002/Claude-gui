@echo off
setlocal
title Claude GUI

cd /d "%~dp0"

REM If dependencies are missing - run install first
if not exist "node_modules\electron" (
    echo Dependencies not installed. Running install.bat...
    call install.bat
)

echo Starting Claude GUI...
call npm start
