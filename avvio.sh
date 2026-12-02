#!/usr/bin/env bash
# Avvio Piattaforma Studio: server audio (Whisper), server database (SQLite) e frontend (Vite).
# Si può lanciare da qualsiasi cartella: i percorsi partono sempre da quella dello script.

# Node locale opzionale: se esiste ~/.local/node22 viene usato al posto di quello di sistema
if [ -x "$HOME/.local/node22/bin/node" ]; then
  export PATH="$HOME/.local/node22/bin:$PATH"
fi

APP="$(cd "$(dirname "$0")/mio-app-studio" && pwd)" || exit 1
cd "$APP" || exit 1

# Controlli preliminari
if ! command -v node >/dev/null 2>&1; then
  echo "Errore: Node.js non trovato. Serve Node 20.9 o superiore." >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Errore: Node $(node -v) è troppo vecchio. Serve Node 20.9 o superiore." >&2
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "Errore: dipendenze mancanti. Esegui prima: cd mio-app-studio && npm install" >&2
  exit 1
fi
if [ -z "$FFMPEG_PATH" ] && ! grep -qs '^FFMPEG_PATH=.' .env && ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Attenzione: ffmpeg non trovato, la trascrizione non funzionerà." >&2
fi

echo "========================================"
echo "Avvio dei servizi in corso..."
echo "========================================"

PIDS=()
cleanup() {
  trap - INT TERM EXIT
  echo
  echo "Arresto dei servizi..."
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null
  done
  wait 2>/dev/null
  exit 0
}
trap cleanup INT TERM EXIT

# 1. Server trascrizione Whisper (porta 5000)
node server/ServerAudio.js &
PIDS+=($!)

# 2. Server database SQLite e autenticazione (porta 5001)
node server/ServerDB.js &
PIDS+=($!)

# 3. Frontend React + Vite (porta 5173)
# (vite lanciato direttamente e non tramite `npm run dev`, così Ctrl+C lo ferma davvero)
./node_modules/.bin/vite &
PIDS+=($!)

echo "Attesa avvio server..."
sleep 3

if command -v xdg-open >/dev/null 2>&1 && [ -n "$DISPLAY$WAYLAND_DISPLAY" ]; then
  xdg-open http://localhost:5173 >/dev/null 2>&1 &
else
  echo "Apri nel browser: http://localhost:5173"
fi

echo "Servizi attivi. Premi Ctrl+C per fermarli tutti."
wait
