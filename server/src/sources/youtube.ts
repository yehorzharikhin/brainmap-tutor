import { MAX_SOURCE_CHARS, SourceError } from './index';
import type { PageSource } from './web';

/**
 * S-212: YouTube as a learning source. A video or playlist page builds itself
 * in the browser, so read as plain HTML it gives a line or two. Here the data
 * the page itself carries is read instead: for a playlist every video's title
 * and length (the first hundred or so), and for each video its description
 * (lecture descriptions usually list what is covered, often with chapters);
 * for one video its whole description. Subtitles are added when YouTube hands
 * them out with the page; often it does not, and then the titles and
 * descriptions stand alone. Public pages only: nothing is signed in to.
 */

type Fetch = typeof fetch;

const HEADERS = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'accept-language': 'en' };
/** How many videos of a playlist get their own page read (for the description). */
const DETAIL_VIDEOS = 40;
const PARALLEL = 6;

/** What a YouTube address points at, or null when it is not YouTube. */
export function youtubeTarget(address: string): { video?: string; list?: string } | null {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
  } catch {
    return null;
  }
  const host = url.host.replace(/^(www|m|music)\./, '');
  if (host === 'youtu.be') {
    const video = url.pathname.split('/').filter(Boolean)[0];
    return video ? { video, list: url.searchParams.get('list') ?? undefined } : null;
  }
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null;
  const list = url.searchParams.get('list') ?? undefined;
  const video = url.searchParams.get('v') ?? /^\/(?:embed|shorts|live)\/([\w-]{6,})/.exec(url.pathname)?.[1] ?? undefined;
  // A playlist address, or a video opened inside one: the playlist is what was meant.
  if (url.pathname === '/playlist' && list) return { list };
  if (list && !/^(RD|UL|LL|WL)/.test(list)) return { list, video };
  return video ? { video } : null;
}

