/**
 * S-227: the kinds a learner can upload, each with the file picker's filter,
 * and a topic's files beside its notes (`/api/topics/:id/files`). An upload
 * sends the file's own bytes with XMLHttpRequest, so its progress is real.
 */

export type UploadKind = 'pdf' | 'image' | 'text' | 'docx' | 'link';

export const UPLOAD_KINDS: { id: UploadKind; label: string; accept?: string }[] = [
  { id: 'pdf', label: 'PDF', accept: '.pdf,application/pdf' },
  { id: 'image', label: 'Image or photo', accept: 'image/png,image/jpeg,image/gif,image/webp,.png,.jpg,.jpeg,.gif,.webp' },
  { id: 'text', label: 'Text or Markdown', accept: '.txt,.text,.md,.markdown,text/plain,text/markdown' },
  { id: 'docx', label: 'Word (.docx)', accept: '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  { id: 'link', label: 'Link' },
];

/** Every file kind at once: what a drop or the picker without a choice takes. */
export const ANY_UPLOAD = UPLOAD_KINDS.flatMap((k) => (k.accept ? [k.accept] : [])).join(',');

const EXT = /\.(pdf|png|jpe?g|gif|webp|txt|text|md|markdown|docx)$/i;
const TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/markdown', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']);

/** Whether a file is one Brain keeps beside a topic's notes. */
export const canUpload = (file: { name: string; type: string }) => EXT.test(file.name) || TYPES.has(file.type);

export type TopicFileKind = 'pdf' | 'image' | 'markdown' | 'text' | 'docx' | 'link';

export interface TopicFile {
  id: string;
  topicId: string;
  name: string;
  kind: TopicFileKind;
  mime: string;
  size: number;
  chars: number;
  pages?: number;
  truncated?: boolean;
  url?: string;
  note?: string;
  addedAt: string;
}

/** A file on its way up: how much has gone, then what Brain answered. */
export interface Upload {
  key: number;
  name: string;
  /** 0 to 1 while the bytes go; 1 while Brain reads them. */
  progress: number;
  error?: string;
}

const failure = async (res: Response) => ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Brain answered ${res.status}.`;

export const topicFilesApi = {
  async list(topicId: string): Promise<TopicFile[]> {
    const res = await fetch(`/api/topics/${encodeURIComponent(topicId)}/files`);
    if (!res.ok) throw new Error(await failure(res));
    return ((await res.json()) as { files: TopicFile[] }).files;
  },
  async addLink(topicId: string, url: string): Promise<TopicFile> {
    const res = await fetch(`/api/topics/${encodeURIComponent(topicId)}/files/link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
    if (!res.ok) throw new Error(await failure(res));
    return ((await res.json()) as { file: TopicFile }).file;
  },
  async remove(id: string): Promise<void> {
    const res = await fetch(`/api/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(await failure(res));
  },
  async text(id: string): Promise<string> {
    const res = await fetch(`/api/files/${encodeURIComponent(id)}/text`);
    if (!res.ok) throw new Error(await failure(res));
    return ((await res.json()) as { text: string }).text;
  },
  rawUrl: (id: string) => `/api/files/${encodeURIComponent(id)}`,
};

/** Send one file to a topic, reporting the share of bytes sent; resolves with the kept file. */
export function uploadTopicFile(topicId: string, file: File, onProgress: (share: number) => void): Promise<TopicFile> {
  return new Promise((resolve, reject) => {
    if (file.size > 25 * 1024 * 1024) return reject(new Error(`${file.name} is larger than 25 MB.`));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/topics/${encodeURIComponent(topicId)}/files`);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name || 'file'));
    xhr.setRequestHeader('x-file-type', file.type);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: { file?: TopicFile; error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText) as typeof data;
      } catch {
        // Not JSON: say what Brain answered.
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.file) resolve(data.file);
      else reject(new Error(data.error ?? `Brain answered ${xhr.status}.`));
    };
    xhr.onerror = () => reject(new Error('The upload did not reach Brain. Check that it is still running.'));
    xhr.send(file);
  });
}

/** Save a blob under a name, through the browser's download. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A name fit for a file: letters and digits joined by dashes, in lower case. */
export const slug = (name: string, fallback = 'file') => name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || fallback;

/** Bytes as people read them. */
export const bytesNote = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
