import { closeSync, constants, existsSync, linkSync, lstatSync, openSync, readSync, renameSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnMedia, terminateMedia } from './media-process.js';

const project = dirname(fileURLToPath(import.meta.url));
const helper = join(project, 'profile_cookies.py');
const sources = {
  youtube: { file: 'youtube-cookies.txt', env: 'PULL_YOUTUBE_COOKIES', marker: 'YouTube' },
  other: { file: 'cookies.txt', env: 'YTDLP_COOKIES', marker: 'Other' }
};
export function cookiePath(group) {
  const { env, file } = sources[group];
  return resolve(process.env[env] || join(project, file));
}

const protectedFile = 'Pull ersetzt keine eigene Cookie-Datei. Deine bisherige Datei bleibt erhalten.';
const exportError = 'Pull konnte das Profil nicht lesen. Schließe den Browser und prüfe, ob yt-dlp in der Python-Umgebung von Pull installiert ist.';

// Only a snapshot created by Pull may be refreshed or removed. Read just the
// identifying header, never cookie values, into Node.
function isSnapshot(path, group) {
  const header = Buffer.from(`# Netscape HTTP Cookie File\n# Pull ${sources[group].marker}\n`);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size <= header.length) return false;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const prefix = Buffer.alloc(header.length);
    return readSync(fd, prefix) === header.length && prefix.equals(header);
  } finally { closeSync(fd); }
}

export function cookieState(group) {
  if (process.env[sources[group].env]) return 'external';
  try { return isSnapshot(cookiePath(group), group) ? 'managed' : 'manual'; }
  catch (error) { return error.code === 'ENOENT' ? 'missing' : 'manual'; }
}

async function exportProfile(group, selector, fd) {
  const python = process.platform === 'win32' ? 'python.exe' : 'python';
  const local = join(project, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', python);
  const command = existsSync(local) ? local : process.platform === 'win32' ? python : 'python3';
  const code = await new Promise((resolve, reject) => {
    const child = spawnMedia(command, ['-I', helper], { stdio: ['pipe', 'ignore', 'ignore', fd] });
    // On large profiles, yt-dlp may need to walk many subdirectories before
    // it finds the browser's cookie store. Keep within the dashboard timeout.
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      terminateMedia(child);
    }, 60_000);
    child.once('error', reject);
    child.once('close', status => { clearTimeout(timer); resolve(timedOut ? 'timeout' : status); });
    child.stdin.on('error', () => {}); // A missing Python interpreter closes the pipe early.
    const colon = selector.indexOf(':');
    child.stdin.end(JSON.stringify([selector.slice(0, colon), selector.slice(colon + 1), group]));
  }).catch(() => { throw new Error(exportError); });
  if (code === 'timeout') throw new Error('Das Lesen des Browserprofils dauert zu lange. Prüfe, ob das Profil entsperrt ist, und versuche es erneut.');
  if (code === 3) throw new Error(group === 'youtube'
    ? 'Keine YouTube-Cookies gefunden. Öffne YouTube im gewählten Profil, melde dich an und versuche es erneut.'
    : 'Keine passenden Cookies gefunden. Melde dich im gewählten Profil bei einer der genannten Plattformen an und versuche es erneut.');
  if (code !== 0) throw new Error(exportError);
}

// Prepare both files before publishing either. A failed export, a busy
// server or a rejected route must leave the previous sign-in sources intact.
export async function syncProfileCookies(changes, { refresh = false, ensureIdle, commit } = {}) {
  const pending = [];
  const rollback = [];
  const temporary = new Set();
  try {
    for (const [group, selector] of Object.entries(changes)) {
      const state = cookieState(group);
      if (state === 'external' || state === 'manual') {
        if (refresh) throw new Error(protectedFile);
        continue;
      }
      if (!selector && state === 'missing') continue;
      const temp = join(project, '.pull-cookies-' + randomUUID());
      if (selector) {
        const fd = openSync(temp, 'wx', 0o600);
        temporary.add(temp);
        try { await exportProfile(group, selector, fd); } finally { closeSync(fd); }
        if (!isSnapshot(temp, group)) throw new Error(exportError);
      }
      pending.push({ group, selector, state, temp });
    }

    ensureIdle?.();
    for (const { group, selector, state, temp } of pending) {
      if (state !== cookieState(group)) throw new Error(protectedFile);
      const file = cookiePath(group);
      if (state === 'managed') {
        const backup = temp + '.bak';
        linkSync(file, backup);
        temporary.add(backup);
        if (selector) {
          renameSync(temp, file);
          temporary.delete(temp);
        } else unlinkSync(file);
        rollback.push(() => {
          temporary.delete(backup);
          renameSync(backup, file);
        });
      } else {
        linkSync(temp, file);
        rollback.push(() => unlinkSync(file));
      }
    }
    commit?.();
  } catch (error) {
    for (const restore of rollback.reverse()) restore();
    throw error;
  } finally {
    for (const path of temporary) unlinkSync(path);
  }
}
