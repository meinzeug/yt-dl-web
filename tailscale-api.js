import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaFetch } from './media-fetch.js';
import { displayName } from './galaxy-transfer.js';

const endpoint = 'https://api.tailscale.com/api/v2/tailnet/-/';
const badKey = 'Der Tailscale-API-Schlüssel ist ungültig oder nicht lesbar.';
const unavailable = 'Die Tailscale-API ist gerade nicht erreichbar.';
const denied = 'Die Tailscale-API hat den Zugriff verweigert. Prüfe Schlüssel und Berechtigungen.';
const throttled = 'Tailscale begrenzt die Anfragen. Bitte versuche es später erneut.';
const tooSoon = 'Bitte warte, bevor du einen weiteren Einmalschlüssel anforderst.';
const invalidSettings = 'Die Tailscale-Kontoeinstellungen sind beschädigt oder nicht lesbar.';
const cannotStore = 'Die Tailscale-Kontoeinstellungen konnten nicht gespeichert werden.';
const busy = 'Eine Tailscale-Aktion läuft bereits. Bitte warte einen Moment.';
const project = dirname(fileURLToPath(import.meta.url));
const externalFile = () => process.env.PULL_TAILSCALE_API_KEY_FILE || join(homedir(), 'tail.txt');
const identityOf = key => createHash('sha256').update(key).digest('hex');

export class TailscaleError extends Error {
  constructor(message, status = 503) {
    super(message);
    this.status = status;
  }
}

function validKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (key.length > 1024 || !/^tskey-api-[a-zA-Z0-9_-]+$/.test(key)) throw new TailscaleError(badKey, 400);
  return key;
}

function settingsFile() {
  const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'yt-dl-web');
  const file = join(dir, 'tailscale-account.json');
  if (!isAbsolute(dir) || dir === project || dir.startsWith(project + sep) || file === resolve(externalFile())) {
    throw new TailscaleError(invalidSettings, 400);
  }
  return file;
}

async function readPrivateFile(file, managed = false) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > (managed ? 2048 : 1024) || (process.getuid && stat.uid !== process.getuid())
        || (managed && ((stat.mode & 0o077) || stat.nlink !== 1))) throw new Error();
    return await handle.readFile('utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new TailscaleError(managed ? invalidSettings : badKey, 400);
  } finally { await handle?.close().catch(() => {}); }
}

async function externalKey() {
  const value = await readPrivateFile(externalFile());
  return value === null ? null : validKey(value);
}

async function privateDirectory(dir) {
  const folder = await lstat(dir);
  const canonical = await realpath(dir);
  if (!folder.isDirectory() || (folder.mode & 0o022) || (process.getuid && folder.uid !== process.getuid())
      || canonical === project || canonical.startsWith(project + sep)) throw new Error();
  return canonical;
}

// An absent preference preserves existing installations. A corrupt preference
// must never re-enable a previously disconnected external account.
async function selection() {
  const file = settingsFile();
  const raw = await readPrivateFile(file, true);
  if (raw === null) return { source: 'external' };
  try {
    await privateDirectory(dirname(file));
    const data = JSON.parse(raw);
    if (data.version === 1) {
      if (data.source === 'pull') return { source: 'pull', key: validKey(data.key) };
      if (['external', 'none'].includes(data.source) && data.key === undefined) return { source: data.source };
    }
  } catch { /* Do not expose JSON parser excerpts containing a key. */ }
  throw new TailscaleError(invalidSettings, 400);
}

async function readKey() {
  const { source, key } = await selection();
  return source === 'external' ? externalKey() : key;
}

// One atomic replacement changes both the source and its credential. The
// disconnected marker contains no secret and suppresses legacy auto-loading.
async function store(choice) {
  const file = settingsFile();
  const dir = dirname(file);
  const temp = join(dir, '.' + randomUUID() + '.tmp');
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const canonical = await privateDirectory(dir);
    const external = await realpath(externalFile()).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (external === join(canonical, 'tailscale-account.json')) throw new Error();
    await writeFile(temp, JSON.stringify({ version: 1, ...choice }),
      { flag: 'wx', mode: 0o600, flush: true });
    await rename(temp, file);
  } catch (error) {
    if (error.code !== 'EEXIST') await unlink(temp).catch(() => {});
    throw new TailscaleError(cannotStore, 500);
  }
}

function deviceSummary(item) {
  const value = createHash('sha256').update('device:' + item.nodeId).digest('hex');
  const defaults = routes => ['0.0.0.0/0', '::/0'].every(cidr => Array.isArray(routes) && routes.includes(cidr));
  return {
    value, label: /tskey-/i.test(item.hostname) ? 'Tailscale' : displayName({ ID: item.nodeId, HostName: item.hostname }),
    os: typeof item.os === 'string' && !/tskey-/i.test(item.os) && /^[a-z0-9 -]{1,32}$/i.test(item.os) ? item.os : '',
    authorized: item.authorized === true, online: typeof item.connectedToControl === 'boolean' ? item.connectedToControl : null,
    exitCapable: defaults(item.advertisedRoutes), exitApproved: defaults(item.enabledRoutes)
  };
}

