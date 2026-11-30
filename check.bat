@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  Running environment check...
echo.
node scripts\check.js %*
if errorlevel 1 (
  echo.
  echo node not found in PATH, trying the bundled one...
  "node" scripts\check.js %*
)
echo.
pause
