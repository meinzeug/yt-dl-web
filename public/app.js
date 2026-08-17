const state = {
  media: null,
  mode: 'video',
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
  previewImage: document.querySelector('#preview-image'),
  previewDuration: document.querySelector('#preview-duration'),
  previewSource: document.querySelector('#preview-source'),
  previewTitle: document.querySelector('#preview-title'),
  previewUploader: document.querySelector('#preview-uploader'),
  previewType: document.querySelector('#preview-type'),
  modeButtons: [...document.querySelectorAll('.mode-button')],
  videoOptions: document.querySelector('#video-options'),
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

function statusLabel(status) {
  return {
    queued: 'Wartet',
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
  if (media.thumbnail) elements.previewImage.src = media.thumbnail;
  else elements.previewImage.removeAttribute('src');
  elements.previewImage.alt = media.thumbnail ? `Vorschaubild zu ${media.title}` : '';
  elements.previewDuration.textContent = media.durationLabel || '—';
  elements.previewDuration.hidden = !media.durationLabel;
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
  const url = elements.urlInput.value.trim();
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
  const clipValidation = validateClipRange();
  if (!clipValidation.valid) {
    showToast(clipValidation.message, 'error');
    return;
  }
  elements.downloadButton.disabled = true;

  try {
    const job = await api('/api/downloads', {
      method: 'POST',
      body: JSON.stringify({
        url: state.media.url,
        title: state.media.title,
        thumbnail: state.media.thumbnail,
        extractor: state.media.extractor,
        authSession: state.media.authSession,
        mode: state.mode,
        quality: elements.qualitySelect.value,
        audioFormat: elements.audioSelect.value,
        clipStart: elements.clipStart.value,
        clipEnd: elements.clipEnd.value,
        preciseCut: elements.preciseCut.checked,
        embedMetadata: elements.embedMetadata.checked,
        embedThumbnail: elements.embedThumbnail.checked,
        embedSubtitles: state.mode === 'video' && elements.embedSubtitles.checked,
        subtitleLanguage: elements.subtitleLanguage.value,
        removeSponsors: elements.removeSponsors.checked
      })
    });
    state.jobs = [job, ...state.jobs.filter((item) => item.id !== job.id)];
    renderJobs();
    showToast('Download wurde zur Warteschlange hinzugefügt.');
    document.querySelector('#downloads-heading').scrollIntoView({ behavior: 'smooth', block: 'start' });
    ensurePolling();
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    elements.downloadButton.disabled = false;
  }
}

function actionButton(job) {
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
  return div.innerHTML;
}

function renderJobs() {
  const active = state.jobs.filter((job) => ['queued', 'downloading', 'processing'].includes(job.status)).length;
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
    const percent = Math.round(job.progress || 0);
    const progress = job.status === 'error' ? 100 : percent;
    const indeterminate = ['downloading', 'processing'].includes(job.status) && percent === 0;
    return `
      <article class="download-item" data-status="${job.status}">
        ${job.thumbnail
          ? `<img class="item-thumb" src="${escapeHtml(job.thumbnail)}" alt="">`
          : '<div class="item-thumb"></div>'}
        <div class="item-main">
          <h3 class="item-title" title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</h3>
          <div class="item-meta">
            <span class="status-pill ${job.status}">${statusLabel(job.status)}</span>
            <span>${job.mode === 'audio' ? 'Audio' : 'Video'} · ${escapeHtml(job.formatLabel)}${job.clipLabel ? ` · Clip ${escapeHtml(job.clipLabel)}` : ''}</span>
          </div>
        </div>
        <div class="item-progress">
          <div class="progress-label"><span title="${escapeHtml(job.error || '')}">${escapeHtml(jobDetail(job))}</span><strong>${indeterminate ? 'AKTIV' : `${percent}%`}</strong></div>
          <progress class="progress-track" max="100" ${indeterminate ? '' : `value="${progress}"`} aria-label="${indeterminate ? 'Download läuft' : `${percent} Prozent`}"></progress>
        </div>
        <div class="item-actions">
          ${actionButton(job)}
          <button class="item-button remove-job" type="button" data-id="${job.id}" title="${job.status === 'complete' ? 'Entfernen' : 'Abbrechen'}" aria-label="Download ${job.status === 'complete' ? 'entfernen' : 'abbrechen'}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
          </button>
        </div>
      </article>`;
  }).join('');
}

async function removeJob(id) {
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
    state.jobs = await api('/api/downloads');
    renderJobs();
    const hasActive = state.jobs.some((job) => ['queued', 'downloading', 'processing'].includes(job.status));
    if (!hasActive && state.polling) {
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
elements.clearTimes.addEventListener('click', clearClipTimes);
elements.clipStart.addEventListener('input', updateClipControls);
elements.clipEnd.addEventListener('input', updateClipControls);
elements.embedSubtitles.addEventListener('change', () => {
  elements.subtitleLanguageWrap.hidden = state.mode !== 'video' || !elements.embedSubtitles.checked;
});
elements.downloadButton.addEventListener('click', startDownload);
elements.downloadList.addEventListener('click', (event) => {
  const removeButton = event.target.closest('.remove-job');
  if (removeButton) removeJob(removeButton.dataset.id);
});

setMode('video');
Promise.all([checkHealth(), refreshJobs()]).then(() => {
  if (state.jobs.some((job) => ['queued', 'downloading', 'processing'].includes(job.status))) {
    ensurePolling();
  }
});
