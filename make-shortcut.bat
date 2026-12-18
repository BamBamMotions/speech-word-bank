@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d=[Environment]::GetFolderPath('Desktop'); $s=(New-Object -ComObject WScript.Shell).CreateShortcut($d+'\Speech Word Bank.lnk'); $s.TargetPath='%~dp0start.bat'; $s.WorkingDirectory='%~dp0'; $s.IconLocation='%~dp0icon.ico'; $s.WindowStyle=7; $s.Description='Speech Word Bank'; $s.Save()"
echo.
echo A "Speech Word Bank" shortcut with the new icon is now on your Desktop.
echo You can right-click it and choose Pin to taskbar.
pause
