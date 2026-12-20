import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { listLocalDaemons, validSocketPath } from './tailscale-local.js';

const sending = new Set();
const TAILDROP_TARGET_AVAILABLE = 1;
const unavailable = 'Das Galaxy A52 ist für Taildrop nicht erreichbar. Prüfe Tailscale und die Dateifreigabe auf dem Handy.';
const deviceUnavailable = 'Das gewählte Gerät ist für Taildrop nicht erreichbar. Prüfe Tailscale und die Dateifreigabe auf dem Gerät.';
const invalidVideo = 'Nur vollständig gespeicherte Videos können gesendet werden.';
const galaxyFile = name => path.join(homedir(), '.local/share/yt-a52', name);

// Use the same LocalAPI as "tailscale file cp". The daemon resolves the
// stable ID at transfer time. Never connect to a peer URL, name or address.
export async function localApi(socketPath, endpoint, video) {
  const req = request({
    socketPath, path: '/localapi/v0/' + endpoint, agent: false,
    method: video ? 'PUT' : 'GET',
    headers: {
      Host: 'local-tailscaled.sock',
      ...(video && { 'Content-Length': video.size })
    }
  });
  req.setTimeout(video ? 120_000 : 5_000, () => req.destroy());
  const response = once(req, 'response').then(async ([res]) => {
    if (res.statusCode !== 200) {
      res.destroy();
      throw new Error('Taildrop');
    }
    let data = '';
    for await (const chunk of res.setEncoding('utf8')) {
      data += chunk;
      if (data.length > 4_194_304) throw new Error('LocalAPI');
    }
    if (!video) return JSON.parse(data);
  });
  try {
    if (!video) {
      req.end();
      return await response;
    }
    const stream = video.file.createReadStream({ end: video.size - 1 });
    await Promise.all([response, pipeline(stream, req)]);
    if (stream.bytesRead !== video.size) throw new Error('Taildrop');
  } finally {
    req.destroy();
  }
}

function canReceive(peer, self) {
  return typeof peer?.ID === 'string' && /^[\w-]+$/.test(peer.ID) && peer.ID !== self?.ID
    && !peer.Expired && peer.UserID && peer.UserID === self?.UserID
    && peer.TaildropTarget === TAILDROP_TARGET_AVAILABLE && !peer.NoFileSharingReason;
}

async function galaxyTarget() {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (!runtime || !path.isAbsolute(runtime)) throw new Error(unavailable);
  const socketPath = path.join(runtime, 'yt-a52', 'daemon.sock');
  const id = (await readFile(galaxyFile('phone'), 'utf8')).trim();
  if (!/^[\w-]+$/.test(id)) throw new Error(unavailable);
  const status = await localApi(socketPath, 'status');
  const peer = Object.values(status.Peer || {}).find(node => node.ID === id);
  // The gateway already verifies liveness via TSMP when Online is stale.
  if (status.BackendState !== 'Running' || status.ExitNodeStatus?.ID !== id
      || !peer?.ExitNode || peer.OS !== 'android' || !canReceive(peer, status.Self)) {
    throw new Error(unavailable);
  }
  return { socketPath, id };
}

export function displayName(peer) {
  // Never substitute a Tailscale address, account name or full MagicDNS name.
  const host = typeof peer.HostName === 'string' ? peer.HostName.trim() : '';
  const name = host.split('.')[0];
  if (!/^[\p{L}\p{M}\p{N} _.-]+$/u.test(host) || !/\p{L}/u.test(name)
      || name.includes(peer.ID) || name.length > 80) return 'Tailscale';
  return name;
}

async function devicesAt({ socketPath, device, inode }, excluded) {
  if (!validSocketPath(socketPath)) throw new Error('Socket');
  const socket = await lstat(socketPath);
  if (!socket.isSocket() || ![0, process.getuid()].includes(socket.uid)) throw new Error('Socket');
  const discovered = inode !== undefined;
  if (discovered && (device !== socket.dev || inode !== socket.ino)) throw new Error('Socket');
  const status = await localApi(socketPath, 'status');
  const self = status.Self;
  if (status.BackendState !== 'Running' || !self?.UserID
      || (discovered && !/^[\w-]+$/.test(self.ID || ''))) throw new Error('LocalAPI');
  // Preserve existing explicit/system selections. Bind automatically discovered
  // recipients to their own local node as well as the account and remote node.
  const scope = discovered ? self.ID + ':' : '';
  return Object.values(status.Peer || {})
    .filter(peer => peer?.ID !== excluded && canReceive(peer, self))
    .map(peer => ({
      socketPath, device: socket.dev, inode: socket.ino, id: peer.ID, label: displayName(peer),
      value: createHash('sha256').update(`pull:taildrop:${scope}${peer.UserID}:${peer.ID}`).digest('hex')
    }));
}

