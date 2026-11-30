@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  Opening WorkBuddy web console for login...
echo.
node scripts\open-cli.js %*
if errorlevel 1 (
  echo.
  echo node not found in PATH, trying the bundled one...
  "node" scripts\open-cli.js %*
)
echo.
pause
