@echo off
setlocal
cd /d "%~dp0"
title Rishu Gachizei Local Server

echo =========================================
echo Rishu Gachizei - Local Server
 echo =========================================
if not exist "backend\app_server.py" (
  echo ERROR: backend\app_server.py was not found.
  echo Run this file from the app folder.
  pause
  exit /b 1
)
if not exist "google-client-id.txt" (
  echo ERROR: google-client-id.txt was not found.
  pause
  exit /b 1
)
set "GOOGLE_CLIENT_ID="
set /p "GOOGLE_CLIENT_ID=" < "google-client-id.txt"
if not defined GOOGLE_CLIENT_ID (
  echo ERROR: Please put your Google OAuth client ID in google-client-id.txt.
  pause
  exit /b 1
)
echo(%GOOGLE_CLIENT_ID%|findstr /C:".apps.googleusercontent.com" >nul
if errorlevel 1 (
  echo ERROR: google-client-id.txt does not contain a valid client ID format.
  pause
  exit /b 1
)
where py >nul 2>nul
if errorlevel 1 (
  echo ERROR: Python launcher "py" was not found.
  pause
  exit /b 1
)
py -3 -c "import google.auth" >nul 2>nul
if errorlevel 1 (
  echo Installing Google authentication dependencies...
  py -3 -m pip install -r backend\requirements.txt
  if errorlevel 1 (
    echo ERROR: Dependency installation failed.
    pause
    exit /b 1
  )
)
echo.
echo Open this address in Chrome:
echo http://localhost:8000/mypage.html
echo Leave this window open while using the app.
echo Press Ctrl+C to stop the server.
echo.
py -3 backend\app_server.py
echo.
echo Server stopped.
pause
