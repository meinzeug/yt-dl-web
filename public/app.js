const state = {
  media: null,
  mode: 'video',
  liveClip: false,
  analyzedAt: 0,
  liveTimer: null,
  jobs: [],
  polling: null,
  toastTimer: null
};

const elements = {
  form: document.querySelector('#url-form'),
  urlInput: document.querySelector('#url-input'),
  pasteButton: document.querySelector('#paste-button'),
  analyzeButton: document.querySelector('#analyze-button'),
  formError: document.querySelector('#form-error'),
  serviceState: document.querySelector('#service-state'),
  serviceLabel: document.querySelector('#service-label'),
  workspace: document.querySelector('#workspace'),
  formatHeading: document.querySelector('#format-heading'),
  previewBadge: document.querySelector('#preview-badge'),
  previewImage: document.querySelector('#preview-image'),
  previewDuration: document.querySelector('#preview-duration'),
  previewSource: document.querySelector('#preview-source'),
  previewTitle: document.querySelector('#preview-title'),
  previewUploader: document.querySelector('#preview-uploader'),
  previewType: document.querySelector('#preview-type'),
  modeSwitch: document.querySelector('.mode-switch'),
  modeButtons: [...document.querySelectorAll('[data-mode]')],
  liveModes: document.querySelector('#live-modes'),
  liveModeButtons: [...document.querySelectorAll('[data-live-mode]')],
  liveClipOptions: document.querySelector('#live-clip-options'),
  liveClipRange: document.querySelector('#live-clip-range'),
  liveClipHint: document.querySelector('#live-clip-hint'),
  liveClipPresets: document.querySelector('#live-clip-presets'),
  liveClipStart: document.querySelector('#live-clip-start'),
  liveClipEnd: document.querySelector('#live-clip-end'),
  clipDialog: document.querySelector('#clip-dialog'),
  clipForm: document.querySelector('#clip-form'),
  clipDialogHint: document.querySelector('#clip-dialog-hint'),
  localClipStart: document.querySelector('#local-clip-start'),
  localClipEnd: document.querySelector('#local-clip-end'),
  closeClip: document.querySelector('#close-clip'),
  createClip: document.querySelector('#create-clip'),
  clipError: document.querySelector('#clip-error'),
  videoOptions: document.querySelector('#video-options'),
  videoHint: document.querySelector('#video-hint'),
  toolsPanel: document.querySelector('.tools-panel'),
  recordingOptions: document.querySelector('#recording-options'),
  recordingDuration: document.querySelector('#recording-duration'),
  audioOptions: document.querySelector('#audio-options'),
  qualitySelect: document.querySelector('#quality-select'),
  audioSelect: document.querySelector('#audio-select'),
  clipStart: document.querySelector('#clip-start'),
  clipEnd: document.querySelector('#clip-end'),
  clearTimes: document.querySelector('#clear-times'),
  preciseCut: document.querySelector('#precise-cut'),
  preciseOption: document.querySelector('#precise-option'),
  embedMetadata: document.querySelector('#embed-metadata'),
  embedThumbnail: document.querySelector('#embed-thumbnail'),
  embedSubtitles: document.querySelector('#embed-subtitles'),
  subtitleOption: document.querySelector('#subtitle-option'),
  subtitleLanguageWrap: document.querySelector('#subtitle-language-wrap'),
  subtitleLanguage: document.querySelector('#subtitle-language'),
  removeSponsors: document.querySelector('#remove-sponsors'),
  sponsorOption: document.querySelector('#sponsor-option'),
  sponsorHelp: document.querySelector('#sponsor-help'),
  downloadButton: document.querySelector('#download-button'),
  downloadCaption: document.querySelector('.download-copy small'),
  downloadLabel: document.querySelector('.download-copy strong'),
  downloadList: document.querySelector('#download-list'),
  activeCount: document.querySelector('#active-count'),
  doneCount: document.querySelector('#done-count'),
  toast: document.querySelector('#toast')
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json', ...options.headers } : options.headers
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Unbekannter Serverfehler.');
  return data;
}

function showToast(message, type = 'info') {
  window.clearTimeout(state.toastTimer);
  elements.toast.textContent = message;
  elements.toast.className = `toast visible${type === 'error' ? ' error' : ''}`;
  state.toastTimer = window.setTimeout(() => {
    elements.toast.classList.remove('visible');
  }, 4000);
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / (1024 ** index)).toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
}

function formatEta(seconds) {
  if (!Number.isFinite(Number(seconds)) || seconds < 0) return 'Berechne…';
  if (seconds === 0) return 'Fertig';
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return minutes ? `${minutes}m ${rest}s` : `${rest}s`;
}

