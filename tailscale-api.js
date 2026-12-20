import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mediaFetch } from './media-fetch.js';
import { displayName } from './galaxy-transfer.js';

const endpoint = 'https://api.tailscale.com/api/v2/tailnet/-/';
const badKey = 'Der Tailscale-API-Schlüssel ist ungültig oder nicht lesbar.';
const unavailable = 'Die Tailscale-API ist gerade nicht erreichbar.';
const denied = 'Die Tailscale-API hat den Zugriff verweigert. Prüfe Schlüssel und Berechtigungen.';
const throttled = 'Tailscale begrenzt die Anfragen. Bitte versuche es später erneut.';
const tooSoon = 'Bitte warte, bevor du einen weiteren Einmalschlüssel anforderst.';

export class TailscaleError extends Error {
  constructor(message, status = 503) {
    super(message);
    this.status = status;
  }
}

// Never accept a key, path, tailnet name, or API host from a dashboard request.
async function readKey() {
  const file = process.env.PULL_TAILSCALE_API_KEY_FILE || join(homedir(), 'tail.txt');
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 1024 || (process.getuid && stat.uid !== process.getuid())) throw new Error();
    const key = (await handle.readFile('utf8')).trim();
    if (!/^tskey-api-[a-zA-Z0-9_-]+$/.test(key)) throw new Error();
    return key;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new TailscaleError(badKey, 400);
  } finally { await handle?.close().catch(() => {}); }
}

function deviceSummary(item) {
  const value = createHash('sha256').update('device:' + item.nodeId).digest('hex');
  const defaults = routes => ['0.0.0.0/0', '::/0'].every(cidr => Array.isArray(routes) && routes.includes(cidr));
  return {
    value, label: displayName({ ID: item.nodeId, HostName: item.hostname }),
    os: /^[a-z0-9 -]{1,32}$/i.test(item.os) ? item.os : '',
    authorized: item.authorized === true, online: typeof item.connectedToControl === 'boolean' ? item.connectedToControl : null,
    exitCapable: defaults(item.advertisedRoutes), exitApproved: defaults(item.enabledRoutes)
  };
}

export class TailscaleAccount {
  constructor({ fetch = mediaFetch, now = Date.now } = {}) {
    this.fetch = fetch;
    this.now = now;
    this.reset();
    this.retryAt = 0;
    this.enrollAfter = 0;
  }

  reset() {
    this.cached = null;
    this.pending = null;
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

  async account(withRoute) {
    const key = await readKey();
    if (!key) return { configured: false, connected: false, devices: [], canEnroll: false };
    const identity = createHash('sha256').update(key).digest('hex');
    if (this.cached?.identity === identity && this.cached.expires > this.now()) return this.cached.result;
    if (!this.pending) {
      this.pending = withRoute(async () => {
        const data = await this.call(key, 'devices?fields=all');
        if (!Array.isArray(data?.devices)) throw new TailscaleError(unavailable);
        const devices = data.devices.filter(item => item?.nodeId && !item.isExternal).map(deviceSummary);
        const result = { configured: true, connected: true, devices, canEnroll: true };
        this.cached = { identity, expires: this.now() + 15_000, result };
        return result;
      }).finally(() => { this.pending = null; });
    }
    return this.pending;
  }

  async enroll(withRoute) {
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
