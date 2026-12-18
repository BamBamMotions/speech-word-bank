@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it once from https://nodejs.org then run this again.
  pause
  exit /b
)
if not exist node_modules (
  echo First start: downloading the offline engines. This needs internet once and can take a few minutes...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 echo.& echo The engine download failed. Cloud and Vosk still work. Connect to the internet and run start.bat again to add the other offline models.
)
node server.js
pause
