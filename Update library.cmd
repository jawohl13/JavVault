@echo off
rem Double-click to update the library: new titles, metadata, covers, previews; removes missing ones.
rem Reads the movie drive read-only. Extra options: --dry-run, --no-frames, --keep-missing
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
call corepack pnpm sync %*
echo.
pause