export class TailscaleAccount {
  constructor({ fetch = mediaFetch, now = Date.now } = {}) {
    this.fetch = fetch;
    this.now = now;
    this.reset();
    this.pending = null;
    this.busy = false;
    this.retryAt = 0;
    this.enrollAfter = 0;
  }

  reset() {
    this.cached = null;
  }

  async state() {
    const selected = await selection();
    const external = await externalKey().catch(() => null);
    const key = selected.source === 'external' ? external : selected.key;
    return {
      configured: Boolean(key), source: key ? selected.source : 'none', canReconnect: Boolean(external),
      connected: Boolean(key && this.cached?.identity === identityOf(key))
    };
  }

  async #exclusive(task) {
    if (this.busy || this.pending) throw new TailscaleError(busy, 409);
    this.busy = true;
    try { return await task(); } finally { this.busy = false; }
  }

  async connect(withRoute, input) {
    return this.#exclusive(async () => {
      const key = input === undefined ? await externalKey() : validKey(input);
      if (!key) throw new TailscaleError(badKey, 400);
      return withRoute(async () => {
        const result = await this.#devices(key);
        if (input === undefined && await externalKey() !== key) throw new TailscaleError(badKey, 400);
        await store(input === undefined ? { source: 'external' } : { source: 'pull', key });
        this.cached = { identity: identityOf(key), expires: this.now() + 15_000, result };
        return result;
      });
    });
  }

  async disconnect() {
    return this.#exclusive(async () => {
      await store({ source: 'none' });
      this.reset();
      return this.state();
    });
  }

  async call(key, route, body) {
    if (this.now() < this.retryAt) throw new TailscaleError(throttled, 429);
    try {
      const result = await this.fetch(endpoint + route, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64'),
          Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body)
      });
      if (!result.ok) {
        await result.body?.cancel().catch(() => {});
        const status = result.status;
        if (status === 429) {
          const wait = Number(result.headers.get('retry-after')) || 60;
          this.retryAt = this.now() + Math.max(60, wait) * 1000;
          throw new TailscaleError(throttled, 429);
        }
        if ([401, 403].includes(status)) {
          this.retryAt = this.now() + 60_000;
          throw new TailscaleError(denied, 403);
        }
        throw new TailscaleError(unavailable);
      }
      return await result.json();
    } catch (error) {
      if (error instanceof TailscaleError) throw error;
      throw new TailscaleError(unavailable);
    }
  }

  async #devices(key) {
    const data = await this.call(key, 'devices?fields=all');
    if (!Array.isArray(data?.devices)) throw new TailscaleError(unavailable);
    const devices = data.devices.filter(item => item?.nodeId && !item.isExternal).map(deviceSummary);
    return { configured: true, connected: true, devices, canEnroll: true };
  }

  async account(withRoute) {
    if (this.busy) throw new TailscaleError(busy, 409);
    this.pending ??= this.#load(withRoute).finally(() => { this.pending = null; });
    return this.pending;
  }

  async #load(withRoute) {
    const key = await readKey();
    if (!key) return { configured: false, connected: false, devices: [], canEnroll: false };
    const identity = identityOf(key);
    if (this.cached?.identity === identity && this.cached.expires > this.now()) return this.cached.result;
    this.reset();
    return withRoute(async () => {
      const result = await this.#devices(key);
      this.cached = { identity, expires: this.now() + 15_000, result };
      return result;
    });
  }

  async enroll(withRoute) {
    return this.#exclusive(() => this.#issueKey(withRoute));
  }

  async #issueKey(withRoute) {
    const key = await readKey();
    if (!key) throw new TailscaleError(badKey, 400);
    if (this.now() < this.enrollAfter) throw new TailscaleError(tooSoon, 429);
    this.enrollAfter = this.now() + 60_000;
    return withRoute(async () => {
      // Only a new single-use device key can leave this module. The management
      // token stays on the server and is never part of a URL or child command.
      const result = await this.call(key, 'keys', {
        capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: false } } },
        expirySeconds: 600, description: 'Pull-device-enrollment'
      });
      const expires = Date.parse(result?.expires);
      const create = result?.capabilities?.devices?.create;
      if (!/^tskey-auth-[\w-]+$/.test(result?.key) || !Number.isFinite(expires) || expires <= this.now()
          || expires > this.now() + 620_000 || create?.reusable || create?.preauthorized) throw new TailscaleError(unavailable);
      return { key: result.key, expiresAt: new Date(expires).toISOString() };
    });
  }
}
