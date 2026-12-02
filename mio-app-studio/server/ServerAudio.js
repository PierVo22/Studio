import path from 'path';
import { TEMP_DIR, AUDIO_PORT, HOST, corsOptions, DB_INTERNAL_URL } from './config.js';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'fs';
import zlib from 'zlib';
import ffmpeg from 'fluent-ffmpeg';
import { pipeline } from '@huggingface/transformers';

// ───────────────────────── Configurazione (.env) ─────────────────────────
const MODEL_ID = process.env.WHISPER_MODEL || 'Xenova/whisper-small';
// fp32 è più veloce di q8 anche su CPU (0,22 contro 0,30 s di calcolo per secondo di audio) e sbaglia meno parole
const DTYPE = process.env.WHISPER_DTYPE || 'fp32';
// 'auto' = encoder sulla GPU (WebGPU) e decoder su CPU, la combinazione più veloce misurata; se la GPU non parte
// si torna alla CPU. Con 'cpu' si forza la CPU. Da evitare 'dml': usa la grafica integrata e produce testo sbagliato.
const DEVICE = process.env.WHISPER_DEVICE || 'cpu';
const RETRY_LOOPS = process.env.RETRY_LOOPS !== 'false';
// Durata massima di ogni sezione trascritta separatamente (minuti)
const SECTION_SECONDS = Math.max(1, Number(process.env.SECTION_MINUTES) || 15) * 60;

// Senza FFMPEG_PATH si usa il comando `ffmpeg` del PATH di sistema
if (process.env.FFMPEG_PATH) ffmpeg.setFfmpegPath(process.env.FFMPEG_PATH);

// ===== INIZIO LOGICA DEL TESTO (funzioni pure, nessuna dipendenza esterna) =====
const SAMPLE_RATE = 16000;
const LOOP_RATIO = 2.4; // stessa sglia gzip che Whisper usa per riconoscere i loop
const WINDOW_SECONDS = 30; // finestra nativa di Whisper
const TIME_PRECISION = 0.02; // secondi per ogni passo dei token di timestamp
const MAX_NEW_TOKENS = 440; // limite del decoder (448) meno i token iniziali
const AVG_ADVANCE_SECONDS = 25; // avanzamento medio di una finestra: serve solo a stimare quante ne mancano

