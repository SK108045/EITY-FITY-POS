@echo off
title Oraforge POS - Local Browser
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\start-source-pos.ps1"
if errorlevel 1 (
  echo.
  echo Oraforge POS could not start. Read the message above and try again.
  pause
)
