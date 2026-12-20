import { execFile } from 'node:child_process';
import { request } from 'node:http';
import { createConnection } from 'node:net';
import { connect } from 'node:tls';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { selectedExitIsActive } from './tailscale.js';
import { routingSettings, mediaProxy, OFFLINE_MESSAGE } from './media-proxy.js';

const execute = promisify(execFile);
function endpoint() {
  const url = new URL(mediaProxy());
  return { host: url.hostname, port: Number(url.port || 80) };
}

// The existing gateway also verifies TSMP when the control plane says offline.
export async function checkPhone() {
  try {
    await execute(join(homedir(), '.local/share/yt-a52/gateway.py'), ['--check'],
      { timeout: 10_000, maxBuffer: 1024 });
    return true;
  } catch {
    return false;
  }
}

function checkListener() {
  return new Promise(resolve => {
    const socket = createConnection(endpoint());
    const finish = ok => { socket.destroy(); resolve(ok); };
    socket.setTimeout(1500, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('connect', () => finish(true));
  });
}

// Confirm a real HTTPS handshake through the proxy, without reading or logging
// an IP address. Do this on first use and sparingly thereafter, not per segment.
export function checkTunnel(proxyPort = endpoint().port) {
  return new Promise(resolve => {
    const host = 'api.ipify.org';
    const req = request({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: host + ':443',
      headers: { Host: host + ':443' }, agent: false });
    let socket;
    const timeout = setTimeout(() => finish(false), 8_000);
    function finish(ok) {
      clearTimeout(timeout);
      socket?.destroy();
      req.destroy();
      resolve(ok);
    }
    req.once('error', () => finish(false));
    req.once('connect', (res, raw) => {
      socket = raw;
      if (res.statusCode !== 200) return finish(false);
      socket = connect({ socket: raw, servername: host, rejectUnauthorized: true });
      socket.once('error', () => finish(false));
      socket.once('secureConnect', () => finish(true));
    });
    req.end();
  });
}

export class Gateway {
  constructor({ phone = checkPhone, listener = checkListener, tunnel = checkTunnel, now = Date.now } = {}) {
    this.phone = phone;
    this.listener = listener;
    this.tunnel = tunnel;
    this.now = now;
    this.reset();
  }

  reset() {
    this.checked = null;
    this.proof = null;
    this.pending = null;
    this.connected = false;
  }

  status() {
    const { mode } = routingSettings();
    if (mode === 'unconfigured') return { mode, status: 'unconfigured', paused: true };
    if (mode === 'normal') return { mode, status: 'direct', paused: false };
    return { mode, status: this.checked === null ? 'checking' : this.connected ? 'connected' : 'offline',
      paused: !this.connected };
  }

  async probe() {
    const route = routingSettings();
    if (route.mode === 'galaxy' && !await this.phone()) return false;
    if (route.mode === 'tailscale' && !await selectedExitIsActive(route)) return false;
    if (!await this.listener()) return false;
    if (this.proof !== null && this.now() - this.proof < 120_000) return true;
    return this.tunnel();
  }

  async refresh() {
    if (!mediaProxy() || (this.checked !== null && this.now() - this.checked < 4_000)) return this.status();
    if (!this.pending) {
      const probe = this.probe().catch(() => false).then(ok => {
        if (this.pending !== probe) return;
        this.connected = ok;
        this.checked = this.now();
        if (!ok) this.proof = null;
        else if (this.proof === null || this.checked - this.proof >= 120_000) this.proof = this.checked;
        this.pending = null;
      });
      this.pending = probe;
    }
    await this.pending;
    return this.status();
  }

  async requireConnection() {
    if ((await this.refresh()).paused) throw new GatewayUnavailable();
  }
}

export class GatewayUnavailable extends Error {
  constructor() {
    super(mediaProxy() === null ? 'Bitte wähle zuerst einen Internetzugang in den Einstellungen.' : OFFLINE_MESSAGE);
  }
}
