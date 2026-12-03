import { useEffect, useRef, useState } from 'react';
import { ANY_UPLOAD, UPLOAD_KINDS } from '../lib/upload';
import { MenuButton } from './Menu';

/**
 * S-227: one upload button. Its menu asks what kind (PDF, a picture or photo,
 * text or Markdown, Word, a link); a file kind opens the picker filtered to
 * it, a link opens a field for the address. Dropping a file still works
 * wherever the caller takes drops.
 */
export function UploadMenu({
  label,
  onFiles,
  onLink,
  disabled,
  accept = ANY_UPLOAD,
  inputTestId,
  className = '',
  size,
  side = 'below',
}: {
  label: string;
  onFiles(files: File[]): void;
  onLink(url: string): void | Promise<void>;
  disabled?: boolean;
  /** What the picker takes when no kind was chosen (tests set files on it directly). */
  accept?: string;
  inputTestId?: string;
  className?: string;
  size?: number;
  side?: 'below' | 'above';
}) {
  const picker = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (link !== null) field.current?.focus();
  }, [link !== null]);

  const choose = (id: string) => {
    const kind = UPLOAD_KINDS.find((k) => k.id === id);
    if (!kind) return;
    if (kind.id === 'link') {
      setError('');
      setLink('');
      return;
    }
    const input = picker.current;
    if (!input) return;
    input.accept = kind.accept!;
    input.multiple = true;
    input.click();
  };

  const submit = async () => {
    const url = (link ?? '').trim();
    if (url.length < 4) return setError('Paste a web address.');
    setBusy(true);
    setError('');
    try {
      await onLink(url);
      setLink(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That link could not be added.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className={`upload ${className}`.trim()} data-side={side}>
      <MenuButton icon="attach" size={size} side={side} align={side === 'above' ? 'start' : 'end'} label={label} items={UPLOAD_KINDS.map((k) => ({ id: k.id, label: k.label }))} onSelect={choose} disabled={disabled} />
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        accept={accept}
        data-testid={inputTestId}
        onChange={(e) => {
          const chosen = [...(e.target.files ?? [])];
          e.target.value = '';
          e.target.accept = accept;
          if (chosen.length) onFiles(chosen);
        }}
      />
      {link !== null && (
        <form
          className="upload-link"
          role="group"
          aria-label="Add a link"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setLink(null);
            }
          }}
        >
          <input ref={field} type="url" inputMode="url" value={link} placeholder="https://…" aria-label="Link address" onChange={(e) => setLink(e.target.value)} disabled={busy} />
          <button type="submit" className="text-button" disabled={busy}>
            {busy ? 'Reading…' : 'Add'}
          </button>
          <button type="button" className="text-button" onClick={() => setLink(null)} disabled={busy}>
            Cancel
          </button>
          {error && <span className="upload-link-error">{error}</span>}
        </form>
      )}
    </span>
  );
}
