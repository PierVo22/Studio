import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import bcrypt from 'bcryptjs';
import ffmpeg from 'fluent-ffmpeg';
import {
  DB_PATH,
  STORAGE_DIR,
  TEMP_DIR,
  DB_PORT,
  HOST,
  corsOptions,
  SESSION_COOKIE,
  readCookie,
} from './config.js';

// Senza FFMPEG_PATH si usa il comando `ffmpeg` del PATH di sistema
if (process.env.FFMPEG_PATH) ffmpeg.setFfmpegPath(process.env.FFMPEG_PATH);

// ───────────────────────── Tipi di file ─────────────────────────
// Il tipo lo decide il server dall'estensione, non il browser: così non si possono caricare pagine HTML o script
const MIME_TYPES = {
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
};
const mimeFor = (fileName) => MIME_TYPES[path.extname(fileName).toLowerCase()];

// Video caricati come audio: se ne tiene solo la traccia audio, convertita in mp3
const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi'];
const isVideo = (fileName) => VIDEO_EXTENSIONS.includes(path.extname(fileName).toLowerCase());
const toMp3Name = (fileName) => `${path.basename(fileName, path.extname(fileName))}.mp3`;

function extractAudioToMp3(inputPath, outputPath) {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .noVideo()
      .audioCodec('libmp3lame')
      .audioBitrate(128)
      .format('mp3')
      .on('end', resolve)
      .on('error', reject)
      .save(outputPath);
  });
}

// ───────────────────────── Server ─────────────────────────
const app = express();
app.use(cors(corsOptions));
app.use(express.json());

const upload = multer({ dest: path.join(TEMP_DIR, 'db'), limits: { fileSize: 2 * 1024 ** 3 } });
const removeFile = (p) => p && fs.rmSync(p, { force: true });

