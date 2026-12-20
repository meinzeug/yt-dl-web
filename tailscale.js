import { createHash } from 'node:crypto';
import { displayName, localApi } from './galaxy-transfer.js';
import { listLocalDaemons } from './tailscale-local.js';

export { processOptions } from './tailscale-local.js';

export function identifiedExit(status, proxyPort) {
  const exit = status?.ExitNodeStatus;
  const self = status?.Self;
  if (status?.BackendState !== 'Running' || !exit?.ID || !self?.ID || !self.UserID) return null;
  const peer = Object.values(status.Peer || {}).find(item => item.ID === exit.ID);
  if (!peer?.ExitNode || !peer.ExitNodeOption || peer.Expired || peer.UserID !== self.UserID
      || /redmi/i.test(peer.HostName + ' ' + peer.DNSName)
      || !['0.0.0.0/0', '::/0'].every(cidr => peer.AllowedIPs?.includes(cidr))) return null;
  // The port alone is not an identity. A changed account or exit invalidates
  // a saved profile, even when another service reuses the same listener.
  const value = createHash('sha256').update([self.ID, self.UserID, peer.ID, proxyPort].join(':')).digest('hex');
  return { value, label: displayName(peer), proxyPort, available: true, builtin: false };
}

export async function listConnections() {
  const daemons = await listLocalDaemons({ requireProxy: true });
  const devices = await Promise.all(daemons.map(async ({ socketPath, proxyPort }) => {
    const status = await localApi(socketPath, 'status').catch(() => null);
    return identifiedExit(status, proxyPort);
  }));
  return devices.filter(Boolean);
}

export async function selectedExitIsActive(profile) {
  return (await listConnections()).some(item => item.value === profile.connectionId && item.proxyPort === profile.proxyPort);
}
