@echo off
rem Avvia Tarkov Helper in un server locale (serve Python) e lo apre nel browser.
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (
  start "" http://localhost:8765/
  python -m http.server 8765
) else (
  rem Senza Python: apre direttamente il file (funziona in Chrome/Edge)
  start "" "%~dp0index.html"
)
