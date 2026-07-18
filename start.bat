@echo off
REM zimage-web launcher. Pure ASCII (do NOT rename to Chinese - GBK codepage breaks it).
setlocal
cd /d "%~dp0"

REM free port 7866 if something is still listening
for /f "tokens=5" %%a in ('netstat -ano ^| findstr :7866 ^| findstr LISTENING') do taskkill /F /PID %%a >nul 2>&1

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js not found. Install from https://nodejs.org (LTS) then re-run.
  pause
  exit /b 1
)

node server.js --open-browser
pause
