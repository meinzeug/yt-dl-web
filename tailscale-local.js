import { execFile } from 'node:child_process';
import { readdir, readFile, readlink, lstat } from 'node:fs/promises';
import { basename, isAbsolute, normalize } from 'node:path';
import { promisify } from 'node:util';
import { validPort } from './media-proxy.js';

const execute = promisify(execFile);

export function validSocketPath(path) {
  return isAbsolute(path) && normalize(path) === path && !/[\x00-\x1f]/.test(path)
    && Buffer.byteLength(path) <= 107;
}

// Taildrop needs only the local API. Using a daemon as an internet route
// additionally requires a verified loopback HTTP listener.
export function processOptions(argv, { requireProxy = true } = {}) {
  function flag(name) {
    const key = '--' + name;
    const index = argv.findIndex(item => item === key || item.startsWith(key + '='));
    if (index < 0) return '';
    return argv[index] === key ? argv[index + 1] || '' : argv[index].slice(key.length + 1);
  }
  const socketPath = flag('socket');
  if (flag('tun') !== 'userspace-networking' || !validSocketPath(socketPath)) return null;
  if (!requireProxy) return { socketPath };
  const match = /^(?:127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(flag('outbound-http-proxy-listen'));
  const proxyPort = Number(match?.[1]);
  if (!validPort(proxyPort) || proxyPort === 17853) return null;
  return { socketPath, proxyPort };
}

// The name returned by pgrep is only a hint. Match the executable, owner,
// namespaces and open listening descriptors before contacting a local API.
export async function inspectDaemon(root, options) {
  const [exe, command, processDir] = await Promise.all([
    readlink(root + '/exe'), readFile(root + '/cmdline', 'utf8'), lstat(root)
  ]);
  if (basename(exe) !== 'tailscaled' || processDir.uid !== process.getuid()) return null;
  const config = processOptions(command.split('\0'), options);
  if (!config) return null;
  const { socketPath, proxyPort } = config;
  const socket = await lstat(socketPath);
  if (socket.uid !== process.getuid() || !socket.isSocket()) return null;
  if (await readlink(root + '/ns/net') !== await readlink('/proc/self/ns/net')) return null;
  const daemonSocket = await lstat(root + '/root' + socketPath);
  if (daemonSocket.dev !== socket.dev || daemonSocket.ino !== socket.ino) return null;
  const [fds, unix] = await Promise.all([readdir(root + '/fd'), readFile(root + '/net/unix', 'utf8')]);
  const owned = new Set(await Promise.all(fds.map(fd => readlink(root + '/fd/' + fd).catch(() => ''))));
  const owns = inode => owned.has('socket:[' + inode + ']');
  const rows = table => table.trim().split('\n').map(line => line.trim().split(/\s+/));
  const listeners = rows(unix).filter(row => row[3] === '00010000' && row[4] === '0001'
    && row.slice(7).join(' ') === socketPath);
  if (listeners.length !== 1 || !owns(listeners[0][6])) return null;
  if (proxyPort) {
    const address = '0100007F:' + proxyPort.toString(16).padStart(4, '0').toUpperCase();
    const tcp = await readFile(root + '/net/tcp', 'utf8');
    if (!rows(tcp).some(row => row[1] === address && row[3] === '0A' && owns(row[9]))) return null;
  }
  return { ...config, device: socket.dev, inode: socket.ino };
}

export async function listLocalDaemons({ requireProxy = false } = {}) {
  if (process.platform !== 'linux') return [];
  let stdout;
  try {
    ({ stdout } = await execute('pgrep', ['-u', String(process.getuid()), '-x', 'tailscaled'],
      { timeout: 2_000, maxBuffer: 4096 }));
  } catch { return []; }
  const ids = stdout.trim().split('\n').filter(id => /^\d+$/.test(id));
  const daemons = await Promise.all(ids.map(pid => inspectDaemon('/proc/' + pid, { requireProxy }).catch(() => null)));
  return daemons.filter(Boolean);
}