function formatElapsed(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map((part) => String(part).padStart(2, '0')).join(':');
}

function isActive(job) {
  return ['queued', 'starting', 'recording', 'stopping', 'downloading', 'processing'].includes(job.status);
}

function statusLabel(status) {
  return {
    queued: 'Wartet',
    starting: 'Verbindet',
    recording: 'Nimmt auf',
    stopping: 'Stoppt',
    downloading: 'Lädt',
    processing: 'Verarbeitet',
    complete: 'Fertig',
    error: 'Fehler',
    cancelled: 'Abgebrochen'
  }[status] || status;
}

function sourceLabel(media) {
  return String(media.extractor || 'Video').replace(/_/g, ' ').toUpperCase();
}

function setMode(mode) {
  state.mode = mode;
  elements.modeButtons.forEach((button) => {
    const selected = button.dataset.mode === mode;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  elements.videoOptions.hidden = mode !== 'video';
  elements.audioOptions.hidden = mode !== 'audio';
  elements.subtitleOption.hidden = mode !== 'video';
  elements.subtitleLanguageWrap.hidden = mode !== 'video' || !elements.embedSubtitles.checked;
  elements.previewType.textContent = mode === 'video' ? 'VIDEO' : 'AUDIO';
}

function parseClientTime(value) {
  const input = value.trim();
  if (!input) return null;
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(input)) return Number.NaN;
  const parts = input.split(':').map(Number);
  if (parts.slice(1).some((part) => part >= 60)) return Number.NaN;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function readLiveRange(startField, endField, available, earliest = 0) {
  const clipStart = startField.value.trim();
  const clipEnd = endField.value.trim();
  const start = parseClientTime(clipStart);
  const end = parseClientTime(clipEnd);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new Error('Gib beide Zeiten in Sekunden, MM:SS oder HH:MM:SS ein.');
  }
  if (end <= start) throw new Error('Die Endzeit muss nach der Startzeit liegen.');
  if (start < earliest) throw new Error(`Wähle eine Startzeit ab ${formatElapsed(earliest)}.`);
  if (Number.isFinite(available) && end > available) {
    throw new Error(`Wähle eine Endzeit bis ${formatElapsed(available)}.`);
  }
  return { clipStart, clipEnd };
}

function livePosition() {
  const elapsed = state.media.liveElapsedSeconds;
  return Number.isFinite(elapsed) ? elapsed + Math.floor((Date.now() - state.analyzedAt) / 1000) : null;
}

function updateLiveClipHint() {
  const position = livePosition();
  const first = state.media.dvrStartSeconds ?? 0;
  elements.liveClipPresets.hidden = position === null || position <= first;
  const last = position === null ? '' : ` bis etwa ${formatElapsed(position)}`;
  elements.liveClipHint.textContent = `Wähle einen bereits gesendeten Abschnitt in MM:SS oder HH:MM:SS. Verfügbar ab ${formatElapsed(first)}${last}.`;
}

function selectRecentClip(seconds) {
  const end = livePosition();
  const start = Math.max(state.media.dvrStartSeconds ?? 0, end - seconds);
  if (end === null || end <= start) return;
  elements.liveClipStart.value = formatElapsed(start);
  elements.liveClipEnd.value = formatElapsed(end);
}

function setLiveMode(mode) {
  const clip = mode === 'clip';
  state.liveClip = clip;
  elements.liveModeButtons.forEach((button) => {
    const selected = button.dataset.liveMode === mode;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  const unavailable = clip && !state.media.dvr;
  elements.workspace.classList.toggle('is-recording', !clip);
  elements.recordingOptions.hidden = clip;
  elements.liveClipOptions.hidden = !clip;
  elements.liveClipRange.hidden = unavailable;
  elements.videoOptions.hidden = unavailable;
  elements.downloadButton.hidden = unavailable;
  elements.downloadCaption.textContent = clip ? 'AB SENDEBEGINN' : 'AB JETZT';
  elements.downloadLabel.textContent = clip ? 'Live-Ausschnitt erstellen' : 'Aufnahme starten';
  window.clearInterval(state.liveTimer);
  elements.liveClipPresets.hidden = true;
  if (unavailable) {
    elements.liveClipHint.textContent = 'Dieser Stream bietet keinen Rücklauf. Wähle „Ab jetzt aufnehmen“ und dann in der laufenden Aufnahme „Ausschnitt“.';
  } else if (clip) {
    updateLiveClipHint();
    state.liveTimer = window.setInterval(updateLiveClipHint, 1000);
  }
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

function showMedia(media) {
  state.media = media;
  state.analyzedAt = Date.now();
  const live = Boolean(media.live);
  elements.workspace.classList.toggle('is-live', live);
  elements.formatHeading.textContent = live ? 'LIVE-AUFNAHME' : 'FORMAT WÄHLEN';
  elements.previewBadge.textContent = live ? 'LIVE' : 'VORSCHAU';
  elements.modeSwitch.hidden = live;
  elements.liveModes.hidden = !live;
  elements.toolsPanel.hidden = live;
  elements.videoHint.hidden = live;
  elements.recordingDuration.value = '';
  elements.recordingDuration.removeAttribute('aria-invalid');
  elements.liveClipStart.value = '';
  elements.liveClipEnd.value = '';
  if (live) {
    setMode('video');
    setLiveMode('record');
  } else {
    elements.workspace.classList.remove('is-recording');
    elements.recordingOptions.hidden = true;
    elements.liveClipOptions.hidden = true;
    elements.downloadButton.hidden = false;
    elements.downloadCaption.textContent = 'BEREIT?';
    elements.downloadLabel.textContent = 'Download starten';
    setMode(state.mode);
  }
  if (media.thumbnail) elements.previewImage.src = media.thumbnail;
  else elements.previewImage.removeAttribute('src');
  elements.previewImage.alt = media.thumbnail ? `Vorschaubild zu ${media.title}` : '';
  elements.previewDuration.textContent = media.durationLabel || '—';
  elements.previewDuration.hidden = live || !media.durationLabel;
  elements.previewSource.textContent = sourceLabel(media);
  elements.previewTitle.textContent = media.title;
  elements.previewUploader.textContent = media.uploader;
  const isYouTube = /youtube/i.test(media.extractor || '') || /(^|\.)youtu\.be$|(^|\.)youtube\.com$/i.test(new URL(media.url).hostname);
  elements.removeSponsors.disabled = !isYouTube;
  elements.sponsorOption.classList.toggle('disabled', !isYouTube);
  elements.sponsorHelp.textContent = isYouTube
    ? 'Sponsor, Eigenwerbung und Interaktionen entfernen'
    : 'Nur bei YouTube verfügbar';
  if (!isYouTube) elements.removeSponsors.checked = false;
  clearClipTimes();
  elements.workspace.hidden = false;
  elements.workspace.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function analyze(event) {
  event.preventDefault();
  window.clearInterval(state.liveTimer);
  const url = elements.urlInput.value.trim();
  state.media = null;
  elements.workspace.hidden = true;
  elements.formError.textContent = '';
  elements.analyzeButton.disabled = true;
  elements.analyzeButton.classList.add('loading');

  try {
    const media = await api('/api/info', {
      method: 'POST',
      body: JSON.stringify({ url })
    });
    showMedia(media);
  } catch (error) {
    elements.formError.textContent = error.message;
  } finally {
    elements.analyzeButton.disabled = false;
    elements.analyzeButton.classList.remove('loading');
  }
}

async function startDownload() {
  if (!state.media) return;
  const { url, title, thumbnail, extractor, authSession, live } = state.media;
  const payload = { url, title, thumbnail, extractor, authSession, mode: state.mode, quality: elements.qualitySelect.value };
  if (live && state.liveClip) {
    if (!state.media.dvr) return;
    try {
      const range = readLiveRange(elements.liveClipStart, elements.liveClipEnd, livePosition(), state.media.dvrStartSeconds);
      Object.assign(payload, { live: true, liveClip: true, ...range });
    } catch (error) {
      showToast(error.message, 'error');
      return;
    }
  } else if (live) {
    const duration = parseClientTime(elements.recordingDuration.value);
    if (duration !== null && (!Number.isSafeInteger(duration) || duration <= 0)) {
      elements.recordingDuration.setAttribute('aria-invalid', 'true');
      elements.recordingDuration.focus();
      showToast('Gib eine positive Aufnahmedauer in Sekunden, MM:SS oder HH:MM:SS ein.', 'error');
      return;
    }
    payload.live = true;
    payload.recordingDuration = elements.recordingDuration.value.trim();
  } else {
    const clipValidation = validateClipRange();
    if (!clipValidation.valid) {
      showToast(clipValidation.message, 'error');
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
  elements.downloadButton.disabled = true;

  try {
    const job = await api('/api/downloads', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    state.jobs = [job, ...state.jobs.filter((item) => item.id !== job.id)];
    renderJobs();
    showToast(payload.liveClip ? 'Live-Ausschnitt wird erstellt.' : live ? 'Live-Aufnahme angefordert.' : 'Download wurde zur Warteschlange hinzugefügt.');
    document.querySelector('#downloads-heading').scrollIntoView({ behavior: 'smooth', block: 'start' });
    ensurePolling();
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    elements.downloadButton.disabled = false;
  }
}

function actionButton(job) {
  if (job.live && ['starting', 'recording'].includes(job.status)) {
    const canClip = job.status === 'recording' && job.elapsedSeconds > 0;
    return `
      ${canClip ? `<button class="item-button clip-job" type="button" data-id="${job.id}">Ausschnitt</button>` : ''}
      <button class="item-button stop-job" type="button" data-id="${job.id}">
        Stoppen &amp; speichern
      </button>`;
  }
  if (job.status === 'complete') {
    return `
      <a class="item-button" href="${job.downloadUrl}" download title="Datei speichern" aria-label="${escapeHtml(job.title)} speichern">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 5-5m-5 5-5-5M4 21h16"/></svg>
      </a>`;
  }
  return '';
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

function escapeHtml(value) {
  const div = document.createElement('div');
  div.textContent = String(value ?? '');
  return div.innerHTML.replaceAll('"', '&quot;');
}

function jobProgress(job) {
  if (job.live) {
    if (job.status === 'error') return escapeHtml(job.error || 'Aufnahme fehlgeschlagen');
    if (job.status === 'queued') return 'Wartet auf einen freien Platz';
    if (job.status === 'starting') return 'Warte auf den Stream…';
    return `<strong>${formatElapsed(job.elapsedSeconds)}</strong> · ${formatBytes(job.size)}`;
  }
  const percent = Math.round(job.progress || 0);
  const progress = job.status === 'error' ? 100 : percent;
  const indeterminate = ['downloading', 'processing'].includes(job.status) && percent === 0;
  return `
    <div class="progress-label"><span title="${escapeHtml(job.error || '')}">${escapeHtml(jobDetail(job))}</span><strong>${indeterminate ? 'AKTIV' : `${percent}%`}</strong></div>
    <progress class="progress-track" max="100" ${indeterminate ? '' : `value="${progress}"`} aria-label="${indeterminate ? 'Download läuft' : `${percent} Prozent`}"></progress>`;
}

function renderJobs() {
  const active = state.jobs.filter(isActive).length;
  const done = state.jobs.filter((job) => job.status === 'complete').length;
  elements.activeCount.textContent = active;
  elements.doneCount.textContent = done;

  if (state.jobs.length === 0) {
    elements.downloadList.innerHTML = `
      <div class="empty-state" id="empty-state">
        <span class="empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 5-5m-5 5-5-5M4 21h16"/></svg></span>
        <p>Noch nichts unterwegs.</p>
        <span>Füge oben deinen ersten Link ein.</span>
      </div>`;
    return;
  }

  elements.downloadList.innerHTML = state.jobs.map((job) => {
    const discard = job.live && isActive(job);
    const removeLabel = discard ? 'Aufnahme verwerfen' : isActive(job) ? 'Download abbrechen' : 'Eintrag und Datei löschen';
    const type = job.live ? 'Aufnahme' : job.liveClip ? 'Live-Ausschnitt' : job.mode === 'audio' ? 'Audio' : 'Video';
    return `
      <article class="download-item${job.live ? ' live-item' : ''}" data-status="${job.status}">
        ${job.thumbnail
          ? `<img class="item-thumb" src="${escapeHtml(job.thumbnail)}" alt="">`
          : '<div class="item-thumb"></div>'}
        <div class="item-main">
          <h3 class="item-title" title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</h3>
          <div class="item-meta">
            <span class="status-pill ${job.status}">${statusLabel(job.status)}</span>
            <span>${type} · ${escapeHtml(job.formatLabel)}${job.clipLabel ? ` · Clip ${escapeHtml(job.clipLabel)}` : ''}</span>
          </div>
        </div>
        <div class="item-progress">${jobProgress(job)}</div>
        <div class="item-actions">
          ${actionButton(job)}
          <button class="item-button remove-job${discard ? ' discard-job' : ''}" type="button" data-id="${job.id}" title="${removeLabel}" aria-label="${removeLabel}">
            ${discard ? 'Verwerfen' : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'}
          </button>
        </div>
        ${job.warning ? `<p class="job-warning">${escapeHtml(job.warning)}</p>` : ''}
      </article>`;
  }).join('');
}

function openClipDialog(id) {
  const job = state.jobs.find((item) => item.id === id);
  if (!job) return;
  elements.clipDialog.dataset.id = id;
  elements.clipDialogHint.textContent = `Die Aufnahme läuft weiter. Wähle einen Bereich ab Aufnahmebeginn bis ${formatElapsed(job.elapsedSeconds)} in MM:SS oder HH:MM:SS.`;
  elements.localClipStart.value = formatElapsed(Math.max(0, job.elapsedSeconds - 30));
  elements.localClipEnd.value = formatElapsed(job.elapsedSeconds);
  elements.clipError.textContent = '';
  elements.clipDialog.showModal();
}

async function submitLocalClip(event) {
  event.preventDefault();
  const id = elements.clipDialog.dataset.id;
  const job = state.jobs.find((item) => item.id === id);
  elements.createClip.disabled = true;
  try {
    const range = readLiveRange(elements.localClipStart, elements.localClipEnd, job?.elapsedSeconds);
    await api(`/api/downloads/${id}/clip`, { method: 'POST', body: JSON.stringify(range) });
    elements.clipDialog.close();
    showToast('Ausschnitt wird erstellt. Die Aufnahme läuft weiter.');
    await refreshJobs();
  } catch (error) {
    elements.clipError.textContent = error.message;
  } finally {
    elements.createClip.disabled = false;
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
  if (job?.live && isActive(job) && !window.confirm('Aufnahme wirklich verwerfen? Das bisher aufgenommene Material wird gelöscht.')) return;
  try {
    await api(`/api/downloads/${id}`, { method: 'DELETE' });
    state.jobs = state.jobs.filter((job) => job.id !== id);
    renderJobs();
    showToast('Eintrag wurde entfernt.');
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function refreshJobs() {
  try {
    const jobs = await api('/api/downloads');
    const sameRows = jobs.length === state.jobs.length && jobs.every((job, index) => {
      const previous = state.jobs[index];
      return job.id === previous.id && job.status === previous.status && job.warning === previous.warning
        && (job.elapsedSeconds > 0) === (previous.elapsedSeconds > 0);
    });
    state.jobs = jobs;
    if (sameRows) {
      // Keep focused buttons in place while the recording timer ticks.
      elements.downloadList.querySelectorAll('.item-progress').forEach((element, index) => {
        element.innerHTML = jobProgress(jobs[index]);
      });
    } else {
      renderJobs();
    }
    if (jobs.some(isActive)) {
      ensurePolling();
    } else if (state.polling) {
      window.clearInterval(state.polling);
      state.polling = null;
    }
  } catch (error) {
    console.error(error);
  }
}

function ensurePolling() {
  if (state.polling) return;
  state.polling = window.setInterval(refreshJobs, 900);
}

async function checkHealth() {
  try {
    const health = await api('/api/health');
    elements.serviceState.classList.add('online');
    elements.serviceLabel.textContent = `yt-dlp ${health.version} bereit`;
  } catch (error) {
    elements.serviceState.classList.add('offline');
    elements.serviceLabel.textContent = 'yt-dlp nicht bereit';
    showToast(error.message, 'error');
  }
}

elements.form.addEventListener('submit', analyze);
elements.pasteButton.addEventListener('click', async () => {
  try {
    elements.urlInput.value = await navigator.clipboard.readText();
    elements.urlInput.focus();
  } catch {
    showToast('Zwischenablage konnte nicht gelesen werden.', 'error');
  }
});
elements.modeButtons.forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));
elements.liveModeButtons.forEach((button) => button.addEventListener('click', () => setLiveMode(button.dataset.liveMode)));
elements.liveClipPresets.addEventListener('click', (event) => {
  const preset = event.target.closest('[data-seconds]');
  if (preset) selectRecentClip(Number(preset.dataset.seconds));
});
elements.closeClip.addEventListener('click', () => elements.clipDialog.close());
elements.clipForm.addEventListener('submit', submitLocalClip);
elements.clearTimes.addEventListener('click', clearClipTimes);
elements.clipStart.addEventListener('input', updateClipControls);
elements.clipEnd.addEventListener('input', updateClipControls);
elements.recordingDuration.addEventListener('input', () => elements.recordingDuration.removeAttribute('aria-invalid'));
elements.embedSubtitles.addEventListener('change', () => {
  elements.subtitleLanguageWrap.hidden = state.mode !== 'video' || !elements.embedSubtitles.checked;
});
elements.downloadButton.addEventListener('click', startDownload);
elements.downloadList.addEventListener('click', (event) => {
  const clipButton = event.target.closest('.clip-job');
  if (clipButton) return openClipDialog(clipButton.dataset.id);
  const stopButton = event.target.closest('.stop-job');
  if (stopButton) return stopRecording(stopButton);
  const removeButton = event.target.closest('.remove-job');
  if (removeButton) removeJob(removeButton.dataset.id);
});

setMode('video');
checkHealth();
refreshJobs();