async function recipients({ systemSocket, discover }) {
  // Explicit choices are exclusive. Losing one must never select a different daemon.
  const exists = name => lstat(galaxyFile(name)).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  if (await exists('phone') || await exists('gateway.py')) {
    const excluded = (await readFile(galaxyFile('phone'), 'utf8')).trim();
    if (!/^[\w-]+$/.test(excluded)) throw new Error('Invalid pin');
    return devicesAt({ socketPath: path.join(process.env.XDG_RUNTIME_DIR || '', 'yt-a52/daemon.sock') }, excluded);
  }
  if (process.env.PULL_TAILSCALE_SOCKET !== undefined) {
    return devicesAt({ socketPath: process.env.PULL_TAILSCALE_SOCKET });
  }
  const [system, additional] = await Promise.all([
    lstat(systemSocket).catch(() => null), discover().catch(() => [])
  ]);
  const sources = additional.filter(item => item.device !== system?.dev || item.inode !== system?.ino);
  if (system) sources.unshift({ socketPath: systemSocket });
  const results = await Promise.all(sources.map(source => devicesAt(source).catch(() => null)));
  if (!results.some(Boolean)) throw new Error('LocalAPI');
  const devices = results.filter(Boolean).flat();
  return [...new Map(devices.map(item => [item.value, item])).values()];
}

async function listTargets(sources) {
  const devices = await recipients(sources).catch(() => { throw new Error('Keine Verbindung zum lokalen Tailscale-Dienst.'); });
  const labels = new Map();
  for (const { label } of devices) labels.set(label, (labels.get(label) || 0) + 1);
  return devices.map(({ value, label }) => ({
    value, label: label === 'Tailscale' || labels.get(label) > 1 ? `${label} · ${value.slice(0, 6)}` : label
  })).sort((a, b) => a.label.localeCompare(b.label));
}

async function resolveTarget(target, sources) {
  if (target === undefined) return galaxyTarget().catch(() => { throw new Error(unavailable); });
  if (typeof target !== 'string' || !/^[a-f0-9]{64}$/.test(target)) throw new Error(deviceUnavailable);
  // Always re-check the current account and permissions immediately before PUT.
  const devices = await recipients(sources).catch(() => []);
  const device = devices.find(item => item.value === target);
  if (!device) throw new Error(deviceUnavailable);
  return device;
}

async function openVideo(job) {
  const directory = path.dirname(job.filePath);
  if (job.status !== 'complete' || job.mode !== 'video' || !path.isAbsolute(job.filePath)
      || path.basename(directory) !== job.id || !(await lstat(directory)).isDirectory()
      || !/\.(?:mp4|m4v|webm|mkv|mov|avi|flv|wmv|mpg|mpeg|3gp|ogv)$/i.test(job.filePath)) {
    throw new Error(invalidVideo);
  }
  const file = await open(job.filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size !== job.size) throw new Error(invalidVideo);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function send(job, target, sources) {
  if (sending.has(job.id)) throw new Error('Dieses Video wird bereits gesendet.');
  sending.add(job.id);
  let file;
  try {
    file = await openVideo(job).catch(() => { throw new Error(invalidVideo); });
    const { socketPath, id, device, inode } = await resolveTarget(target, sources);
    if (inode !== undefined) {
      const current = await lstat(socketPath).catch(() => null);
      if (current?.dev !== device || current?.ino !== inode) throw new Error(deviceUnavailable);
    }
    const name = path.basename(job.filePath).replace(/[\\:*?"<>|\x00-\x1f]/g, '_');
    await localApi(socketPath, 'file-put/' + id + '/' + encodeURIComponent(name), { file, size: job.size })
      .catch(() => {
        throw new Error(target === undefined
          ? 'Taildrop konnte das Video nicht übertragen. Prüfe die Verbindung und den freien Speicher auf dem Galaxy A52.'
          : 'Taildrop konnte das Video nicht übertragen. Prüfe die Verbindung und den freien Speicher auf dem Gerät.');
      });
  } finally {
    sending.delete(job.id);
    await file?.close().catch(() => {});
  }
}

// Only server-side code selects local sources. The web API receives and
// accepts opaque peer keys, never socket paths or process identifiers.
export function createTaildrop({ systemSocket = '/var/run/tailscale/tailscaled.sock', discover = listLocalDaemons } = {}) {
  const sources = { systemSocket, discover };
  return {
    listTransferTargets: () => listTargets(sources),
    checkTransferTarget: async value => { await resolveTarget(value, sources); },
    sendToGalaxy: (job, target) => send(job, target, sources)
  };
}

export const { listTransferTargets, checkTransferTarget, sendToGalaxy } = createTaildrop();