let db;
async function initDb() {
  db = await open({
    filename: DB_PATH,
    driver: sqlite3.Database,
  });
  await db.exec('PRAGMA foreign_keys = ON;');

  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      name TEXT NOT NULL,
      FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS files (
      key TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT,
      file_path TEXT NOT NULL,
      FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
    );

    -- Sessioni di accesso. Si salva solo l'hash del codice: chi legge il database non può usarlo per entrare.
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE
    );
  `);
  console.log('Database SQLite inizializzato.');
}
await initDb();

// ───────────────────────── Sessioni ─────────────────────────
const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

async function startSession(res, username) {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.run('INSERT INTO sessions (token_hash, username, expires_at) VALUES (?, ?, ?)', [
    hashToken(token),
    username,
    Date.now() + SESSION_MS,
  ]);
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: SESSION_MS });
}

// Utente della sessione indicata dal cookie, oppure null
async function sessionUser(req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const row = await db.get('SELECT username FROM sessions WHERE token_hash = ? AND expires_at > ?', [
    hashToken(token),
    Date.now(),
  ]);
  return row?.username ?? null;
}

// Tutte le route dei dati passano da qui: l'utente si ricava dal cookie, mai dai dati inviati dal browser
async function requireAuth(req, res, next) {
  try {
    const username = await sessionUser(req);
    if (!username) return res.status(401).json({ error: 'Sessione scaduta: accedi di nuovo.' });
    req.username = username;
    next();
  } catch (err) {
    next(err);
  }
}

const purgeExpiredSessions = () =>
  db.run('DELETE FROM sessions WHERE expires_at <= ?', [Date.now()]).catch((err) => console.error(err));
await purgeExpiredSessions();
setInterval(purgeExpiredSessions, 60 * 60 * 1000).unref();

// ───────────────────────── Limite tentativi di login ─────────────────────────
// Al massimo MAX_FAILURES errori per username ogni 15 minuti, poi blocco fino a fine finestra
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const failures = new Map(); // username minuscolo → { count, since }

function lockedMinutes(username) {
  const entry = failures.get(username.toLowerCase());
  if (!entry) return 0;
  const elapsed = Date.now() - entry.since;
  if (elapsed > FAILURE_WINDOW_MS) {
    failures.delete(username.toLowerCase());
    return 0;
  }
  return entry.count >= MAX_FAILURES ? Math.ceil((FAILURE_WINDOW_MS - elapsed) / 60000) : 0;
}

function recordFailure(username) {
  const key = username.toLowerCase();
  const entry = failures.get(key);
  if (!entry || Date.now() - entry.since > FAILURE_WINDOW_MS) failures.set(key, { count: 1, since: Date.now() });
  else entry.count++;
}

// ───────────────────────── Autenticazione ─────────────────────────
const MAX_USERNAME = 50;
const MAX_PASSWORD_BYTES = 72; // bcrypt ignora tutto ciò che viene dopo il 72° byte

function readCredentials(req) {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  return { username, password };
}

app.post('/api/auth/register', async (req, res) => {
  const { username, password } = readCredentials(req);
  if (!username || !password) return res.status(400).json({ error: 'Username e password obbligatori.' });
  if (username.length > MAX_USERNAME) return res.status(400).json({ error: `Username troppo lungo (massimo ${MAX_USERNAME} caratteri).` });
  if (Buffer.byteLength(password) > MAX_PASSWORD_BYTES) {
    return res.status(400).json({ error: `Password troppo lunga (massimo ${MAX_PASSWORD_BYTES} caratteri).` });
  }

  try {
    const existing = await db.get('SELECT username FROM users WHERE username = ?', [username]);
    if (existing) return res.status(409).json({ error: 'Username già esistente.' });

    const passwordHash = await bcrypt.hash(password, 10);
    await db.run('INSERT INTO users (username, password_hash) VALUES (?, ?)', [username, passwordHash]);
    await startSession(res, username);
    res.json({ success: true, username });
  } catch (err) {
    console.error('Errore registrazione:', err);
    res.status(500).json({ error: 'Errore interno durante la registrazione.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = readCredentials(req);
  if (!username || !password) return res.status(400).json({ error: 'Inserisci username e password.' });

  const minutes = lockedMinutes(username);
  if (minutes) {
    return res.status(429).json({ error: `Troppi tentativi errati: riprova tra ${minutes} minut${minutes === 1 ? 'o' : 'i'}.` });
  }

  try {
    const user = await db.get('SELECT * FROM users WHERE username = ?', [username]);
    const valid = user && (await bcrypt.compare(password, user.password_hash));
    if (!valid) {
      recordFailure(username);
      return res.status(401).json({ error: 'Credenziali non valide.' });
    }

    failures.delete(username.toLowerCase());
    await startSession(res, user.username);
    res.json({ success: true, username: user.username });
  } catch (err) {
    console.error('Errore login:', err);
    res.status(500).json({ error: 'Errore interno durante il login.' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]).catch(() => {});
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'strict', path: '/' });
  res.json({ success: true });
});

// Chi è collegato? Usato dal frontend al caricamento della pagina e dal server audio per verificare le richieste
app.get('/api/auth/me', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ username: req.username });
});

// Da qui in poi tutte le route /api richiedono una sessione valida
app.use('/api', requireAuth);

// ───────────────────────── Controlli di proprietà ─────────────────────────
const ownsSubject = async (subjectId, username) =>
  Boolean(await db.get('SELECT 1 FROM subjects WHERE id = ? AND username = ?', [subjectId, username]));

const ownedFile = (key, username) =>
  db.get(
    `SELECT f.file_path, f.file_name FROM files f
     JOIN subjects s ON f.subject_id = s.id
     WHERE f.key = ? AND s.username = ?`,
    [key, username]
  );

// ───────────────────────── Materie ─────────────────────────
app.get('/api/subjects', async (req, res) => {
  try {
    const subjects = await db.all('SELECT id, name FROM subjects WHERE username = ?', [req.username]);
    res.json(subjects);
  } catch (err) {
    console.error('Errore caricamento materie:', err);
    res.status(500).json({ error: 'Errore caricamento materie.' });
  }
});

app.post('/api/subjects', async (req, res) => {
  const { id, name } = req.body ?? {};
  if (typeof id !== 'string' || typeof name !== 'string' || !id || !name.trim()) {
    return res.status(400).json({ error: 'Dati mancanti.' });
  }
  if (id.length > 100 || name.length > 200) return res.status(400).json({ error: 'Nome o identificativo troppo lungo.' });

  try {
    await db.run('INSERT OR IGNORE INTO subjects (id, username, name) VALUES (?, ?, ?)', [id, req.username, name.trim()]);
    // Se l'id esisteva già ed è di un altro utente, l'inserimento è stato ignorato: non è una materia di chi chiede
    if (!(await ownsSubject(id, req.username))) return res.status(409).json({ error: 'Identificativo materia già in uso.' });
    res.json({ success: true });
  } catch (err) {
    console.error('Errore salvataggio materia:', err);
    res.status(500).json({ error: 'Errore salvataggio materia.' });
  }
});

app.delete('/api/subjects/:id', async (req, res) => {
  const subjectId = req.params.id;
  try {
    if (!(await ownsSubject(subjectId, req.username))) return res.status(404).json({ error: 'Materia non trovata.' });

    const files = await db.all('SELECT file_path FROM files WHERE subject_id = ?', [subjectId]);
    files.forEach((f) => removeFile(f.file_path));

    await db.run('DELETE FROM subjects WHERE id = ?', [subjectId]);
    res.json({ success: true });
  } catch (err) {
    console.error('Errore eliminazione materia:', err);
    res.status(500).json({ error: 'Errore eliminazione materia.' });
  }
});

// ───────────────────────── File ─────────────────────────
app.post('/api/files', upload.single('file'), async (req, res) => {
  const tempPath = req.file?.path;
  const { subjectId } = req.body ?? {};
  let fileName = typeof req.body?.fileName === 'string' ? path.basename(req.body.fileName.trim()) : '';
  let sourcePath = tempPath;

  const reject = (status, error) => {
    removeFile(tempPath);
    return res.status(status).json({ error });
  };

  if (!tempPath || !subjectId || !fileName) return reject(400, 'File o metadati mancanti.');
  if (fileName.length > 255) return reject(400, 'Nome del file troppo lungo.');

  const converted = isVideo(fileName);
  if (!converted && !mimeFor(fileName)) return reject(415, 'Tipo di file non supportato: sono ammessi PDF, audio (mp3, wav, m4a) e video.');

  try {
    if (!(await ownsSubject(subjectId, req.username))) return reject(404, 'Materia non trovata.');

    // Video: si estrae l'audio in mp3 e si butta il video
    if (converted) {
      sourcePath = `${tempPath}.mp3`;
      console.log(`Estrazione audio da "${fileName}"...`);
      try {
        await extractAudioToMp3(tempPath, sourcePath);
      } catch (err) {
        removeFile(sourcePath);
        console.error(`Conversione di "${fileName}" non riuscita:`, err.message);
        return res.status(422).json({ error: 'Impossibile estrarre l\'audio dal video (manca la traccia audio o ffmpeg).' });
      } finally {
        removeFile(tempPath);
      }
      fileName = toMp3Name(fileName);
    }

    const key = `${subjectId}_${fileName}`;

    // La chiave unisce id materia e nome file: un'altra combinazione potrebbe produrre la stessa chiave.
    // Si sovrascrive solo un file dello stesso utente.
    const existing = await db.get('SELECT file_path FROM files WHERE key = ?', [key]);
    if (existing && !(await ownedFile(key, req.username))) {
      removeFile(sourcePath);
      return res.status(409).json({ error: 'Esiste già un file con questo nome.' });
    }

    const safeDiskName = `${Date.now()}_${fileName.replace(/[<>:"/\\|?*]/g, '_')}`;
    const finalPath = path.join(STORAGE_DIR, safeDiskName);
    fs.renameSync(sourcePath, finalPath);
    if (existing) removeFile(existing.file_path);

    await db.run(
      'INSERT OR REPLACE INTO files (key, subject_id, file_name, mime_type, file_path) VALUES (?, ?, ?, ?, ?)',
      [key, subjectId, fileName, mimeFor(fileName), finalPath]
    );

    res.json({ success: true, key, fileName, converted });
  } catch (err) {
    removeFile(tempPath);
    removeFile(sourcePath);
    console.error('Errore salvataggio file:', err);
    res.status(500).json({ error: 'Errore salvataggio file su disco.' });
  }
});

