import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaEnvironment, mediaProxy } from './media-proxy.js';

let binary;

// Compile locally without downloading tools. The source hash prevents an old
// guard being reused after updates. Never start a downloader if this fails.
export function guardBinary() {
  if (binary) return binary;
  const source = fileURLToPath(new URL('./proxy-guard.c', import.meta.url));
  const version = createHash('sha256').update(readFileSync(source)).digest('hex').slice(0, 20);
  const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'yt-dl-web');
  const target = join(dir, 'proxy-guard-' + process.arch + '-' + version);
  if (!existsSync(target)) {
    const temp = join(dir, randomUUID() + '.tmp');
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      execFileSync('cc', ['-O2', '-std=gnu11', source, '-o', temp], { stdio: 'ignore', timeout: 30_000 });
      renameSync(temp, target);
    } catch {
      try { unlinkSync(temp); } catch { /* Compiler did not write an output. */ }
      throw new Error('Der Netzwerkschutz konnte nicht erstellt werden. Bitte Linux und den C-Compiler prüfen.');
    }
  }
  binary = target;
  return target;
}

export function spawnMedia(command, args, options = {}) {
  const settings = { detached: process.platform !== 'win32', ...options, env: mediaEnvironment() };
  const proxy = mediaProxy();
  const local = (args.length === 2 && args[0] === '--ignore-config' && args[1] === '--version')
    || (args.length === 2 && args[0] === '-I' && args[1] === fileURLToPath(new URL('./profile_cookies.py', import.meta.url)))
    || (command === 'ffmpeg' && args[0] === '-protocol_whitelist' && args[1] === 'file,crypto,data');
  if (proxy === null && !local) throw new Error('Bitte wähle zuerst einen Internetzugang in den Einstellungen.');
  if (proxy) return spawn(guardBinary(), [new URL(proxy).port || '80', command, ...args], settings);
  return spawn(command, args, settings);
}


// Keep the entire process group on the same route until the last pipe closes.
export function signalMedia(child, signal) {
  if (!child?.pid) return;
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

export function terminateMedia(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  signalMedia(child, 'SIGTERM');
  const timer = setTimeout(() => signalMedia(child, 'SIGKILL'), 2_000);
  timer.unref();
  child.once('close', () => clearTimeout(timer));
}
