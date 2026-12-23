@echo off
rem Double-click to open the library in your browser. Keep the window open while you use it.
cd /d "%~dp0"
rem Installs what JavVault needs: a few minutes the first time, a second when nothing changed.
set COREPACK_ENABLE_DOWNLOAD_PROMPT=0
call corepack pnpm install --frozen-lockfile --config.confirmModulesPurge=false
if errorlevel 1 (
  echo.
  echo JavVault couldn't be prepared. Is Node.js 22 or 24 installed, and is there an internet connection?
  pause
  exit /b 1
)
call corepack pnpm start --open
if errorlevel 1 pause
