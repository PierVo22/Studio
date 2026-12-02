import JSZip from 'jszip';

// Di default il server database sta sullo stesso host della pagina (localhost o 127.0.0.1), porta 5001.
// Deve essere lo stesso host della pagina perché il cookie di sessione venga inviato.
const API_BASE = `${import.meta.env.VITE_DB_API_URL || `${window.location.protocol}//${window.location.hostname}:5001`}/api`;

// Se il server risponde 401 (sessione scaduta o mai aperta) l'app torna alla schermata di accesso
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (handler) => {
  onUnauthorized = handler;
};

// Tutte le chiamate al server database: inviano il cookie di sessione e gestiscono la sessione scaduta
async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, { ...options, credentials: 'include' });
  if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized();
  return res;
}

// ───────────────────────── Autenticazione ─────────────────────────
// La sessione è un cookie che il browser conserva (30 giorni) e che JavaScript non può leggere:
// per sapere chi è collegato si chiede al server.
export const fetchSessionUser = async () => {
  const res = await apiFetch('/auth/me', { cache: 'no-store' });
  if (!res.ok) return null;
  const data = await res.json();
  return data.username;
};

const sendCredentials = async (endpoint, username, password, fallbackError) => {
  const res = await apiFetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || fallbackError);
  return data.username;
};

export const registerUser = (username, password) =>
  sendCredentials('/auth/register', username, password, 'Errore durante la registrazione');

export const loginUser = (username, password) =>
  sendCredentials('/auth/login', username, password, 'Credenziali non valide');

export const logoutUser = async () => {
  await apiFetch('/auth/logout', { method: 'POST' }).catch(() => {});
};

// ───────────────────────── Materie su SQLite ─────────────────────────
export const fetchUserSubjects = async () => {
  const res = await apiFetch('/subjects');
  if (!res.ok) throw new Error('Errore nel caricamento delle materie');
  return res.json();
};

export const saveSubjectToDB = async (id, name) => {
  const res = await apiFetch('/subjects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, name }),
  });
  if (!res.ok) throw new Error('Errore nel salvataggio della materia');
  return true;
};

export const deleteSubjectFromDB = async (subjectId) => {
  const res = await apiFetch(`/subjects/${encodeURIComponent(subjectId)}`, { method: 'DELETE' });
  return res.ok;
};

// ───────────────────────── Gestione File (Compatibile con IndexedDB) ─────────────────────────
export const saveFileBlob = async (subjectId, fileName, fileBlob) => {
  const formData = new FormData();
  formData.append('subjectId', subjectId);
  formData.append('fileName', fileName);
  formData.append('file', fileBlob, fileName);

  const res = await apiFetch('/files', {
    method: 'POST',
    body: formData,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Errore nel salvataggio del file sul server');
  // Per i video il server salva solo l'audio in mp3: fileName è il nome finale, converted dice se è successo
  return data;
};

// ───────────────────────── Video → audio ─────────────────────────
// Stesso elenco del server (ServerDB.js): questi file vengono salvati come mp3
const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi'];

export const isVideoFile = (file) => {
  const name = file.name.toLowerCase();
  return file.type?.startsWith('video/') || VIDEO_EXTENSIONS.some((ext) => name.endsWith(ext));
};

// "lezione.mp4" → "lezione.mp3"
export const toMp3Name = (fileName) => fileName.replace(/\.[^./\\]+$/, '') + '.mp3';

export const deleteFileBlob = async (subjectId, fileName) => {
  const key = `${subjectId}_${fileName}`;
  const res = await apiFetch(`/files/${encodeURIComponent(key)}`, { method: 'DELETE' });
  return res.ok;
};

export const deleteSubjectBlobs = async (subjectId) => {
  // Delegato alla cancellazione della materia su SQLite (ON DELETE CASCADE + rimozione fisica)
  return await deleteSubjectFromDB(subjectId);
};

// URL da cui il browser legge un file salvato. Player e visualizzatore PDF lo usano direttamente:
// il file viene scaricato solo quando si apre, e l'audio arriva a pezzi (si può saltare avanti subito).
// Il browser allega da solo il cookie di sessione anche a queste richieste.
export const getFileUrl = (key) => `${API_BASE}/files/content/${encodeURIComponent(key)}`;

// Elenco dei file dell'utente (solo nomi e materie, nessun contenuto): è una richiesta leggera
export const fetchUserFiles = async () => {
  const res = await apiFetch('/files');
  if (!res.ok) throw new Error('Errore nel caricamento dell\'elenco dei file');
  return res.json();
};

// Scarica il contenuto di TUTTI i file: serve solo per l'esportazione ZIP
export const getAllBlobs = async () => {
  const fileList = await fetchUserFiles();
  return Promise.all(
    fileList.map(async (item) => {
      const blobRes = await apiFetch(`/files/content/${encodeURIComponent(item.key)}`);
      if (!blobRes.ok) throw new Error(`File non trovato sul server: ${item.fileName}`);
      return {
        key: item.key,
        subjectId: item.subjectId,
        fileName: item.fileName,
        blob: await blobRes.blob(),
      };
    })
  );
};

// ───────────────────────── Esportazione ZIP ─────────────────────────
export const exportAllFilesAsZip = async (subjects) => {
  const zip = new JSZip();
  const storedBlobs = await getAllBlobs();

  if (storedBlobs.length === 0) {
    alert('Nessun file presente nel database da esportare.');
    return;
  }

  storedBlobs.forEach((item) => {
    const subject = subjects.find((s) => s.id === item.subjectId);
    const subjectName = subject ? subject.name : 'Altro';
    const safeFolderName = subjectName.replace(/[<>:"/\\|?*]/g, '_');
    zip.folder(safeFolderName).file(item.fileName, item.blob);
  });

  try {
    const content = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(content);
    const link = document.createElement('a');
    link.href = url;
    link.download = `StudyDashboard_Backup_${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error('Errore durante la creazione dello zip:', err);
    alert('Errore durante la generazione del backup ZIP.');
  }
};