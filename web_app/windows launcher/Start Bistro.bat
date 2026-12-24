@echo off
setlocal
set "APP_DIR=%~dp0.."
set "URL=http://127.0.0.1:4173/"

netstat -ano | findstr ":4173 " >nul 2>&1
if errorlevel 1 (
  pushd "%APP_DIR%"
  start "Bistro POS Server" /min cmd /c "npm run dev"
  popd
  timeout /t 3 /nobreak >nul
)

start "" "%URL%"
