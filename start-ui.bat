@echo off
cd /d "%~dp0cli"
echo Starting DocLN Downloader Web UI...
node src/server.js
pause
