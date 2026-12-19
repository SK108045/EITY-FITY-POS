@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\stop-source-pos.ps1"
if errorlevel 1 (
  echo.
  echo Could not stop Oraforge POS. Read the message above.
  pause
)
