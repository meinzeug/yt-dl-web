import { open } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { mediaFetch } from './media-fetch.js';
import { restriction } from './youtube-guard.js';

// YouTube's HLS media playlist contains timestamped, already aired segments.
// Keep signed media URLs on the server and only fetch the selected interval.
function isMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password
      && url.hostname.endsWith('.googlevideo.com');
  } catch {
    return false;
  }
}

export function liveInputUrl(url) {
  const { hostname, pathname: rawPath } = new URL(url);
  const pathname = rawPath.replace(/^\/%40/, '/@');
  const host = hostname.replace(/\.$/, '');
  const channel = pathname.match(/^\/(@[^/]+|(?:channel|user|c)\/[^/]+)(?:\/(?:live|streams))?\/?$/i);
  if (/(^|\.)youtube\.com$/.test(host) && channel) {
    return `https://www.youtube.com/${channel[1]}/live`;
  }
  const profile = pathname.match(/^\/(@[\w.-]+)(?:\/live)?\/?$/i);
  if (/(^|\.)tiktok\.com$/.test(host) && profile) {
    return `https://www.tiktok.com/${profile[1]}/live`;
  }
  return url;
}

export function getDvrFormats(data) {
  if (!/^youtube$/i.test(data.extractor_key || data.extractor)) return [];
  return (data.formats || [])
    .filter((f) => /^m3u8(?:_native)?$/.test(f.protocol) && f.vcodec !== 'none'
      && f.acodec !== 'none' && isMediaUrl(f.url))
    .map((f) => ({ url: f.url, height: Number(f.height) || 0, userAgent: f.http_headers?.['User-Agent'] }))
    .sort((a, b) => b.height - a.height);
}

export function parsePlaylist(text, releaseTimestamp) {
  if (!text.startsWith('#EXTM3U') || /^#EXT-X-(?:KEY|MAP|BYTERANGE|GAP):?/m.test(text)) {
    throw new Error('Das Format dieses Livestreams unterstützt keine Rückschau.');
  }
  const sequence = Number(text.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m)?.[1] || 0);
  let position = 0;
  if (sequence > 0) {
    const firstTime = Date.parse(text.match(/^#EXT-X-PROGRAM-DATE-TIME:(.+)/m)?.[1]) / 1000;
    if (!releaseTimestamp || !Number.isFinite(firstTime)) {
      throw new Error('Der Sendebeginn ist nicht mehr bestimmbar.');
    }
    position = Math.max(0, firstTime - releaseTimestamp);
  }
  const segments = [];
  let duration;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#EXTINF:')) {
      duration = Number.parseFloat(line.slice(8));
    } else if (line && !line.startsWith('#')) {
      if (!(duration > 0 && Number.isFinite(duration)) || !isMediaUrl(line)) {
        throw new Error('Der Livestream enthält ein ungültiges Segment.');
      }
      segments.push({ url: line, start: position, end: position + duration });
      position += duration;
      duration = null;
    }
  }
  if (!segments.length) throw new Error('Es sind noch keine Live-Segmente verfügbar.');
  return { segments, start: Math.ceil(segments[0].start), end: Math.floor(position + 1e-6) };
}

async function requestMedia(url, userAgent, signal) {
  const timeout = AbortSignal.timeout(15_000);
  const response = await mediaFetch(url, {
    headers: userAgent ? { 'User-Agent': userAgent } : {},
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const error = new Error('Das Live-Segment ist nicht mehr verfügbar. Bitte analysiere den Link erneut.');
    error.youtubeRestriction = restriction(`HTTP ${response.status}`);
    throw error;
  }
  return response;
}

export async function readPlaylist(format, releaseTimestamp, signal) {
  try {
    const response = await requestMedia(format.url, format.userAgent, signal);
    return parsePlaylist(await response.text(), releaseTimestamp);
  } catch (error) {
    if (error.youtubeRestriction) throw error;
    throw new Error('Die Live-Rückschau ist gerade nicht verfügbar. Bitte analysiere den Link erneut.');
  }
}

export function selectSegments(playlist, clip) {
  if (clip.start < playlist.start || clip.end > playlist.end) {
    throw new Error('Der Ausschnitt liegt außerhalb des verfügbaren Live-Zeitraums. Bitte analysiere den Link erneut.');
  }
  const first = playlist.segments.findIndex((part) => part.end > clip.start);
  // One previous segment lets the decoder start on a key frame.
  const parts = playlist.segments.slice(Math.max(0, first - 1)).filter((part) => part.start < clip.end);
  return { parts, offset: clip.start - parts[0].start };
}

export async function downloadDvrClip(job, file) {
  const { format, releaseTimestamp } = job.dvr;
  const { signal } = job.controller;
  let playlist = await readPlaylist(format, releaseTimestamp, signal);
  // The UI's clock can get a few seconds ahead of the next published segment.
  for (let retry = 0; retry < 4 && job.clip.end > playlist.end && job.clip.end <= playlist.end + 10; retry += 1) {
    await delay(2_000, null, { signal });
    playlist = await readPlaylist(format, releaseTimestamp, signal);
  }
  const { parts, offset } = selectSegments(playlist, job.clip);
  const output = await open(file, 'wx');
  try {
    for (const [index, part] of parts.entries()) {
      const response = await requestMedia(part.url, format.userAgent, signal);
      for await (const chunk of response.body) {
        await output.writeFile(chunk);
        job.size += chunk.length;
        job.rate?.update(job.size);
      }
      job.progress = 95 * (index + 1) / parts.length;
    }
  } catch (error) {
    if (error.youtubeRestriction) throw error;
    throw new Error('Ein Teil des Ausschnitts konnte nicht geladen werden. Bitte analysiere den Link erneut.');
  } finally {
    await output.close();
  }
  return offset;
}
