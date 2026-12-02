import React, { useState, useEffect } from 'react';
import { useStudy } from '../context/StudyContext';
import { exportAllFilesAsZip, isVideoFile } from '../services/dbService';
import JSZip from 'jszip';
import './css/Sidebar.css';

export default function Sidebar() {
  const {
    subjects,
    activeAudio,
    activePdf,
    setActiveAudio,
    setActivePdf,
    addSubject,
    deleteSubject,
    addFileToSubject,
    deleteFile,
  } = useStudy();

  const [selectedSubjectId, setSelectedSubjectId] = useState('');
  const [newSubjectName, setNewSubjectName] = useState('');
  const [duplicateSubjectId, setDuplicateSubjectId] = useState(null);

  useEffect(() => {
    if (subjects.length === 0) {
      setSelectedSubjectId('');
    } else if (!selectedSubjectId || !subjects.some((s) => s.id === selectedSubjectId)) {
      setSelectedSubjectId(subjects[0].id);
    }
  }, [subjects, selectedSubjectId]);

  const handleCreateSubjectSubmit = (e) => {
    e.preventDefault();
    if (newSubjectName.trim()) {
      const newId = addSubject(newSubjectName);
      if (newId) {
        setSelectedSubjectId(newId);
      }
      setNewSubjectName('');
    }
  };

  const getMimeType = (filename) => {
    const ext = filename.split('.').pop().toLowerCase();
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'mp3') return 'audio/mpeg';
    if (ext === 'wav') return 'audio/wav';
    if (ext === 'm4a') return 'audio/mp4';
    if (ext === 'mp4' || ext === 'm4v') return 'video/mp4';
    if (ext === 'mov') return 'video/quicktime';
    if (ext === 'mkv') return 'video/x-matroska';
    if (ext === 'webm') return 'video/webm';
    if (ext === 'avi') return 'video/x-msvideo';
    return 'application/octet-stream';
  };

  const handleFileUpload = async (event, explicitSubjectId = null) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const targetId = explicitSubjectId || selectedSubjectId;
    setDuplicateSubjectId(null);

    if (file.name.endsWith('.zip')) {
      try {
        const zip = new JSZip();
        const zipContent = await zip.loadAsync(file);

        const createdFoldersMap = new Map();
        subjects.forEach((sub) => {
          createdFoldersMap.set(sub.name.trim().toLowerCase(), sub.id);
        });

        for (const [, zipEntry] of Object.entries(zipContent.files)) {
          if (!zipEntry.dir) {
            const fileName = zipEntry.name.toLowerCase();

            if (
              /\.(mp3|wav|m4a|pdf)$/.test(fileName) ||
              isVideoFile({ name: fileName }) // i video vengono salvati come mp3
            ) {
              const blob = await zipEntry.async('blob');

              const pathParts = zipEntry.name.split('/');
              const folderName = pathParts.length > 1 ? pathParts[0] : null;
              const realFileName = pathParts[pathParts.length - 1];

              const standardizedFile = new File([blob], realFileName, {
                type: getMimeType(realFileName),
              });

              let destSubjectId = targetId;

              if (folderName) {
                const folderKey = folderName.trim().toLowerCase();

                if (!createdFoldersMap.has(folderKey)) {
                  const newSubId = addSubject(folderName.trim());
                  if (newSubId) {
                    createdFoldersMap.set(folderKey, newSubId);
                  }
                }

                if (createdFoldersMap.has(folderKey)) {
                  destSubjectId = createdFoldersMap.get(folderKey);
                }
              }

              if (destSubjectId) {
                const isPdf = standardizedFile.name.toLowerCase().endsWith('.pdf');
                const fileUrl = URL.createObjectURL(standardizedFile);
                const newFileItem = {
                  id: `${destSubjectId}_${standardizedFile.name}`,
                  title: standardizedFile.name,
                  url: fileUrl,
                  date: new Date().toLocaleDateString(),
                };

                await addFileToSubject(destSubjectId, newFileItem, standardizedFile, isPdf);
              }
            }
          }
        }
      } catch (err) {
        console.error("Errore durante l'estrazione del file ZIP:", err);
      }
      return;
    }

    if (!targetId) return;

    const isPdf = file.name.toLowerCase().endsWith('.pdf');
    const isAudio =
      file.type.startsWith('audio/') ||
      /\.(mp3|wav|m4a)$/i.test(file.name) ||
      isVideoFile(file); // i video vengono salvati come mp3

    if (!isPdf && !isAudio) return;

    const fileUrl = URL.createObjectURL(file);

    const newFileItem = {
      id: `${targetId}_${file.name}`,
      title: file.name,
      url: fileUrl,
      date: new Date().toLocaleDateString(),
    };

    const added = await addFileToSubject(targetId, newFileItem, file, isPdf);

    // false = file già presente (null = errore, già segnalato)
    if (added === false) {
      setDuplicateSubjectId(targetId);
    }
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header-box">
        <div className="sidebar-top-actions">
          <button
            type="button"
            className="sidebar-zip-btn"
            title="Scarica backup di tutti i file in un file ZIP"
            onClick={() => exportAllFilesAsZip(subjects)}
          >
            📦 Backup ZIP
          </button>

          <label className="sidebar-zip-btn" title="Importa materie e file da un archivio .zip">
            📥 Importa ZIP
            <input
              type="file"
              accept=".zip"
              hidden
              onChange={(e) => handleFileUpload(e, null)}
            />
          </label>
        </div>

        <form className="sidebar-add-form" onSubmit={handleCreateSubjectSubmit}>
          <input
            type="text"
            placeholder="Nuova materia..."
            value={newSubjectName}
            onChange={(e) => setNewSubjectName(e.target.value)}
          />
          <button type="submit">+ Crea</button>
        </form>
      </div>

      <div className="sidebar-cards-list">
        {subjects.length === 0 ? (
          <div className="sidebar-empty-box">
            Nessuna materia presente. Creane una qui sopra per iniziare.
          </div>
        ) : (
          subjects.map((subject) => {
            const pdfs = subject.pdfFiles || [];
            const audios = subject.audioFiles || [];
            const isDuplicate = duplicateSubjectId === subject.id;

            return (
              <div
                key={subject.id}
                className="sidebar-subject-card"
                onClick={() => setSelectedSubjectId(subject.id)}
              >
                <div className="sidebar-card-top">
                  <h4 title={subject.name}>{subject.name}</h4>
                  <div className="sidebar-card-actions">
                    <label
                      className="sidebar-upload-chip"
                      title="Carica PDF, audio, video (salvato come mp3) o ZIP in questa materia"
                      onClick={(e) => e.stopPropagation()}
                    >
                      + File
                      <input
                        type="file"
                        accept=".pdf,.mp3,.wav,.m4a,.zip,audio/*,.mp4,.m4v,.mov,.mkv,.webm,.avi,video/*"
                        hidden
                        onChange={(e) => handleFileUpload(e, subject.id)}
                      />
                    </label>
                    <button
                      type="button"
                      className="sidebar-delete-subject-btn"
                      title="Elimina materia"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (window.confirm(`Vuoi eliminare la materia "${subject.name}"?`)) {
                          deleteSubject(subject.id);
                        }
                      }}
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {isDuplicate && (
                  <div className="sidebar-duplicate-warning">
                    File già presente in questa materia.
                  </div>
                )}

                <div className="sidebar-card-body">
                  <div className="sidebar-file-group">
                    <span className="sidebar-group-label">PDF ({pdfs.length})</span>
                    {pdfs.length === 0 ? (
                      <span className="sidebar-empty-hint">Nessun PDF</span>
                    ) : (
                      <ul className="sidebar-pill-list">
                        {pdfs.map((pdf) => {
                          const isActive = activePdf?.id === pdf.id;
                          return (
                            <li
                              key={pdf.id}
                              className={`sidebar-file-pill pdf-pill ${isActive ? 'active' : ''}`}
                            >
                              <button
                                type="button"
                                className="sidebar-pill-open"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActivePdf(pdf);
                                }}
                                title={pdf.title}
                              >
                                📄 {pdf.title}
                              </button>
                              <button
                                type="button"
                                className="sidebar-pill-remove"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (window.confirm(`Vuoi eliminare il documento "${pdf.title}"?`)) {
                                    deleteFile(subject.id, pdf.title, true);
                                  }
                                }}
                                title="Elimina PDF"
                              >
                                ×
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  <div className="sidebar-file-group">
                    <span className="sidebar-group-label">Audio ({audios.length})</span>
                    {audios.length === 0 ? (
                      <span className="sidebar-empty-hint">Nessun audio</span>
                    ) : (
                      <ul className="sidebar-pill-list">
                        {audios.map((audio) => {
                          const isPlaying = activeAudio?.id === audio.id;
                          return (
                            <li
                              key={audio.id}
                              className={`sidebar-file-pill audio-pill ${isPlaying ? 'active' : ''}`}
                            >
                              <button
                                type="button"
                                className="sidebar-pill-open"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveAudio(audio);
                                }}
                                title={audio.title}
                              >
                                🎧 {audio.title}
                              </button>
                              <button
                                type="button"
                                className="sidebar-pill-remove"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (window.confirm(`Vuoi eliminare la registrazione "${audio.title}"?`)) {
                                    deleteFile(subject.id, audio.title, false);
                                  }
                                }}
                                title="Elimina audio"
                              >
                                ×
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}