const fmtTime = (s) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = Math.floor(s % 60);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`;
};

// Quanto un testo è comprimibile: un loop ("in questo caso, in questo caso, …") supera 20, il parlato normale sta attorno a 1,8
const ratio = (s) => Buffer.byteLength(s) / zlib.gzipSync(Buffer.from(s)).length;

// Collassa sequenze di 1-8 parole ripetute almeno `minRepeats` volte di fila ("stessa stessa stessa …" → "stessa")
function collapseRepeats(text, minRepeats = 4, maxN = 8) {
  const toks = text.split(/\s+/).filter(Boolean);
  const norm = toks.map((t) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
  const out = [];
  for (let i = 0; i < toks.length; ) {
    let skip = 0;
    for (let n = 1; n <= maxN && !skip; n++) {
      const unit = norm.slice(i, i + n).join(' ');
      if (!unit.trim()) continue;
      let k = 1;
      while (i + (k + 1) * n <= toks.length && norm.slice(i + k * n, i + (k + 1) * n).join(' ') === unit) k++;
      if (k >= minRepeats) {
        out.push(...toks.slice(i, i + n));
        skip = k * n;
      }
    }
    if (skip) i += skip;
    else {
      out.push(toks[i]);
      i++;
    }
  }
  return out.join(' ');
}

// Vero se il passaggio è quasi certamente un loop di Whisper
function looksLikeLoop(text) {
  if (text.length < 40) return false;
  return collapseRepeats(text).length < text.length * 0.7 || (text.length > 200 && ratio(text) > LOOP_RATIO);
}

// Legge i token di UNA finestra (testo e timestamp, già senza token speciali) e decide dove riparte la successiva.
// Whisper chiude ogni segmento con due timestamp di fila: si tiene tutto fino all'ultimo segmento chiuso e la
// finestra dopo riparte da lì, così il segmento rimasto a metà viene riascoltato per intero e non tagliato.
// Restituisce i segmenti (token e tempi in secondi dall'inizio della finestra) e l'avanzamento in secondi.
function splitWindow(tokens, timestampBegin, windowSeconds) {
  const isTime = tokens.map((t) => t >= timestampBegin);
  const n = tokens.length;
  const endsClosed = n >= 2 && isTime[n - 1] && !isTime[n - 2]; // ultimo segmento chiuso e poi silenzio
  let lastPair = -1;
  for (let i = 0; i < n - 1; i++) if (isTime[i] && isTime[i + 1]) lastPair = i + 1;

  let keep = n;
  let advance = windowSeconds; // senza segmenti chiusi (o se dopo c'è silenzio) si consuma tutta la finestra
  if (lastPair > 0 && !endsClosed) {
    const cut = (tokens[lastPair - 1] - timestampBegin) * TIME_PRECISION;
    // un taglio sotto 1 s farebbe avanzare a passi minuscoli: in quel caso si consuma la finestra intera
    if (cut >= 1 && cut < windowSeconds) {
      keep = lastPair;
      advance = cut;
    }
  }

  const segments = [];
  let start = 0;
  let current = [];
  const close = (end) => {
    if (current.length) segments.push({ start, end: Math.min(end, windowSeconds), tokens: current });
    current = [];
  };
  for (let i = 0; i < keep; i++) {
    if (isTime[i]) {
      const time = (tokens[i] - timestampBegin) * TIME_PRECISION;
      close(time);
      start = Math.min(time, windowSeconds);
    } else {
      current.push(tokens[i]);
    }
  }
  close(advance); // segmento senza timestamp di chiusura: finisce dove finisce la finestra
  return { segments, advance };
}

// Punto più silenzioso di un tratto audio (indice del campione): lì si taglia senza spezzare una parola
function quietestPoint(samples, frameSeconds = 0.2) {
  const frame = Math.floor(frameSeconds * SAMPLE_RATE);
  let best = Math.floor(samples.length / 2);
  let bestEnergy = Infinity;
  for (let i = 0; i + frame <= samples.length; i += frame) {
    let energy = 0;
    for (let j = i; j < i + frame; j++) energy += samples[j] * samples[j];
    if (energy < bestEnergy) {
      bestEnergy = energy;
      best = i + Math.floor(frame / 2);
    }
  }
  return best;
}

// Unisce i segmenti in paragrafi di ~paragraphSeconds, con timestamp opzionali a inizio paragrafo
function buildText(chunks, { timestamps = true, paragraphSeconds = 60 } = {}) {
  const paragraphs = [];
  let current = null;
  for (const { start, text } of chunks) {
    const elapsed = current ? start - current.start : 0;
    const endsSentence = current ? /[.!?…]["»”)]?$/.test(current.text) : false;
    if (!current || (elapsed >= paragraphSeconds && endsSentence) || elapsed >= paragraphSeconds * 2) {
      current = { start, text };
      paragraphs.push(current);
    } else {
      current.text += ` ${text}`;
    }
  }
  return paragraphs.map((p) => `${timestamps ? `[${fmtTime(p.start)}] ` : ''}${p.text}`).join('\n\n');
}
// ===== FINE LOGICA DEL TESTO =====

// ───────────────────────── Audio ─────────────────────────
// Converte qualsiasi file in PCM float32 grezzo, 16 kHz mono: è il formato che Whisper vuole.
function convertToPcm(inputPath, outputPath) {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .noVideo()
      .audioChannels(1)
      .audioFrequency(SAMPLE_RATE)
      .format('f32le')
      .on('end', resolve)
      .on('error', reject)
      .save(outputPath);
  });
}

// Legge dal file PCM solo i campioni [from, to): in memoria resta una sezione alla volta, non l'intera lezione
function readSamples(fd, from, to) {
  const buf = Buffer.alloc(Math.max(0, to - from) * 4);
  let got = 0;
  while (got < buf.length) {
    const n = fs.readSync(fd, buf, got, buf.length - got, from * 4 + got);
    if (!n) break;
    got += n;
  }
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(got / 4));
}

// Divide [from, to) in sezioni di al massimo SECTION_SECONDS. Il taglio cade nel punto più silenzioso
// degli ultimi 20 secondi di ogni sezione, così non si spezza una parola a metà.
function planSections(fd, from, to) {
  const max = SECTION_SECONDS * SAMPLE_RATE;
  const search = Math.min(20 * SAMPLE_RATE, Math.floor(max / 4));
  const minTail = 30 * SAMPLE_RATE; // una coda più corta di 30 s resta attaccata all'ultima sezione
  const sections = [];
  let pos = from;
  while (to - pos > max + minTail) {
    const searchFrom = pos + max - search;
    const cut = searchFrom + quietestPoint(readSamples(fd, searchFrom, pos + max));
    sections.push({ from: pos, to: cut });
    pos = cut;
  }
  sections.push({ from: pos, to });
  return sections;
}

// ───────────────────────── Trascrizione ─────────────────────────
// Ritrascrive solo il tratto audio sospetto (al massimo 30 s) con parametri più severi.
// Se qualcosa va storto restituisce null.
async function retryPassage(model, samples) {
  if (samples.length < SAMPLE_RATE) return null;
  try {
    const out = await model(samples, {
      language: 'italian',
      task: 'transcribe',
      return_timestamps: false,
      do_sample: false,
      num_beams: 4,
      no_repeat_ngram_size: 5,
    });
    return (out.text || '').trim() || null;
  } catch (err) {
    console.warn('Ritrascrizione del passaggio non riuscita:', err.message);
    return null;
  }
}

// Trascrive UNA finestra (al massimo 30 s) con una sola passata di encoder e decoder.
// Si chiama direttamente il modello invece della pipeline: con return_timestamps la pipeline della 4.x
// ricodifica ogni finestra una seconda volta per recuperarne la coda, e in più sovrappone le finestre di 6 s.
// Qui la coda non va persa perché la finestra successiva riparte dall'ultimo segmento completo (vedi splitWindow).
async function transcribeWindow(model, samples) {
  const { tokenizer } = model;
  const timestampBegin = tokenizer.timestamp_begin;
  const eos = [model.model.generation_config.eos_token_id].flat()[0];

  const { input_features } = await model.processor(samples);
  const output = await model.model.generate({
    inputs: input_features,
    language: 'italian',
    task: 'transcribe',
    return_timestamps: true,
    do_sample: false, // decoding greedy (la temperature sarebbe ignorata)
    max_new_tokens: MAX_NEW_TOKENS, // con questo limite esplicito la libreria fa una sola passata per finestra
  });

  // restano i token di testo (sotto eos) e i timestamp; via quelli speciali (inizio, lingua, compito, fine)
  const tokens = output[0]
    .tolist()
    .map(Number)
    .filter((t) => t < eos || t >= timestampBegin);
  const { segments, advance } = splitWindow(tokens, timestampBegin, samples.length / SAMPLE_RATE);
  return {
    advance,
    segments: segments
      .map((s) => ({ start: s.start, end: s.end, text: tokenizer.decode(s.tokens, { skip_special_tokens: true }).trim() }))
      .filter((s) => s.text),
  };
}

// Trascrive UNA sezione (al massimo 15 minuti), una finestra alla volta, e ripulisce i loop.
// I tempi dei segmenti restituiti sono quelli della registrazione originale.
async function transcribeSection(model, fd, { from, to }, { retry = true, onWindow } = {}) {
  const chunks = [];
  const stats = { loopsFixed: 0, unreliable: 0 };
  const window = WINDOW_SECONDS * SAMPLE_RATE;

  let pos = from;
  while (to - pos >= SAMPLE_RATE / 2) {
    // un resto sotto mezzo secondo non contiene parole e farebbe solo inventare testo
    const samples = readSamples(fd, pos, Math.min(to, pos + window));
    const { segments, advance } = await transcribeWindow(model, samples);

    for (const segment of segments) {
      let { text } = segment;
      if (looksLikeLoop(text)) {
        const passage = samples.subarray(Math.floor(segment.start * SAMPLE_RATE), Math.ceil(segment.end * SAMPLE_RATE));
        const better = retry ? await retryPassage(model, passage) : null;
        if (better && !looksLikeLoop(better)) {
          text = better;
          stats.loopsFixed++;
        } else {
          text = `${collapseRepeats(text)} [passaggio poco affidabile]`;
          stats.unreliable++;
        }
      } else {
        text = collapseRepeats(text); // ripetizioni brevi residue
      }
      chunks.push({ start: pos / SAMPLE_RATE + segment.start, text });
    }

    pos = Math.min(to, pos + Math.round(advance * SAMPLE_RATE));
    onWindow?.(pos); // campione della registrazione a cui si è arrivati
  }
  return { chunks, stats };
}

// Trascrive le sezioni una dopo l'altra, accumula i risultati e restituisce il totale.
async function transcribeSections(model, fd, sections, { retry = true, onWindow, onSection } = {}) {
  const chunks = [];
  const stats = { loopsFixed: 0, unreliable: 0 };

  for (let i = 0; i < sections.length; i++) {
    const { from, to } = sections[i];
    const t0 = Date.now();
    const part = await transcribeSection(model, fd, sections[i], { retry, onWindow });

    chunks.push(...part.chunks);
    stats.loopsFixed += part.stats.loopsFixed;
    stats.unreliable += part.stats.unreliable;
    onSection?.({
      index: i + 1,
      total: sections.length,
      from: from / SAMPLE_RATE,
      to: to / SAMPLE_RATE,
      seconds: (Date.now() - t0) / 1000, // tempo di calcolo di questa sezione
      ...part.stats,
    });
  }
  return { chunks, stats };
}

// ───────────────────────── Modello ─────────────────────────
const loadModel = (device) => pipeline('automatic-speech-recognition', MODEL_ID, { dtype: DTYPE, device });

async function createTranscriber() {
  if (DEVICE !== 'auto') return loadModel(DEVICE);
  try {
    // L'encoder è il calcolo pesante e regolare: sulla GPU dimezza il tempo. Il decoder (un token alla volta)
    // sulla GPU è invece più lento che su CPU, quindi resta lì.
    return await loadModel({ encoder_model: 'webgpu', decoder_model_merged: 'cpu' });
  } catch (err) {
    console.warn(`GPU non disponibile (${err.message}): si usa la CPU.`);
    return loadModel('cpu');
  }
}

// Il modello viene caricato una sola volta (anche con richieste ravvicinate)
let transcriberPromise = null;
function getTranscriber() {
  if (!transcriberPromise) {
    console.log(`Caricamento del modello ${MODEL_ID} (${DTYPE}, dispositivo ${DEVICE})`);
    transcriberPromise = createTranscriber()
      .then((model) => {
        console.log('Modello caricato.');
        return model;
      })
      .catch((err) => {
        transcriberPromise = null; // permette di riprovare alla richiesta successiva
        throw err;
      });
  }
  return transcriberPromise;
}

// ───────────────────────── Avanzamento ─────────────────────────
const rssGb = () => (process.memoryUsage().rss / 1024 ** 3).toFixed(1);

let busy = false; // una sola trascrizione alla volta: sono molto pesanti

// Stato della trascrizione in corso, letto dal client con GET /api/progress
const progress = {
  phase: 'idle', // idle | converting | transcribing | done | error
  window: 0, // finestre da 30 s completate
  section: 0, // sezioni da 15 min completate
  totalSections: 0,
  audioSeconds: 0, // secondi di audio già trascritti
  totalAudioSeconds: 0,
  startedAt: 0, // inizio della trascrizione (ms)
  finishedAt: 0,
};

function progressSnapshot() {
  const { phase, window, section, totalSections, audioSeconds, totalAudioSeconds, startedAt, finishedAt } = progress;
  const running = phase === 'transcribing';
  const elapsedMs = startedAt ? (running ? Date.now() : finishedAt || Date.now()) - startedAt : 0;
  const remaining = Math.max(0, totalAudioSeconds - audioSeconds);
  // Ogni finestra riparte dall'ultimo segmento completo, quindi quante ne servono si sa solo alla fine:
  // il totale è una stima che si aggiorna man mano. Percentuale e tempo rimanente si basano sui secondi di audio.
  const advance = window ? audioSeconds / window : AVG_ADVANCE_SECONDS;
  return {
    busy,
    phase,
    window,
    totalWindows: window + Math.ceil(remaining / advance),
    section,
    totalSections,
    audioSeconds: Math.round(audioSeconds),
    totalAudioSeconds: Math.round(totalAudioSeconds),
    // 100 solo a lavoro finito: dopo l'ultima finestra resta l'unione del testo
    percent:
      phase === 'done' ? 100 : totalAudioSeconds ? Math.min(99, Math.floor((audioSeconds / totalAudioSeconds) * 100)) : 0,
    elapsedSeconds: Math.round(elapsedMs / 1000),
    etaSeconds: running && audioSeconds > 0 ? Math.round(((elapsedMs / audioSeconds) * remaining) / 1000) : null,
  };
}

// Log durante la trascrizione: sezione in corso, audio trascritto, finestre, tempo trascorso, stima del tempo rimanente e RAM usata.
function logProgress() {
  const p = progressSnapshot();
  const eta = p.etaSeconds === null ? '' : ` · ~${fmtTime(p.etaSeconds)} rimanenti`;
  const curSec = Math.min(p.totalSections, p.section + 1);

  console.log(
    `  [Sez. ${curSec}/${p.totalSections}] ${fmtTime(p.audioSeconds)} di ${fmtTime(p.totalAudioSeconds)} (${p.percent}%) · ` +
      `finestra ${p.window}/~${p.totalWindows} · ${fmtTime(p.elapsedSeconds)} trascorsi${eta} · RAM ${rssGb()} GB`
  );
}

// Log a fine sezione: se una sezione ha un rapporto s/s molto più alto delle altre, il rallentamento sta in quel tratto di audio.
function logSection({ index, total, from, to, seconds, loopsFixed, unreliable }) {
  const loops = loopsFixed || unreliable ? ` · ${loopsFixed} loop corretti, ${unreliable} passaggi poco affidabili` : '';
  console.log(
    `  Sezione ${index}/${total} finita (${fmtTime(from)}–${fmtTime(to)}): ${Math.round(seconds)} s di calcolo, ` +
      `${(seconds / Math.max(1, to - from)).toFixed(2)} s per secondo di audio${loops}`
  );
}

const removeFile = (p) => p && fs.rmSync(p, { force: true });
const parseBool = (v, fallback) => (v === undefined ? fallback : !['false', '0', 'no'].includes(String(v).toLowerCase()));

// ───────────────────────── Server ─────────────────────────
const app = express();
app.use(cors(corsOptions));
app.use(express.json());

const upload = multer({ dest: path.join(TEMP_DIR, 'audio'), limits: { fileSize: 2 * 1024 ** 3 } });

// Solo utenti collegati: il server audio non ha un suo database, quindi chiede al server database
// se il cookie di sessione è valido. Si controlla prima di ricevere l'audio, così chi non è collegato non carica nulla.
async function requireAuth(req, res, next) {
  try {
    const check = await fetch(`${DB_INTERNAL_URL}/api/auth/me`, { headers: { cookie: req.headers.cookie || '' } });
    if (check.ok) return next();
    res.status(401).json({ error: 'Sessione scaduta: accedi di nuovo.' });
  } catch {
    res.status(503).json({ error: 'Server database non raggiungibile: impossibile verificare l\'accesso.' });
  }
}

// Avanzamento per la progress bar del client (da interrogare ogni 1-2 secondi mentre la POST è in corso)
app.get('/api/progress', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(progressSnapshot());
});

app.post('/api/transcribe', requireAuth, upload.single('audio'), async (req, res) => {
  const inputPath = req.file?.path;
  if (!inputPath) return res.status(400).json({ error: 'Nessun file audio fornito.' });
  if (busy) {
    removeFile(inputPath);
    return res.status(429).json({ error: 'Una trascrizione è già in corso, riprova tra poco.' });
  }

  busy = true;
  Object.assign(progress, {
    phase: 'converting',
    window: 0,
    section: 0,
    totalSections: 0,
    audioSeconds: 0,
    totalAudioSeconds: 0,
    startedAt: 0,
    finishedAt: 0,
  });
  const pcmPath = `${inputPath}.pcm`;
  let fd = null;
  try {
    // Opzioni facoltative dal form React: timestamps ("false" per testo pulito) e paragraphSeconds
    const timestamps = parseBool(req.body?.timestamps, true);
    const paragraphSeconds = Number(req.body?.paragraphSeconds) || 60;

    const model = await getTranscriber();

    console.log('Conversione audio con FFmpeg...');
    await convertToPcm(inputPath, pcmPath);
    const totalSamples = Math.floor(fs.statSync(pcmPath).size / 4);
    const durationSeconds = Math.round(totalSamples / SAMPLE_RATE);
    fd = fs.openSync(pcmPath, 'r');

    // Per provare su un tratto breve: startSeconds e maxSeconds (i timestamp restano quelli della registrazione)
    const startSeconds = Math.max(0, Math.floor(Number(req.body?.startSeconds) || 0));
    const maxSeconds = Math.floor(Number(req.body?.maxSeconds) || 0);
    const from = Math.min(totalSamples, startSeconds * SAMPLE_RATE);
    const to = maxSeconds > 0 ? Math.min(totalSamples, from + maxSeconds * SAMPLE_RATE) : totalSamples;
    const audioSeconds = (to - from) / SAMPLE_RATE;

    const sections = planSections(fd, from, to);
    Object.assign(progress, {
      phase: 'transcribing',
      totalSections: sections.length,
      totalAudioSeconds: audioSeconds,
      startedAt: Date.now(),
    });

    console.log(
      `Trascrizione in corso: ${fmtTime(Math.round(audioSeconds))} di audio` +
        `${startSeconds ? ` da ${fmtTime(startSeconds)}` : ''} in ${sections.length} sezion${sections.length === 1 ? 'e' : 'i'}, ` +
        `circa ${progressSnapshot().totalWindows} finestre (modello ${MODEL_ID}, RAM ${rssGb()} GB)...`
    );
    const { chunks, stats } = await transcribeSections(model, fd, sections, {
      retry: RETRY_LOOPS,
      onWindow: (position) => {
        progress.window++;
        progress.audioSeconds = (position - from) / SAMPLE_RATE;
        if (progress.window === 1 || progress.window % 5 === 0) logProgress();
      },
      onSection: (info) => {
        progress.section = info.index;
        progress.audioSeconds = info.to - from / SAMPLE_RATE; // conta anche l'eventuale resto saltato a fine sezione
        logSection(info);
      },
    });
    const elapsed = (Date.now() - progress.startedAt) / 1000;
    console.log(
      `Fatto in ${Math.round(elapsed)} s (${(elapsed / Math.max(1, audioSeconds)).toFixed(2)} s di calcolo per ogni secondo di audio): ` +
        `${stats.loopsFixed} loop corretti, ${stats.unreliable} passaggi poco affidabili.`
    );

    const transcript = buildText(chunks, { timestamps, paragraphSeconds }); // stringa pronta per la textbox
    Object.assign(progress, { phase: 'done', finishedAt: Date.now() });
    res.json({ success: true, transcript, durationSeconds, ...stats });
  } catch (err) {
    Object.assign(progress, { phase: 'error', finishedAt: Date.now() });
    console.error('Errore durante la trascrizione locale:', err);
    res.status(500).json({ error: 'Errore interno del server durante la trascrizione.' });
  } finally {
    busy = false;
    if (fd !== null) fs.closeSync(fd);
    removeFile(inputPath);
    removeFile(pcmPath);
  }
});

const server = app.listen(AUDIO_PORT, HOST, () => {
  console.log(`Server audio su http://${HOST}:${AUDIO_PORT} (modello ${MODEL_ID}, sezioni da ${SECTION_SECONDS / 60} min)`);
});
server.requestTimeout = 0; // nessun timeout lato server: le lezioni lunghe richiedono molto tempo
server.timeout = 0;