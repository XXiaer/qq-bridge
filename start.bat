@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  Starting qq-bridge...  (Ctrl+C to stop)
echo.
node src\bridge.js
if errorlevel 1 (
  echo.
  echo node not found in PATH, trying the bundled one...
  "node" src\bridge.js
)
echo.
pause
