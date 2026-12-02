import React, { useRef, useEffect } from 'react';
import { useStudy } from '../context/StudyContext';
import './css/Notepannel.css';

function markdownToHtml(md) {
  if (!md) return '';
  const escaped = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return escaped
    .split('\n')
    .map((line) => {
      if (line.startsWith('### ')) {
        return `<h3>${formatInline(line.slice(4)) || '<br>'}</h3>`;
      }
      if (line.startsWith('- ')) {
        return `<div class="md-bullet">• ${formatInline(line.slice(2)) || '<br>'}</div>`;
      }
      return `<div>${formatInline(line) || '<br>'}</div>`;
    })
    .join('');
}

function formatInline(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>');
}

function htmlToMarkdown(el) {
  if (!el) return '';

  const walkInline = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const tag = node.tagName.toLowerCase();
    if (tag === 'br') return '';
    const inner = Array.from(node.childNodes).map(walkInline).join('');

    if (tag === 'strong' || tag === 'b') return inner ? `**${inner}**` : '';
    if (tag === 'em' || tag === 'i') return inner ? `*${inner}*` : '';
    return inner;
  };

  const lines = [];
  Array.from(el.childNodes).forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent) lines.push(node.textContent);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.tagName.toLowerCase();
    if (tag === 'h3') {
      lines.push(`### ${walkInline(node)}`);
    } else if (tag === 'ul' || tag === 'ol') {
      Array.from(node.children).forEach((li) => {
        lines.push(`- ${walkInline(li)}`);
      });
    } else if (node.classList?.contains('md-bullet')) {
      const text = walkInline(node).replace(/^•\s*/, '');
      lines.push(`- ${text}`);
    } else {
      lines.push(walkInline(node));
    }
  });

  return lines.join('\n');
}

