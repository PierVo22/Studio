import React, { useState, useEffect } from 'react';
import { useStudy } from '../context/StudyContext';
import './css/PdfViewer.css';
import NotesPanel from './Notepannel.jsx';

export default function PdfViewer() {
  const { activePdf } = useStudy(); //prendo il ppdf attivo attuale
  
  const [viewMode, setViewMode] = useState('pdf'); 
  const [notes, setNotes] = useState(''); 

  // Carica gli appunti usando l'ID univoco del PDF
  useEffect(() => {
    if (activePdf) {
      const savedNotes = localStorage.getItem(`notes_${activePdf.id}`) || ''; //lo riprendo dal local storage
      setNotes(savedNotes); //lo metto nel localstorage attuale, per riprendere codice vecchio e velocizzare
    }
  }, [activePdf]);

  // Salva gli appunti legandoli all'ID fisso del file
  const handleSaveNotes = () => {
    if (!activePdf) return;
    localStorage.setItem(`notes_${activePdf.id}`, notes);
  };

  if (!activePdf) {
    return (
      <div className="pdf-viewer-empty">
        <p>Seleziona un documento PDF dalla barra laterale per visualizzarlo o prendere appunti.</p>
      </div>
    );
  }

  return (
    <div className="pdf-viewer-container">
      <div className="pdf-viewer-header">
        <span className="pdf-title" title={activePdf.title}>
          📕 {activePdf.title}
        </span>
        
        <div className="pdf-viewer-actions">
          <button 
            className={`tab-btn ${viewMode === 'pdf' ? 'active' : ''}`}
            onClick={() => setViewMode('pdf')}
          >
            📄 PDF
          </button>
          
          <button 
            className={`tab-btn ${viewMode === 'notes' ? 'active' : ''}`}
            onClick={() => setViewMode('notes')}
          >
            ✍️ Appunti
          </button>

          <button className="save-notes-btn" onClick={handleSaveNotes}>
            💾 Salva Appunti
          </button>
        </div>
      </div>

      <div className="pdf-viewer-content">
        {viewMode === 'pdf' ? (
          <iframe
            src={activePdf.url}
            title={activePdf.title}
            className="pdf-iframe"
          />
        ) : (
          <div className="notes-container">
            <NotesPanel notes={notes} setNotes={setNotes} handleSaveNotes={handleSaveNotes} />
          </div>  
        )}
      </div>
    </div>
  );
}