import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync, mkdirSync, rmdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const HOUR = 3_600_000;
const LIMIT = 20;
const REASONS = {
  limit: 'Das lokale Stundenlimit für YouTube ist erreicht.',
  blocked: 'YouTube meldet zu viele Anfragen oder verlangt eine Bot-Prüfung.',
  denied: 'YouTube verweigert den Zugriff. Pull wartet vorsorglich.'
};

export function isYouTubeUrl(url) {
  const host = new URL(url).hostname.toLowerCase().replace(/\.+$/, '');
  return /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|googlevideo\.com|youtube\.googleapis\.com|youtubei\.googleapis\.com|youtubeeducation\.com)$/.test(host);
}

// Keep only the class of the error. Downloader diagnostics can contain signed URLs.
export function restriction(message) {
  if (/\bhttp(?: error| status)?[ :]+429\b|\b429 too many|too many requests|rate[- ]limit(?:ed|ing| exceeded| reached)|not a bot|kein (?:roboter|bot)|unusual traffic|ungewöhnliche[rn]? (?:zugriffe|datenverkehr)/i.test(message)) return 'blocked';
  if (/\b(?:http(?: error)?[ :]+403|403 forbidden)\b|this content (?:isn['’]t|is not) available|dieser inhalt ist nicht verfügbar/i.test(message)) return 'denied';
  return null;
}

export class YouTubePause extends Error {
  constructor(status) {
    const until = new Date(status.pausedUntil).toLocaleString('de-DE', {
      dateStyle: 'short', timeStyle: 'medium'
    });
    super(`${status.reason} YouTube-Pause bis ${until} Uhr. Bitte danach erneut versuchen.`);
    this.status = status;
  }
}

// A start is one analysis or a new transfer, not every HTTP request in a stream.
// One shared rolling window per library, including separate Pull processes.
export class YouTubeGuard {
  constructor(root, { intervalMs = 10_000, now = Date.now, sleep = delay } = {}) {
    this.file = path.join(root, '.pull-youtube.json');
    this.intervalMs = intervalMs;
    this.now = now;
    this.sleep = sleep;
    this.active = new Set();
  }

  read() {
    try {
      const state = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!Array.isArray(state.starts) || !state.starts.every(Number.isSafeInteger)
          || !Number.isSafeInteger(state.until) || ![null, 'blocked', 'denied'].includes(state.reason)) {
        throw new Error('Ungültiger Schutzstatus');
      }
      state.starts = state.starts.filter(time => time > this.now() - HOUR);
      return state;
    } catch (error) {
      if (error.code === 'ENOENT') return { starts: [], until: 0, reason: null };
      throw new Error('YouTube-Schutzstatus nicht lesbar. Bitte das Download-Verzeichnis prüfen.', { cause: error });
    }
  }

  status(state = this.read()) {
    const limitUntil = state.starts.length >= LIMIT ? state.starts[0] + HOUR : 0;
    const until = Math.max(state.until, limitUntil);
    const paused = until > this.now();
    return {
      pausedUntil: paused ? new Date(until).toISOString() : null,
      reason: paused ? REASONS[limitUntil > state.until ? 'limit' : state.reason] : null,
      minIntervalSeconds: this.intervalMs / 1000, hourlyLimit: LIMIT,
      hourlyRemaining: Math.max(0, LIMIT - state.starts.length), active: this.active.size > 0
    };
  }

  check(state) {
    const status = this.status(state);
    if (status.pausedUntil) throw new YouTubePause(status);
  }

  // The lock spans only the synchronous read/modify/rename, never a network call.
  async update(edit) {
    const lock = this.file + '.lock';
    for (let attempt = 0; ; attempt++) {
      try {
        mkdirSync(lock, { mode: 0o700 });
        break;
      } catch (error) {
        if (error.code !== 'EEXIST' || attempt >= 40) {
          throw new Error('YouTube-Schutzstatus nicht beschreibbar. Es wird kein neuer Abruf gestartet.', { cause: error });
        }
        // A killed process may have left an empty lock directory behind.
        if (attempt === 0 && Date.now() - statSync(lock, { throwIfNoEntry: false })?.mtimeMs > 60_000) {
          try { rmdirSync(lock); } catch { /* Another process recovered it. */ }
        }
        await delay(25);
      }
    }
    try {
      const state = this.read();
      const wait = edit(state);
      if (wait > 0) return wait;
      const tmp = this.file + '.' + randomUUID() + '.tmp';
      writeFileSync(tmp, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(tmp, this.file);
      return 0;
    } finally {
      rmdirSync(lock);
    }
  }

  async pause(reason) {
    const until = this.now() + (reason === 'blocked' ? 6 * HOUR : HOUR / 2);
    await this.update(state => {
      if (until > state.until) Object.assign(state, { until, reason });
    });
    return new YouTubePause(this.status());
  }

  async run(kind, task, signal) {
    this.check();
    if (this.active.has(kind)) {
      throw new Error('Eine YouTube-Anfrage läuft bereits. Bitte warte, bis sie abgeschlossen ist.');
    }
    this.active.add(kind);
    try {
      for (;;) {
        const wait = await this.update(state => {
          signal?.throwIfAborted();
          this.check(state);
          const now = this.now();
          const last = state.starts.at(-1);
          if (last !== undefined && last + this.intervalMs > now) return last + this.intervalMs - now;
          state.starts.push(now);
        });
        if (!wait) break;
        await this.sleep(wait, undefined, { signal });
      }
      signal?.throwIfAborted();
      try {
        return await task();
      } catch (error) {
        if (error instanceof YouTubePause || error.name === 'AbortError') throw error;
        const reason = error.youtubeRestriction || error.cause?.youtubeRestriction || restriction(error.message);
        if (reason) throw await this.pause(reason);
        throw error;
      }
    } finally {
      this.active.delete(kind);
    }
  }
}
