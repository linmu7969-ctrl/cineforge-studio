@echo off
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0start-workbench.ps1" %*
if errorlevel 1 pause
