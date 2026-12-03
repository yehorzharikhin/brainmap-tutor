import { useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import { useDictation } from '../lib/dictation';
import { DOCUMENT_ACCEPT, IMAGE_TYPES, sizeNote } from '../lib/files';
import { useMapEdit } from '../lib/mapedit';
import { Icon, IconButton } from './Icon';
import { MicButton } from './MicButton';

/** Ctrl+V anywhere on the element that spreads this: pasted files and pictures become attachments (S-116). */
export function usePasteFiles() {
  const addFiles = useMapEdit((s) => s.addFiles);
  return (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  };
}

/** What is attached to a draft: files, pictures and web pages, each with what was read from it. */
export function Attachments() {
  const files = useMapEdit((s) => s.files);
  const remove = useMapEdit((s) => s.removeFile);
  const addLink = useMapEdit((s) => s.addLink);
  if (files.length === 0) return null;
  return (
    <ul className="attachments" aria-label="Attached">
      {files.map((f) => (
        <li key={f.id} data-status={f.status} title={f.note}>
          {f.image && <img className="attachment-thumb" src={f.image.url} alt="" />}
          <span className="attachment-name">{f.name}</span>
          <span className="mono attachment-note">{f.status === 'reading' ? 'reading…' : f.status === 'failed' && !f.needsToken ? f.error : (f.note ?? (f.needsToken ? '' : sizeNote(f)))}</span>
          <IconButton name="close" label={`Remove ${f.name}`} size={12} onClick={() => remove(f.id)} />
          {f.status === 'failed' && f.needsToken && f.url && <TokenField message={f.error ?? ''} tokenUrl={f.tokenUrl} onToken={(token) => void addLink(f.url!, token, f.id)} />}
        </li>
      ))}
    </ul>
  );
}

/**
 * S-182: a Canvas site needs the learner's access token once: what to do in
 * one sentence (from the server), a password field and Read. The token is
 * kept on this computer with the AI keys.
 */
export function TokenField({ message, tokenUrl, onToken }: { message: string; tokenUrl?: string; onToken(token: string): void }) {
  const [token, setToken] = useState('');
  return (
    <form
      className="token-field"
      onSubmit={(e) => {
        e.preventDefault();
        if (token.trim().length >= 8) onToken(token.trim());
      }}
    >
      <p>{message}</p>
      {/* S-212: the two steps, and the page where the token is made one click away. */}
      <ol className="token-steps">
        <li>
          {tokenUrl ? (
            <a href={tokenUrl} target="_blank" rel="noreferrer">
              Open your Canvas settings
            </a>
          ) : (
            'In Canvas: Account, then Settings'
          )}
          {' '}and press <b>New access token</b>.
        </li>
        <li>Copy the token and paste it here. It stays on this computer.</li>
      </ol>
      <input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} placeholder="Access token" aria-label="Canvas access token" />
      <button className="text-button" type="submit" disabled={token.trim().length < 8}>
        Read
      </button>
    </form>
  );
}

/**
 * The one way to tell Brain something for a map draft (S-110, S-115): words,
 * typed or spoken, and under them three quiet icons: speak, attach files or
 * pictures, give a web page. Everything is optional; pasted and dropped files
 * attach too.
 */
export function SourceBox({ placeholder, label, rows = 3, disabled = false, autoFocus = false, files = true, extra, onSubmit }: { placeholder: string; label: string; rows?: number; disabled?: boolean; autoFocus?: boolean; files?: boolean; extra?: ReactNode; onSubmit?(): void }) {
  const text = useMapEdit((s) => s.text);
  const setText = useMapEdit((s) => s.setText);
  const addFiles = useMapEdit((s) => s.addFiles);
  const addLink = useMapEdit((s) => s.addLink);
  const dictation = useDictation(text, setText);
  const picker = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [linking, setLinking] = useState(false);
  const [url, setUrl] = useState('');
  const paste = usePasteFiles();

  const link = () => {
    if (url.trim()) void addLink(url);
    setUrl('');
    setLinking(false);
    // Back to the words: the page is being read in the list below.
    area.current?.focus();
  };

  return (
    <div className="sourcebox" onPaste={paste}>
      <textarea
        ref={area}
        rows={rows}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        placeholder={dictation.listening ? 'Listening…' : placeholder}
        aria-label={label}
        disabled={disabled}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSubmit?.();
          }
        }}
      />
      <div className="sourcebox-tools">
        <MicButton dictation={dictation} disabled={disabled} />
        {files && (
          <>
            <IconButton name="attach" label="Attach files or pictures (or paste, or drop them)" onClick={() => picker.current?.click()} disabled={disabled} />
            <IconButton name="link" label="Read a web page" onClick={() => setLinking(!linking)} disabled={disabled} aria-expanded={linking} />
            <input
              ref={picker}
              type="file"
              multiple
              accept={`${DOCUMENT_ACCEPT},.zip,.json,${IMAGE_TYPES.join(',')}`}
              hidden
              onChange={(e) => {
                if (e.target.files?.length) void addFiles(e.target.files);
                e.target.value = '';
              }}
              data-testid="attach-input"
            />
          </>
        )}
        {extra}
        {linking && (
          <form
            className="sourcebox-link"
            onSubmit={(e) => {
              e.preventDefault();
              e.stopPropagation();
              link();
            }}
          >
            <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setLinking(false))} placeholder="A public page: a course site, a syllabus…" aria-label="Web address" />
            <button type="submit" className="text-button" disabled={!url.trim()}>
              <Icon name="check" size={13} /> Read
            </button>
          </form>
        )}
      </div>
      {files && <Attachments />}
    </div>
  );
}

/** Whether a draft may wait for the mic or a file still being read (shared by the screens that hold a SourceBox). */
export function useSourceState() {
  const files = useMapEdit((s) => s.files);
  const text = useMapEdit((s) => s.text);
  return { reading: files.some((f) => f.status === 'reading'), hasFiles: files.some((f) => f.status === 'ready'), hasText: text.trim().length > 1 };
}
