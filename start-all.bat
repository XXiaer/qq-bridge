@echo off
chcp 65001 >nul
cd /d "%~dp0"
title qq-bridge

set "NODE=node"
where node >nul 2>&1 || set "NODE=node"

"%NODE%" scripts\start-all.js

echo.
pause >nul
