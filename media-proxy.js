import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const GALAXY_PROXY = 'http://127.0.0.1:17853';
export const OFFLINE_MESSAGE = 'Downloads wegen fehlender VPN-Verbindung pausiert.';
const defaults = { mode: 'unconfigured', connections: [], connectionId: '', pinned: false, proxyPort: null, transferTarget: '',
  auth: { youtube: 'default', other: 'default' } };
let settings = defaults;

function configPath(name) {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'yt-dl-web', name);
}

export function validPort(port) {
  return Number.isInteger(port) && port > 0 && port <= 65535 && port !== 17854;
}

function readProxyPort(value) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(value);
  if (!match || !validPort(Number(match[1]))) throw new Error('Ungültiger lokaler Medien-Proxy.');
  return Number(match[1]);
}

export function routingSettings() {
  return settings;
}

// The existing A52 installation is pinned independently of browser preferences.
// A fresh install must explicitly select an exit before the first network call.
export function loadLocalMediaProxy() {
  const a52 = join(homedir(), '.local/share/yt-a52');
  const pinned = existsSync(join(a52, 'phone')) || existsSync(join(a52, 'gateway.py'));
  settings = { ...defaults, pinned, mode: pinned ? 'galaxy' : 'unconfigured', proxyPort: pinned ? 17853 : null };
  let configured = process.env.DOWNLOAD_PROXY ?? process.env.PULL_MEDIA_PROXY;
  if (configured === undefined) {
    try {
      configured = readFileSync(configPath('media-proxy'), 'utf8').trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (configured !== undefined) {
    const port = readProxyPort(configured);
    if (pinned && port !== 17853) throw new Error('Ungültiger Proxy für das Galaxy A52.');
    if (!pinned) settings = { ...settings, mode: 'proxy', proxyPort: port };
  }
  let saved;
  try {
    saved = JSON.parse(readFileSync(configPath('routing.json'), 'utf8'));
  } catch { /* Missing or damaged settings never enable direct access. */ }
  if (saved?.version === 1) {
    const direct = saved.mode === 'normal' && saved.confirmDirect === true;
    const custom = !pinned && validPort(saved.proxyPort) && ['proxy','normal'].includes(saved.mode);
    const connections = Array.isArray(saved.connections) ? saved.connections
      .filter(item => typeof item?.value === 'string' && /^[a-f0-9]{64}$/.test(item.value)
        && validPort(item.proxyPort) && item.proxyPort !== 17853 && typeof item.label === 'string')
      .map(({ value, proxyPort, label }) => ({ value, proxyPort, label: label.slice(0, 100) })) : [];
    const selected = saved.mode === 'tailscale' && connections.find(item => item.value === saved.connectionId);
    const auth = saved.auth || {};
    const invalidSaved = (saved.mode === 'tailscale' && !selected) || (saved.mode === 'proxy' && !custom)
      || (saved.mode === 'galaxy' && !pinned);
    settings = {
      ...settings,
      connections, connectionId: selected?.value || '',
      mode: invalidSaved ? 'unconfigured' : direct ? 'normal' : selected ? 'tailscale' : custom && saved.mode === 'proxy' ? 'proxy' : settings.mode,
      proxyPort: invalidSaved ? null : selected?.proxyPort || (custom ? saved.proxyPort : settings.proxyPort),
      transferTarget: /^[a-f0-9]{64}$/.test(saved.transferTarget) ? saved.transferTarget : '',
      auth: { youtube: auth.youtube || 'default', other: auth.other || 'default' }
    };
  }
  return mediaProxy();
}

export function saveRoutingMode(mode, confirmDirect, changes = {}) {
  const { pinned } = settings;
  const connection = changes.connection;
  const proxyPort = connection?.proxyPort ?? (pinned ? 17853 : changes.proxyPort ?? settings.proxyPort);
  const known = mode === 'tailscale' && /^[a-f0-9]{64}$/.test(connection?.value)
    && validPort(proxyPort) && proxyPort !== 17853;
  if (proxyPort !== null && !validPort(proxyPort)) throw new Error('Ungültiger Internetzugang oder Proxy-Port.');
  if (mode === 'normal' && settings.mode !== 'normal' && confirmDirect !== true) {
    throw new Error('Die direkte Verbindung muss ausdrücklich bestätigt werden.');
  }
  if (mode !== 'normal' && !known && !(pinned && mode === 'galaxy')
      && !(!pinned && mode === 'proxy' && validPort(proxyPort))
      && !(mode === 'unconfigured' && settings.mode === mode)) {
    throw new Error('Ungültiger Internetzugang oder Proxy-Port.');
  }
  const next = { mode, proxyPort, auth: changes.auth || settings.auth,
    connections: settings.connections, connectionId: known ? connection.value : '',
    transferTarget: changes.transferTarget ?? settings.transferTarget };
  if (known) {
    const { value, label } = connection;
    next.connections = [...settings.connections.filter(item => item.value !== value), { value, label, proxyPort }];
  }
  mkdirSync(configPath('.'), { recursive: true, mode: 0o700 });
  const temp = configPath('routing.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temp, JSON.stringify({ version: 1, ...next, confirmDirect: mode === 'normal' }),
      { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, configPath('routing.json'));
  } catch (error) {
    if (error.code !== 'EEXIST') {
      try { unlinkSync(temp); } catch { /* No file created. */ }
    }
    throw error;
  }
  settings = { ...next, pinned };
}

export function mediaProxy() {
  if (settings.mode === 'galaxy') return GALAXY_PROXY;
  if (settings.mode === 'proxy' || settings.mode === 'tailscale') return 'http://127.0.0.1:' + settings.proxyPort;
  return settings.mode === 'normal' ? '' : null;
}

// A page served over HTTPS may also offer unproxied transports like RTMP.
export function mediaFormat(selector) {
  if (mediaProxy() === '') return selector;
  return `(${selector})[url~="^https?://"][protocol~="^(?:https?|http_dash_segments(?:_generator)?|m3u8(?:_native)?|ism|f4m)$"]`;
}

export function mediaEnvironment() {
  const proxy = mediaProxy();
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:(?:all|https?|ftp|no|download|pull_media)_proxy|node_use_env_proxy|npm_config_(?:proxy|https_proxy|noproxy)|pip_proxy)$/i.test(key)) delete env[key];
  }
  if (proxy) {
    env.DOWNLOAD_PROXY = proxy;
    for (const key of ['http_proxy', 'https_proxy', 'all_proxy']) env[key] = env[key.toUpperCase()] = proxy;
  }
  return env;
}

let proxyFailure;
export function onProxyFailure(handler) { proxyFailure = handler; }

export function mediaProxyError(raw) {
  if (mediaProxy() && /ProxyError|Unable to connect to proxy|Tunnel connection failed|CONNECT tunnel failed|connection refused|503 Galaxy A52 offline/i.test(raw)) {
    proxyFailure?.();
    return new Error(OFFLINE_MESSAGE);
  }
  return null;
}
