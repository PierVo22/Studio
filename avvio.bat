@echo off
setlocal
title Avvio Piattaforma Studio
rem Avvio Piattaforma Studio: server audio (Whisper), server database (SQLite) e frontend (Vite).
rem Si puo' lanciare da qualsiasi cartella: i percorsi partono sempre da quella dello script.

cd /d "%~dp0mio-app-studio" || (
  echo Errore: cartella mio-app-studio non trovata.
  pause
  exit /b 1
)

rem --- Controlli preliminari ---
where node >nul 2>nul || (
  echo Errore: Node.js non trovato. Serve Node 20.9 o superiore: https://nodejs.org
  pause
  exit /b 1
)
for /f %%v in ('node -p "process.versions.node.split('.')[0]"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 20 (
  echo Errore: Node versione %NODE_MAJOR% troppo vecchia. Serve Node 20.9 o superiore.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Errore: dipendenze mancanti. Esegui prima: cd mio-app-studio ^&^& npm install
  pause
  exit /b 1
)
set HAS_FFMPEG=
if defined FFMPEG_PATH set HAS_FFMPEG=1
findstr /r /c:"^FFMPEG_PATH=." .env >nul 2>nul && set HAS_FFMPEG=1
where ffmpeg >nul 2>nul && set HAS_FFMPEG=1
if not defined HAS_FFMPEG echo Attenzione: ffmpeg non trovato, la trascrizione non funzionera'.

echo ========================================
echo Avvio dei servizi in corso...
echo ========================================

rem 1. Server trascrizione Whisper (porta 5000)
start "Server Audio (Whisper)" cmd /k node server\ServerAudio.js

rem 2. Server database SQLite e autenticazione (porta 5001)
start "Server Database (SQLite)" cmd /k node server\ServerDB.js

rem 3. Frontend React + Vite (porta 5173)
start "Frontend React" cmd /k npm run dev

echo Attesa avvio server...
timeout /t 3 /nobreak >nul

start "" http://localhost:5173

echo Servizi avviati in tre finestre separate: chiudile per fermare l'app.
endlocal
