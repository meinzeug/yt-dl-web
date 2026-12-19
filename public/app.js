import { api, channelFromUrl, clipWindow, escapeHtml, formatBytes, formatElapsed, formatEta,
  isActive, isYouTubeMedia, mediaKind, mediaUrl, parseClientTime, readLiveRange, statusLabel, thumbnailFor } from './media.js';
import { createStudio } from './studio.js';

const byId = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];
const icon = (name) => `<svg aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
const state = {
  intent: 'download', library: false, filter: 'all', preset: '30',
  analysis: null, request: 0, applied: 0, disconnected: false,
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
      time.textContent = date.toLocaleString('de-DE', {
        dateStyle: anotherDay ? 'short' : undefined, timeStyle: 'medium'
      }) + ' Uhr';
      if (share) pauseChannel?.postMessage(status);
    }
    const reason = status.reason || 'Andere Plattformen bleiben verfügbar.';
    if (byId('youtube-reason').textContent !== reason) byId('youtube-reason').textContent = reason;
    const tick = () => {
      const seconds = Math.ceil((until - Date.now()) / 1000);
      if (seconds <= 0) {
        clearInterval(pauseTimer);
        pauseBanner.hidden = true;
        // Only re-enable remote covers after the server confirms the pause has ended.
        return;
      }
      byId('youtube-remaining').textContent = 'Noch ' + formatElapsed(seconds);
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
  catch { showToast('Diese Änderung gilt nur bis zum Neuladen. Lokaler Speicher ist deaktiviert.', 'error'); }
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
    ? `Rückschau bei Prüfung ab ${formatElapsed(first)} · jetzt ca. ${formatElapsed(end)}.`
    : 'Die ersten Abschnitte werden noch bereitgestellt.';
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
  elements.formatHeading.textContent = clip ? 'Live-Clip erstellen' : 'Livestream aufnehmen';
  elements.downloadLabel.textContent = clip ? 'Live-Clip erstellen' : 'Aufnahme starten';
  elements.downloadButton.querySelector('use').setAttribute('href', '/icons.svg#' + (clip ? 'clip' : 'live'));
  clearInterval(state.liveTimer);
  elements.liveClipPresets.hidden = true;
  if (unavailable) {
    byId('clip-length').textContent = '';
    elements.liveClipHint.textContent = 'Dieser Stream bietet keine Rückschau an. Starte eine Aufnahme, dann kannst du ab diesem Zeitpunkt im Studio Clips schneiden.';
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
  byId('recording-hint').textContent = !value ? 'Läuft, bis du stoppst oder der Stream endet.'
    : value === 'custom' ? 'Dauer in Sekunden, MM:SS oder HH:MM:SS.' : 'Die Aufnahme wird nach Ablauf automatisch gespeichert.';
}

function validateClipRange() {
  const start = parseClientTime(elements.clipStart.value);
  const end = parseClientTime(elements.clipEnd.value);
  elements.clipStart.classList.toggle('invalid', Number.isNaN(start));
  elements.clipEnd.classList.toggle('invalid', Number.isNaN(end));

  if (Number.isNaN(start) || Number.isNaN(end)) {
    return { valid: false, message: 'Bitte verwende für den Ausschnitt MM:SS oder HH:MM:SS.' };
  }
  if (end !== null && end <= (start ?? 0)) {
    elements.clipEnd.classList.add('invalid');
    return { valid: false, message: 'Die Endzeit muss nach der Startzeit liegen.' };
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
  const thumbnail = thumbnailFor(media, state.blockYouTubeImages);
  elements.previewImage.hidden = !thumbnail;
  if (thumbnail) elements.previewImage.src = thumbnail;
  else elements.previewImage.removeAttribute('src');
  elements.previewImage.alt = thumbnail ? `Vorschaubild zu ${media.title}` : '';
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
    elements.formatHeading.textContent = 'Download einrichten';
    elements.recordingOptions.hidden = elements.liveClipOptions.hidden = true;
    elements.downloadButton.hidden = false;
    elements.downloadButton.querySelector('use').setAttribute('href', '/icons.svg#download');
    elements.downloadLabel.textContent = 'Download starten';
    setMode(/soundcloud/i.test(media.extractor) ? 'audio' : 'video');
    if (state.intent !== 'download') byId('download-error').textContent = 'Dieser Link führt zu einem Video. Du kannst es hier herunterladen.';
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
    ? 'Sponsor, Eigenwerbung und Interaktionen entfernen'
    : 'Nur bei YouTube verfügbar';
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
  byId('page-title').textContent = live ? 'Livestream aufnehmen' : clip ? 'Live-Clip erstellen' : 'Neuer Download';
  elements.urlInput.placeholder = live ? 'Stream-Link oder @Kanalname' : clip ? 'YouTube-Link oder @Kanalname' : 'Video- oder Audiolink einfügen';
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
  elements.analyzeButton.disabled = busy;
  elements.analyzeButton.classList.toggle('loading', busy);
  elements.analyzeButton.querySelector('span').textContent = busy ? 'Prüfe Link …' : 'Analysieren';
  for (const input of elements.form.querySelectorAll('input,select,#paste-button,#clear-url')) input.disabled = busy;
}

function checkLimit(value, custom) {
  const duration = parseClientTime(value);
  if ((custom || duration !== null) && (!Number.isSafeInteger(duration) || duration <= 0)) {
    throw new Error('Gib eine positive Aufnahmedauer in Sekunden, MM:SS oder HH:MM:SS ein.');
  }
}

async function analyze(event) {
  event.preventDefault();
  if (state.analysis) return;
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
      throw new Error('Die laufende Serverversion unterstützt das neue Dashboard noch nicht. Bitte starte Pull neu.');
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
  elements.downloadButton.disabled = byId('edit-url').disabled = true;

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
      showToast(payload.liveClip ? 'Live-Ausschnitt wird erstellt.' : 'Download wurde zur Warteschlange hinzugefügt.');
      document.querySelector('#downloads-heading').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (error) {
    byId('download-error').textContent = error.message;
    checkYouTubeError(error, payload);
  } finally {
    elements.downloadButton.disabled = byId('edit-url').disabled = false;
  }
}

function actionButton(job) {
  const button = (action, symbol, label) => `<button class="item-button ${action}" type="button" data-id="${job.id}" title="${label}" aria-label="${label}">${icon(symbol)}<span>${label}</span></button>`;
  const studioButton = job.live && job.status !== 'error'
    ? button('open-studio', 'live', 'Studio') : '';
  if (job.live && ['starting', 'recording'].includes(job.status)) {
    return studioButton + button('stop-job', 'stop', 'Stoppen & speichern');
  }
  if (job.status === 'complete') {
    return `${studioButton}<a class="item-button save-job" href="${job.downloadUrl}" download title="Datei speichern" aria-label="${escapeHtml(job.title)} speichern">${icon('download')}<span>Speichern</span></a>`;
  }
  if (job.status === 'error') return button('retry-job', 'refresh', 'Erneut prüfen');
  return studioButton;
}

function jobDetail(job) {
  if (job.status === 'error') return job.error || 'Download fehlgeschlagen';
  if (job.status === 'queued') return 'In der Warteschlange';
  if (job.status === 'processing') return 'Datei wird vorbereitet';
  if (job.status === 'complete') return formatBytes(job.size);
  if (job.liveClip) return job.size ? `${formatBytes(job.size)} geladen` : 'Ausschnitt wird geladen';
  if (job.status === 'downloading' && !job.progress) {
    const downloaded = job.size ? `${formatBytes(job.size)} geladen` : 'Download läuft';
    return job.clipLabel ? `${downloaded} · Ausschnitt wird erstellt` : downloaded;
  }
  const speed = job.speed ? `${formatBytes(job.speed)}/s` : 'Starte…';
  return `${speed} · ${formatEta(job.eta)}`;
}

function jobProgress(job) {
  if (job.live) {
    if (job.status === 'error') return escapeHtml(job.error || 'Aufnahme fehlgeschlagen');
    if (job.status === 'queued') return 'Wartet auf einen freien Platz';
    if (job.status === 'starting') return 'Warte auf den Stream…';
    return `<strong>${formatElapsed(job.elapsedSeconds)}</strong> · ${formatBytes(job.size)}`;
  }
  if (job.status === 'complete') return formatBytes(job.size);
  if (job.status === 'error' || job.status === 'queued') return escapeHtml(jobDetail(job));
  const percent = Math.round(job.progress || 0);
  const indeterminate = ['downloading', 'processing'].includes(job.status) && percent === 0;
  return `
    <div class="progress-label"><span title="${escapeHtml(job.error || '')}">${escapeHtml(jobDetail(job))}</span><strong>${indeterminate ? 'AKTIV' : `${percent}%`}</strong></div>
    <progress class="progress-track" max="100" ${indeterminate ? '' : `value="${percent}"`} aria-label="${indeterminate ? 'Download läuft' : `${percent} Prozent`}"></progress>`;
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
  byId('downloads-heading').textContent = open ? 'Mediathek' : 'Downloads';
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
    const title = state.library ? (done ? 'Keine Treffer' : 'Deine Mediathek ist leer')
      : ({ all: 'Noch keine Downloads', active: 'Keine aktiven Downloads', complete: 'Noch nichts fertig' })[state.filter];
    const hint = filtered ? 'Versuche es mit einem anderen Filter.' : state.library
      ? 'Deine fertigen Dateien erscheinen hier.' : 'Deine Downloads und Aufnahmen erscheinen hier.';
    elements.downloadList.innerHTML = `
      <div class="empty-state" id="empty-state">
        <img src="/inbox.svg" width="158" height="85" alt="">
        <p>${title}</p><span>${hint}</span>
      </div>`;
    return;
  }
  elements.downloadList.innerHTML = jobs.map((job) => {
    const thumbnail = thumbnailFor(job, state.blockYouTubeImages);
    const discard = job.live && isActive(job);
    const removeLabel = discard ? 'Abbrechen' : isActive(job) ? 'Download abbrechen' : 'Eintrag und Datei löschen';
    const type = { live: 'Aufnahme', clip: 'Clip', audio: 'Audio', video: 'Video' }[mediaKind(job)];
    return `
      <article class="download-item" data-status="${job.status}" data-job="${job.id}">
        <div class="item-thumb">${icon(mediaKind(job))}${thumbnail
          ? `<img loading="lazy" src="${escapeHtml(thumbnail)}" alt="">` : ''}</div>
        <div class="item-main">
          <h3 title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</h3>
          <div class="item-meta">
            <span class="status-pill">${statusLabel(job.status)}</span>
            <span>${type} · ${escapeHtml(job.formatLabel)}${job.clipLabel ? ` · ${escapeHtml(job.clipLabel)}` : ''}</span>
          </div>
          <div class="item-progress">${jobProgress(job)}</div>
        </div>
        <div class="item-actions">
          ${actionButton(job)}
          <button class="remove-job ${discard ? 'item-button cancel-job' : 'icon'}" type="button" data-id="${job.id}" title="${removeLabel}" aria-label="${removeLabel}">
            ${discard ? 'Abbrechen' : icon(isActive(job) ? 'x' : 'trash')}
          </button>
        </div>
        ${job.warning ? `<p class="job-warning">${escapeHtml(job.warning)}</p>` : ''}
      </article>`;
  }).join('');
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
  if (job.live && isActive(job) && !window.confirm('Aufnahme abbrechen? Die bisherige Aufnahme wird verworfen. Bereits exportierte Clips bleiben erhalten.')) return;
  if (job?.status === 'complete' && !window.confirm('Datei „' + job.title + '“ und den Eintrag löschen?')) return;
  try {
    await api(`/api/downloads/${id}`, { method: 'DELETE' });
    state.applied = ++state.request;
    state.jobs = state.jobs.filter((job) => job.id !== id);
    studio.sync(state.jobs);
    renderJobs();
    showToast(job.live && isActive(job) ? 'Aufnahme verworfen.' : 'Eintrag wurde entfernt.');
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
    const sameRows = jobs.length === state.jobs.length && jobs.every((job, index) => {
      const previous = state.jobs[index];
      return job.id === previous.id && job.status === previous.status && job.warning === previous.warning;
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
    if (jobs.some(isActive)) ensurePolling();
    else if (state.polling) {
      clearInterval(state.polling);
      state.polling = null;
    }
  } catch (error) {
    if (request <= state.applied) return;
    state.disconnected = true;
    elements.serviceState.className = 'offline';
    elements.serviceLabel.textContent = 'Getrennt';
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
      throw new Error('Veraltete Serverversion. Beende zuerst laufende Downloads und starte Pull neu, um Aufnahmen sicher zu speichern.');
    }
    byId('server-warning').hidden = true;
    elements.serviceState.className = 'online';
    elements.serviceLabel.textContent = 'System bereit';
    byId('version').textContent = health.version;
  } catch (error) {
    byId('server-warning').textContent = error.message;
    byId('server-warning').hidden = false;
    elements.serviceState.className = 'offline';
    elements.serviceLabel.textContent = 'Nicht bereit';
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
  button.querySelector('span').textContent = active ? 'Kanal gemerkt' : 'Kanal merken';
}

function renderFavorites() {
  byId('channels').innerHTML = favorites.map(({ name, platform }, i) => `
    <div class="favorite-row">
      <button class="shortcut" data-favorite="${i}" title="Livestream prüfen">
        <span class="platform">${icon(platform)}</span><b>${escapeHtml(name)}</b>
      </button>
      <button class="icon" data-forget="${i}" aria-label="${escapeHtml(name)} entfernen" title="Aus Favoriten entfernen">${icon('x')}</button>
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

byId('settings-form').addEventListener('submit', () => {
  saveLocal('defaults', { quality: byId('default-quality').value, audio: byId('default-audio').value, time: byId('default-time').value });
  for (const select of byId('settings-form').querySelectorAll('select')) {
    for (const option of select.options) option.defaultSelected = option.selected;
  }
});
byId('favorite-form').addEventListener('submit', (event) => {
  try {
    const channel = channelFromUrl(mediaUrl(byId('favorite-url').value, byId('favorite-platform').value, true));
    if (!channel) throw new Error('Gib einen YouTube-Kanal oder ein TikTok-Profil ein.');
    saveFavorite(channel);
  } catch (error) {
    event.preventDefault();
    byId('favorite-error').textContent = error.message;
  }
});
all('[data-dialog]').forEach((button) => button.onclick = () => byId(button.dataset.dialog).showModal());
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
elements.serviceState.onclick = () => { checkHealth(); refreshYouTubeStatus(); };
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
    showToast('Zwischenablage konnte nicht gelesen werden.', 'error');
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
  if (!document.hidden && !statusTimer) refreshYouTubeStatus();
});
checkHealth();
refreshJobs();
