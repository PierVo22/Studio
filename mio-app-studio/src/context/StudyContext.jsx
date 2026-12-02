import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import {
  fetchUserSubjects,
  saveSubjectToDB,
  deleteSubjectFromDB,
  saveFileBlob,
  deleteFileBlob,
  fetchUserFiles,
  getFileUrl,
  isVideoFile,
  toMp3Name,
} from '../services/dbService';

// Stesso host della pagina, porta 5000: serve perché il browser invii il cookie di sessione
const AUDIO_API =
  import.meta.env.VITE_AUDIO_API_URL || `${window.location.protocol}//${window.location.hostname}:5000`;

const StudyContext = createContext();

export function StudyProvider({ children, currentUser, onLogout }) {
  const [subjects, setSubjects] = useState([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState(null);
  // Salvataggi delle materie ancora in corso (id → promise): i file di una materia nuova aspettano questi
  const pendingSubjects = useRef(new Map());
  const [activeAudio, setActiveAudio] = useState(null);
  const [activePdf, setActivePdf] = useState(null);

  // Stato persistente della trascrizione (non si azzera cambiando vista o PDF)
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeProgress, setTranscribeProgress] = useState(null);
  const [transcribeError, setTranscribeError] = useState(null);
  const [lastTranscript, setLastTranscript] = useState(null);

  // Carica materie e file da SQLite all'avvio o al cambio utente
  useEffect(() => {
    let isMounted = true;

    async function loadUserData() {
      setLoadingData(true);
      setLoadError(null);
      try {
        // Solo l'elenco di materie e file (pochi KB): i contenuti si scaricano quando si apre un file
        const [dbSubjects, dbFiles] = await Promise.all([fetchUserSubjects(), fetchUserFiles()]);
        if (!isMounted) return;

        const hydratedSubjects = dbSubjects.map((sub) => {
          const pdfFiles = [];
          const audioFiles = [];
          dbFiles
            .filter((f) => f.subjectId === sub.id)
            .forEach((f) => {
              const item = { id: f.key, title: f.fileName, url: getFileUrl(f.key), date: '' };
              (f.fileName.toLowerCase().endsWith('.pdf') ? pdfFiles : audioFiles).push(item);
            });
          return { ...sub, pdfFiles, audioFiles };
        });

        setSubjects(hydratedSubjects);
      } catch (err) {
        console.error('Errore nel caricamento dei dati:', err);
        if (isMounted) setLoadError('Impossibile caricare materie e file. Controlla che il server database sia avviato.');
      } finally {
        if (isMounted) setLoadingData(false);
      }
    }

    loadUserData();
    return () => { isMounted = false; };
  }, [currentUser]);

  // Polling continuo in background su GET /api/progress finché transcribing è true
  useEffect(() => {
    if (!transcribing) return;

    let cancelled = false;
    const fetchProgress = async () => {
      try {
        const res = await fetch(`${AUDIO_API}/api/progress`, { credentials: 'include' });
        if (res.ok && !cancelled) {
          const data = await res.json();
          setTranscribeProgress(data);
        }
      } catch {
        // Ignora errori temporanei durante l'avvio
      }
    };

    fetchProgress();
    const intervalId = setInterval(fetchProgress, 1500);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [transcribing]);

  // Avvia la trascrizione dell'audio attivo e conserva il risultato anche se NotesPanel viene smontato
  const startTranscription = async () => {
    if (!activeAudio) {
      alert('Nessun file audio selezionato o in riproduzione nel player.');
      return;
    }
    if (transcribing) return;

    setTranscribing(true);
    setTranscribeError(null);
    setTranscribeProgress({ phase: 'converting', percent: 0 });

    try {
      const formData = new FormData();
      let audioBlob = null;
      const fileName = activeAudio.title || activeAudio.name || 'audio_lezione.mp3';

      if (activeAudio instanceof Blob) {
        audioBlob = activeAudio;
      } else if (typeof activeAudio === 'string' && activeAudio.startsWith('blob:')) {
        const res = await fetch(activeAudio);
        audioBlob = await res.blob();
      } else if (activeAudio?.url && typeof activeAudio.url === 'string') {
        const res = await fetch(activeAudio.url, { credentials: 'include' });
        audioBlob = await res.blob();
      }

      if (!(audioBlob instanceof Blob)) {
        throw new Error('Impossibile recuperare il file audio binario da inviare al server.');
      }

      formData.append('audio', audioBlob, fileName);
      if (activeAudio.id) {
        formData.append('fileKey', activeAudio.id);
      }

      const response = await fetch(`${AUDIO_API}/api/transcribe`, {
        method: 'POST',
        body: formData,
        credentials: 'include',
      });

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        const rawText = await response.text();
        console.error('Risposta non-JSON ricevuta dal server:', rawText);
        throw new Error(
          `Errore server (${response.status}): l'endpoint /api/transcribe non ha restituito JSON.`
        );
      }

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Errore durante la trascrizione.');
      }

      // Salva il risultato con un id univoco così NotesPanel può prelevarlo subito o appena viene riaperto
      setLastTranscript({
        id: Date.now(),
        fileName,
        text: data.transcript,
      });
    } catch (err) {
      console.error(err);
      setTranscribeError(err.message);
    } finally {
      setTranscribing(false);
      setTranscribeProgress(null);
    }
  };

  const clearLastTranscript = () => setLastTranscript(null);

  const addSubject = (name) => {
    const trimmedName = name.trim();
    if (!trimmedName) return null;

    const existing = subjects.find(
      (s) => s.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (existing) return existing.id;

    // Date.now() da solo non basta: nell'import ZIP si creano più materie nello stesso millisecondo
    const newId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const newSubject = { id: newId, name: trimmedName, pdfFiles: [], audioFiles: [] };

    setSubjects((prev) => [...prev, newSubject]);
    const saving = saveSubjectToDB(newId, trimmedName)
      .catch((err) => console.error(`Salvataggio della materia "${trimmedName}" non riuscito:`, err))
      .finally(() => pendingSubjects.current.delete(newId));
    pendingSubjects.current.set(newId, saving);
    return newId;
  };

  const deleteSubject = async (subjectId) => {
    await deleteSubjectFromDB(subjectId);
    setSubjects((prev) => prev.filter((s) => s.id !== subjectId));
  };

  const addFileToSubject = async (subjectId, fileItem, rawFile, isPdf) => {
    // Un video viene salvato dal server come mp3: il nome finale si conosce già adesso,
    // così anche il controllo dei duplicati lavora sul nome .mp3
    const isVideo = !isPdf && isVideoFile(rawFile);
    let newFileItem = isVideo
      ? { ...fileItem, title: toMp3Name(fileItem.title), id: `${subjectId}_${toMp3Name(fileItem.title)}` }
      : fileItem;

    const targetSub = subjects.find((s) => s.id === subjectId);
    if (targetSub) {
      const list = isPdf ? targetSub.pdfFiles : targetSub.audioFiles;
      if (list.some((f) => f.title === newFileItem.title)) {
        if (isVideo) URL.revokeObjectURL(fileItem.url);
        return false;
      }
    }

    // Una materia appena creata deve esistere sul server prima di potervi salvare file
    await pendingSubjects.current.get(subjectId);

    // Al server va il nome originale: è dall'estensione (.mp4, …) che riconosce i video da convertire
    let saved;
    try {
      saved = await saveFileBlob(subjectId, fileItem.title, rawFile);
    } catch (err) {
      if (isVideo) URL.revokeObjectURL(fileItem.url);
      alert(`Impossibile caricare "${fileItem.title}": ${err.message}`);
      return null; // null = errore, false = file già presente
    }

    // Player e trascrizione devono usare l'mp3 salvato sul server, non il video originale
    if (saved.converted) {
      URL.revokeObjectURL(fileItem.url);
      newFileItem = { ...newFileItem, title: saved.fileName, id: saved.key, url: getFileUrl(saved.key) };
    }

    setSubjects((prev) =>
      prev.map((sub) => {
        if (sub.id !== subjectId) return sub;
        const list = isPdf ? sub.pdfFiles : sub.audioFiles;
        if (list.some((f) => f.title === newFileItem.title)) return sub;
        return isPdf
          ? { ...sub, pdfFiles: [...sub.pdfFiles, newFileItem] }
          : { ...sub, audioFiles: [...sub.audioFiles, newFileItem] };
      })
    );
    return true;
  };

  const deleteFile = async (subjectId, fileName, isPdf) => {
    await deleteFileBlob(subjectId, fileName);
    setSubjects((prev) =>
      prev.map((sub) => {
        if (sub.id !== subjectId) return sub;
        return isPdf
          ? { ...sub, pdfFiles: sub.pdfFiles.filter((f) => f.title !== fileName) }
          : { ...sub, audioFiles: sub.audioFiles.filter((f) => f.title !== fileName) };
      })
    );
  };

  return (
    <StudyContext.Provider
      value={{
        currentUser,
        onLogout,
        subjects,
        loadingData,
        loadError,
        activeAudio,
        setActiveAudio,
        activePdf,
        setActivePdf,
        addSubject,
        deleteSubject,
        addFileToSubject,
        deleteFile,
        transcribing,
        transcribeProgress,
        transcribeError,
        lastTranscript,
        startTranscription,
        clearLastTranscript,
      }}
    >
      {children}
    </StudyContext.Provider>
  );
}

export const useStudy = () => useContext(StudyContext);