import express from 'express';
import { spawnMedia, signalMedia, terminateMedia } from './media-process.js';
import { listConnections } from './tailscale.js';
import { TailscaleAccount, TailscaleError } from './tailscale-api.js';
import { checkPhone, checkTunnel, Gateway, GatewayUnavailable } from './gateway.js';
import { getBrowserProfileRoot, loginOptions, profileSelector, selectedAuthentication, validateLogin } from './profiles.js';
import { syncProfileCookies } from './profile-cookies.js';
import { checkTransferTarget, listTransferTargets, sendToGalaxy } from './galaxy-transfer.js';
import { mediaFetch, resetMediaConnections } from './media-fetch.js';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureLive } from './live-capture.js';
import { TransferRate } from './transfer-rate.js';
import { forgetDevice, loadLocalMediaProxy, mediaFormat, mediaProxy, mediaProxyError, OFFLINE_MESSAGE, onProxyFailure, routingSettings, saveRoutingMode, validPort } from './media-proxy.js';
import { browserThumbnail, sourceThumbnail, installYouTubeThumbnails } from './youtube-thumbnails.js';
import { isYouTubeUrl, restriction, YouTubeGuard, YouTubePause } from './youtube-guard.js';
import { liveAudioArgs } from './live-audio.js';
import { loadCompletedJobs, saveCompletedJob } from './library.js';
import { downloadDvrClip, getDvrFormats, liveInputUrl, readPlaylist } from './live-dvr.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOWNLOAD_ROOT = path.resolve(process.env.PULL_DOWNLOAD_ROOT || path.join(__dirname, 'downloads'));
const PUBLIC_ROOT = path.join(__dirname, 'public');
const PORT = Number.parseInt(process.env.PORT || '3080', 10);
const YTDLP_BIN = process.env.YTDLP_BIN || 'yt-dlp';
const MAX_CONCURRENT_DOWNLOADS = 2;
const youtube = new YouTubeGuard(DOWNLOAD_ROOT);
const ERROR_RETENTION_MS = 24 * 60 * 60 * 1000;
const capabilities = { liveRecording: true, persistentLibrary: true };

loadLocalMediaProxy();
const gateway = new Gateway();
const tailnet = new TailscaleAccount();
onProxyFailure(() => {
  gateway.reset();
  resetMediaConnections();
});
const app = express();
const jobs = new Map();
const authSessions = new Map();
const queue = [];
let activeDownloads = 0;
let exportingClip = false;
let shuttingDown = false;
let preferredAuthenticationArgs = null;
const transfers = new Set();
const analyses = new Set();
let routeUsers = 0;

// Hold the route across asynchronous checks, authentication, and response bodies.
// A closed browser tab must not release this lock while yt-dlp is still running.
async function withRoute(task) {
  routeUsers++;
  try {
    await gateway.requireConnection();
    return await task();
  } finally {
    routeUsers--;
  }
}

function hasExternalWork() {
  return routeUsers > 0 || analyses.size > 0 || [...jobs.values()].some(job => !job.clipInput &&
    !['complete', 'cancelled', 'error'].includes(job.status));
}

async function monitorNetwork() {
  if (shuttingDown || !mediaProxy() || !hasExternalWork()) return;
  const state = await gateway.refresh();
  if (!state.paused) return processQueue();
  resetMediaConnections();
  for (const child of analyses) terminateMedia(child);
  for (const job of jobs.values()) {
    if (!job.done || job.clipInput || !['queued', 'starting', 'recording', 'downloading'].includes(job.status)) continue;
    job.connectionLost = true;
    if (job.live) stopRecording(job);
    else {
      job.controller?.abort(new GatewayUnavailable());
      terminateMedia(job.process);
    }
  }
}

function localJson(request, response, next) {
  const host = request.get('host');
  const port = request.socket.localPort;
  const origin = request.get('origin');
  const site = request.get('sec-fetch-site');
  if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(host)
      || (origin && origin !== 'http://' + host) || (site && site !== 'same-origin')
      || (request.method !== 'GET' && !request.is('application/json'))) {
    return response.status(403).json({ error: 'Diese Aktion ist nur direkt im lokalen Dashboard möglich.' });
  }
  next();
}

