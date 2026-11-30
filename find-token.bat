@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  Finding the local API token and writing it into config.json...
echo.
node scripts\find-token.js %*
if errorlevel 1 (
  echo.
  echo node not found in PATH, trying the bundled one...
  "node" scripts\find-token.js %*
)
echo.
pause
