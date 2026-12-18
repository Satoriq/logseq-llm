@echo off
rem The Bridge button in the panel opens this file. It installs, repairs and starts the Bridge without a window.
rem Windows may have PowerShell blocked; then the panel learns at once that this did not work.
title Logseq AI
set "POWERSHELL=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
"%POWERSHELL%" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0run-in-background.ps1" install
if errorlevel 1 (>"%~dp0..\bridge\setup-result.txt" echo failed)
