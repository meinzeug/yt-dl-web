import { spawnMedia } from './media-process.js';
import { stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { restriction } from './youtube-guard.js';
import { mediaFormat, mediaProxyError } from './media-proxy.js';

function liveFormat(quality) {
  const limit = ['2160', '1440', '1080', '720', '480'].includes(quality)
    ? `[height<=?${quality}]` : '';
  // TikTok can omit the height or provide only a combined FLV stream.
  const preferred = `b[protocol^=m3u8]${limit}/b${limit}/bv${limit}+ba`;
  return limit ? `${preferred}/b/bv+ba` : preferred;
}

function readProgress(job, line) {
  const match = /^(out_time_us|total_size)=(\d+)$/.exec(line);
  if (!match) return;
  const value = Number(match[2]);
  if (!Number.isSafeInteger(value) || value <= 0) return;
  if (match[1] === 'total_size') job.size = Math.max(job.size || 0, value);
  else job.elapsedSeconds = Math.max(job.elapsedSeconds || 0, value / 1e6);
  if (job.status === 'starting') job.status = 'recording';
}

export async function captureLive(job, command, baseArgs, rawPath, onRestriction) {
  if (job.status === 'cancelled') return;
  const stoppedEarly = 'Die Aufnahme wurde vor dem ersten Stream-Datenpaket gestoppt.';
  if (job.status === 'stopping') throw new Error(stoppedEarly);
  if (typeof job.liveId !== 'string' || !/^[\w-]{1,128}$/.test(job.liveId)) {
    throw new Error('Ungültige Livestream-ID. Bitte analysiere den Link erneut.');
  }

  const limit = job.recordingDuration ? ` -t ${job.recordingDuration}` : '';
  // FFmpeg derives the single transport stream from the playlist basename.
  const playlist = rawPath.replace(/\.ts$/, '.m3u8');
  const hls = '-f hls -hls_time 2 -hls_flags single_file -hls_playlist_type event -hls_list_size 0';
  const detached = process.platform !== 'win32';
  const child = spawnMedia(command, [
    ...baseArgs, '--no-playlist', '--no-warnings', '--no-progress',
    '--match-filter', `is_live & id = ${job.liveId}`, '--no-live-from-start',
    '--downloader', 'ffmpeg', '--downloader-args', `ffmpeg_o:-progress pipe:1 -nostats ${hls}${limit}`,
    '--fixup', 'never', '--no-part', '-o', playlist, '-f', mediaFormat(liveFormat(job.quality)),
    ...job.authenticationArgs, job.sourceUrl
  ], { detached, stdio: ['ignore', 'pipe', 'pipe'] });
  job.process = child;
  // Classify failures locally. Downloader logs may contain signed stream URLs.
  let diagnostics = '';
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-4096); });
  createInterface({ input: child.stdout }).on('line', (line) => readProgress(job, line));
  // FFmpeg reports total_size=N/A for HLS. The .ts file grows as segments close.
  const sizeMonitor = setInterval(async () => {
    const file = await stat(rawPath).catch(() => null);
    if (job.process !== child || !file?.size) return;
    job.size = file.size;
    job.rate?.update(file.size);
    if (job.status === 'starting') job.status = 'recording';
  }, 1_000);
  sizeMonitor.unref();

  let escalation;
  function signalGroup(signal) {
    if (!child.pid) return;
    try {
      if (detached) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  job.stopCapture = (discard = false) => {
    if (escalation && !discard) return;
    clearTimeout(escalation);
    // On SIGINT yt-dlp asks FFmpeg to finish the current file via stdin.
    if (discard) signalGroup('SIGTERM');
    else child.kill('SIGINT');
    escalation = setTimeout(() => signalGroup('SIGKILL'), discard ? 2_000 : 10_000);
    escalation.unref();
  };

  let failedToStart = false;
  child.once('error', () => { failedToStart = true; });
  child.once('exit', (code) => {
    // An unexpected yt-dlp exit can leave FFmpeg holding the stdout pipe open.
    if (code !== 0 && !escalation) signalGroup('SIGKILL');
  });
  const code = await new Promise((resolve) => child.once('close', resolve));
  clearInterval(sizeMonitor);
  clearTimeout(escalation);
  job.process = null;
  delete job.stopCapture;

  if (job.status === 'cancelled') return;
  if (failedToStart) throw new Error('yt-dlp konnte nicht gestartet werden.');
  if (code === 125) throw new Error('Netzwerkschutz nicht verfügbar. Die Aufnahme wurde gesperrt.');
  const file = await stat(rawPath).catch(() => null);
  const reason = code !== 0 && onRestriction && restriction(diagnostics);
  if (reason) {
    const pause = await onRestriction(reason);
    if (!file?.size) throw pause;
    job.warning = pause.message + ' Der empfangene Teil wurde gespeichert.';
  }
  if (!file?.size) {
    if (job.status === 'stopping') throw new Error(stoppedEarly);
    if (/no space left/i.test(diagnostics)) throw new Error('Nicht genug freier Speicherplatz für die Aufnahme.');
    const proxyError = mediaProxyError(diagnostics);
    if (proxyError) throw proxyError;
    if (/sign in|cookies|403 forbidden/i.test(diagnostics)) {
      throw new Error('Zugriff auf den Stream abgelehnt. Prüfe deine Browser-Anmeldung und analysiere den Link erneut.');
    }
    if (/format is not available|no video formats/i.test(diagnostics)) {
      throw new Error('Keine passende Bild- und Tonspur verfügbar. Versuche eine andere Qualität.');
    }
    if (/ffmpeg.*not (?:found|installed|available)/i.test(diagnostics)) throw new Error('FFmpeg fehlt. Bitte installiere FFmpeg und starte Pull neu.');
    throw new Error('Keine Stream-Daten empfangen. Prüfe, ob der Stream noch live ist, und analysiere den Link erneut.');
  }
  job.size = file.size;
  job.elapsedSeconds = Math.round(job.elapsedSeconds);
  if (code !== 0 && !reason) {
    job.warning = 'Die Aufnahme wurde unterbrochen. Der empfangene Teil wurde gespeichert.';
  }
}