/** The JSON a YouTube page assigns to a variable in a script tag. */
function embedded(html: string, name: string): unknown {
  const at = html.indexOf(`${name} = {`);
  if (at < 0) return null;
  const start = html.indexOf('{', at);
  // Walk to the matching brace, minding strings.
  let depth = 0;
  let inString = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

interface Video {
  id: string;
  title: string;
  length: string;
  description?: string;
  transcript?: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Every video listed in a playlist page's data, whichever of YouTube's two layouts it uses. */
export function playlistVideos(data: unknown): Video[] {
  const out: Video[] = [];
  const seen = new Set<string>();
  const firstTime = (o: unknown): string => {
    let found = '';
    const walk = (x: unknown) => {
      if (found || !x || typeof x !== 'object') return;
      for (const v of Object.values(x)) {
        if (typeof v === 'string' && /^\d{1,2}(:\d\d){1,2}$/.test(v)) found = v;
        else walk(v);
        if (found) return;
      }
    };
    walk(o);
    return found;
  };
  const walk = (o: unknown) => {
    if (!o || typeof o !== 'object') return;
    const x = o as Record<string, any>;
    const old = x.playlistVideoRenderer;
    if (old?.videoId && !seen.has(old.videoId)) {
      seen.add(old.videoId);
      out.push({ id: old.videoId, title: str(old.title?.runs?.[0]?.text) || str(old.title?.simpleText), length: str(old.lengthText?.simpleText) });
    }
    const now = x.lockupViewModel;
    if (now?.contentId && (now.contentType === undefined || /VIDEO/.test(str(now.contentType))) && !seen.has(now.contentId)) {
      seen.add(now.contentId);
      out.push({ id: now.contentId, title: str(now.metadata?.lockupMetadataViewModel?.title?.content), length: firstTime(now.contentImage) });
    }
    for (const v of Array.isArray(o) ? o : Object.values(x)) walk(v);
  };
  walk(data);
  return out.filter((v) => v.title);
}

async function page(doFetch: Fetch, url: string): Promise<string> {
  let res: Response;
  try {
    res = await doFetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new SourceError('YouTube could not be reached. Check the internet connection.');
  }
  if (!res.ok) throw new SourceError(`YouTube answered ${res.status} for that address.`);
  return res.text();
}

/** A video's own page: its title, description and, when YouTube gives them out with the page, its subtitles. */
async function videoDetails(doFetch: Fetch, id: string, transcriptChars: number): Promise<{ title: string; description: string; length: string; transcript: string } | null> {
  let html: string;
  try {
    html = await page(doFetch, `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`);
  } catch {
    return null;
  }
  const player = embedded(html, 'ytInitialPlayerResponse') as Record<string, any> | null;
  const details = player?.videoDetails;
  if (!details) return null;
  const seconds = Number(details.lengthSeconds) || 0;
  const length = seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
  let transcript = '';
  const tracks: { baseUrl?: string; languageCode?: string; kind?: string }[] = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
  const track = tracks.find((t) => t.languageCode?.startsWith('en') && t.kind !== 'asr') ?? tracks.find((t) => t.languageCode?.startsWith('en')) ?? tracks[0];
  if (track?.baseUrl && transcriptChars > 0) {
    try {
      const res = await doFetch(`${track.baseUrl}&fmt=json3`, { headers: HEADERS, signal: AbortSignal.timeout(12_000) });
      const body = res.ok ? await res.text() : '';
      if (body.length > 20) {
        const events = (JSON.parse(body) as { events?: { segs?: { utf8?: string }[] }[] }).events ?? [];
        transcript = events
          .flatMap((e) => e.segs ?? [])
          .map((s) => s.utf8 ?? '')
          .join('')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, transcriptChars);
      }
    } catch {
      // No subtitles this way: the description stands alone.
    }
  }
  return { title: str(details.title), description: str(details.shortDescription).trim(), length, transcript };
}

/** Descriptions without the boilerplate every upload of a channel repeats (links to follow, subscribe, enrol). */
function tidyDescription(text: string, limit: number): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^(subscribe|follow us|#\w+(\s+#\w+)*$)/i.test(l) && !/^(https?:\/\/\S+)$/.test(l));
  return lines.join('\n').slice(0, limit);
}

export async function fetchYoutube(address: string, doFetch: Fetch = fetch): Promise<PageSource> {
  const target = youtubeTarget(address);
  if (!target) throw new SourceError('That is not a YouTube video or playlist.');

  if (!target.list) {
    const d = await videoDetails(doFetch, target.video!, 40_000);
    if (!d) throw new SourceError('That video could not be read: it may be private, or not for viewers in this country.');
    const parts = [`# ${d.title}${d.length ? ` (${d.length})` : ''}`, d.description ? `## Description\n${tidyDescription(d.description, 8000)}` : '', d.transcript ? `## What is said\n${d.transcript}` : ''].filter(Boolean);
    const text = parts.join('\n\n').slice(0, MAX_SOURCE_CHARS);
    return { name: d.title || 'YouTube video', kind: 'web', text, truncated: false, url: address, note: d.transcript ? 'the description and the subtitles of the video' : 'the description of the video (YouTube gave no subtitles)' };
  }

  const html = await page(doFetch, `https://www.youtube.com/playlist?list=${encodeURIComponent(target.list)}`);
  const videos = playlistVideos(embedded(html, 'ytInitialData'));
  if (videos.length === 0) throw new SourceError('No videos were found in that playlist: it may be private or empty.');
  const title = (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? 'YouTube playlist').replace(/\s*-\s*YouTube\s*$/, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();

  // Each video's own page, a few at a time: its description says what the lecture covers.
  const detailed = videos.slice(0, DETAIL_VIDEOS);
  const perVideo = Math.max(300, Math.floor((MAX_SOURCE_CHARS * 0.8) / videos.length) - 80);
  let next = 0;
  let withTranscript = 0;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      while (next < detailed.length) {
        const v = detailed[next++]!;
        const d = await videoDetails(doFetch, v.id, Math.floor(perVideo * 0.6));
        if (!d) continue;
        v.description = tidyDescription(d.description, d.transcript ? Math.floor(perVideo * 0.4) : perVideo);
        if (d.transcript) {
          v.transcript = d.transcript;
          withTranscript++;
        }
        if (!v.length) v.length = d.length;
      }
    }),
  );

  // What every description of the list repeats (the channel's standing paragraph) is said once, not per video.
  const lineCount = new Map<string, number>();
  for (const v of detailed) for (const line of new Set((v.description ?? '').split('\n'))) lineCount.set(line, (lineCount.get(line) ?? 0) + 1);
  const repeated = new Set([...lineCount].filter(([line, n]) => line.length > 20 && n >= Math.max(3, detailed.length * 0.6)).map(([line]) => line));
  const body = videos
    .map((v, i) => {
      const description = (v.description ?? '')
        .split('\n')
        .filter((l) => !repeated.has(l))
        .join('\n')
        .trim();
      return [`${i + 1}. ${v.title}${v.length ? ` (${v.length})` : ''}`, description ? description.replace(/^/gm, '   ') : '', v.transcript ? `   Said in it: ${v.transcript}` : ''].filter(Boolean).join('\n');
    })
    .join('\n\n');
  const full = `# ${title}\nA YouTube playlist of ${videos.length} videos${videos.length >= 100 ? ' (the first hundred or so are listed)' : ''}, in order.\n\n${body}`;
  const text = full.slice(0, MAX_SOURCE_CHARS);
  const said = withTranscript > 0 ? `, subtitles for ${withTranscript}` : '';
  return { name: title, kind: 'web', text, truncated: full.length > text.length, url: address, note: `${videos.length} videos with their descriptions${said}` };
}