app.disable('x-powered-by');
app.use((request, response, next) => {
  response.set({
    'Content-Security-Policy': `default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-DNS-Prefetch-Control': 'off'
  });
  next();
});
app.use(express.json({ limit: '32kb' }));
app.get('/vendor/hls.js', (_request, response) => {
  response.sendFile(path.join(__dirname, 'node_modules/hls.js/dist/hls.light.min.js'));
});
app.use(express.static(PUBLIC_ROOT, {
  setHeaders(response, filePath) {
    if (/\.(?:html|js|css)$/i.test(filePath)) {
      response.setHeader('Cache-Control', 'no-store');
    }
  }
}));

function isPrivateIp(address) {
  if (isIP(address) === 4) {
    const parts = address.split('.').map(Number);
    return parts[0] === 10
      || parts[0] === 127
      || (parts[0] === 169 && parts[1] === 254)
      || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
      || (parts[0] === 192 && parts[1] === 168)
      || parts[0] === 0;
  }

  if (isIP(address) === 6) {
    const normalized = address.toLowerCase();
    return normalized === '::1'
      || normalized === '::'
      || normalized.startsWith('fc')
      || normalized.startsWith('fd')
      || normalized.startsWith('fe8')
      || normalized.startsWith('fe9')
      || normalized.startsWith('fea')
      || normalized.startsWith('feb');
  }

  return false;
}

function validateMediaUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) {
    throw new Error('Bitte gib eine gültige URL ein.');
  }

  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error('Die URL konnte nicht gelesen werden.');
  }

  if (parsed.username || parsed.password) throw new Error('Links mit Zugangsdaten sind nicht erlaubt.');
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Es werden nur HTTP- und HTTPS-Links unterstützt.');
  }

  const hostname = parsed.hostname
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || isPrivateIp(hostname)) {
    throw new Error('Lokale und private Netzwerkadressen sind nicht erlaubt.');
  }

  return parsed.toString();
}

function runCommand(command, args, { timeoutMs = 45_000, maxOutput = 16 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnMedia(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (!args.includes('--version')) {
      analyses.add(child);
      child.once('close', () => analyses.delete(child));
    }
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      signalMedia(child, 'SIGKILL');
      finish(new Error('Die Anfrage hat zu lange gedauert.'));
    }, timeoutMs);

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        // A timeout or oversized response can follow an earlier refusal.
        error.youtubeRestriction ??= restriction(stderr);
        reject(error);
      } else resolve(result);
    }

    child.on('error', (error) => {
      const message = error.code === 'ENOENT'
        ? `„${command}“ wurde nicht gefunden. Bitte installiere yt-dlp.`
        : error.message;
      finish(new Error(message));
    });

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > maxOutput) {
        signalMedia(child, 'SIGKILL');
        finish(new Error('Die Antwort des Video-Dienstes war zu groß.'));
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-24_000);
    });
    child.on('close', (code) => {
      if (code === 0) finish(null, { stdout, stderr });
      else if (gateway.status().status === 'offline' && !args.includes('--version')) finish(new GatewayUnavailable());
      else if (code === 125) finish(new Error('Netzwerkschutz nicht verfügbar. Der Abruf wurde gesperrt.'));
      else finish(downloaderError(stderr, `yt-dlp wurde mit Code ${code} beendet.`));
    });
  });
}

function downloaderError(raw, fallback) {
  const proxyError = mediaProxyError(raw);
  if (proxyError) return proxyError;
  const lines = String(raw)
    .split(/\r?\n/)
    .map((line) => line.replace(/^ERROR:\s*/i, '').trim())
    .filter(Boolean);
  const error = new Error(lines.at(-1)?.slice(0, 500) || fallback);
  error.youtubeRestriction = restriction(raw);
  return error;
}

function formatDuration(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total < 0) return null;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = Math.floor(total % 60);
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${minutes}:${String(secs).padStart(2, '0')}`;
}

function serializeJob(job) {
  return {
    id: job.id,
    url: job.url,
    title: job.title,
    thumbnail: browserThumbnail(job.thumbnail),
    mode: job.mode,
    live: job.live,
    liveClip: Boolean(job.liveClip),
    recordingDuration: job.recordingDuration ?? null,
    sourceJobId: job.sourceJobId ?? null,
    uploader: job.uploader || null,
    elapsedSeconds: Math.floor(job.elapsedSeconds),
    warning: job.warning || null,
    formatLabel: job.formatLabel,
    clipLabel: job.clip?.label || null,
    status: job.status,
    progress: job.progress,
    downloadedBytes: job.status === 'downloading' ? job.downloadedBytes : undefined,
    speed: job.status === 'downloading' || job.status === 'recording' ? job.rate?.read() ?? null : 0,
    eta: job.eta,
    size: job.size,
    error: job.error,
    galaxyTransfer: job.galaxyTransfer || null,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
    downloadUrl: job.status === 'complete' ? `/api/downloads/${job.id}/file` : null
  };
}

function getVideoFormat(quality) {
  const formats = {
    best: { selector: 'bv*+ba/b', label: 'Beste Qualität' },
    '2160': { selector: 'bv*[height<=2160]+ba/b[height<=2160]/best', label: 'Bis 4K' },
    '1440': { selector: 'bv*[height<=1440]+ba/b[height<=1440]/best', label: 'Bis 1440p' },
    '1080': { selector: 'bv*[height<=1080]+ba/b[height<=1080]/best', label: 'Bis 1080p' },
    '720': { selector: 'bv*[height<=720]+ba/b[height<=720]/best', label: 'Bis 720p' },
    '480': { selector: 'bv*[height<=480]+ba/b[height<=480]/best', label: 'Bis 480p' }
  };
  return formats[quality] || formats.best;
}

function getAudioFormat(format) {
  const formats = {
    mp3: { value: 'mp3', label: 'MP3 · beste Qualität' },
    m4a: { value: 'm4a', label: 'M4A · beste Qualität' },
    opus: { value: 'opus', label: 'Opus · beste Qualität' },
    wav: { value: 'wav', label: 'WAV · verlustfrei' }
  };
  return formats[format] || formats.mp3;
}

function getConfiguredAuthenticationArgs(url, sessionArgs) {
  // Only an explicit YouTube selection can enable a browser profile here.
  const isYouTube = isYouTubeUrl(url);
  const chosen = selectedAuthentication(isYouTube ? 'youtube' : 'other');
  if (chosen) return chosen;
  if (isYouTube) {
    const cookieFile = process.env.PULL_YOUTUBE_COOKIES;
    return cookieFile ? ['--cookies', cookieFile] : [];
  }
  if (sessionArgs) return sessionArgs;
  if (process.env.YTDLP_COOKIES) {
    return ['--cookies', process.env.YTDLP_COOKIES];
  }
  if (process.env.YTDLP_COOKIES_FROM_BROWSER) {
    return ['--cookies-from-browser', process.env.YTDLP_COOKIES_FROM_BROWSER];
  }
  return [];
}

function isAuthenticationError(error) {
  return /sign in to confirm|cookies are no longer valid|login_required|authentication|not a bot|kwallet|keyring|decrypt cookie/i
    .test(String(error?.message || error));
}

async function getAuthenticationCandidates(url) {
  const configured = getConfiguredAuthenticationArgs(url);
  if (routingSettings().auth.other !== 'default' || process.env.YTDLP_COOKIES || process.env.YTDLP_COOKIES_AUTO !== '1') {
    return [configured];
  }

  const source = process.env.YTDLP_COOKIES_FROM_BROWSER || '';
  const browser = source.split(':', 1)[0].split('+', 1)[0];
  const candidates = [];
  if (preferredAuthenticationArgs) candidates.push(preferredAuthenticationArgs);
  if (configured.length) candidates.push(configured);

  const profileRoot = getBrowserProfileRoot(browser);
  if (profileRoot) {
    try {
      const entries = await fs.readdir(profileRoot, { withFileTypes: true });
      const profiles = entries
        .filter((entry) => entry.isDirectory() && (entry.name === 'Default' || /^Profile \d+$/.test(entry.name)))
        .map((entry) => entry.name)
        .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
      for (const profile of profiles) {
        candidates.push(['--cookies-from-browser', `${browser}+basictext:${profile}`]);
      }
      for (const profile of profiles) {
        candidates.push(['--cookies-from-browser', `${browser}:${profile}`]);
      }
    } catch {
      // Der Browser verwaltet seine Profile möglicherweise an einem abweichenden Ort.
    }
  }

  candidates.push([]);
  const seen = new Set();
  return candidates.filter((candidate) => {
    const key = JSON.stringify(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function getYtDlpBaseArgs(url) {
  const args = [
    '--ignore-config',
    '--js-runtimes',
    `node:${process.execPath}`,
    '--remote-components',
    'ejs:github',
    '--retries', '0', '--extractor-retries', '0', '--fragment-retries', '0',
    '--abort-on-unavailable-fragments'
  ];

  const proxy = mediaProxy();
  if (proxy) {
    // yt-dlp launches FFmpeg for live streams and ranged clips. Its _i
    // options must apply to every remote input, independently of ffmpeg_o.
    args.push('--proxy', proxy, '--downloader-args',
      `ffmpeg_i:-http_proxy ${proxy} -protocol_whitelist http,https,httpproxy,tcp,tls,crypto,data`);
  }

  const hostname = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  if (isYouTubeUrl(url)) {
    // Pace extraction inside each job too. Do not retry refusals or skip
    // unavailable fragments in a loop before the server can see the failure.
    args.push('--sleep-requests', '2', '--sleep-subtitles', '5',
      '--concurrent-fragments', '1');
  } else {
    // Do not hand a third-party session to a YouTube extractor on redirects
    // or embedded videos. Users can submit the direct YouTube link instead.
    args.push('--use-extractors', 'default,-youtube.*');
  }
  if (/(^|\.)tiktokv?\.com$/.test(hostname)) {
    args.push('--plugin-dirs', path.join(__dirname, 'yt-dlp-plugins'));
    // TikTok rejects yt-dlp's default User-Agent (yt-dlp/yt-dlp#17604).
    // Use the same browser identity for extraction and the subsequent download.
    args.push('--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36');
  }
  return args;
}

function parseTimecode(value, fieldName) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const input = String(value).trim();
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(input)) {
    throw new Error(`${fieldName} muss als SS, MM:SS oder HH:MM:SS angegeben werden.`);
  }

  const parts = input.split(':').map(Number);
  if (parts.slice(1).some((part) => part >= 60)) {
    throw new Error(`${fieldName} enthält einen ungültigen Minuten- oder Sekundenwert.`);
  }

  return parts.reduce((total, part) => total * 60 + part, 0);
}

function formatSectionTime(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${minutes}:${String(secs).padStart(2, '0')}`;
}

function parseClipRange(startValue, endValue) {
  const start = parseTimecode(startValue, 'Startzeit');
  const end = parseTimecode(endValue, 'Endzeit');
  if (start === null && end === null) return null;

  const normalizedStart = start ?? 0;
  if (end !== null && end <= normalizedStart) {
    throw new Error('Die Endzeit muss nach der Startzeit liegen.');
  }

  const startLabel = formatSectionTime(normalizedStart);
  const endLabel = end === null ? 'Ende' : formatSectionTime(end);
  return {
    start: normalizedStart,
    end,
    section: `*${startLabel}-${end === null ? 'inf' : endLabel}`,
    label: `${startLabel}–${endLabel}`
  };
}

function getSubtitleLanguage(value) {
  const languages = {
    de: 'de.*,de',
    en: 'en.*,en',
    'de-en': 'de.*,de,en.*,en',
    all: 'all'
  };
  return languages[value] || languages['de-en'];
}

function buildDownloadArgs(job, outputTemplate, { includeClip = true } = {}) {
  const sourceUrl = job.sourceUrl || job.url;
  const base = [
    ...getYtDlpBaseArgs(sourceUrl),
    '--newline',
    '--no-playlist',
    '--no-warnings',
    '--windows-filenames',
    '--progress', '--progress-template',
    'download:__YTDL_PROGRESS__%(progress._percent_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
    '--print',
    'after_move:__YTDL_FILE__%(filepath)s',
    ...getConfiguredAuthenticationArgs(sourceUrl, job.authenticationArgs),
    '-o',
    outputTemplate
  ];

  if (includeClip && job.clip) {
    base.push('--download-sections', job.clip.section);
  }
  if (job.tools.preciseCut && ((includeClip && job.clip) || job.tools.removeSponsors)) {
    base.push('--force-keyframes-at-cuts');
  }
  if (job.tools.embedMetadata) {
    base.push('--embed-metadata', '--embed-chapters');
  }
  if (job.tools.embedThumbnail) {
    base.push('--embed-thumbnail');
  }
  if (job.tools.removeSponsors) {
    base.push('--sponsorblock-remove', 'sponsor,selfpromo,interaction');
  }
  if (job.mode === 'video' && job.tools.embedSubtitles) {
    base.push(
      '--write-subs',
      '--write-auto-subs',
      '--sub-langs',
      getSubtitleLanguage(job.tools.subtitleLanguage),
      '--convert-subs',
      'srt',
      '--embed-subs'
    );
  }

  if (job.mode === 'audio') {
    const audio = getAudioFormat(job.audioFormat);
    if (mediaProxy()) base.push('-f', mediaFormat('bestaudio/best'));
    return [...base, '-x', '--audio-format', audio.value, '--audio-quality', '0', sourceUrl];
  }

  const video = getVideoFormat(job.quality);
  return [...base, '-f', mediaFormat(video.selector), '--merge-output-format', 'mp4', sourceUrl];
}

async function fetchMediaInfo(url, { candidates, run = runCommand } = {}) {
  const hostname = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  const isYouTube = isYouTubeUrl(url);
  const sessions = isYouTube
    ? [getConfiguredAuthenticationArgs(url)]
    : candidates ?? await getAuthenticationCandidates(url);
  let lastAuthenticationError = null;

  for (const authenticationArgs of sessions) {
    try {
      const result = await run(YTDLP_BIN, [
        ...getYtDlpBaseArgs(url),
        '--dump-single-json',
        '--no-playlist',
        '--no-warnings',
        '--skip-download',
        ...authenticationArgs,
        url
      ]);
      if (!isYouTube) preferredAuthenticationArgs = authenticationArgs;
      return { ...result, authenticationArgs };
    } catch (error) {
      if (isYouTube) {
        if (/requested format is not available|no video formats found/i.test(error.message)) {
          throw new Error('YouTube hat keine abspielbaren Formate geliefert. Die Analyse wurde ohne weiteren Versuch beendet. ' + error.message, { cause: error });
        }
        throw error;
      }
      if (error.youtubeRestriction || restriction(error.message) || !isAuthenticationError(error)) throw error;
      lastAuthenticationError = error;
    }
  }

  if (/(^|\.)tiktokv?\.com$/.test(hostname)) {
    throw new Error('TikTok verlangt eine gültige Anmeldung. Melde dich im Browser an und versuche es erneut.');
  }
  throw lastAuthenticationError ?? new Error('Keine gültige Sitzung für diese Plattform gefunden.');
}

function parseProgressLine(job, line) {
  const marker = '__YTDL_PROGRESS__';
  const markerIndex = line.indexOf(marker);
  if (markerIndex === -1) return;
  const fields = line.slice(markerIndex + marker.length).trim().split('|');
  const percent = Number.parseFloat(fields[0]?.replace('%', '').trim());
  const downloaded = Number(fields[1]);
  const total = Number(fields[2]) || Number(fields[3]) || 0;
  const speed = Number(fields[4]) || 0;
  const eta = Number(fields[5]);

  job.status = 'downloading';
  job.progress = Number.isFinite(percent) ? Math.min(99.5, Math.max(job.progress, percent)) : job.progress;
  job.size = Math.max(job.size || 0, total, downloaded || 0);
  // A total or estimated file size is not a received-byte counter.
  job.rate.update(downloaded, speed);
  if (Number.isFinite(downloaded)) {
    job.downloadedBytes = downloaded;
    job.lastProgressAt = performance.now();
  }
  job.eta = Number.isFinite(eta) ? eta : null;
}

function consumeLines(stream, callback) {
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    lines.forEach(callback);
  });
  stream.on('end', () => {
    if (buffer) callback(buffer);
  });
}

async function runDownload(job) {
  const jobDirectory = path.join(DOWNLOAD_ROOT, job.id);
  await fs.mkdir(jobDirectory, { recursive: true });
  if (job.status === 'cancelled') return;
  if (job.connectionLost) throw new GatewayUnavailable();
  if (job.live || job.liveClip) {
    if (!job.clipInput) job.rate = new TransferRate();
    const file = await runLiveJob(job, jobDirectory);
    if (job.status !== 'cancelled') await completeDownload(job, file);
    return;
  }
  const outputTemplate = path.join(jobDirectory, '%(title).160B [%(id)s].%(ext)s');

  let useLocalTrim = Boolean(job.clip && /^generic$/i.test(job.extractor));
  let reportedFile;
  try {
    reportedFile = await runYtDlpDownload(
      job,
      buildDownloadArgs(job, outputTemplate, { includeClip: !useLocalTrim })
    );
  } catch (error) {
    const canRetryLocally = job.clip
      && !job.youtube
      && !useLocalTrim && !job.connectionLost
      && !error.youtubeRestriction && !restriction(error.message) && !(error instanceof GatewayUnavailable)
      && /ffmpeg|section|range|fragment/i.test(error.message);
    if (!canRetryLocally || job.status === 'cancelled') throw error;

    await fs.rm(jobDirectory, { recursive: true, force: true });
    await fs.mkdir(jobDirectory, { recursive: true });
    job.progress = 0;
    job.size = 0;
    job.error = null;
    useLocalTrim = true;
    reportedFile = await runYtDlpDownload(
      job,
      buildDownloadArgs(job, outputTemplate, { includeClip: false })
    );
  }

  if (job.status === 'cancelled') return;

  let finalPath = await resolveDownloadedFile(reportedFile, jobDirectory);
  if (useLocalTrim || (job.clip && !reportedFile)) {
    finalPath = await trimLocalClip(job, finalPath);
  } else if (job.clip) {
    const stat = await fs.stat(finalPath);
    if (stat.size < 1024) {
      throw new Error('Der Video-Dienst lieferte keinen verwendbaren Ausschnitt.');
    }
  }

  if (job.status === 'cancelled') return;

  await completeDownload(job, finalPath);
}

async function completeDownload(job, finalPath) {
  const stat = await fs.stat(finalPath);
  if (job.status === 'cancelled') return;
  const completed = {
    filePath: finalPath, size: stat.size, status: 'complete', progress: 100,
    eta: 0, finishedAt: new Date().toISOString()
  };
  // Publish completion only after the restart metadata has reached disk.
  try {
    await saveCompletedJob(path.join(DOWNLOAD_ROOT, job.id), {
      ...serializeJob({ ...job, ...completed }), thumbnail: job.thumbnail, filePath: finalPath
    });
  } catch {
    job.warning = 'Die Datei wurde gespeichert. Der Mediathek-Eintrag konnte nicht dauerhaft gespeichert werden.';
  }
  if (job.status !== 'cancelled') Object.assign(job, completed);
}

async function runLiveJob(job, directory) {
  const raw = path.join(directory, job.clipInput || 'recording.ts');
  const name = Array.from(job.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')).slice(0, 48).join('');
  const output = path.join(directory, `${name} [${job.live ? 'Live' : 'Live-Clip'} ${job.id.slice(0, 8)}].mp4`);
  const args = ['-hide_banner', '-loglevel', 'error', '-abort_on', 'empty_output', '-y'];
  if (job.live) {
    await captureLive(job, YTDLP_BIN, getYtDlpBaseArgs(job.sourceUrl), raw,
      job.youtube ? (reason) => youtube.pause(reason) : undefined);
    if (job.connectionLost) job.warning = 'Die Verbindung wurde unterbrochen. Der empfangene Teil wurde gespeichert.';
    args.push('-i', raw, '-c:v', 'copy', ...liveAudioArgs());
  } else {
    const offset = job.dvr ? await downloadDvrClip(job, raw) : job.clip.start;
    args.push('-ss', String(offset), '-i', raw, '-t', String(job.clip.end - job.clip.start),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19',
      ...liveAudioArgs(job.clipInput !== 'recording.mp4'));
  }
  if (job.status === 'cancelled') return;
  // Never recover a partially written MP4 as a completed recording.
  const partial = path.join(directory, 'export.part');
  try {
    await runFfmpegForJob(job, [...args, '-map', '0:v:0', '-map', job.live ? '0:a:0' : '0:a:0?',
      '-movflags', '+faststart', '-f', 'mp4', partial]);
  } catch (error) {
    if (/matches no streams|does not contain any stream/i.test(error.message)) {
      throw new Error('Der Stream hat keine vollständige Bild- und Tonspur geliefert. Bitte prüfe die Quelle und versuche eine andere Qualität.');
    }
    if (/no space left/i.test(error.message)) throw new Error('Nicht genug freier Speicherplatz für die MP4-Datei.');
    throw error;
  }
  if (job.status !== 'cancelled') await fs.rename(partial, output);
  return output;
}

function runYtDlpDownload(job, args) {
  return new Promise((resolve, reject) => {
    const child = spawnMedia(YTDLP_BIN, args, {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    job.process = child;
    job.status = 'downloading';
    let stderr = '';
    let reportedFile = '';
    job.rate = new TransferRate();
    job.lastProgressAt = -Infinity;
    job.downloadedBytes = undefined;
    const sizeMonitor = setInterval(async () => {
      try {
        const jobDirectory = path.join(DOWNLOAD_ROOT, job.id);
        const files = await fs.readdir(jobDirectory);
        const stats = await Promise.all(files.map((file) => fs.stat(path.join(jobDirectory, file))));
        const currentSize = stats.reduce((total, stat) => total + stat.size, 0);
        if (job.process !== child || job.status !== 'downloading') return;
        // Prefer yt-dlp while it reports progress. Its counter is per track,
        // whereas the directory can contain several audio/video files.
        if (performance.now() - job.lastProgressAt >= 2000 && job.rate) {
          job.rate.update(currentSize, null, 'disk');
          job.downloadedBytes = currentSize;
        }
        job.size = Math.max(job.size || 0, currentSize);
      } catch {
        // Die Ausgabedatei wird möglicherweise gerade umbenannt oder entfernt.
      }
    }, 1_000);
    sizeMonitor.unref();

    const finish = (callback) => {
      clearInterval(sizeMonitor);
      job.rate = null;
      callback();
    };

    const handleLine = (line) => {
      if (job.status === 'cancelled' || job.process !== child || !job.rate) return;
      parseProgressLine(job, line);
      const fileMarkerIndex = line.indexOf('__YTDL_FILE__');
      if (fileMarkerIndex !== -1) {
        reportedFile = line.slice(fileMarkerIndex + '__YTDL_FILE__'.length).trim();
        job.status = 'processing';
        job.progress = Math.max(job.progress, 99.5);
        job.eta = null;
      }
    };

    consumeLines(child.stdout, handleLine);
    consumeLines(child.stderr, (line) => {
      stderr = `${stderr}\n${line}`.slice(-24_000);
      handleLine(line);
    });

    child.on('error', (error) => {
      const message = error.code === 'ENOENT'
        ? `„${YTDLP_BIN}“ wurde nicht gefunden. Bitte installiere yt-dlp.`
        : error.message;
      finish(() => reject(new Error(message)));
    });
    child.on('close', (code, signal) => {
      if (job.status === 'cancelled') return finish(() => resolve(''));
      if (job.connectionLost) return finish(() => reject(new GatewayUnavailable()));
      if (code === 0) return finish(() => resolve(reportedFile));
      if (code === 125) return finish(() => reject(new Error('Netzwerkschutz nicht verfügbar. Der Download wurde gesperrt.')));
      finish(() => reject(downloaderError(stderr, `Download beendet (${signal || code}).`)));
    });
  });
}

async function resolveDownloadedFile(reportedFile, jobDirectory) {
  if (reportedFile && path.resolve(reportedFile).startsWith(path.resolve(jobDirectory) + path.sep)) {
    try {
      await fs.access(reportedFile);
      return reportedFile;
    } catch {
      // Fällt auf die Verzeichnissuche zurück, falls yt-dlp einen alten Pfad meldete.
    }
  }

  const files = (await fs.readdir(jobDirectory))
    .filter((file) => !file.endsWith('.part') && !file.endsWith('.ytdl'));
  if (files.length !== 1) throw new Error('Die fertige Datei konnte nicht eindeutig gefunden werden.');
  return path.join(jobDirectory, files[0]);
}

function runFfmpegForJob(job, args) {
  return new Promise((resolve, reject) => {
    // These FFmpeg jobs only process local downloads. A nested playlist must
    // not turn a local trim or an export into an independent network request.
    const inputs = ['-protocol_whitelist', 'file,crypto,data', ...args];
    const child = spawnMedia('ffmpeg', inputs, { stdio: ['ignore', 'ignore', 'pipe'] });
    job.process = child;
    job.status = 'processing';
    job.progress = 99.5;
    job.eta = null;
    let stderr = '';

    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-24_000);
    });
    child.on('error', (error) => reject(new Error(`FFmpeg konnte nicht gestartet werden: ${error.message}`)));
    child.on('close', (code, signal) => {
      if (job.status === 'cancelled') return resolve();
      if (code === 0) return resolve();
      reject(downloaderError(stderr, `FFmpeg wurde beendet (${signal || code}).`));
    });
  });
}

async function trimLocalClip(job, inputPath) {
  const parsed = path.parse(inputPath);
  const outputPath = path.join(parsed.dir, `${parsed.name} [Clip]${parsed.ext}`);
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  if (job.clip.start > 0) args.push('-ss', String(job.clip.start));
  args.push('-i', inputPath);
  if (job.clip.end !== null) {
    args.push('-t', String(job.clip.end - job.clip.start));
  }
  args.push('-map_metadata', '0');

  if (job.mode === 'video' && job.tools.preciseCut) {
    args.push(
      '-map', '0:v:0',
      '-map', '0:a?',
      '-map', '0:s?',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '20',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-c:s', 'mov_text'
    );
  } else {
    args.push('-map', '0', '-c', 'copy');
  }
  args.push('-avoid_negative_ts', 'make_zero', outputPath);

  await runFfmpegForJob(job, args);
  if (job.status === 'cancelled') return inputPath;
  await fs.rm(inputPath, { force: true });
  return outputPath;
}

function enqueue(options) {
  const job = {
    id: randomUUID(), status: 'queued', progress: 0, eta: null, size: 0,
    error: null, filePath: null, process: null, createdAt: new Date().toISOString(),
    finishedAt: null, elapsedSeconds: 0, live: false, ...options
  };
  jobs.set(job.id, job);
  queue.push(job);
  processQueue();
  return serializeJob(job);
}

function processQueue() {
  // A bounded export slot keeps clips usable even when both recorders are busy.
  while (!shuttingDown) {
    const index = queue.findIndex((job) => {
      if (!job.clipInput && gateway.status().paused) return false;
      if (job.youtube && youtube.active.has('download')) return false;
      return job.liveClip ? !exportingClip : activeDownloads < MAX_CONCURRENT_DOWNLOADS;
    });
    if (index < 0) return;
    const [job] = queue.splice(index, 1);
    if (job.liveClip) exportingClip = true;
    else activeDownloads += 1;
    if (!job.clipInput) routeUsers++;
    if (job.live) job.status = 'starting';
    if (job.liveClip) job.status = 'downloading';
    // Re-check at execution time. A refusal must stop previously queued jobs too.
    const download = async () => {
      if (!job.clipInput) await gateway.requireConnection();
      return runDownload(job);
    };
    job.done = (job.youtube
      ? youtube.run('download', download, job.controller.signal)
      : download())
      .catch((error) => {
        if (job.status !== 'cancelled') {
          job.status = 'error';
          job.error = job.connectionLost ? OFFLINE_MESSAGE : error.message;
          job.finishedAt = new Date().toISOString();
        }
      })
      .finally(async () => {
        job.rate = null;
        job.process = null;
        if (!job.clipInput) routeUsers--;
        if (job.liveClip || (job.live && job.status === 'complete')) {
          const dir = path.join(DOWNLOAD_ROOT, job.id);
          await fs.rm(path.join(dir, job.clipInput || 'recording.ts'), { force: true }).catch(() => {});
          if (job.live) await fs.rm(path.join(dir, 'recording.m3u8'), { force: true }).catch(() => {});
          job.dvr = null;
        }
        if (job.liveClip) exportingClip = false;
        else activeDownloads -= 1;
        processQueue();
      });
  }
}

async function routeDetails() {
  const snapshot = routingSettings();
  const { pinned, galaxyHidden, transferTarget, proxyPort, auth, connections, connectionId, savedTargets } = snapshot;
  const [status, discovered] = await Promise.all([
    gateway.refresh(), listTransferTargets().catch(() => [])
  ]);
  if (snapshot !== routingSettings()) return routeDetails();
  const targets = discovered.filter(item => !snapshot.hiddenTargets.includes(item.value));
  const target = targets.find(item => item.value === transferTarget);
  const builtin = pinned && !galaxyHidden && !transferTarget;
  return { ...status, pinned, galaxyHidden, proxyPort, transferTarget, auth, ...loginOptions(), targets, savedTargets,
    connections, connectionId, connectionName: connections.find(item => item.value === connectionId)?.label || '',
    deviceName: builtin ? 'Galaxy A52' : target?.label || '', canSend: builtin || Boolean(target) };
}

app.get('/api/routing', localJson, async (_request, response) => {
  response.set('Cache-Control', 'no-store').json(await routeDetails());
});

async function tailnetResponse(response, action) {
  response.set('Cache-Control', 'private, no-store');
  try {
    const data = await action();
    // No entity tag or conditional caching for account data or one-time keys.
    response.type('application/json').end(JSON.stringify(data));
  } catch (error) {
    if (error instanceof TailscaleError) return response.status(error.status).json({ error: error.message });
    response.status(503).json({ error: error instanceof GatewayUnavailable ? error.message
      : 'Die Tailscale-API ist gerade nicht erreichbar.' });
  }
}

app.get('/api/tailscale/account', localJson, (_request, response) =>
  tailnetResponse(response, () => tailnet.account(withRoute)));

function confirmLocalAction(request, response, next) {
  if (request.body?.confirm !== true || request.get('origin') !== 'http://' + request.get('host')
      || request.get('sec-fetch-site') !== 'same-origin') {
    return response.status(403).json({ error: 'Bestätige diese Aktion im lokalen Dashboard.' });
  }
  next();
}

app.get('/api/tailscale/state', localJson, (_request, response) =>
  tailnetResponse(response, () => tailnet.state()));

app.post('/api/tailscale/connect', localJson, confirmLocalAction, (request, response) => {
  const key = request.body.key;
  delete request.body.key;
  return tailnetResponse(response, () => tailnet.connect(withRoute, key));
});

app.post('/api/tailscale/disconnect', localJson, confirmLocalAction, (_request, response) =>
  tailnetResponse(response, () => tailnet.disconnect()));

app.post('/api/tailscale/enroll', localJson, confirmLocalAction, (_request, response) =>
  tailnetResponse(response, () => tailnet.enroll(withRoute)));

app.get('/api/tailscale', localJson, async (_request, response) => {
  const [connections, targets] = await Promise.all([listConnections(), listTransferTargets().catch(() => [])]);
  if (routingSettings().pinned) {
    const device = { value: 'galaxy', label: 'Galaxy A52' };
    connections.unshift({ ...device, proxyPort: 17853, builtin: true, available: await checkPhone() });
    targets.unshift(device);
  }
  response.set('Cache-Control', 'no-store').json({ connections, targets });
});

const unavailableExit = 'Die Tailscale-Verbindung ist nicht verfügbar. Prüfe den lokalen Dienst und die Exit Node.';
async function verifyConnection(value) {
  if (value === 'galaxy' && routingSettings().pinned) {
    if (await checkPhone() && await checkTunnel(17853)) return { proxyPort: 17853 };
  } else {
    const profile = (await listConnections()).find(item => item.value === value);
    if (profile && await checkTunnel(profile.proxyPort)) return profile;
  }
  throw new Error(unavailableExit);
}

let checking = false;
let lastCheck = 0;
app.post('/api/tailscale/check', localJson, async (request, response) => {
  const { kind, value } = request.body || {};
  if (checking) return response.status(409).json({ error: 'Es läuft bereits eine Verbindungsprüfung.' });
  if (Date.now() - lastCheck < 1500) return response.status(429).json({ error: 'Bitte warte einen Moment bis zur nächsten Verbindungsprüfung.' });
  checking = true;
  lastCheck = Date.now();
  try {
    if (kind === 'connection') await verifyConnection(value);
    else if (kind === 'target' && typeof value === 'string') {
      const builtin = value === 'galaxy' && routingSettings().pinned;
      if (builtin && !await checkPhone()) throw new Error();
      await checkTransferTarget(builtin ? undefined : value);
    } else return response.status(400).json({ error: 'Bitte wähle das Gerät erneut aus.' });
    response.json({ ok: true });
  } catch {
    response.status(503).json({ error: kind === 'connection' ? unavailableExit : 'Die Verbindung zum gewählten Gerät konnte nicht bestätigt werden.' });
  } finally { checking = false; }
});

function refreshRoute(previous) {
  if (routingSettings().transferTarget !== previous.transferTarget) {
    for (const job of jobs.values()) delete job.galaxyTransfer;
  }
  // Old extractors and signed playback URLs can be bound to the previous IP.
  authSessions.clear();
  preferredAuthenticationArgs = null;
  tailnet.reset();
  resetMediaConnections();
  gateway.reset();
}

let savingRoute = false;
async function updateRouting(request, response, refreshGroup = null) {
  if (savingRoute) return response.status(409).json({ error: 'Die Einstellungen werden gerade gespeichert.' });
  savingRoute = true;
  try {
    const current = routingSettings();
    const busy = () => hasExternalWork() || transfers.size || shuttingDown;
    const ensureIdle = () => {
      if (busy()) throw new Error('Warte, bis die laufenden Analysen und Downloads abgeschlossen sind.', { cause: 'busy' });
    };
    ensureIdle();
    if (refreshGroup) {
      const choice = current.auth[refreshGroup];
      if (request.body.profile !== choice) throw new Error('Das gewählte Browserprofil ist nicht verfügbar.');
      await syncProfileCookies({ [refreshGroup]: profileSelector(choice) }, { refresh: true, ensureIdle });
      return response.set('Cache-Control', 'no-store').json(loginOptions());
    }
    if (request.method === 'DELETE') {
      const { kind, value } = request.body;
      const missing = () => response.status(404).json({ error: 'Das Gerät wurde nicht gefunden. Öffne die Einstellungen erneut.' });
      if (kind === 'target' && value !== current.transferTarget && !current.savedTargets.some(item => item.value === value)) {
        const targets = await listTransferTargets().catch(() => []);
        if (!targets.some(item => item.value === value)) return missing();
      }
      ensureIdle();
      if (!forgetDevice(kind, value)) return missing();
      if (current.mode !== routingSettings().mode) refreshRoute(current);
      else if (current.transferTarget !== routingSettings().transferTarget) {
        for (const job of jobs.values()) delete job.galaxyTransfer;
      }
      return response.set('Cache-Control', 'no-store').json(await routeDetails());
    }
    const { mode, confirmDirect, confirmYouTube, confirmOther, connectionId, auth = current.auth,
      proxyPort = current.proxyPort, transferTarget = current.transferTarget } = request.body || {};
    const chosen = validateLogin(auth, confirmYouTube, confirmOther);
    if (proxyPort !== null && !validPort(proxyPort)) throw new Error('Ungültiger Internetzugang oder Proxy-Port.');
    if (mode === 'tailscale' && (!connectionId || connectionId === 'galaxy')) throw new Error(unavailableExit);
    const connection = mode === 'tailscale' ? await verifyConnection(connectionId) : null;
    if ((connection && connection.proxyPort !== proxyPort)
        || (current.pinned && mode === 'galaxy' && proxyPort !== 17853)) {
      throw new Error('Die Netzwerkeinstellungen sind ungültig.');
    }
    let target;
    if (current.galaxyHidden && (mode === 'galaxy' || transferTarget === '')) {
      if (mode === 'galaxy') await verifyConnection('galaxy');
      if (transferTarget === '') await checkTransferTarget();
    }
    if (transferTarget !== current.transferTarget && transferTarget !== '' && !(current.pinned && transferTarget === 'off')) {
      const targets = await listTransferTargets().catch(() => []);
      target = targets.find(item => item.value === transferTarget);
      if (!target) throw new Error('Das gewählte Tailscale-Gerät ist nicht verfügbar.');
    }
    const changes = {};
    for (const [group, choice] of Object.entries(chosen)) {
      if (choice === current.auth[group] || choice === 'cookies') continue;
      changes[group] = ['none', 'default'].includes(choice) ? null : profileSelector(choice);
    }
    await syncProfileCookies(changes, {
      ensureIdle,
      commit: () => saveRoutingMode(mode, confirmDirect, { proxyPort, auth: chosen, transferTarget, connection, target })
    });
    refreshRoute(current);
    response.set('Cache-Control', 'no-store').json(await routeDetails());
  } catch (error) {
    if (error.cause === 'busy') return response.status(409).json({ error: error.message });
    if (error.code) return response.status(500).json({ error: 'Die Einstellung konnte nicht gespeichert werden. Die bisherige Verbindung bleibt aktiv.' });
    response.status(400).json({ error: error.message });
  } finally {
    savingRoute = false;
  }
}

app.put('/api/routing', localJson, (req, res) => updateRouting(req, res));
app.delete('/api/tailscale/devices', localJson, confirmLocalAction, (req, res) => updateRouting(req, res));
for (const group of ['youtube', 'other']) {
  app.post('/api/' + group + '-cookies', localJson, confirmLocalAction, (req, res) => updateRouting(req, res, group));
}

app.post('/api/downloads/:id/galaxy', localJson, (request, response) => {
  const job = jobs.get(request.params.id);
  if (!job) return response.status(404).json({ error: 'Download nicht gefunden.' });
  if (job.status !== 'complete' || job.mode !== 'video' || !job.filePath) {
    return response.status(409).json({ error: 'Nur fertige Videos können gesendet werden.' });
  }
  if (job.galaxyTransfer?.status === 'sending' || shuttingDown) {
    return response.status(409).json({ error: 'Die Übertragung läuft bereits oder Pull wird beendet.' });
  }
  if (job.galaxyTransfer?.status === 'sent' && request.body?.confirmResend !== true) {
    return response.status(409).json({ error: 'Dieses Video wurde bereits gesendet. Bitte bestätige den erneuten Versand.' });
  }
  const { pinned, galaxyHidden, transferTarget } = routingSettings();
  if (transferTarget === 'off' || ((!pinned || galaxyHidden) && !transferTarget)) {
    return response.status(409).json({ error: 'Wähle zuerst ein Tailscale-Gerät in den Einstellungen.' });
  }
  job.galaxyTransfer = { status: 'sending' };
  const transfer = (pinned && !transferTarget ? checkPhone() : Promise.resolve(true)).then(ok => {
    if (!ok) throw new Error('Das Galaxy A52 ist für die Übertragung gerade nicht erreichbar.');
    return sendToGalaxy(job, transferTarget || undefined);
  }).then(() => {
    job.galaxyTransfer = { status: 'sent' };
  }).catch(error => {
    job.galaxyTransfer = { status: 'error', error: error.message };
  }).finally(() => transfers.delete(transfer));
  transfers.add(transfer);
  response.status(202).json(serializeJob(job));
});

app.get('/api/ready', (request, response) => {
  response.json({ ok: true });
});

app.get('/api/health', async (request, response) => {
  try {
    const result = await runCommand(YTDLP_BIN, ['--ignore-config', '--version'], { timeoutMs: 30_000, maxOutput: 1024 });
    response.json({ ok: true, version: result.stdout.trim(), capabilities, mediaProxyConfigured: Boolean(mediaProxy()) });
  } catch (error) {
    response.status(503).json({ ok: false, error: error.message });
  }
});

installYouTubeThumbnails(app, youtube, mediaFetch, withRoute);

app.get('/api/youtube-status', (_request, response) => {
  response.set('Cache-Control', 'no-store').json(youtube.status());
});

function sendPause(response, error) {
  const seconds = Math.max(1, Math.ceil((Date.parse(error.status.pausedUntil) - Date.now()) / 1000));
  const status = { ...error.status, active: youtube.active.size > 0 };
  response.set('Retry-After', String(seconds)).status(429).json({ error: error.message, youtube: status });
}

async function analyzeMedia(url, input) {
  const { stdout, authenticationArgs } = await fetchMediaInfo(input);
  const data = JSON.parse(stdout);
  const live = data.is_live === true || data.live_status === 'is_live';
  if (data.live_status === 'is_upcoming') throw new Error('Der Livestream hat noch nicht begonnen.');
  if (!live && (input !== url || /\/(?:@[^/]+|(?:channel|c|user)\/[^/]+)\/live\/?$/.test(new URL(url).pathname))) {
    throw new Error('Dieser Kanal ist gerade nicht live.');
  }
  const liveId = live ? String(data.id || '') : null;
  if (live && !/^[\w-]+$/.test(liveId)) throw new Error('Der Livestream konnte nicht eindeutig erkannt werden.');
  const releaseTimestamp = Number(data.release_timestamp) || null;
  const formats = live ? getDvrFormats(data) : [];
  // Missing replay data must never block recording from now on.
  const replay = formats.length ? await readPlaylist(formats.at(-1), releaseTimestamp).catch(error => {
    if (error.youtubeRestriction) throw error;
    return null;
  }) : null;
  const authSession = randomUUID();
  authSessions.set(authSession, {
    args: authenticationArgs,
    url,
    sourceUrl: live && /^youtube$/i.test(data.extractor_key || data.extractor)
      ? `https://www.youtube.com/watch?v=${liveId}` : input,
    liveId,
    uploader: data.uploader || data.channel,
    dvr: replay && { formats, releaseTimestamp, start: replay.start, end: replay.end, measuredAt: Date.now() },
    expiresAt: Date.now() + 30 * 60 * 1000
  });
  return {
    url,
    authSession,
    title: data.title || 'Unbenanntes Video',
    uploader: data.uploader || data.channel || data.extractor_key || 'Unbekannte Quelle',
    thumbnail: browserThumbnail(data.thumbnail),
    duration: Number(data.duration) || null,
    durationLabel: formatDuration(data.duration),
    live,
    capabilities,
    dvr: Boolean(replay),
    dvrStartSeconds: replay?.start ?? null,
    liveElapsedSeconds: replay?.end ?? null,
    extractor: data.extractor_key === 'PullTikTokLive' ? 'TikTok' : data.extractor_key || data.extractor || null
  };
}

app.post('/api/info', async (request, response) => {
  try {
    const url = validateMediaUrl(request.body?.url);
    const input = liveInputUrl(url);
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    const media = await withRoute(() => isYouTubeUrl(input)
      ? youtube.run('analysis', async () => {
        await gateway.requireConnection();
        return analyzeMedia(url, input);
      }, controller.signal)
      : analyzeMedia(url, input));
    response.json(media);
  } catch (error) {
    if (error instanceof YouTubePause) return sendPause(response, error);
    if (error instanceof GatewayUnavailable) return response.status(503).json({ error: error.message });
    if (/not (?:currently )?live|livestream has ended|no live streams/i.test(error.message)) {
      return response.status(400).json({ error: 'Dieser Kanal ist gerade nicht live.' });
    }
    response.status(400).json({ error: error.message || 'Das Video konnte nicht analysiert werden.' });
  }
});

app.get('/api/downloads', (request, response) => {
  const sorted = [...jobs.values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(serializeJob);
  response.json(sorted);
});

app.get('/api/downloads/:id', (request, response) => {
  const job = jobs.get(request.params.id);
  if (!job) return response.status(404).json({ error: 'Download nicht gefunden.' });
  response.json(serializeJob(job));
});

function liveRange(body, start, end) {
  const clip = parseClipRange(body.clipStart, body.clipEnd);
  if (!String(body.clipStart ?? '').trim() || !Number.isSafeInteger(clip?.start)
    || !Number.isSafeInteger(clip.end) || clip.start < start || clip.end > end) {
    throw new Error('Bitte wähle Start und Ende im bereits verfügbaren Zeitraum.');
  }
  return clip;
}

app.post('/api/downloads', async (request, response) => {
  routeUsers++;
  try {
    const url = validateMediaUrl(request.body?.url);
    await gateway.requireConnection();
    const mode = request.body?.mode === 'audio' ? 'audio' : 'video';
    const quality = String(request.body?.quality || 'best');
    const audioFormat = String(request.body?.audioFormat || 'mp3');
    const selection = mode === 'audio' ? getAudioFormat(audioFormat) : getVideoFormat(quality);
    const extractor = String(request.body?.extractor || '').slice(0, 100);
    const authSession = authSessions.get(String(request.body?.authSession || ''));
    const session = authSession?.url === url && authSession.expiresAt > Date.now() ? authSession : null;
    const isYouTube = isYouTubeUrl(url) || isYouTubeUrl(session?.sourceUrl || url) || Boolean(session?.dvr);
    const liveClip = request.body.liveClip === true;
    const live = Boolean(session?.liveId) && !liveClip;
    if (live && request.body.live !== true) {
      throw new Error('Das ist ein Livestream. Bitte starte die Aufnahme ausdrücklich über „Aufnahme starten“.');
    }
    if ((liveClip || request.body.live === true || liveInputUrl(url) !== url) && !session?.liveId) {
      throw new Error('Bitte analysiere den Livestream erneut.');
    }
    if (request.body.authSession && !session) throw new Error('Die Linkprüfung ist abgelaufen. Bitte analysiere den Link erneut.');
    if (live) {
      const current = [...jobs.values()].find((job) => job.live && job.liveId === session.liveId
        && job.sourceUrl === session.sourceUrl && ['starting', 'recording'].includes(job.status));
      if (current) return response.status(202).json(serializeJob(current));
    }
    let dvr = null;
    let clip;
    if (liveClip) {
      if (!session.dvr) throw new Error('Dieser Stream bietet keine Live-Rückschau an.');
      const { formats, releaseTimestamp, start, end, measuredAt } = session.dvr;
      clip = liveRange(request.body, start, end + Math.floor((Date.now() - measuredAt) / 1000));
      const format = formats.find((item) => quality === 'best' || item.height <= Number(quality)) || formats.at(-1);
      dvr = { format, releaseTimestamp };
    } else {
      clip = parseClipRange(request.body.clipStart, request.body.clipEnd);
    }
    const recordingDuration = parseTimecode(request.body.recordingDuration, 'Aufnahmedauer');
    if (recordingDuration !== null && (!live || !Number.isSafeInteger(recordingDuration) || recordingDuration < 1)) {
      throw new Error('Die Aufnahmedauer muss mindestens eine Sekunde betragen.');
    }
    if ((live && clip) || ((live || liveClip) && mode !== 'video')) {
      throw new Error('Wähle für den Livestream eine Videoaufnahme oder einen Live-Ausschnitt.');
    }
    if (live && activeDownloads >= MAX_CONCURRENT_DOWNLOADS) {
      return response.status(409).json({ error: 'Beide Plätze sind belegt. Bitte beende zuerst eine Aufnahme oder einen Download.' });
    }
    if (isYouTube) {
      youtube.check();
      if (live && youtube.active.has('download')) {
        return response.status(409).json({ error: 'Es läuft bereits ein YouTube-Download oder eine Aufnahme. Bitte warte bis zum Ende.' });
      }
    }
    const job = enqueue({
      url,
      live, liveClip, liveId: session?.liveId, dvr, recordingDuration,
      uploader: session?.uploader,
      youtube: isYouTube,
      controller: isYouTube ? new AbortController() : null,
      sourceUrl: session?.sourceUrl || url,
      title: String(request.body?.title || 'Neuer Download').slice(0, 300),
      thumbnail: sourceThumbnail(request.body?.thumbnail)?.slice(0, 2048) || null,
      mode,
      quality,
      audioFormat,
      extractor,
      authenticationArgs: getConfiguredAuthenticationArgs(session?.sourceUrl || url, session?.args),
      clip,
      tools: {
        preciseCut: request.body?.preciseCut === true,
        embedMetadata: request.body?.embedMetadata === true,
        embedThumbnail: request.body?.embedThumbnail === true,
        embedSubtitles: request.body?.embedSubtitles === true,
        subtitleLanguage: String(request.body?.subtitleLanguage || 'de-en'),
        removeSponsors: isYouTube && request.body?.removeSponsors === true
      },
      formatLabel: selection.label
    });
    response.status(202).json(job);
  } catch (error) {
    if (error instanceof YouTubePause) return sendPause(response, error);
    if (error instanceof GatewayUnavailable) return response.status(503).json({ error: error.message });
    response.status(400).json({ error: error.message });
  } finally { routeUsers--; }
});

app.post('/api/downloads/:id/clip', async (request, response) => {
  const source = jobs.get(request.params.id);
  if (!source) return response.status(404).json({ error: 'Aufnahme nicht gefunden.' });
  if (!source.live || !['recording', 'complete'].includes(source.status)) {
    return response.status(409).json({ error: 'Die Aufnahme lässt sich gerade nicht schneiden.' });
  }
  let clip;
  try {
    clip = liveRange(request.body || {}, 0, source.elapsedSeconds);
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
  const id = randomUUID();
  const directory = path.join(DOWNLOAD_ROOT, id);
  const clipInput = source.status === 'complete' ? 'recording.mp4' : 'recording.ts';
  const input = source.filePath || path.join(DOWNLOAD_ROOT, source.id, clipInput);
  await fs.mkdir(directory);
  try {
    // Keep the growing file available to this export even if recording stops.
    await fs.link(input, path.join(directory, clipInput));
  } catch {
    await fs.rmdir(directory);
    return response.status(409).json({ error: 'Die Aufnahme ist nicht mehr verfügbar.' });
  }
  response.status(202).json(enqueue({
    id, clip, clipInput, sourceJobId: source.id, liveClip: true, mode: 'video', url: source.url, title: source.title,
    thumbnail: source.thumbnail, formatLabel: source.formatLabel
  }));
});

function stopRecording(job) {
  job.status = 'stopping';
  if (!job.stopCapture) job.controller?.abort(new Error('Die Aufnahme wurde vor dem Start gestoppt.'));
  job.stopCapture?.();
}

app.post('/api/downloads/:id/stop', (request, response) => {
  const job = jobs.get(request.params.id);
  if (!job) return response.status(404).json({ error: 'Aufnahme nicht gefunden.' });
  if (!job.live || !['starting', 'recording', 'stopping'].includes(job.status)) {
    return response.status(409).json({ error: 'Es läuft keine Aufnahme.' });
  }
  if (job.status !== 'stopping') stopRecording(job);
  response.status(202).json(serializeJob(job));
});

app.get('/api/downloads/:id/studio/:file', (request, response) => {
  const { id, file } = request.params;
  const job = jobs.get(id);
  if (!job?.live) return response.sendStatus(404);
  response.set('Cache-Control', 'no-store');
  if (file === 'recording.mp4' && job.status === 'complete') {
    return response.type('video/mp4').sendFile(job.filePath);
  }
  if (!['recording', 'stopping', 'processing'].includes(job.status)
    || !['recording.m3u8', 'recording.ts'].includes(file)) return response.sendStatus(404);

  // The event playlist points to byte ranges in the same growing TS file.
  response.type(file.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl');
  response.sendFile(path.join(DOWNLOAD_ROOT, id, file), { lastModified: false }, (error) => {
    if (error && !response.headersSent && !response.destroyed) response.sendStatus(error.statusCode || 404);
  });
});

app.get('/api/downloads/:id/file', async (request, response) => {
  const job = jobs.get(request.params.id);
  if (!job || job.status !== 'complete' || !job.filePath) {
    return response.status(404).json({ error: 'Datei nicht gefunden oder noch nicht fertig.' });
  }

  try {
    await fs.access(job.filePath);
    response.download(job.filePath, path.basename(job.filePath));
  } catch {
    response.status(404).json({ error: 'Die Datei existiert nicht mehr.' });
  }
});

app.delete('/api/downloads/:id', async (request, response) => {
  const job = jobs.get(request.params.id);
  if (!job) return response.status(404).json({ error: 'Download nicht gefunden.' });

  if (job.galaxyTransfer?.status === 'sending') {
    return response.status(409).json({ error: 'Warte bitte, bis die Übertragung abgeschlossen ist.' });
  }
  job.status = 'cancelled';
  job.controller?.abort();
  const runningProcess = job.process;
  if (job.stopCapture) {
    job.stopCapture(true);
  } else terminateMedia(runningProcess);
  const queueIndex = queue.findIndex((queued) => queued.id === job.id);
  if (queueIndex !== -1) queue.splice(queueIndex, 1);
  await job.done;
  jobs.delete(job.id);
  await fs.rm(path.join(DOWNLOAD_ROOT, job.id), { recursive: true, force: true });
  response.status(204).end();
});

app.use('/api', (request, response) => {
  response.status(404).json({ error: 'API-Endpunkt nicht gefunden.' });
});

app.get('*splat', (request, response) => {
  response.sendFile(path.join(PUBLIC_ROOT, 'index.html'));
});

app.use((error, request, response, next) => {
  if (response.headersSent) return next(error);
  const message = error instanceof SyntaxError ? 'Ungültige JSON-Anfrage.' : 'Interner Serverfehler.';
  response.status(error instanceof SyntaxError ? 400 : 500).json({ error: message });
});

async function removeExpiredJobs() {
  const cutoff = Date.now() - ERROR_RETENTION_MS;
  for (const job of jobs.values()) {
    if (job.status === 'error' && job.finishedAt && new Date(job.finishedAt).getTime() < cutoff) {
      jobs.delete(job.id);
      await fs.rm(path.join(DOWNLOAD_ROOT, job.id), { recursive: true, force: true });
    }
  }
  for (const [id, session] of authSessions) {
    if (session.expiresAt < Date.now()) authSessions.delete(id);
  }
}

await fs.mkdir(DOWNLOAD_ROOT, { recursive: true });
for (const job of await loadCompletedJobs(DOWNLOAD_ROOT)) jobs.set(job.id, job);
setInterval(() => void monitorNetwork(), 5_000).unref();
setInterval(() => void removeExpiredJobs(), 60 * 60 * 1000).unref();

const isMainModule = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const server = app.listen(PORT, '127.0.0.1', () => {
    console.log(`YT-DL Web läuft auf http://localhost:${server.address().port}`);
    if (mediaProxy()) console.log('Externe Medienabrufe laufen über den lokalen HTTP-Proxy.');
  });
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close();
    const recordings = [...jobs.values()].filter((job) => job.live && job.done);
    for (const job of recordings) {
      if (['starting', 'recording'].includes(job.status)) stopRecording(job);
    }
    await Promise.allSettled([...recordings.map((job) => job.done), ...transfers]);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export {
  app,
  gateway,
  youtube,
  buildDownloadArgs,
  fetchMediaInfo,
  formatDuration,
  getAudioFormat,
  getVideoFormat,
  isAuthenticationError,
  parseClipRange,
  validateMediaUrl
};
