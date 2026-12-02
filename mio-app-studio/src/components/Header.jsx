import React, { useState, useEffect } from 'react';
import { useStudy } from '../context/StudyContext';
import './css/Header.css';

export default function Header() {
  const { currentUser, onLogout } = useStudy();

  const [pomoTime, setPomoTime] = useState(25 * 60);
  const [isPomoActive, setIsPomoActive] = useState(false); // userstate pomodoro, 25 minuti e non attivo all'inizio

  const [normalTime, setNormalTime] = useState(0);
  const [isNormalActive, setIsNormalActive] = useState(false); // state del timer, parte da zero e non attivo

  // Logica Pomodoro (conto alla rovescia)
  useEffect(() => {
    let interval = null;
    if (isPomoActive && pomoTime > 0) { // se il pomodoro è attivo(cliccato) e non finito
      interval = setInterval(() => {
        setPomoTime((prev) => prev - 1); // ogni secondo diminuisce di 1 il valore
      }, 1000); // ogni 1000 ms
    } else if (pomoTime === 0) {
      setIsPomoActive(false);
      alert('⏰ Pomodoro completato! È ora di fare una pausa.');
      setPomoTime(25 * 60);
    }
    return () => clearInterval(interval);
  }, [isPomoActive, pomoTime]);

  // Logica Timer Normale (conteggio in avanti)
  useEffect(() => {
    let interval = null;
    if (isNormalActive) {
      interval = setInterval(() => {
        setNormalTime((prev) => prev + 1);
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [isNormalActive]);

  // Funzione di formattazione dei secondi in formato mm:ss
  const formatTime = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  return (
    <header className="app-header">
      <div className="header-brand">
        <h1>📚 Student Dashboard</h1>

        <div className="timers-container">
          <div className="pomodoro-container"> {/* codice primo bottone */}
            <button className="timer-time-button" onClick={() => setIsPomoActive(!isPomoActive)}>
              🍅 {formatTime(pomoTime)}
            </button>
            <button
              className="timer-reset-button"
              title="reset"
              onClick={() => {
                setIsPomoActive(false);
                setPomoTime(25 * 60);
              }}
            >
              🔄
            </button>
          </div>

          <div className="pomodoro-container"> {/* codice secondo bottone */}
            <button className="timer-time-button" onClick={() => setIsNormalActive(!isNormalActive)}>
              ⏱️ {formatTime(normalTime)}
            </button>
            <button
              className="timer-reset-button"
              title="reset"
              onClick={() => {
                setIsNormalActive(false);
                setNormalTime(0);
              }}
            >
              🔄
            </button>
          </div>
        </div>
      </div>

      <div className="header-user">
        <button
          className="logout-button"
          onClick={onLogout}
          title="Esci o cambia account"
        >
          Esci
        </button>
      </div>
    </header>
  );
}