app.get('/api/files', async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT f.key, f.subject_id AS subjectId, f.file_name AS fileName
       FROM files f
       JOIN subjects s ON f.subject_id = s.id
       WHERE s.username = ?`,
      [req.username]
    );
    res.json(rows);
  } catch (err) {
    console.error('Errore recupero lista file:', err);
    res.status(500).json({ error: 'Errore recupero lista file.' });
  }
});

app.get('/api/files/content/:key', async (req, res) => {
  try {
    const row = await ownedFile(req.params.key, req.username);
    if (!row || !fs.existsSync(row.file_path)) {
      return res.status(404).json({ error: 'File non trovato.' });
    }
    // Tipo deciso dall'estensione (vale anche per i file caricati prima di questa versione)
    res.setHeader('Content-Type', mimeFor(row.file_name) || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private');
    res.sendFile(row.file_path);
  } catch (err) {
    console.error('Errore lettura file:', err);
    res.status(500).json({ error: 'Errore lettura file.' });
  }
});

app.delete('/api/files/:key', async (req, res) => {
  try {
    const row = await ownedFile(req.params.key, req.username);
    if (!row) return res.status(404).json({ error: 'File non trovato.' });
    removeFile(row.file_path);
    await db.run('DELETE FROM files WHERE key = ?', [req.params.key]);
    res.json({ success: true });
  } catch (err) {
    console.error('Errore eliminazione file:', err);
    res.status(500).json({ error: 'Errore eliminazione file.' });
  }
});

// Errori non gestiti: un messaggio breve invece dello stack completo. Un caricamento interrotto dal browser è normale.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err?.message === 'Request aborted') {
    console.warn('Caricamento interrotto dal browser.');
  } else if (err instanceof multer.MulterError) {
    if (!res.headersSent) res.status(413).json({ error: `Caricamento non valido: ${err.message}` });
    return;
  } else {
    console.error('Errore:', err);
  }
  if (!res.headersSent) res.status(500).json({ error: 'Errore interno del server.' });
});

app.listen(DB_PORT, HOST, () => {
  console.log(`Server Database avviato su http://${HOST}:${DB_PORT}`);
});