export default function NotesPanel({ notes, setNotes, handleSaveNotes }) {
  const editorRef = useRef(null);
  const lastSyncedRef = useRef(null);
  const {
    activeAudio,
    transcribing,
    transcribeProgress,
    transcribeError,
    lastTranscript,
    startTranscription,
    clearLastTranscript,
  } = useStudy();

  // Sincronizza l'editor quando le note vengono caricate dall'esterno
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    if ((notes || '') !== lastSyncedRef.current) {
      el.innerHTML = markdownToHtml(notes || '');
      lastSyncedRef.current = notes || '';
    }
  }, [notes]);

  // Se una trascrizione è completata (anche mentre eri su un'altra pagina), la inserisce nelle note e salva
  useEffect(() => {
    if (!lastTranscript) return;

    const transcribedText = `### Trascrizione ###\n(${lastTranscript.fileName})\n${lastTranscript.text}\n\n`;
    const updatedNotes = transcribedText + (notes || '');

    setNotes(updatedNotes);
    if (typeof handleSaveNotes === 'function') {
      handleSaveNotes(updatedNotes);
    }
    clearLastTranscript();
  }, [lastTranscript, notes, setNotes, handleSaveNotes, clearLastTranscript]);

  const formatEta = (sec) => {
    if (sec === null || sec === undefined) return '';
    if (sec < 60) return `~${sec}s`;
    const m = Math.ceil(sec / 60);
    return `~${m}m`;
  };

  const handleEditorInput = () => {
    const el = editorRef.current;
    if (!el) return;

    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      const node = range.startContainer;

      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent;
        const offset = range.startOffset;
        const before = text.slice(0, offset);

        const h3Match = before.match(/^###\s(.*)$/);
        if (h3Match && node.parentNode && node.parentNode.tagName !== 'H3') {
          const h3 = document.createElement('h3');
          h3.textContent = h3Match[1] || '';
          const parentBlock = node.parentNode === el ? null : node.parentNode;
          if (parentBlock) {
            el.replaceChild(h3, parentBlock);
          } else {
            el.replaceChild(h3, node);
          }
          const newRange = document.createRange();
          newRange.selectNodeContents(h3);
          newRange.collapse(false);
          sel.removeAllRanges();
          sel.addRange(newRange);
        }

        const boldMatch = before.match(/\*\*([^*]+)\*\*$/);
        if (boldMatch) {
          const startIdx = before.length - boldMatch[0].length;
          const strong = document.createElement('strong');
          strong.textContent = boldMatch[1];

          const rest = text.slice(offset);
          const afterNode = document.createTextNode(rest.length > 0 ? rest : '\u200B');
          node.textContent = text.slice(0, startIdx);
          node.parentNode.insertBefore(strong, node.nextSibling);
          node.parentNode.insertBefore(afterNode, strong.nextSibling);

          const newRange = document.createRange();
          newRange.setStart(afterNode, rest.length > 0 ? 0 : 1);
          newRange.collapse(true);
          sel.removeAllRanges();
          sel.addRange(newRange);
        } else {
          const italicMatch = before.match(/(?<!\*)\*([^*]+)\*$/);
          if (italicMatch) {
            const startIdx = before.length - italicMatch[0].length;
            const em = document.createElement('em');
            em.textContent = italicMatch[1];

            const rest = text.slice(offset);
            const afterNode = document.createTextNode(rest.length > 0 ? rest : '\u200B');
            node.textContent = text.slice(0, startIdx);
            node.parentNode.insertBefore(em, node.nextSibling);
            node.parentNode.insertBefore(afterNode, em.nextSibling);

            const newRange = document.createRange();
            newRange.setStart(afterNode, rest.length > 0 ? 0 : 1);
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);
          }
        }
      }
    }

    const md = htmlToMarkdown(el).replace(/\u200B/g, '');
    lastSyncedRef.current = md;
    setNotes(md);
  };

  const handleEditorKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        let node = sel.getRangeAt(0).startContainer;
        while (node && node !== editorRef.current) {
          if (node.nodeName === 'H3') {
            setTimeout(() => {
              document.execCommand('formatBlock', false, 'div');
              handleEditorInput();
            }, 0);
            break;
          }
          node = node.parentNode;
        }
      }
    }
  };

  const applyInlineStyle = (command) => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    document.execCommand(command, false, null);
    handleEditorInput();
  };

  const applyBlockStyle = (type) => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    if (type === 'h3') {
      const currentBlock = document.queryCommandValue('formatBlock');
      document.execCommand('formatBlock', false, currentBlock.toLowerCase() === 'h3' ? 'div' : 'h3');
    } else if (type === 'ul') {
      document.execCommand('insertUnorderedList', false, null);
    }
    handleEditorInput();
  };

  const percent = transcribeProgress?.percent ?? 0;
  const isConverting = transcribeProgress?.phase === 'converting';
  const etaText = formatEta(transcribeProgress?.etaSeconds);

  return (
    <div className="notes-wrapper">
      <div className="notes-toolbar">
        <button
          type="button"
          className="format-btn"
          onMouseDown={(e) => {
            e.preventDefault();
            applyInlineStyle('bold');
          }}
          title="Grassetto (oppure scrivi **testo**)"
        >
          <strong>B</strong>
        </button>
        <button
          type="button"
          className="format-btn"
          onMouseDown={(e) => {
            e.preventDefault();
            applyInlineStyle('italic');
          }}
          title="Corsivo (oppure scrivi *testo*)"
        >
          <em>I</em>
        </button>
        <button
          type="button"
          className="format-btn"
          onMouseDown={(e) => {
            e.preventDefault();
            applyBlockStyle('ul');
          }}
          title="Elenco puntato"
        >
          • Elenco
        </button>
        <button
          type="button"
          className="format-btn"
          onMouseDown={(e) => {
            e.preventDefault();
            applyBlockStyle('h3');
          }}
          title="Titolo H3 (clicca di nuovo per tornare testo normale)"
        >
          H3
        </button>

        <span className="toolbar-separator" />

        <button
          type="button"
          className={`format-btn transcribe-btn ${transcribing ? 'loading' : ''}`}
          onClick={startTranscription}
          disabled={transcribing || !activeAudio}
          title={activeAudio ? "Trascrivi l'audio attivo" : "Seleziona prima un audio dalla barra laterale"}
        >
          {transcribing ? '⏳ Trascrivendo...' : '🎙️ Trascrivi Audio'}
        </button>

        {transcribing && (
          <div className="transcribe-progress-container" title="Avanzamento trascrizione">
            <div className="transcribe-progress-track">
              <div
                className={`transcribe-progress-fill ${isConverting ? 'indeterminate' : ''}`}
                style={{ width: isConverting ? '35%' : `${percent}%` }}
              />
            </div>
            <span className="transcribe-progress-label">
              {isConverting
                ? 'FFmpeg...'
                : `${percent}%${etaText ? ` (${etaText})` : ''}`}
            </span>
          </div>
        )}
      </div>

      {transcribeError && (
        <div className="notes-error">
          Errore: {transcribeError}
        </div>
      )}

      <div
        ref={editorRef}
        className="notes-textarea notes-rich-editor"
        contentEditable
        suppressContentEditableWarning
        onInput={handleEditorInput}
        onKeyDown={handleEditorKeyDown}
        data-placeholder="Scrivi qui i tuoi appunti o trascrivi l'audio attivo..."
      />
    </div>
  );
}