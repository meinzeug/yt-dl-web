import { api, escapeHtml, formatBytes, formatElapsed, formatSpeed, parseClientTime, readLiveRange, statusLabel, thumbnailFor } from "./media.js";
import { galaxyAction, galaxyError } from './galaxy.js';
import { t, serverMessage, clipLabel } from './i18n.js';

// The player reads the recorder's local HLS event. Seeking and pausing never
// change the server-side capture or open another connection to the platform.
export function createStudio(state, refreshJobs, removeJob) {
  const panel = document.querySelector('#studio');
  const el = (name) => document.getElementById('studio-' + name);
  const video = el('video');
  const start = el('in');
  const end = el('out');
  const seek = el('seek');
  const track = el('track');
  const inHandle = el('in-handle');
  const outHandle = el('out-handle');
  const presets = [...panel.querySelectorAll('[data-last]')];
  const overlays = panel.querySelector('.studio-overlays');
  const ticks = panel.querySelectorAll('.studio-ticks span');
  let job = null;
  let hls = null;
  let source = '';
  let playUntil = null;
  let autoRange = true;
  let available = 0;
  let marks = [];
  let previousExports = '';
  let previousSendButton = '';
  let retryTimer;
  let loadingTimer;
  let levels;
  let failures = 0;
  let exporting = false;

  function feedback(text = '', error = false) {
    el('feedback').dataset.error = String(error);
    el('feedback').textContent = text;
  }

  function showWait(text, failed = false) {
    el('wait').hidden = !text;
    el('wait').querySelector('i').hidden = failed;
    el('message').textContent = text;
    el('retry').hidden = !failed;
    overlays.hidden = Boolean(text);
  }

  function releasePlayer() {
    clearTimeout(retryTimer);
    clearTimeout(loadingTimer);
    levels?.stop();
    levels = null;
    source = '';
    hls?.destroy();
    hls = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  function playbackError() {
    if (!job || !source || retryTimer) return;
    clearTimeout(loadingTimer);
    if (failures++ >= 3) {
      showWait(t('Vorschau nicht verfügbar. Der Aufnahmestatus bleibt oben sichtbar.'), true);
      return;
    }
    showWait(t('Vorschau wird neu verbunden …'));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (job) loadPlayer(job.status === 'complete');
    }, 1800);
  }

  function loadPlayer(finished) {
    releasePlayer();
    retryTimer = null;
    source = finished ? 'mp4' : 'm3u8';
    const url = `/api/downloads/${job.id}/studio/recording.${source}`;
    showWait(finished ? t('Aufnahme wird geladen …') : t('Vorschau wird geladen …'));
    loadingTimer = setTimeout(playbackError, 18_000);
    if (!finished && window.Hls?.isSupported()) {
      hls = new Hls({ enableWorker: false, liveSyncDurationCount: 2, backBufferLength: 30, maxBufferLength: 18 });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) playbackError();
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    } else if (finished || video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
    } else {
      clearTimeout(loadingTimer);
      showWait(t('Dieser Browser unterstützt keine Live-Vorschau. Die Aufnahme läuft weiter.'), true);
      return;
    }
    if (!finished) play();
  }

  function play() {
    video.play().catch((error) => {
      if (error.name === 'NotAllowedError') feedback(t('Starte die Vorschau über die Wiedergabetaste.'));
    });
  }

  function updatePlayer() {
    if (!job) return;
    const playing = !video.paused && !video.ended;
    el('play-icon').setAttribute('d', playing ? 'M6 4h4v16H6ZM14 4h4v16h-4Z' : 'M6 4v16l13-8Z');
    el('play').setAttribute('aria-label', playing ? t('Vorschau pausieren') : t('Vorschau abspielen'));
    const edge = playing && source === 'm3u8' && video.currentTime >= liveEdge() - 1.5;
    el('edge').dataset.edge = el('view').dataset.edge = String(edge);
    el('view').textContent = !playing ? t('Pause') : edge ? 'Live' : t('Wiedergabe');
    el('position').textContent = formatElapsed(video.currentTime);
    seek.value = video.currentTime;
    seek.setAttribute('aria-valuetext', formatElapsed(video.currentTime));
    if (playUntil !== null && video.currentTime >= playUntil) {
      video.pause();
      audition(null);
    }
  }

  function liveEdge() {
    if (Number.isFinite(hls?.liveSyncPosition)) return hls.liveSyncPosition;
    return video.seekable.length ? Math.max(0, video.seekable.end(video.seekable.length - 1) - 1) : available;
  }

  function jump(seconds) {
    if (!video.readyState) return;
    audition(null);
    video.currentTime = Math.max(0, Math.min(seconds, available));
    updatePlayer();
  }

  function togglePlay() {
    if (!job || !video.readyState) return;
    if (video.paused) play();
    else video.pause();
  }

  function audition(until) {
    playUntil = until;
    el('audition').querySelector('span').textContent = until === null ? t('Auswahl abspielen') : t('Vorschau beenden');
  }

  function updateVolume() {
    const muted = video.muted || !video.volume;
    el('volume').value = muted ? 0 : video.volume;
    el('mute').title = muted ? t('Ton einschalten') : t('Ton ausschalten');
    el('mute').setAttribute('aria-label', el('mute').title);
    el('sound-icon').setAttribute('d', muted ? 'm16 10 5 5m0-5-5 5' : 'M16 8q4 4 0 8m3-11q7 7 0 14');
  }

  // Tap only the local player's audio. No microphone or platform request.
  function monitorAudio() {
    if (levels || !video.captureStream || !window.AudioContext || !video.readyState) return;
    let stream;
    try { stream = video.captureStream(); } catch { return; }
    stream.getVideoTracks().forEach((track) => track.stop());
    const [audio] = stream.getAudioTracks();
    if (!audio) return;
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(new MediaStream([audio])).connect(analyser);
    const pcm = new Float32Array(analyser.fftSize);
    const level = el('level');
    const timer = setInterval(() => {
      level.hidden = context.state !== 'running';
      if (level.hidden) return;
      analyser.getFloatTimeDomainData(pcm);
      let peak = 0;
      if (!video.paused) for (const n of pcm) peak = Math.max(peak, Math.abs(n));
      const db = Math.max(-60, Math.round(20 * Math.log10(peak)));
      level.querySelector('meter').value = db;
      level.querySelector('span').textContent = db === -60 ? '−∞ dB' : db + ' dB';
    }, 100);
    levels = { context, stop() {
      clearInterval(timer);
      level.hidden = true;
      audio.stop();
      context.close();
    } };
  }

  function drawSelection() {
    const from = parseClientTime(start.value);
    const to = parseClientTime(end.value);
    const valid = Number.isSafeInteger(from) && Number.isSafeInteger(to) && to > from && to <= available;
    el('duration').textContent = valid ? formatElapsed(to - from) : '—';
    el('selection').hidden = !valid;
    inHandle.hidden = outHandle.hidden = !valid;
    inHandle.disabled = outHandle.disabled = !valid;
    if (valid) {
      track.style.setProperty('--from', (100 * from / available) + '%');
      track.style.setProperty('--to', (100 * to / available) + '%');
      setHandleValues(inHandle, from, 0, to - 1);
      setHandleValues(outHandle, to, from + 1, available);
    }
    el('audition').disabled = !valid || !video.readyState;
    el('export').disabled = exporting || !available || !['recording', 'complete'].includes(job.status);
  }

  function setHandleValues(handle, seconds, min, max) {
    handle.dataset.align = seconds > available / 2 ? 'right' : 'left';
    handle.setAttribute('aria-valuemin', min);
    handle.setAttribute('aria-valuemax', max);
    handle.setAttribute('aria-valuenow', seconds);
    handle.setAttribute('aria-valuetext', formatElapsed(seconds));
  }

  function bindHandle(handle, field) {
    const value = (key) => Number(handle.getAttribute('aria-value' + key));
    function move(seconds) {
      const next = Math.max(value('min'), Math.min(value('max'), Math.round(seconds)));
      if (next === value('now')) return;
      field.value = formatElapsed(next);
      editSelection();
    }

    // Both handles sit outside the selection so a one-second clip stays editable.
    // Keep the grab offset to avoid a jump when the pointer first moves.
    let offset;
    handle.onpointerdown = (event) => {
      if (!event.isPrimary || event.button !== 0 || !available) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      const rect = track.getBoundingClientRect();
      offset = event.clientX - rect.left - rect.width * value('now') / available;
      editSelection();
    };
    handle.onpointermove = (event) => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      const rect = track.getBoundingClientRect();
      move((event.clientX - rect.left - offset) / rect.width * available);
    };
    handle.onkeydown = (event) => {
      const step = event.shiftKey ? 5 : 1;
      const now = value('now');
      const keys = {
        ArrowLeft: now - step, ArrowDown: now - step,
        ArrowRight: now + step, ArrowUp: now + step,
        PageDown: now - 10, PageUp: now + 10,
        Home: value('min'), End: value('max')
      };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      move(keys[event.key]);
    };
  }

  function recent(seconds) {
    start.value = formatElapsed(Math.max(0, available - seconds));
    end.value = formatElapsed(available);
    drawSelection();
  }

  function editSelection() {
    autoRange = false;
    audition(null);
    feedback();
    drawSelection();
    saveEdit();
  }

  function setPoint(input) {
    if (!available) return;
    const time = input === start ? Math.floor(video.currentTime) : Math.ceil(video.currentTime);
    input.value = formatElapsed(Math.min(time, available));
    editSelection();
  }

  function saveEdit() {
    try {
      sessionStorage.setItem('studio-' + job.id, JSON.stringify({
        marks, range: autoRange ? null : [start.value, end.value]
      }));
    } catch { /* The editor also works without session storage. */ }
  }

  function drawMarks() {
    el('markers').replaceChildren();
    el('pins').replaceChildren();
    for (const [index, time] of marks.entries()) {
      const pin = document.createElement('i');
      pin.style.left = (100 * time / Math.max(available, 1)) + '%';
      el('pins').append(pin);
      const group = document.createElement('div');
      const go = document.createElement('button');
      go.textContent = t('Marke {index} · {time}', { index: index + 1, time: formatElapsed(time) });
      go.onclick = () => jump(time);
      const remove = document.createElement('button');
      remove.textContent = '×';
      remove.setAttribute('aria-label', t('Marke {index} entfernen', { index: index + 1 }));
      remove.onclick = () => {
        marks.splice(index, 1);
        drawMarks();
        saveEdit();
      };
      group.append(go, remove);
      el('markers').append(group);
    }
  }

  function addMark() {
    if (!video.readyState) return;
    const time = Math.floor(video.currentTime);
    if (!marks.includes(time)) {
      marks.push(time);
      drawMarks();
      saveEdit();
    }
  }

  function updateTimeline() {
    if (!job) return;
    // Only closed HLS segments can be played or exported while recording.
    const duration = !video.readyState ? (el('retry').hidden ? 0 : job.elapsedSeconds)
      : Number.isFinite(video.duration) ? video.duration : job.elapsedSeconds;
    const length = source === 'mp4' ? job.elapsedSeconds : Math.min(job.elapsedSeconds, Math.floor(duration + 0.001));
    if (available !== length) {
      available = length;
      seek.max = Math.max(1, available);
      if (autoRange) recent(30);
      ticks.forEach((tick, index) => { tick.textContent = formatElapsed(available * index / (ticks.length - 1)); });
      [...el('pins').children].forEach((pin, index) => {
        pin.style.left = Math.min(100, 100 * marks[index] / Math.max(available, 1)) + '%';
      });
    }
    const waiting = !video.readyState;
    for (const button of ['play', 'rewind', 'edge', 'set-in', 'set-out', 'mark', 'seek']) el(button).disabled = waiting;
    for (const button of presets) button.disabled = available <= 0;
    drawSelection();
    updatePlayer();
  }

  function showClips(jobs) {
    const clips = jobs.filter((clip) => clip.sourceJobId === job.id);
    const signature = clips.map((clip) => clip.id + clip.status + galaxyAction(clip) + galaxyError(clip)).join();
    if (signature === previousExports) return;
    previousExports = signature;
    el('count').textContent = clips.length;
    el('exports').innerHTML = clips.length ? clips.map((clip) => `
      <div class="studio-clip">
        <div><strong>${escapeHtml(clipLabel(clip.clipLabel))}</strong>
          <small>${escapeHtml(serverMessage(clip.error) || (clip.downloadUrl ? 'MP4 · ' + formatBytes(clip.size) : statusLabel(clip.status)))}</small>
        </div>
        ${clip.downloadUrl ? `<a href="${clip.downloadUrl}" download>${t('Speichern')}</a>${galaxyAction(clip)}` : ''}
        ${galaxyError(clip) ? `<small role="alert">${escapeHtml(galaxyError(clip))}</small>` : ''}
      </div>`).join('') : `<p>${t('Hier erscheinen deine exportierten Ausschnitte.')}</p>`;
  }

  async function exportClip() {
    const id = job.id;
    try {
      const range = readLiveRange(start, end, available);
      exporting = true;
      drawSelection();
      feedback(t('Ausschnitt wird exportiert …'));
      await api(`/api/downloads/${id}/clip`, { method: 'POST', body: JSON.stringify(range) });
      if (job?.id === id) feedback(t('Der Export erscheint unter „Meine Clips“.'));
      await refreshJobs();
    } catch (error) {
      if (job?.id === id) feedback(error.message, true);
    } finally {
      exporting = false;
      if (job) drawSelection();
    }
  }

  function sync(jobs) {
    if (!job) {
      const id = location.hash.match(/^#studio\/([\w-]+)$/)?.[1];
      if (id) open(jobs.find((item) => item.id === id));
      return;
    }
    const next = jobs.find((item) => item.id === job.id);
    if (!next) return panel.close();
    job = next;
    const finished = job.status === 'complete';
    const running = ['starting', 'recording'].includes(job.status);
    panel.dataset.phase = job.status;
    el('time').textContent = formatElapsed(job.elapsedSeconds);
    el('speed').hidden = job.status !== 'recording';
    el('speed').textContent = formatSpeed(job.speed);
    el('status').textContent = ({ starting: t('Verbindet'), recording: 'REC', stopping: t('Stoppt'),
      processing: t('Speichert'), complete: t('Gespeichert'), error: t('Fehler') })[job.status] || statusLabel(job.status);
    el('details').textContent = [t(job.formatLabel), formatBytes(job.size),
      job.recordingDuration ? 'Limit ' + formatElapsed(job.recordingDuration) : null].filter(Boolean).join(' · ');
    el('stop').hidden = el('cancel').hidden = !running;
    el('save').hidden = !finished;
    if (finished) el('save').href = job.downloadUrl;
    const sendButton = galaxyAction(job);
    if (sendButton !== previousSendButton) {
      previousSendButton = sendButton;
      el('galaxy').hidden = !sendButton;
      el('galaxy').innerHTML = sendButton;
    }
    el('send-error').hidden = !galaxyError(job);
    el('send-error').textContent = galaxyError(job);
    el('edge').hidden = finished;
    el('hint').hidden = !running;
    el('alert').hidden = !job.warning && !job.error;
    el('alert').textContent = serverMessage(job.error || job.warning || '');
    if (job.status === 'error') {
      releasePlayer();
      showWait(t('Aufnahme nicht verfügbar.'));
      el('wait').querySelector('i').hidden = true;
    } else if (finished && source !== 'mp4') {
      audition(null);
      loadPlayer(true);
    } else if (job.status === 'recording' && job.size && !source) {
      loadPlayer(false);
    } else if (!source) {
      showWait(running ? t('Warte auf die ersten Videodaten …') : t('Aufnahme wird gespeichert …'));
    }
    updateTimeline();
    showClips(jobs);
  }

  function open(recording) {
    if (!recording?.live || panel.open) return;
    job = recording;
    previousExports = null;
    failures = 0;
    available = -1;
    let edit;
    try { edit = JSON.parse(sessionStorage.getItem('studio-' + job.id)); } catch {}
    marks = edit?.marks || [];
    autoRange = !edit?.range;
    [start.value, end.value] = edit?.range || ['00:00:00', '00:00:00'];
    el('title').textContent = el('title').title = job.title;
    const platform = job.url ? new URL(job.url).hostname.replace(/^(www|m)\./, '') : t('Lokale Aufnahme');
    el('channel').textContent = job.uploader || platform;
    el('stop').disabled = el('cancel').disabled = false;
    el('resolution').textContent = '';
    const poster = thumbnailFor(job, state.blockYouTubeImages);
    if (poster) video.poster = poster;
    else video.removeAttribute('poster');
    video.muted = true;
    updateVolume();
    feedback();
    audition(null);
    panel.showModal();
    panel.scrollTop = 0;
    history.replaceState(null, '', '#studio/' + job.id);
    sync(state.jobs);
    drawMarks();
  }

  panel.addEventListener('close', () => {
    job = null;
    previousSendButton = '';
    el('galaxy').replaceChildren();
    el('galaxy').hidden = true;
    el('exports').replaceChildren();
    releasePlayer();
    video.removeAttribute('poster');
    history.replaceState(null, '', location.pathname + location.search);
  });
  el('back').onclick = () => panel.close();
  el('cancel').onclick = async () => {
    const id = job.id;
    el('stop').disabled = el('cancel').disabled = true;
    const error = await removeJob(id);
    if (job?.id === id) {
      el('stop').disabled = el('cancel').disabled = false;
      if (error) feedback(error, true);
    }
  };
  el('stop').onclick = async () => {
    const id = job.id;
    el('stop').disabled = el('cancel').disabled = true;
    hls?.stopLoad();
    try {
      await api(`/api/downloads/${id}/stop`, { method: 'POST' });
      await refreshJobs();
    } catch (error) {
      if (job?.id === id) {
        hls?.startLoad();
        el('stop').disabled = el('cancel').disabled = false;
        feedback(error.message, true);
      }
    }
  };
  el('retry').onclick = () => {
    failures = 0;
    loadPlayer(job.status === 'complete');
  };
  video.addEventListener('loadeddata', () => {
    if (!job) return;
    clearTimeout(loadingTimer);
    failures = 0;
    el('resolution').textContent = `${video.videoWidth} × ${video.videoHeight}`;
    showWait('');
    updateTimeline();
  });
  video.addEventListener('playing', monitorAudio);
  panel.addEventListener('pointerdown', () => {
    if (levels?.context.state === 'suspended') levels.context.resume();
  });
  video.addEventListener('durationchange', updateTimeline);
  for (const event of ['timeupdate', 'pause', 'play']) video.addEventListener(event, updatePlayer);
  video.addEventListener('error', playbackError);
  video.addEventListener('volumechange', updateVolume);
  video.onclick = el('play').onclick = togglePlay;
  el('rewind').onclick = () => jump(video.currentTime - 10);
  el('edge').onclick = () => { jump(liveEdge()); play(); };
  el('mute').onclick = () => {
    if (video.volume === 0) video.volume = 1;
    video.muted = !video.muted;
  };
  el('volume').oninput = () => {
    video.volume = Number(el('volume').value);
    video.muted = video.volume === 0;
  };
  el('full').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (el('monitor').requestFullscreen) await el('monitor').requestFullscreen();
      else video.webkitEnterFullscreen();
    } catch { feedback(t('Vollbild ist hier nicht verfügbar.'), true); }
  };
  seek.oninput = () => jump(Number(seek.value));
  bindHandle(inHandle, start);
  bindHandle(outHandle, end);
  for (const input of [start, end]) input.oninput = editSelection;
  for (const button of presets) button.onclick = () => { recent(Number(button.dataset.last)); editSelection(); };
  el('set-in').onclick = () => setPoint(start);
  el('set-out').onclick = () => setPoint(end);
  el('export').onclick = exportClip;
  el('mark').onclick = addMark;
  el('audition').onclick = () => {
    if (playUntil !== null) {
      audition(null);
      video.pause();
    } else {
      jump(parseClientTime(start.value));
      audition(parseClientTime(end.value));
      play();
    }
  };
  panel.addEventListener('keydown', (event) => {
    if (event.target.matches('input') || event.ctrlKey || event.altKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key === 'i') setPoint(start);
    else if (key === 'o') setPoint(end);
    else if (key === 'm') addMark();
    else if (key === ' ' && !event.target.matches('button, a')) togglePlay();
    else if (key === 'arrowleft' || key === 'arrowright') jump(video.currentTime + (key === 'arrowleft' ? -5 : 5));
    else return;
    event.preventDefault();
  });
  return { open, sync };
}
