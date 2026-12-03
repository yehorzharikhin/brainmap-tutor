import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../lib/store';
import { bytesNote, canUpload, topicFilesApi, uploadTopicFile, type TopicFile, type Upload } from '../lib/upload';
import { Icon, IconButton } from './Icon';
import { RichText } from './RichText';
import '../styles/notes.css';

let uploadKeys = 0;

/** S-227: a topic's files and the uploads on their way, with real progress. */
export function useTopicFiles(topicId: string) {
  const [files, setFiles] = useState<TopicFile[]>([]);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const alive = useRef(topicId);
  alive.current = topicId;

  const refresh = useCallback(() => {
    topicFilesApi
      .list(topicId)
      .then((list) => alive.current === topicId && setFiles(list))
      .catch(() => {});
  }, [topicId]);
  useEffect(() => {
    setFiles([]);
    setUploads([]);
    refresh();
  }, [refresh]);

  const patch = (key: number, next: Partial<Upload> | null) => setUploads((all) => (next ? all.map((u) => (u.key === key ? { ...u, ...next } : u)) : all.filter((u) => u.key !== key)));

  const add = (list: Iterable<File>) => {
    for (const file of list) {
      const key = ++uploadKeys;
      if (!canUpload(file)) {
        setUploads((all) => [...all, { key, name: file.name, progress: 0, error: 'Brain keeps PDFs, pictures, text and Markdown, and Word (.docx).' }]);
        continue;
      }
      setUploads((all) => [...all, { key, name: file.name || 'file', progress: 0 }]);
      uploadTopicFile(topicId, file, (share) => patch(key, { progress: share }))
        .then((kept) => {
          patch(key, null);
          if (alive.current === topicId) setFiles((all) => [...all.filter((f) => f.id !== kept.id), kept]);
        })
        .catch((e: Error) => patch(key, { error: e.message }));
    }
  };

  const addLink = async (url: string) => {
    const kept = await topicFilesApi.addLink(topicId, url);
    setFiles((all) => [...all, kept]);
    if (kept.note && !kept.chars) useApp.getState().showToast(`Link kept. ${kept.note}`);
  };

  const remove = (id: string) => {
    const gone = files.find((f) => f.id === id);
    setFiles((all) => all.filter((f) => f.id !== id));
    topicFilesApi.remove(id).catch(() => {
      if (gone) setFiles((all) => [...all, gone]);
      useApp.getState().showToast('That file could not be deleted. Check that Brain is still running.', { failed: true });
    });
  };

  return { files, uploads, add, addLink, remove, dismiss: (key: number) => patch(key, null) };
}

const KIND_NOTE: Record<TopicFile['kind'], string> = { pdf: 'PDF', image: 'picture', markdown: 'Markdown', text: 'text', docx: 'Word', link: 'link' };

const fileNote = (f: TopicFile) => (f.kind === 'link' ? (f.chars ? `link · ${Math.max(1, Math.round(f.chars / 1000))}k characters` : 'link') : `${KIND_NOTE[f.kind]} · ${f.pages ? `${f.pages} ${f.pages === 1 ? 'page' : 'pages'}` : bytesNote(f.size)}`);

