import React, { useState, useEffect } from 'react';
import JSZip from 'jszip';
import { useStudy } from '../context/StudyContext';
import { isVideoFile } from '../services/dbService';
import './css/WithoutPdf.css';

export default function WithoutPdf() {
  const {
    subjects,
    loadingData,
    loadError,
    activeAudio,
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
    <div className="without-pdf-wrapper">
      <div className="without-pdf-header">
        <h2>Le tue materie</h2>
        <p>Seleziona un PDF per aprire l&apos;area di studio e gli appunti, oppure avvia una registrazione audio.</p>

        <div className="without-pdf-toolbar">
          <form className="without-pdf-add-form" onSubmit={handleCreateSubjectSubmit}>
            <input
              type="text"
              placeholder="Nuova materia (es. Logica, Analisi...)"
              value={newSubjectName}
              onChange={(e) => setNewSubjectName(e.target.value)}
            />
            <button type="submit">+ Aggiungi Materia</button>
          </form>

          <label className="zip-upload-btn" title="Importa materie e file da un archivio .zip">
            📦 Importa ZIP
            <input
              type="file"
              accept=".zip"
              hidden
              onChange={(e) => handleFileUpload(e, null)}
            />
          </label>
        </div>
      </div>

      {loadError && <div className="without-pdf-empty">{loadError}</div>}

      {loadingData ? (
        <div className="without-pdf-empty">Caricamento delle materie...</div>
      ) : subjects.length === 0 ? (
        <div className="without-pdf-empty">
          Nessuna materia presente. Creane una qui sopra oppure importa un archivio ZIP per iniziare.
        </div>
      ) : (
        <div className="without-pdf-grid">
          {subjects.map((subject) => {
            // Nomi esatti usati in StudyContext.jsx: pdfFiles e audioFiles
            const pdfs = subject.pdfFiles || [];
            const audios = subject.audioFiles || [];
            const isDuplicate = duplicateSubjectId === subject.id;

            return (
              <div
                key={subject.id}
                className="subject-card"
                onClick={() => setSelectedSubjectId(subject.id)}
              >
                <div className="subject-card-top">
                  <h3>{subject.name}</h3>
                  <div className="subject-card-actions">
                    <label className="upload-chip" title="Carica PDF, audio, video (salvato come mp3) o ZIP in questa materia">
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
                      className="delete-subject-btn"
                      title="Elimina materia"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteSubject(subject.id);
                      }}
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {isDuplicate && (
                  <div className="duplicate-warning">
                    Questo file è già presente in questa materia.
                  </div>
                )}

                <div className="subject-card-body">
                  <div className="file-group">
                    <span className="file-group-label">PDF ({pdfs.length})</span>
                    {pdfs.length === 0 ? (
                      <span className="file-empty-hint">Nessun PDF caricato</span>
                    ) : (
                      <ul className="horizontal-file-list">
                        {pdfs.map((pdf) => (
                          <li key={pdf.id} className="file-pill pdf-pill">
                            <button
                              type="button"
                              className="file-pill-open"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActivePdf(pdf);
                              }}
                              title={`Apri ${pdf.title}`}
                            >
                              📄 {pdf.title}
                            </button>
                            <button
                              type="button"
                              className="file-pill-remove"
                              onClick={(e) => {
                                e.stopPropagation();
                                // deleteFile vuole pdf.title (fileName), non pdf.id
                                deleteFile(subject.id, pdf.title, true);
                              }}
                              title="Elimina PDF"
                            >
                              ×
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="file-group">
                    <span className="file-group-label">Audio ({audios.length})</span>
                    {audios.length === 0 ? (
                      <span className="file-empty-hint">Nessun audio caricato</span>
                    ) : (
                      <ul className="horizontal-file-list">
                        {audios.map((audio) => {
                          const isPlaying = activeAudio?.id === audio.id;
                          return (
                            <li
                              key={audio.id}
                              className={`file-pill audio-pill ${isPlaying ? 'active' : ''}`}
                            >
                              <button
                                type="button"
                                className="file-pill-open"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveAudio(audio);
                                }}
                                title={`Riproduci ${audio.title}`}
                              >
                                🎧 {audio.title}
                              </button>
                              <button
                                type="button"
                                className="file-pill-remove"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  // deleteFile vuole audio.title (fileName), non audio.id
                                  deleteFile(subject.id, audio.title, false);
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
          })}
        </div>
      )}
    </div>
  );
}