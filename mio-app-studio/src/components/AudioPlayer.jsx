import './css/AudioPlayer.css'; //importo il proprio css

export default function AudioPlayer({ src, title }) {
  if (!src) return null; //se non ci sono tracce 

  return (
    <div className="audio-player-container">
      <div className="audio-header-info">
        <span className="audio-title">🎧 {title}</span> {/* mostra il titolo sopra */}
      </div> 
      <audio controls src={src} className="modern-native-audio">  {/*proprietario html */}
        Il tuo browser non supporta la riproduzione audio.  {/*caso di errore*/}
      </audio>
    </div>
  );
}