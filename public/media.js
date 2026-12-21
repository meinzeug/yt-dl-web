import { getLanguage, serverMessage, t } from './i18n.js';

export async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: options.body ? { 'Content-Type': 'application/json', ...options.headers } : options.headers
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error(t('Keine Verbindung zu Pull. Prüfe, ob der lokale Server noch läuft.'));
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(serverMessage(data.error || t('Unbekannter Serverfehler.')));
    error.status = response.status;
    if (data.youtube) error.youtube = data.youtube;
    throw error;
  }
  return data;
}

export function isYouTubeMedia(media) {
  if (/^youtube/i.test(media.extractor || '') || /^\/api\/youtube-thumbnail\/[\w-]{11}$/.test(media.thumbnail)) return true;
  return [media.url, media.thumbnail].some((value) => {
    if (!value) return false;
    try {
      return /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|ytimg\.com|googlevideo\.com|youtubei?\.googleapis\.com|youtubeeducation\.com)\.*$/i.test(new URL(value).hostname);
    } catch { return false; }
  });
}

export function thumbnailFor(media, blockYouTube) {
  // Never send the browser to the media provider, even for an old library entry.
  return !blockYouTube && /^\/api\/youtube-thumbnail\/[\w-]{11}$/.test(media.thumbnail) ? media.thumbnail : null;
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const amount = (value / (1024 ** index)).toFixed(index > 1 ? 1 : 0);
  return `${getLanguage() === 'de' ? amount.replace('.', ',') : amount} ${units[index]}`;
}

export function formatSpeed(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond < 0) return '— MB/s';
  if (!bytesPerSecond) return '0 B/s';
  return formatBytes(Math.max(1, bytesPerSecond)) + '/s';
}

export function downloadDetails(job) {
  const received = job.downloadedBytes ?? job.size;
  const size = received ? formatBytes(received) : '';
  const speed = formatSpeed(job.speed);
  if (job.liveClip || !job.progress) {
    const progress = size ? t('{size} geladen', { size }) : job.liveClip ? t('Ausschnitt wird geladen') : t('Download läuft');
    const details = [progress, speed].join(' · ');
    return job.clipLabel && !job.liveClip ? t('{progress} · Ausschnitt wird erstellt', { progress: details }) : details;
  }
  const amount = size && received < job.size ? size + ' / ' + formatBytes(job.size) : size;
  return [amount, speed, job.eta > 0 ? formatEta(job.eta) : ''].filter(Boolean).join(' · ');
}

export function formatEta(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds)) || seconds < 0) return t('Berechne…');
  if (seconds === 0) return t('Fertig');
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return minutes ? `${minutes}m ${rest}s` : `${rest}s`;
}

export function formatElapsed(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map((part) => String(part).padStart(2, '0')).join(':');
}

export function isActive(job) {
  return ['queued', 'starting', 'recording', 'stopping', 'downloading', 'processing'].includes(job.status);
}

export function statusLabel(status) {
  return {
    queued: t('Wartet'),
    starting: t('Verbindet'),
    recording: t('Nimmt auf'),
    stopping: t('Stoppt'),
    downloading: t('Lädt'),
    processing: t('Verarbeitet'),
    complete: t('Fertig'),
    error: t('Fehler'),
    cancelled: t('Abgebrochen')
  }[status] || status;
}

export function parseClientTime(value) {
  const input = value.trim();
  if (!input) return null;
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(input)) return Number.NaN;
  const parts = input.split(':').map(Number);
  if (parts.slice(1).some((part) => part >= 60)) return Number.NaN;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

export function readLiveRange(startField, endField, available, earliest = 0) {
  const clipStart = startField.value.trim();
  const clipEnd = endField.value.trim();
  const start = parseClientTime(clipStart);
  const end = parseClientTime(clipEnd);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new Error(t('Gib beide Zeiten in Sekunden, MM:SS oder HH:MM:SS ein.'));
  }
  if (end <= start) throw new Error(t('Die Endzeit muss nach der Startzeit liegen.'));
  if (start < earliest) throw new Error(t('Wähle eine Startzeit ab {time}.', { time: formatElapsed(earliest) }));
  if (Number.isFinite(available) && end > available) {
    throw new Error(t('Wähle eine Endzeit bis {time}.', { time: formatElapsed(available) }));
  }
  return { clipStart, clipEnd };
}

export function escapeHtml(value) {
  const div = document.createElement('div');
  div.textContent = String(value ?? '');
  return div.innerHTML.replaceAll('"', '&quot;');
}

// Links always take precedence over the platform picker for bare handles.
export function mediaUrl(input, platform = 'youtube', handles = false) {
  const value = input.trim();
  if (handles && /^@?[\p{L}\p{M}\p{N}_.-]+$/u.test(value) && !/^(?:www\.)?(?:youtube|tiktok)\.com$/i.test(value)) {
    return 'https://www.' + platform + '.com/@' + encodeURIComponent(value.replace(/^@/, ''));
  }
  let url;
  try {
    url = new URL(/^[\w.-]+\.[a-z]{2,}(?:\/|$)/i.test(value) ? 'https://' + value : value);
  } catch { /* Handled below. */ }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(handles ? t('Gib einen Stream-Link oder einen @Kanalnamen ein.') : t('Gib einen vollständigen Link ein.'));
  }
  return url.href;
}

// Persist canonical, public channel paths only. Never store signed URLs or sessions.
export function channelFromUrl(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const platform = url.hostname.match(/^(?:(?:www|m)\.)?(youtube|tiktok)\.com$/)?.[1];
  if (!platform || url.username || url.password || !/^https?:$/.test(url.protocol)) return null;
  const path = url.pathname.match(/^\/(%40[^/]+|@[^/]+|(?:channel|user|c)\/[^/]+)(?:\/(?:live|streams))?\/?$/i)?.[1];
  if (!path) return null;
  let name;
  try { name = decodeURIComponent(path.split('/').at(-1)); } catch { return null; }
  if (!/^@?[\p{L}\p{M}\p{N}_.-]+$/u.test(name) || (platform === 'tiktok' && !name.startsWith('@'))) return null;
  return { name, platform, url: 'https://www.' + platform + '.com/' + path.replace(/^%40/, '@') };
}

export function clipWindow(first, end, seconds) {
  if (!Number.isSafeInteger(end) || end <= first) return null;
  return { start: seconds === 'all' ? first : Math.max(first, end - Number(seconds)), end };
}

export function mediaKind(job) {
  if (job.live) return 'live';
  if (job.liveClip || job.clipLabel) return 'clip';
  return job.mode === 'audio' ? 'audio' : 'video';
}
