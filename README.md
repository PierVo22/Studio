


## Funzionalità

- login a vari utenti senza condivisione di file tra di loro
- visualizzazione di pdf
- ascolto audio mp3,m4a,wav
- trascrizione tramite modello locale di whisper
- appunti scritti con funzionalità markdown per ogni pdf 
- timer per gestione del tempo di studio 
- esportazione o importazione tutto insieme tramite file zip 


## Come funziona

L'app è composta da tre processi, tutti nella cartella `mio-app-studio/`:

| Componente | File | Porta | Ruolo |
|---|---|---|---|
| Frontend | `src/` (React + Vite) | 5173 | interfaccia browser |
| Server audio | `server/ServerAudio.js` | 5000 | trascrizione locale con Whisper |
| Server database | `server/ServerDB.js` | 5001 | utenti, materie e file di studio (SQLite) |

se si vuole un solo server e non la distinzione tra AI e database si possono incorporare in un solo file, e va cambiata la seguente riga nel .env nella porta giusta (5000)

esempio:`VITE_DB_API_URL=http://localhost:5000` dentro al `mio-app-studio\.env`


## Requisiti

- Node.js 20.9 o superiore
- `ffmpeg` (nel PATH, oppure indicato con `FFMPEG_PATH` nel file `.env`)
- `4G di RAM` libera al lancio della trascrizione dato che il processo è pesante (testato su audio di 1:30h)
- `3G di spazio libero`
    - `2G` per scaricare il modello di whisper+tokenizer (modello small, se si cambia si arriva fino a 8G) 
    - `1G` per le configurazioni da npm install

## Installazione

```bash
git clone TODO-url-del-repository
cd TODO-nome-cartella/mio-app-studio
npm install
cp .env.example .env   # facoltativo, vedi "Configurazione"
```

Al primo utilizzo della trascrizione il modello Whisper viene scaricato da Hugging Face. 


## Avvio

Linux / macOS, dalla cartella principale:

```bash
./avvio.sh
```

Poi apri http://localhost:5173. Ctrl+C ferma tutti i servizi.

Windows, dalla cartella principale
```bash
./avvio.bat ->powershell 
avvio.bat -> cmd 
```

Poi apri http://localhost:5173. Ctrl+C ferma un servizio, per arrestare tutto chiudi i 3 terminali

TODO: avvio su Windows.

## Configurazione

Tutto si imposta nel file `mio-app-studio/.env`; l'elenco completo con i valori predefiniti è in `mio-app-studio/.env.example`. Le voci principali:

| Variabile | Predefinito | Quando cambiarla |
|---|---|---|
| `FFMPEG_PATH` | `ffmpeg` del PATH | ffmpeg non è nel PATH (es. Windows: `C:\ffmpeg\bin\ffmpeg.exe`) |
| `WHISPER_MODEL` | `Xenova/whisper-small` | serve una trascrizione più precisa |
| `WHISPER_DEVICE` | `auto` | `cpu` se la GPU dà problemi, `dml`  ottimizzato per windows con grafica integrata | quando si vede un rallentamento sulla trascrizione  |
| `SECTION_MINUTES` | `15` | lezioni molto lunghe o poca RAM |
| `AUDIO_PORT`, `DB_PORT` | `5000`, `5001` | porte già occupate |
| `VITE_AUDIO_API_URL`, `VITE_DB_API_URL` | `http://localhost:5000`, `http://localhost:5001` | da aggiornare insieme alle porte |
| `DATA_DIR` | `data` | per salvare i dati in un'altra cartella |

La porta del frontend (5173) si cambia in `mio-app-studio/vite.config.js`.

TODO: altre note.

## Dati

Database, file caricati e file temporanei finiscono in `mio-app-studio/data/` (o nella cartella indicata da `DATA_DIR`), che è esclusa da git:

```
data/
├── study_dashboard.db   utenti, materie, elenco dei file(percorsi relativi del disco)
├── storage/             PDF e audio caricati
└── tmp/                 file temporanei delle note che verranno inseriti nel localstorage del motore di ricerca
```



## Licenza

TODO: scegli una licenza (es. MIT) e aggiungi il file `LICENSE`.