/** The files under a topic's note: one line each (a click opens it here), uploads with their progress. */
export function FileList({ files, uploads, onOpen, onRemove, onDismiss }: { files: TopicFile[]; uploads: Upload[]; onOpen(file: TopicFile): void; onRemove(id: string): void; onDismiss(key: number): void }) {
  if (!files.length && !uploads.length) return null;
  return (
    <ul className="note-files" aria-label="Your files">
      {files.map((f) => (
        <li key={f.id} className="note-file">
          <button className="note-file-open" onClick={() => onOpen(f)} title={f.kind === 'link' ? f.url : `Open ${f.name}`}>
            <Icon name={f.kind === 'link' ? 'link' : 'attach'} size={13} />
            <span className="note-file-name">{f.name}</span>
            <span className="mono note-file-note">{fileNote(f)}</span>
          </button>
          <IconButton name="trash" size={13} className="note-file-remove" label={`Delete ${f.name}`} onClick={() => onRemove(f.id)} />
        </li>
      ))}
      {uploads.map((u) => (
        <li key={u.key} className="note-file" data-uploading={!u.error || undefined} data-failed={Boolean(u.error) || undefined}>
          <span className="note-file-open">
            <Icon name="upload" size={13} />
            <span className="note-file-name">{u.name}</span>
            <span className="mono note-file-note">{u.error ? 'not kept' : u.progress >= 1 ? 'reading…' : `${Math.round(u.progress * 100)}%`}</span>
          </span>
          {u.error ? (
            <>
              <IconButton name="close" size={13} className="note-file-remove" label={`Dismiss ${u.name}`} onClick={() => onDismiss(u.key)} />
              <span className="note-file-error">{u.error}</span>
            </>
          ) : (
            <i className="note-file-progress" role="progressbar" aria-label={`Uploading ${u.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(u.progress * 100)}>
              <b style={{ width: `${Math.round(u.progress * 100)}%` }} />
            </i>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Text read from a document, in the reading font: paragraphs as they were. */
function ReadText({ text, markdown }: { text: string; markdown: boolean }) {
  if (markdown) return <RichText text={text} className="file-read" />;
  return (
    <div className="file-read file-read-plain">
      {text.split(/\n{2,}/).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  );
}

/**
 * One file, read in the panel. A PDF shows its own pages in their colours
 * (the browser's viewer) or, on a click, the text read from it; a picture is
 * shown as it is on the page colour; text, Markdown, Word and links are set in
 * the reading font in full ink.
 */
export function FileView({ file, onClose }: { file: TopicFile; onClose(): void }) {
  const [text, setText] = useState<string | null>(null);
  const [asText, setAsText] = useState(file.kind !== 'pdf' && file.kind !== 'image');
  useEffect(() => {
    if (!asText || text !== null) return;
    let live = true;
    topicFilesApi
      .text(file.id)
      .then((t) => live && setText(t))
      .catch(() => live && setText(''));
    return () => {
      live = false;
    };
  }, [asText, file.id, text]);
  const raw = topicFilesApi.rawUrl(file.id);
  return (
    <div className="file-view" data-kind={file.kind}>
      <div className="file-view-head">
        <IconButton name="chevron" size={13} className="file-view-back" label="Back to the notes" onClick={onClose} />
        <span className="file-view-name" title={file.name}>
          {file.name}
        </span>
        {file.kind === 'pdf' && (
          <button className="text-button" onClick={() => setAsText(!asText)} aria-pressed={asText}>
            {asText ? 'Pages' : 'Text'}
          </button>
        )}
        {file.kind === 'link' ? (
          <a className="text-button" href={file.url} target="_blank" rel="noreferrer">
            Open the page
          </a>
        ) : (
          <a className="text-button" href={raw} target="_blank" rel="noreferrer" title="Open in a new tab">
            Open
          </a>
        )}
      </div>
      {file.note && <p className="learn-aside-note">{file.note}</p>}
      {file.kind === 'image' ? (
        <div className="file-picture">
          <img src={raw} alt={file.name} />
        </div>
      ) : file.kind === 'pdf' && !asText ? (
        <iframe className="file-pages" src={`${raw}#view=FitH&toolbar=0`} title={file.name} />
      ) : text === null ? (
        <p className="learn-aside-note">One moment…</p>
      ) : text ? (
        <>
          <ReadText text={text} markdown={file.kind === 'markdown'} />
          {file.truncated && <p className="learn-aside-note">The first part only: the file is longer than Brain reads.</p>}
        </>
      ) : (
        <p className="learn-aside-note">{file.kind === 'link' ? 'Brain could not read this page; it opens in a new tab.' : 'No text could be read from this file.'}</p>
      )}
    </div>
  );
}
