@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  Restarting qq-bridge (kills the old one first)...
echo.
node scripts\restart.js
if errorlevel 1 (
  echo.
  echo node not found in PATH, trying the bundled one...
  "node" scripts\restart.js
)
echo.
pause
