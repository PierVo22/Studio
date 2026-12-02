// Configurazione comune ai due server.
// Tutti i percorsi partono dalla cartella del progetto, non da quella da cui si lancia `node`:
// così dati e file temporanei finiscono sempre nello stesso posto.
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });

// FFMPEG_PATH può essere relativo a mio-app-studio/ (es. ../tools/ffmpeg/ffmpeg): qui diventa assoluto.
// Un nome senza cartella (es. "ffmpeg") resta com'è e viene cercato nel PATH.
const ffmpegPath = process.env.FFMPEG_PATH?.trim();
if (ffmpegPath && /[\\/]/.test(ffmpegPath)) process.env.FFMPEG_PATH = path.resolve(ROOT, ffmpegPath);

// Cartella dei dati (database, file caricati, temporanei). Esclusa da git.
export const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
export const DB_PATH = path.join(DATA_DIR, 'study_dashboard.db');
export const STORAGE_DIR = path.join(DATA_DIR, 'storage');
export const TEMP_DIR = path.join(DATA_DIR, 'tmp');

for (const dir of [DATA_DIR, STORAGE_DIR, TEMP_DIR]) fs.mkdirSync(dir, { recursive: true });

// ───────────────────────── Rete e sicurezza ─────────────────────────
export const AUDIO_PORT = Number(process.env.AUDIO_PORT) || 5000;
export const DB_PORT = Number(process.env.DB_PORT) || 5001;

// Interfaccia di ascolto: di default solo questo computer. 0.0.0.0 = raggiungibile da tutta la rete.
export const HOST = process.env.HOST?.trim() || '127.0.0.1';

// Indirizzo con cui il server audio chiede al server database se una sessione è valida
const internalHost = ['0.0.0.0', '::'].includes(HOST) ? '127.0.0.1' : HOST;
export const DB_INTERNAL_URL = `http://${internalHost.includes(':') ? `[${internalHost}]` : internalHost}:${DB_PORT}`;

// Siti che possono chiamare i server dal browser: solo il frontend (separati da virgola nel .env)
export const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

// Opzioni per il middleware cors: origini ammesse e invio del cookie di sessione
export const corsOptions = { origin: CORS_ORIGINS, credentials: true };

// Cookie della sessione: lo legge solo il server (HttpOnly), non JavaScript
export const SESSION_COOKIE = 'studio_sid';

// Valore di un cookie dall'intestazione della richiesta
export function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}
