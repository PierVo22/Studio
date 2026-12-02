import React, { useState, useEffect } from 'react';
import { StudyProvider, useStudy } from './context/StudyContext';
import { fetchSessionUser, logoutUser, setUnauthorizedHandler } from './services/dbService';
import AuthPage from './components/AuthPage';
import Header from './components/Header';
import Sidebar from './components/Sidebar';
import AudioPlayer from './components/AudioPlayer';
import PdfViewer from './components/PdfViewer';
import WithoutPdf from './components/WithoutPdf';
import './App.css';

function MainLayout() {
  const { activeAudio, activePdf } = useStudy();

  return (
    <div className="app-container">
      <Header />
      <div className="main-content">
        {/* Mostra la sidebar a sinistra SOLO quando è selezionato un PDF */}
        {activePdf && <Sidebar />}

        <main className={`workspace ${!activePdf ? 'workspace-centered' : ''}`}>
          {/* Se c'è un audio attivo, mostra il player con il wave */}
          {activeAudio && (
            <AudioPlayer src={activeAudio.url} title={activeAudio.title} />
          )}

          {/* Se c'è un PDF attivo mostra il visualizzatore, altrimenti la dashboard orizzontale */}
          {activePdf ? (
            <PdfViewer src={activePdf.url} title={activePdf.title} />
          ) : (
            <WithoutPdf />
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  // undefined = sto ancora chiedendo al server se c'è una sessione aperta, null = nessun utente collegato
  const [user, setUser] = useState(undefined);

  useEffect(() => {
    // Sessione scaduta durante l'uso: si torna alla schermata di accesso
    setUnauthorizedHandler(() => setUser(null));
    fetchSessionUser()
      .then((username) => setUser(username))
      .catch(() => setUser(null));
  }, []);

  const handleLogout = async () => {
    await logoutUser();
    setUser(null);
  };

  if (user === undefined) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', background: '#0f172a', color: '#94a3b8' }}>
        Caricamento...
      </div>
    );
  }

  if (!user) {
    return <AuthPage onAuthSuccess={(username) => setUser(username)} />;
  }

  return (
    <StudyProvider key={user} currentUser={user} onLogout={handleLogout}>
      <MainLayout />
    </StudyProvider>
  );
}