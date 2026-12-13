@echo off
setlocal
cd /d "%~dp0"
title JobOS - Stages PFE
if not exist "runtime\node.exe" (
  echo Extrayez le ZIP Windows complet. Pour le code source, utilisez npm ci puis npm start.
  pause
  exit /b 1
)
"runtime\node.exe" "scripts\start-student.js" %*
if errorlevel 1 (
  echo Consultez LISEZ-MOI.txt pour les solutions.
  pause
  exit /b 1
)
