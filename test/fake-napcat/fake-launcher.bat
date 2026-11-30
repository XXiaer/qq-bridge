@echo off
echo launched-ok > "%~dp0launched.txt"
echo cwd=%cd% >> "%~dp0launched.txt"
echo arg1=%1 >> "%~dp0launched.txt"
