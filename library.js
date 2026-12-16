import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MANIFEST = '.pull.json';
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const AUDIO = /\.(?:mp3|m4a|opus|wav|flac|aac|ogg|oga|weba|mka|aiff|wma)$/i;
const VIDEO = /\.(?:mp4|m4v|webm|mkv|mov|avi|flv|wmv|mpg|mpeg|3gp|ogv)$/i;
const TEMP = /(?:^recording\.(?:mp4|ts|m3u8)$|\.(?:part(?:-frag\d+)?|ytdl|temp|tmp|f\d+)(?:\.|$)|\.(?:ts|m3u8)$)/i;

function isMedia(name) {
  return typeof name === 'string' && !/^[.]|[\\/\x00-\x1f]/.test(name)
    && !TEMP.test(name) && (VIDEO.test(name) || AUDIO.test(name));
}

// Keep public channel and video identifiers, never CDN URLs or arbitrary queries.
function publicSource(value) {
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return '';
  const host = url.hostname.replace(/^(?:www|m)\./, '');
  if (host === 'youtube.com' || host === 'youtu.be') {
    const id = host === 'youtu.be' ? url.pathname.slice(1) : url.searchParams.get('v');
    if (id && /^[\w-]{11}$/.test(id)) return `https://www.youtube.com/watch?v=${id}`;
  }
  if (['youtube.com', 'tiktok.com'].includes(host)
    && /^\/(?:@[\w.%-]+(?:\/live|\/video\/\d+)?|(?:channel|user|c|live|shorts)\/[\w-]+)\/?$/i.test(url.pathname)) {
    return url.origin + url.pathname;
  }
  return url.origin;
}

function text(value) {
  if (typeof value !== 'string' || /https?:\/\/|(?:cookie|token|authorization|signature)\s*[:=]|bearer\s+/i.test(value)) return null;
  return value.trim().slice(0, 300) || null;
}

function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

// Whitelist both on write and read. A manifest is data, never an executable job.
function metadata(data) {
  // Only public YouTube covers have a predictable, unsigned URL.
  const thumbnail = typeof data.thumbnail === 'string'
    ? data.thumbnail.match(/^https:\/\/i\.ytimg\.com\/vi(?:_webp)?\/[\w-]{11}\/(?:[a-z]*default(?:_live)?|[0-3])\.(?:jpg|webp)(?=[?#]|$)/i)?.[0]
    : null;
  return {
    title: text(data.title), uploader: text(data.uploader), url: publicSource(data.url),
    thumbnail: thumbnail || null,
    mode: data.mode === 'audio' ? 'audio' : 'video',
    live: data.live === true, liveClip: data.liveClip === true,
    sourceJobId: typeof data.sourceJobId === 'string' && UUID.test(data.sourceJobId) ? data.sourceJobId : null,
    recordingDuration: Number.isSafeInteger(data.recordingDuration) && data.recordingDuration > 0 ? data.recordingDuration : null,
    elapsedSeconds: Number.isSafeInteger(data.elapsedSeconds) && data.elapsedSeconds > 0 ? data.elapsedSeconds : 0,
    warning: text(data.warning), formatLabel: text(data.formatLabel), clipLabel: text(data.clipLabel),
    createdAt: timestamp(data.createdAt), finishedAt: timestamp(data.finishedAt)
  };
}

export async function saveCompletedJob(directory, data) {
  const id = path.basename(directory);
  const file = path.basename(data.filePath);
  if (data.status !== 'complete' || !UUID.test(id) || id !== data.id || !isMedia(file)
    || path.join(path.resolve(directory), file) !== data.filePath
    || !(await lstat(path.dirname(directory))).isDirectory()
    || !(await lstat(directory)).isDirectory() || !(await lstat(data.filePath)).isFile()) {
    throw new Error('Ungültiger Mediathek-Eintrag.');
  }
  const entry = { version: 1, id, file, ...metadata(data) };
  const temp = path.join(directory, `${MANIFEST}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, JSON.stringify(entry), { flag: 'wx', mode: 0o600, flush: true });
    await rename(temp, path.join(directory, MANIFEST));
  } catch (error) {
    if (error.code !== 'EEXIST') await unlink(temp).catch(() => {});
    throw error;
  }
}

async function readEntry(directory, id) {
  const files = await readdir(directory, { withFileTypes: true });
  const manifest = files.find((item) => item.name === MANIFEST);
  if (manifest) {
    if (!manifest.isFile()) return null;
    const handle = await open(path.join(directory, MANIFEST), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if ((await handle.stat()).size > 32_768) return null;
      const entry = JSON.parse(await handle.readFile('utf8'));
      return entry?.version === 1 && entry.id === id && isMedia(entry.file) ? entry : null;
    } finally {
      await handle.close();
    }
  }

  // Older versions wrote no metadata. Never guess between multiple outputs
  // or expose a recorder's working file or a separate yt-dlp format.
  if (files.some((item) => !item.isFile() || TEMP.test(item.name))) return null;
  const candidates = files.filter((item) => isMedia(item.name));
  if (candidates.length !== 1) return null;
  const file = candidates[0].name;
  const stem = path.parse(file).name;
  const tag = stem.match(/ \[(Live|Live-Clip) ([a-f\d]{8})\]$/i);
  const type = tag && tag[2] === id.slice(0, 8) ? tag[1].toLowerCase() : null;
  return {
    file, title: type ? stem.slice(0, -tag[0].length) : stem,
    mode: AUDIO.test(file) ? 'audio' : 'video', live: type === 'live', liveClip: type === 'live-clip'
  };
}

export async function loadCompletedJobs(root) {
  const jobs = [];
  root = path.resolve(root);
  if (!(await lstat(root)).isDirectory()) return jobs;
  for (const item of await readdir(root, { withFileTypes: true })) {
    const id = item.name;
    if (!item.isDirectory() || !UUID.test(id)) continue;
    try {
      const directory = path.join(root, id);
      const entry = await readEntry(directory, id);
      if (!entry) continue;
      const filePath = path.join(directory, entry.file);
      const file = await lstat(filePath);
      if (!file.isFile() || !file.size) continue;
      const data = metadata(entry);
      const date = file.mtime.toISOString();
      jobs.push({
        ...data, id, filePath, size: file.size, title: data.title || path.parse(entry.file).name,
        formatLabel: data.formatLabel || path.extname(entry.file).slice(1).toUpperCase(),
        clip: data.clipLabel ? { label: data.clipLabel } : null,
        createdAt: data.createdAt || date, finishedAt: data.finishedAt || date,
        status: 'complete', progress: 100, speed: 0, eta: 0, error: null, process: null
      });
    } catch {
      // One corrupt manifest or missing file must not block other downloads.
    }
  }
  return jobs;
}
