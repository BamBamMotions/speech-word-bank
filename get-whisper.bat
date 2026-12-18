@echo off
cd /d "%~dp0"
echo Getting the whisper.cpp program (one time, needs internet)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0get-whisper.ps1"
if errorlevel 1 (
  echo.
  echo Not finished. Read the message above.
) else (
  echo.
  echo Close this window and the app, then run start.bat again.
)
pause
