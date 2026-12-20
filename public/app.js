import { api, channelFromUrl, clipWindow, escapeHtml, formatBytes, formatElapsed, formatEta,
  isActive, isYouTubeMedia, mediaKind, mediaUrl, parseClientTime, readLiveRange, statusLabel, thumbnailFor } from './media.js';
import { createStudio } from './studio.js';
import { createRouting, galaxyAction, galaxyError } from './galaxy.js';
import { getLanguage, t, translatePage, serverMessage, clipLabel } from './i18n.js';
import { initPreferences } from './preferences.js';

translatePage();

const byId = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];
const icon = (name) => `<svg aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
const state = {
  intent: 'download', library: false, filter: 'all', preset: '30',
  analysis: null, request: 0, applied: 0, disconnected: false,
  starting: false,
  media: null,
  mode: 'video',
  liveClip: false,
  analyzedAt: 0,
  liveTimer: null,
  blockYouTubeImages: true, // Wait for the local status before requesting any YouTube covers.
  jobs: [],
  polling: null,
  toastTimer: null
};

const elements = {
  form: byId('url-form'),
  urlInput: byId('url-input'),
  pasteButton: byId('paste-button'),
  analyzeButton: byId('analyze-button'),
  formError: byId('form-error'),
  serviceState: byId('service-state'),
  serviceLabel: byId('service-label'),
  workspace: byId('workspace'),
  formatHeading: byId('format-heading'),
  previewBadge: byId('preview-badge'),
  previewImage: byId('preview-image'),
  previewDuration: byId('preview-duration'),
  previewSource: byId('preview-source'),
  previewTitle: byId('preview-title'),
  previewUploader: byId('preview-uploader'),
  previewType: byId('preview-type'),
  modeSwitch: document.querySelector('.mode-switch'),
  modeButtons: [...document.querySelectorAll('[data-mode]')],
  liveModes: byId('live-modes'),
  liveModeButtons: [...document.querySelectorAll('[data-live-mode]')],
  liveClipOptions: byId('live-clip-options'),
  liveClipRange: byId('live-clip-range'),
  liveClipHint: byId('live-clip-hint'),
  liveClipPresets: byId('live-clip-presets'),
  liveClipStart: byId('live-clip-start'),
  liveClipEnd: byId('live-clip-end'),
  videoOptions: byId('video-options'),
  videoHint: byId('video-hint'),
  toolsPanel: document.querySelector('.tools-panel'),
  recordingOptions: byId('recording-options'),
  recordingDuration: byId('recording-duration'),
  audioOptions: byId('audio-options'),
  qualitySelect: byId('quality-select'),
  audioSelect: byId('audio-select'),
  clipStart: byId('clip-start'),
  clipEnd: byId('clip-end'),
  clearTimes: byId('clear-times'),
  preciseCut: byId('precise-cut'),
  preciseOption: byId('precise-option'),
  embedMetadata: byId('embed-metadata'),
  embedThumbnail: byId('embed-thumbnail'),
  embedSubtitles: byId('embed-subtitles'),
  subtitleOption: byId('subtitle-option'),
  subtitleLanguageWrap: byId('subtitle-language-wrap'),
  subtitleLanguage: byId('subtitle-language'),
  removeSponsors: byId('remove-sponsors'),
  sponsorOption: byId('sponsor-option'),
  sponsorHelp: byId('sponsor-help'),
  downloadButton: byId('download-button'),
  downloadLabel: document.querySelector('#download-button strong'),
  downloadList: byId('download-list'),
  activeCount: byId('active-count'),
  doneCount: byId('done-count'),
  toast: byId('toast')
};

const studio = createStudio(state, refreshJobs, removeJob);
const sending = new Set();
const routing = createRouting(({ status, label, blocked, wasBlocked, changed, targetChanged }) => {
  elements.serviceState.dataset.connection = status;
  if (elements.serviceState.classList.contains('online') && elements.serviceLabel.textContent !== label) {
    elements.serviceLabel.textContent = label;
  }
  elements.analyzeButton.disabled = blocked || Boolean(state.analysis);
  elements.downloadButton.disabled = blocked || state.starting;
  // Signed media URLs and the server's analysis session belong to one route.
  if (changed && state.media) {
    setIntent(state.intent, false);
    byId('composer').hidden = state.library;
    elements.formError.textContent = t('Der Internetzugang hat sich geändert. Bitte prüfe den Link erneut.');
  }
  if (wasBlocked !== blocked && state.media) showPreviewImage(state.media);
  if (targetChanged || (wasBlocked !== blocked && state.jobs.some(isYouTubeMedia))) renderJobs();
  if (targetChanged) studio.sync(state.jobs);
});
const preferencesUI = initPreferences(routing);

const pauseBanner = byId('youtube-pause');
const pauseChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('pull-youtube-pause') : null;
let statusRequest = 0;
let pauseTimer;
let statusTimer;

function showYouTubeStatus(status, share = true) {
  // A late response from an earlier poll must not overwrite a new restriction.
  ++statusRequest;
  const until = Date.parse(status.pausedUntil);
  const paused = until > Date.now();
  const changed = state.blockYouTubeImages !== paused;
  state.blockYouTubeImages = paused;
  pauseBanner.hidden = !paused;
  clearInterval(pauseTimer);
  if (paused) {
    const time = byId('youtube-until');
    const date = new Date(until);
    if (time.dateTime !== status.pausedUntil) {
      time.dateTime = status.pausedUntil;
      const anotherDay = date.toDateString() !== new Date().toDateString();
      time.textContent = date.toLocaleString(getLanguage() === 'en' ? 'en-GB' : 'de-DE', {
        dateStyle: anotherDay ? 'short' : undefined, timeStyle: 'medium'
      }) + (getLanguage() === 'en' ? '' : ' Uhr');
      if (share) pauseChannel?.postMessage(status);
    }
    const reason = serverMessage(status.reason) || t('Andere Plattformen bleiben verfügbar.');
    if (byId('youtube-reason').textContent !== reason) byId('youtube-reason').textContent = reason;
    const tick = () => {
      const seconds = Math.ceil((until - Date.now()) / 1000);
      if (seconds <= 0) {
        clearInterval(pauseTimer);
        pauseBanner.hidden = true;
        // Only re-enable remote covers after the server confirms the pause has ended.
        return;
      }
      byId('youtube-remaining').textContent = t('Noch {time}', { time: formatElapsed(seconds) });
    };
    pauseTimer = setInterval(tick, 1000);
    tick();
  }
  if (changed) {
    if (state.media && isYouTubeMedia(state.media)) showPreviewImage(state.media);
    if (state.jobs.some(isYouTubeMedia)) renderJobs();
  }
}

async function refreshYouTubeStatus() {
  const request = ++statusRequest;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    statusTimer = null;
    if (!document.hidden) refreshYouTubeStatus();
  }, 60_000);
  try {
    const status = await api('/api/youtube-status', { cache: 'no-store' });
    if (request === statusRequest) showYouTubeStatus(status);
  } catch { /* Keep the last known pause. Connectivity errors are shown by checkHealth/refreshJobs. */ }
}

if (pauseChannel) pauseChannel.onmessage = ({ data }) => showYouTubeStatus(data, false);

function checkYouTubeError(error, media) {
  if (error.youtube) showYouTubeStatus(error.youtube);
  else if (isYouTubeMedia(media)) refreshYouTubeStatus();
}

function pressed(button, selected) {
  button.setAttribute('aria-pressed', String(selected));
}

function loadLocal(key, fallback) {
  try { return JSON.parse(localStorage.getItem('pull-' + key)) ?? fallback; }
  catch { return fallback; }
}

function saveLocal(key, value) {
  try { localStorage.setItem('pull-' + key, JSON.stringify(value)); }
  catch { showToast(t('Diese Änderung gilt nur bis zum Neuladen. Lokaler Speicher ist deaktiviert.'), 'error'); }
}

function showToast(message, type = 'info') {
  window.clearTimeout(state.toastTimer);
  elements.toast.textContent = message;
  elements.toast.className = `toast visible${type === 'error' ? ' error' : ''}`;
  state.toastTimer = window.setTimeout(() => {
    elements.toast.classList.remove('visible');
  }, 4000);
}

function sourceLabel(media) {
  const name = media.extractor || new URL(media.url).hostname;
  if (/youtube/i.test(name)) return 'YouTube';
  if (/tiktok/i.test(name)) return 'TikTok';
  return name.replaceAll('_', ' ');
}

function setMode(mode) {
  state.mode = mode;
  elements.modeButtons.forEach((button) => pressed(button, button.dataset.mode === mode));
  elements.videoOptions.hidden = mode !== 'video';
  elements.audioOptions.hidden = mode !== 'audio';
  elements.subtitleOption.hidden = mode !== 'video';
  elements.subtitleLanguageWrap.hidden = mode !== 'video' || !elements.embedSubtitles.checked;
  elements.previewType.textContent = mode === 'video' ? 'Video' : 'Audio';
}

function livePosition() {
  const elapsed = state.media.liveElapsedSeconds;
  return Number.isFinite(elapsed) ? elapsed + Math.floor((Date.now() - state.analyzedAt) / 1000) : null;
}

function updateLiveClipHint() {
  const end = livePosition();
  const first = state.media.dvrStartSeconds ?? 0;
  const available = end !== null && end > first;
  elements.liveClipPresets.hidden = byId('dvr-range').hidden = !available;
  elements.liveClipHint.textContent = available
    ? t('Rückschau bei Prüfung ab {start} · jetzt ca. {end}.', { start: formatElapsed(first), end: formatElapsed(end) })
    : t('Die ersten Abschnitte werden noch bereitgestellt.');
  // A preset follows the live edge. Dragging a handle or typing freezes both times.
  if (state.preset && available) {
    const range = clipWindow(first, end, state.preset);
    elements.liveClipStart.value = formatElapsed(range.start);
    elements.liveClipEnd.value = formatElapsed(range.end);
  }
  const from = parseClientTime(elements.liveClipStart.value);
  const to = parseClientTime(elements.liveClipEnd.value);
  const valid = Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= first && to <= end && to > from;
  byId('clip-length').textContent = valid ? formatElapsed(to - from) : '—';
  all('[data-seconds]').forEach((b) => pressed(b, b.dataset.seconds === state.preset));
  if (!available) return;
  const left = byId('range-in');
  const right = byId('range-out');
  for (const [slider, seconds] of [[left, from], [right, to]]) {
    slider.min = first;
    slider.max = end;
    if (valid) slider.value = seconds;
    slider.setAttribute('aria-valuetext', formatElapsed(slider.valueAsNumber));
  }
  byId('range-fill').hidden = !valid;
  byId('range-fill').style.left = (100 * (left.valueAsNumber - first) / (end - first)) + '%';
  byId('range-fill').style.right = (100 * (end - right.valueAsNumber) / (end - first)) + '%';
}

function moveHandle(event) {
  const start = byId('range-in').valueAsNumber;
  const end = byId('range-out').valueAsNumber;
  const movingStart = event.target.id === 'range-in';
  const first = state.media.dvrStartSeconds ?? 0;
  const last = livePosition();
  elements.liveClipStart.value = formatElapsed(Math.max(first, Math.min(movingStart ? end - 1 : last - 1, start)));
  const from = parseClientTime(elements.liveClipStart.value);
  elements.liveClipEnd.value = formatElapsed(Math.min(last, Math.max(from + 1, end)));
  manualRange();
}

function manualRange() {
  state.preset = null;
  byId('download-error').textContent = '';
  updateLiveClipHint();
}

function setLiveMode(mode) {
  const clip = mode === 'clip';
  state.liveClip = clip;
  elements.liveModeButtons.forEach((b) => pressed(b, b.dataset.liveMode === mode));
  const unavailable = clip && !state.media.dvr;
  elements.recordingOptions.hidden = clip;
  elements.liveClipOptions.hidden = !clip;
  elements.liveClipRange.hidden = unavailable;
  elements.videoOptions.hidden = unavailable;
  elements.downloadButton.hidden = unavailable;
  byId('fallback-record').hidden = !unavailable;
  byId('download-error').textContent = '';
  elements.formatHeading.textContent = clip ? t('Live-Clip erstellen') : t('Livestream aufnehmen');
  elements.downloadLabel.textContent = clip ? t('Live-Clip erstellen') : t('Aufnahme starten');
  elements.downloadButton.querySelector('use').setAttribute('href', '/icons.svg#' + (clip ? 'clip' : 'live'));
  clearInterval(state.liveTimer);
  elements.liveClipPresets.hidden = true;
  if (unavailable) {
    byId('clip-length').textContent = '';
    elements.liveClipHint.textContent = t('Dieser Stream bietet keine Rückschau an. Starte eine Aufnahme, dann kannst du ab diesem Zeitpunkt im Studio Clips schneiden.');
  } else if (clip) {
    updateLiveClipHint();
    state.liveTimer = setInterval(updateLiveClipHint, 1000);
  }
}

function setLimit(value, custom = '') {
  all('[data-limit]').forEach((b) => pressed(b, b.dataset.limit === value));
  elements.recordingDuration.hidden = value !== 'custom';
  elements.recordingDuration.value = value === 'custom' ? custom : value;
  elements.recordingDuration.removeAttribute('aria-invalid');
  byId('recording-hint').textContent = !value ? t('Läuft, bis du stoppst oder der Stream endet.')
    : value === 'custom' ? t('Dauer in Sekunden, MM:SS oder HH:MM:SS.') : t('Die Aufnahme wird nach Ablauf automatisch gespeichert.');
}

function validateClipRange() {
  const start = parseClientTime(elements.clipStart.value);
  const end = parseClientTime(elements.clipEnd.value);
  elements.clipStart.classList.toggle('invalid', Number.isNaN(start));
  elements.clipEnd.classList.toggle('invalid', Number.isNaN(end));

  if (Number.isNaN(start) || Number.isNaN(end)) {
    return { valid: false, message: t('Bitte verwende für den Ausschnitt MM:SS oder HH:MM:SS.') };
  }
  if (end !== null && end <= (start ?? 0)) {
    elements.clipEnd.classList.add('invalid');
    return { valid: false, message: t('Die Endzeit muss nach der Startzeit liegen.') };
  }
  return { valid: true };
}

function updateClipControls() {
  const hasTime = Boolean(elements.clipStart.value.trim() || elements.clipEnd.value.trim());
  elements.preciseCut.disabled = !hasTime;
  elements.preciseOption.classList.toggle('disabled', !hasTime);
  validateClipRange();
}

function clearClipTimes() {
  elements.clipStart.value = '';
  elements.clipEnd.value = '';
  elements.clipStart.classList.remove('invalid');
  elements.clipEnd.classList.remove('invalid');
  updateClipControls();
}

function showPreviewImage(media) {
  const thumbnail = thumbnailFor(media, state.blockYouTubeImages || routing.blocked);
  elements.previewImage.hidden = !thumbnail;
  if (thumbnail) elements.previewImage.src = thumbnail;
  else elements.previewImage.removeAttribute('src');
  elements.previewImage.alt = thumbnail ? t('Vorschaubild zu {title}', { title: media.title }) : '';
}

function showMedia(media) {
  state.media = media;
  state.analyzedAt = Date.now();
  state.preset = '30';
  const live = Boolean(media.live);
  elements.workspace.classList.toggle('is-live', live);
  elements.previewBadge.hidden = !live;
  elements.modeSwitch.hidden = elements.toolsPanel.hidden = elements.videoHint.hidden = live;
  elements.liveModes.hidden = !live;
  elements.liveClipStart.value = elements.liveClipEnd.value = '';
  byId('download-error').textContent = '';
  elements.qualitySelect.value = byId('default-quality').value;
  elements.audioSelect.value = byId('default-audio').value;
  if (live) {
    setMode('video');
    setLimit(byId('default-time').value);
    setLiveMode(state.intent === 'clip' ? 'clip' : 'record');
  } else {
    elements.formatHeading.textContent = t('Download einrichten');
    elements.recordingOptions.hidden = elements.liveClipOptions.hidden = true;
    elements.downloadButton.hidden = false;
    elements.downloadButton.querySelector('use').setAttribute('href', '/icons.svg#download');
    elements.downloadLabel.textContent = t('Download starten');
    setMode(/soundcloud/i.test(media.extractor) ? 'audio' : 'video');
    if (state.intent !== 'download') byId('download-error').textContent = t('Dieser Link führt zu einem Video. Du kannst es hier herunterladen.');
  }
  elements.previewType.hidden = live;
  showPreviewImage(media);
  elements.previewDuration.textContent = media.durationLabel || '—';
  elements.previewDuration.hidden = live || !media.durationLabel;
  elements.previewSource.textContent = sourceLabel(media);
  elements.previewTitle.textContent = media.title;
  elements.previewUploader.textContent = media.uploader;
  const isYouTube = isYouTubeMedia(media);
  elements.removeSponsors.disabled = !isYouTube;
  elements.sponsorOption.classList.toggle('disabled', !isYouTube);
  elements.sponsorHelp.textContent = isYouTube
    ? t('Sponsor, Eigenwerbung und Interaktionen entfernen')
    : t('Nur bei YouTube verfügbar');
  if (!isYouTube) elements.removeSponsors.checked = false;
  clearClipTimes();
  syncFavorite();
  byId('composer').hidden = true;
  elements.workspace.hidden = state.library;
  if (!state.library) window.scrollTo(0, 0);
}

function setIntent(intent, focus = true) {
  state.analysis?.abort();
  state.analysis = null;
  clearInterval(state.liveTimer);
  state.media = null;
  state.intent = intent;
  elements.workspace.hidden = true;
  byId('composer').hidden = false;
  elements.formError.textContent = '';
  const live = intent === 'live';
  const clip = intent === 'clip';
  all('[data-intent]').forEach((b) => pressed(b, b.dataset.intent === intent));
  byId('page-title').textContent = live ? t('Livestream aufnehmen') : clip ? t('Live-Clip erstellen') : t('Neuer Download');
  elements.urlInput.placeholder = live ? t('Stream-Link oder @Kanalname') : clip ? t('YouTube-Link oder @Kanalname') : t('Video- oder Audiolink einfügen');
  byId('sources').hidden = live || clip;
  byId('live-help').hidden = byId('network-picker').hidden = !live;
  byId('clip-help').hidden = !clip;
  byId('url-icon').hidden = live;
  setBusy(false);
  if (focus) elements.urlInput.focus({ preventScroll: true });
}

function updateInput() {
  elements.pasteButton.hidden = !!elements.urlInput.value;
  byId('clear-url').hidden = !elements.urlInput.value;
  elements.formError.textContent = '';
  const match = elements.urlInput.value.trim().match(/^(?:https?:\/\/)?(?:www\.|m\.)?(youtube|tiktok)\.com\//i);
  if (match) byId('network').value = match[1].toLowerCase();
  byId('network-picker').querySelector('use').setAttribute('href', '/icons.svg#' + byId('network').value);
}

function setBusy(busy) {
  elements.analyzeButton.disabled = busy || routing.blocked;
  elements.analyzeButton.classList.toggle('loading', busy);
  elements.analyzeButton.querySelector('span').textContent = busy ? t('Prüfe Link …') : t('Analysieren');
  for (const input of elements.form.querySelectorAll('input,select,#paste-button,#clear-url')) input.disabled = busy;
}

function checkLimit(value, custom) {
  const duration = parseClientTime(value);
  if ((custom || duration !== null) && (!Number.isSafeInteger(duration) || duration <= 0)) {
    throw new Error(t('Gib eine positive Aufnahmedauer in Sekunden, MM:SS oder HH:MM:SS ein.'));
  }
}

async function analyze(event) {
  event.preventDefault();
  if (state.analysis || routing.blocked) return;
  const controller = new AbortController();
  state.analysis = controller;
  elements.formError.textContent = '';
  let url;
  try {
    url = mediaUrl(elements.urlInput.value, state.intent === 'clip' ? 'youtube' : byId('network').value, state.intent !== 'download');
    setBusy(true);
    const media = await api('/api/info', { method: 'POST', body: JSON.stringify({ url }), signal: controller.signal });
    if (controller.signal.aborted) return;
    if (!media.capabilities?.liveRecording || typeof media.live !== 'boolean') {
      throw new Error(t('Die laufende Serverversion unterstützt das neue Dashboard noch nicht. Bitte starte Pull neu.'));
    }
    showMedia(media);
  } catch (error) {
    if (!controller.signal.aborted) {
      elements.formError.textContent = error.message;
      checkYouTubeError(error, { url });
    }
  } finally {
    if (state.analysis === controller) {
      state.analysis = null;
      setBusy(false);
    }
  }
}

async function startDownload() {
  if (!state.media || elements.downloadButton.disabled) return;
  byId('download-error').textContent = '';
  const { url, title, thumbnail, extractor, authSession, live } = state.media;
  const payload = { url, title, thumbnail, extractor, authSession, mode: state.mode, quality: elements.qualitySelect.value };
  if (live && state.liveClip) {
    if (!state.media.dvr) return;
    try {
      const range = readLiveRange(elements.liveClipStart, elements.liveClipEnd, livePosition(), state.media.dvrStartSeconds);
      Object.assign(payload, { live: true, liveClip: true, ...range });
    } catch (error) {
      byId('download-error').textContent = error.message;
      return;
    }
  } else if (live) {
    try { checkLimit(elements.recordingDuration.value, !elements.recordingDuration.hidden); }
    catch (error) {
      elements.recordingDuration.setAttribute('aria-invalid', 'true');
      elements.recordingDuration.focus();
      byId('download-error').textContent = error.message;
      return;
    }
    payload.live = true;
    payload.recordingDuration = elements.recordingDuration.value.trim();
  } else {
    const clipValidation = validateClipRange();
    if (!clipValidation.valid) {
      byId('download-error').textContent = clipValidation.message;
      return;
    }
    Object.assign(payload, {
      audioFormat: elements.audioSelect.value,
      clipStart: elements.clipStart.value,
      clipEnd: elements.clipEnd.value,
      preciseCut: elements.preciseCut.checked,
      embedMetadata: elements.embedMetadata.checked,
      embedThumbnail: elements.embedThumbnail.checked,
      embedSubtitles: state.mode === 'video' && elements.embedSubtitles.checked,
      subtitleLanguage: elements.subtitleLanguage.value,
      removeSponsors: elements.removeSponsors.checked
    });
  }
  state.starting = elements.downloadButton.disabled = byId('edit-url').disabled = true;

  try {
    const job = await api('/api/downloads', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    state.applied = ++state.request;
    setIntent(state.intent, false);
    elements.urlInput.value = '';
    updateInput();
    if (state.library) showLibrary(false);
    changeFilter('all');
    state.jobs = [job, ...state.jobs.filter((item) => item.id !== job.id)];
    renderJobs();
    ensurePolling();
    if (job.live) {
      studio.open(job);
    } else {
      showToast(payload.liveClip ? t('Live-Ausschnitt wird erstellt.') : t('Download wurde zur Warteschlange hinzugefügt.'));
      document.querySelector('#downloads-heading').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (error) {
    byId('download-error').textContent = error.message;
    checkYouTubeError(error, payload);
  } finally {
    state.starting = byId('edit-url').disabled = false;
    elements.downloadButton.disabled = routing.blocked;
  }
}

function actionButton(job) {
  const button = (action, symbol, label) => `<button class="item-button ${action}" type="button" data-id="${job.id}" title="${label}" aria-label="${label}">${icon(symbol)}<span>${label}</span></button>`;
  const studioButton = job.live && job.status !== 'error'
    ? button('open-studio', 'live', 'Studio') : '';
  if (job.live && ['starting', 'recording'].includes(job.status)) {
    return studioButton + button('stop-job', 'stop', t('Stoppen & speichern'));
  }
  if (job.status === 'complete') {
    const saveLabel = escapeHtml(t('{title} speichern', { title: job.title }));
    return `${studioButton}${galaxyAction(job)}<a class="item-button save-job" href="${job.downloadUrl}" download title="${t('Datei speichern')}" aria-label="${saveLabel}">${icon('download')}<span>${t('Speichern')}</span></a>`;
  }
  if (job.status === 'error') return button('retry-job', 'refresh', t('Erneut prüfen'));
  return studioButton;
}

function jobDetail(job) {
  if (job.status === 'error') return serverMessage(job.error) || t('Download fehlgeschlagen');
  if (job.status === 'queued') return t('In der Warteschlange');
  if (job.status === 'processing') return t('Datei wird vorbereitet');
  if (job.status === 'complete') return formatBytes(job.size);
  if (job.liveClip) return job.size ? t('{size} geladen', { size: formatBytes(job.size) }) : t('Ausschnitt wird geladen');
  if (job.status === 'downloading' && !job.progress) {
    const progress = job.size ? t('{size} geladen', { size: formatBytes(job.size) }) : t('Download läuft');
    return job.clipLabel ? t('{progress} · Ausschnitt wird erstellt', { progress }) : progress;
  }
  const speed = job.speed ? `${formatBytes(job.speed)}/s` : t('Starte…');
  return `${speed} · ${formatEta(job.eta)}`;
}

function jobProgress(job) {
  if (job.live) {
    if (job.status === 'error') return escapeHtml(serverMessage(job.error) || t('Aufnahme fehlgeschlagen'));
    if (job.status === 'queued') return t('Wartet auf einen freien Platz');
    if (job.status === 'starting') return t('Warte auf den Stream…');
    return `<strong>${formatElapsed(job.elapsedSeconds)}</strong> · ${formatBytes(job.size)}`;
  }
  if (job.status === 'complete') return formatBytes(job.size);
  if (job.status === 'error' || job.status === 'queued') return escapeHtml(jobDetail(job));
  const percent = Math.round(job.progress || 0);
  const indeterminate = ['downloading', 'processing'].includes(job.status) && percent === 0;
  return `
    <div class="progress-label"><span title="${escapeHtml(serverMessage(job.error) || '')}">${escapeHtml(jobDetail(job))}</span><strong>${indeterminate ? t('AKTIV') : `${percent}%`}</strong></div>
    <progress class="progress-track" max="100" ${indeterminate ? '' : `value="${percent}"`} aria-label="${indeterminate ? t('Download läuft') : t('{percent} Prozent', { percent })}"></progress>`;
}

function changeFilter(value) {
  state.filter = value;
  all('.filters button').forEach((b) => pressed(b, b.dataset.status === value));
  renderJobs();
}

function showLibrary(open) {
  state.library = open;
  byId('library').setAttribute('aria-current', open ? 'page' : 'false');
  byId('home').setAttribute('aria-current', open ? 'false' : 'page');
  byId('composer').hidden = open || Boolean(state.media);
  elements.workspace.hidden = open || !state.media;
  document.querySelector('.shortcuts').hidden = document.querySelector('.filters').hidden = open;
  byId('new-download').hidden = document.querySelector('.library-tools').hidden = !open;
  document.querySelector('.dashboard').classList.toggle('library', open);
  byId('downloads-heading').textContent = open ? t('Mediathek') : 'Downloads';
  renderJobs();
  window.scrollTo(0, 0);
}

function visibleJobs() {
  if (state.library) {
    const kind = byId('kind').value;
    const search = byId('search').value.toLowerCase().trim();
    return state.jobs.filter((job) => job.status === 'complete'
      && (kind === 'all' || mediaKind(job) === kind)
      && [job.title, job.uploader, job.url].some((value) => value?.toLowerCase().includes(search)));
  }
  if (state.filter === 'all') return state.jobs;
  return state.jobs.filter((job) => state.filter === 'active' ? isActive(job) : job.status === 'complete');
}

function renderJobs() {
  const active = state.jobs.filter(isActive).length;
  const done = state.jobs.filter((job) => job.status === 'complete').length;
  document.querySelector('.dashboard').classList.toggle('has-active', active > 0);
  elements.activeCount.textContent = active;
  elements.doneCount.textContent = done;
  const jobs = visibleJobs();
  if (!jobs.length) {
    const filtered = state.library ? done > 0 : state.filter !== 'all';
    const title = state.library ? (done ? t('Keine Treffer') : t('Deine Mediathek ist leer'))
      : ({ all: t('Noch keine Downloads'), active: t('Keine aktiven Downloads'), complete: t('Noch nichts fertig') })[state.filter];
    const hint = filtered ? t('Versuche es mit einem anderen Filter.') : state.library
      ? t('Deine fertigen Dateien erscheinen hier.') : t('Deine Downloads und Aufnahmen erscheinen hier.');
    elements.downloadList.innerHTML = `
      <div class="empty-state" id="empty-state">
        <img src="/inbox.svg" width="158" height="85" alt="">
        <p>${title}</p><span>${hint}</span>
      </div>`;
    return;
  }
  elements.downloadList.innerHTML = jobs.map((job) => {
    const thumbnail = thumbnailFor(job, state.blockYouTubeImages || routing.blocked);
    const discard = job.live && isActive(job);
    const removeLabel = discard ? t('Abbrechen') : isActive(job) ? t('Download abbrechen') : t('Eintrag und Datei löschen');
    const type = { live: isActive(job) ? t('Livestream') : t('Aufnahme'), clip: 'Clip', audio: 'Audio', video: 'Video' }[mediaKind(job)];
    return `
      <article class="download-item" data-status="${job.status}" data-job="${job.id}">
        <div class="item-thumb">${icon(mediaKind(job))}${thumbnail
          ? `<img loading="lazy" src="${escapeHtml(thumbnail)}" alt="">` : ''}</div>
        <div class="item-main">
          <h3 title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</h3>
          <div class="item-meta">
            <span class="status-pill">${statusLabel(job.status)}</span>
            <span>${type} · ${escapeHtml(t(job.formatLabel))}${job.clipLabel ? ` · ${escapeHtml(clipLabel(job.clipLabel))}` : ''}</span>
          </div>
          <div class="item-progress">${jobProgress(job)}</div>
        </div>
        <div class="item-actions">
          ${actionButton(job)}
          <button class="remove-job ${discard ? 'item-button cancel-job' : 'icon'}" type="button" data-id="${job.id}" title="${removeLabel}" aria-label="${removeLabel}" ${job.galaxyTransfer?.status === 'sending' ? 'disabled' : ''}>
            ${discard ? t('Abbrechen') : icon(isActive(job) ? 'x' : 'trash')}
          </button>
        </div>
        ${job.warning ? `<p class="job-warning">${escapeHtml(serverMessage(job.warning))}</p>` : ''}
        ${galaxyError(job) ? `<p class="job-warning" role="alert">${escapeHtml(galaxyError(job))}</p>` : ''}
      </article>`;
  }).join('');
}

async function sendToGalaxy(id) {
  const job = state.jobs.find((item) => item.id === id);
  if (!routing.status?.canSend || !job || job.status !== 'complete' || job.mode !== 'video' || sending.has(id) || job.galaxyTransfer?.status === 'sending') return;
  const resend = job.galaxyTransfer?.status === 'sent';
  if (resend && !window.confirm(t('„{title}“ wurde bereits gesendet. Noch einmal an {device} senden?',
    { title: job.title, device: routing.status.deviceName }))) return;
  sending.add(id);
  job.galaxyTransfer = { status: 'sending' };
  renderJobs();
  studio.sync(state.jobs);
  let transfer;
  try {
    const updated = await api(`/api/downloads/${id}/galaxy`, {
      method: 'POST', body: JSON.stringify(resend ? { confirmResend: true } : {})
    });
    transfer = updated.galaxyTransfer;
  } catch (error) {
    transfer = { status: 'error', error: error.message };
  } finally {
    sending.delete(id);
    state.applied = ++state.request;
    const current = state.jobs.find((item) => item.id === id);
    if (current) current.galaxyTransfer = transfer;
    renderJobs();
    studio.sync(state.jobs);
    if (transfer?.status === 'sending') ensurePolling();
  }
}

async function stopRecording(button) {
  button.disabled = true;
  try {
    await api(`/api/downloads/${button.dataset.id}/stop`, { method: 'POST' });
    await refreshJobs();
  } catch (error) {
    button.disabled = false;
    showToast(error.message, 'error');
  }
}

async function removeJob(id) {
  const job = state.jobs.find((item) => item.id === id);
  if (!job) return;
  if (job.live && isActive(job) && !window.confirm(t('Aufnahme abbrechen? Die bisherige Aufnahme wird verworfen. Bereits exportierte Clips bleiben erhalten.'))) return;
  if (job?.status === 'complete' && !window.confirm(t('Datei „{title}“ und den Eintrag löschen?', { title: job.title }))) return;
  try {
    await api(`/api/downloads/${id}`, { method: 'DELETE' });
    state.applied = ++state.request;
    state.jobs = state.jobs.filter((job) => job.id !== id);
    studio.sync(state.jobs);
    renderJobs();
    showToast(job.live && isActive(job) ? t('Aufnahme verworfen.') : t('Eintrag wurde entfernt.'));
  } catch (error) {
    showToast(error.message, 'error');
    return error.message;
  }
}

async function refreshJobs() {
  const request = ++state.request;
  try {
    const jobs = await api('/api/downloads');
    if (request <= state.applied) return;
    state.applied = request;
    if (state.disconnected) {
      state.disconnected = false;
      checkHealth();
    }
    for (const job of jobs) {
      if (sending.has(job.id)) job.galaxyTransfer = { status: 'sending' };
    }
    const sameRows = jobs.length === state.jobs.length && jobs.every((job, index) => {
      const previous = state.jobs[index];
      return job.id === previous.id && job.status === previous.status && job.warning === previous.warning
        && job.galaxyTransfer?.status === previous.galaxyTransfer?.status && galaxyError(job) === galaxyError(previous);
    });
    if (!sameRows && jobs.some((job) => job.status === 'error' && isYouTubeMedia(job)
      && state.jobs.some((previous) => previous.id === job.id && previous.status !== 'error'))) {
      // Avoid issuing cover requests while the new failure is being classified.
      state.blockYouTubeImages = true;
      refreshYouTubeStatus();
    }
    state.jobs = jobs;
    studio.sync(jobs);
    if (!sameRows) renderJobs();
    else {
      // Filtered lists do not share their indexes with the full queue.
      const current = new Map(jobs.map((job) => [job.id, job]));
      for (const row of elements.downloadList.querySelectorAll('[data-job]')) {
        const job = current.get(row.dataset.job);
        if (job && isActive(job)) row.querySelector('.item-progress').innerHTML = jobProgress(job);
      }
    }
    if (jobs.some((job) => isActive(job) || job.galaxyTransfer?.status === 'sending')) ensurePolling();
    else if (state.polling) {
      clearInterval(state.polling);
      state.polling = null;
    }
  } catch (error) {
    if (request <= state.applied) return;
    state.disconnected = true;
    elements.serviceState.className = 'offline';
    elements.serviceLabel.textContent = t('Getrennt');
    byId('server-warning').textContent = error.message;
    byId('server-warning').hidden = false;
    ensurePolling();
  }
}

function ensurePolling() {
  if (!state.polling) state.polling = setInterval(refreshJobs, 1000);
}

async function checkHealth() {
  elements.serviceState.disabled = true;
  try {
    const health = await api('/api/health');
    if (!health.capabilities?.liveRecording || !health.capabilities?.persistentLibrary) {
      throw new Error(t('Veraltete Serverversion. Beende zuerst laufende Downloads und starte Pull neu, um Aufnahmen sicher zu speichern.'));
    }
    byId('server-warning').hidden = true;
    elements.serviceState.className = 'online';
    elements.serviceLabel.textContent = byId('routing-label').textContent;
    byId('version').textContent = health.version;
  } catch (error) {
    byId('server-warning').textContent = error.message;
    byId('server-warning').hidden = false;
    elements.serviceState.className = 'offline';
    elements.serviceLabel.textContent = t('Nicht bereit');
    showToast(error.message, 'error');
  } finally { elements.serviceState.disabled = false; }
}

const saved = loadLocal('channels', []);
let favorites = Array.isArray(saved) ? saved.map(channelFromUrl).filter(Boolean) : [];

function syncFavorite() {
  const channel = state.media?.live && channelFromUrl(state.media.url);
  const button = byId('save-channel');
  button.hidden = !channel;
  if (!channel) return;
  const active = favorites.some((item) => item.url === channel.url);
  pressed(button, active);
  button.querySelector('span').textContent = active ? t('Kanal gemerkt') : t('Kanal merken');
}

function renderFavorites() {
  byId('channels').innerHTML = favorites.map(({ name, platform }, i) => `
    <div class="favorite-row">
      <button class="shortcut" data-favorite="${i}" title="${t('Livestream prüfen')}">
        <span class="platform">${icon(platform)}</span><b>${escapeHtml(name)}</b>
      </button>
      <button class="icon" data-forget="${i}" aria-label="${escapeHtml(t('{name} entfernen', { name }))}" title="${t('Aus Favoriten entfernen')}">${icon('x')}</button>
    </div>`).join('');
  document.querySelector('.save-hint').hidden = favorites.length > 0;
  syncFavorite();
}

function saveFavorite(channel, remove = false) {
  favorites = favorites.filter((item) => item.url !== channel.url);
  if (!remove) favorites.unshift(channel);
  saveLocal('channels', favorites.map((item) => item.url));
  renderFavorites();
}

function openChannel(platform, url = '') {
  setIntent('live', false);
  byId('network').value = platform;
  elements.urlInput.value = url;
  updateInput();
  window.scrollTo(0, 0);
  elements.urlInput.focus({ preventScroll: true });
  if (url) elements.form.requestSubmit();
}

function initSettings() {
  const preferences = loadLocal('defaults', {});
  byId('default-quality').innerHTML = elements.qualitySelect.innerHTML;
  byId('default-audio').innerHTML = elements.audioSelect.innerHTML;
  for (const key of ['quality', 'audio', 'time']) {
    const target = byId('default-' + key);
    if ([...target.options].some((item) => item.value === preferences[key])) {
      for (const option of target.options) option.defaultSelected = option.value === preferences[key];
    }
  }
}

byId('settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!await preferencesUI.save()) return;
  saveLocal('defaults', { quality: byId('default-quality').value, audio: byId('default-audio').value, time: byId('default-time').value });
  for (const select of byId('settings-form').querySelectorAll('.defaults select')) {
    for (const option of select.options) option.defaultSelected = option.selected;
  }
  byId('settings').close();
  preferencesUI.applyLanguage();
});
byId('favorite-form').addEventListener('submit', (event) => {
  try {
    const channel = channelFromUrl(mediaUrl(byId('favorite-url').value, byId('favorite-platform').value, true));
    if (!channel) throw new Error(t('Gib einen YouTube-Kanal oder ein TikTok-Profil ein.'));
    saveFavorite(channel);
  } catch (error) {
    event.preventDefault();
    byId('favorite-error').textContent = error.message;
  }
});
all('[data-dialog]').forEach((button) => button.onclick = () => {
  if (button.dataset.dialog === 'settings') preferencesUI.open();
  byId(button.dataset.dialog).showModal();
});
all('.modal').forEach((dialog) => {
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    dialog.querySelector('form')?.reset();
    byId('favorite-error').textContent = '';
  });
});

all('[data-platform]').forEach((b) => b.onclick = () => openChannel(b.dataset.platform));
byId('channels').onclick = (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.forget) return saveFavorite(favorites[button.dataset.forget], true);
  const channel = favorites[button.dataset.favorite];
  openChannel(channel.platform, channel.url);
};
byId('save-channel').onclick = () => saveFavorite(channelFromUrl(state.media.url), byId('save-channel').getAttribute('aria-pressed') === 'true');
byId('home').onclick = () => showLibrary(false);
byId('library').onclick = () => showLibrary(true);
byId('new-download').onclick = () => { showLibrary(false); setIntent('download'); };
byId('search').oninput = byId('kind').onchange = renderJobs;
all('.filters button').forEach((b) => b.onclick = () => changeFilter(b.dataset.status));
all('[data-intent]').forEach((b) => b.onclick = () => setIntent(b.dataset.intent));
byId('edit-url').onclick = () => { setIntent(state.intent); elements.urlInput.select(); };
byId('network').onchange = () => { updateInput(); elements.urlInput.focus(); };
elements.serviceState.onclick = () => { checkHealth(); routing.refresh(); refreshYouTubeStatus(); };
elements.urlInput.oninput = updateInput;
byId('clear-url').onclick = () => { elements.urlInput.value = ''; updateInput(); elements.urlInput.focus(); };
byId('fallback-record').onclick = () => setLiveMode('record');
all('[data-limit]').forEach((b) => b.onclick = () => {
  setLimit(b.dataset.limit);
  if (b.dataset.limit === 'custom') elements.recordingDuration.focus();
  byId('download-error').textContent = '';
});
for (const input of [elements.liveClipStart, elements.liveClipEnd]) {
  input.oninput = manualRange;
  input.onfocus = () => { if (state.preset) manualRange(); };
}
byId('range-in').oninput = byId('range-out').oninput = moveHandle;
document.addEventListener('error', (event) => {
  if (event.target instanceof HTMLImageElement) event.target.hidden = true;
}, true);
elements.form.addEventListener('submit', analyze);
elements.pasteButton.addEventListener('click', async () => {
  try {
    elements.urlInput.value = (await navigator.clipboard.readText()).trim();
    updateInput();
    elements.urlInput.focus();
  } catch {
    showToast(t('Zwischenablage konnte nicht gelesen werden.'), 'error');
  }
});
elements.modeButtons.forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));
elements.liveModeButtons.forEach((button) => button.addEventListener('click', () => setLiveMode(button.dataset.liveMode)));
elements.liveClipPresets.addEventListener('click', (event) => {
  const preset = event.target.closest('[data-seconds]');
  if (!preset) return;
  state.preset = preset.dataset.seconds;
  byId('download-error').textContent = '';
  updateLiveClipHint();
});
elements.clearTimes.addEventListener('click', clearClipTimes);
elements.clipStart.addEventListener('input', updateClipControls);
elements.clipEnd.addEventListener('input', updateClipControls);
elements.recordingDuration.addEventListener('input', () => elements.recordingDuration.removeAttribute('aria-invalid'));
elements.embedSubtitles.addEventListener('change', () => {
  elements.subtitleLanguageWrap.hidden = state.mode !== 'video' || !elements.embedSubtitles.checked;
});
elements.downloadButton.addEventListener('click', startDownload);
document.addEventListener('click', (event) => {
  const send = event.target.closest('[data-send-id]');
  if (send) sendToGalaxy(send.dataset.sendId);
});
elements.downloadList.addEventListener('click', (event) => {
  const retry = event.target.closest('.retry-job');
  if (retry) {
    const job = state.jobs.find((item) => item.id === retry.dataset.id);
    showLibrary(false);
    setIntent(job.live ? 'live' : job.liveClip ? 'clip' : 'download');
    elements.urlInput.value = job.url;
    updateInput();
    elements.form.requestSubmit();
    return;
  }
  const open = event.target.closest('.open-studio');
  if (open) return studio.open(state.jobs.find((job) => job.id === open.dataset.id));
  const stopButton = event.target.closest('.stop-job');
  if (stopButton) return stopRecording(stopButton);
  const removeButton = event.target.closest('.remove-job');
  if (removeButton) removeJob(removeButton.dataset.id);
});

initSettings();
renderFavorites();
renderJobs();
setIntent('download', false);
setMode('video');
refreshYouTubeStatus();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !state.polling) refreshJobs();
  if (!document.hidden && !statusTimer) refreshYouTubeStatus();
});
checkHealth();
routing.refresh();
refreshJobs();
