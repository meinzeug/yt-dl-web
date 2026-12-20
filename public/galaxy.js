import { api, escapeHtml } from './media.js';
import { serverMessage, t } from './i18n.js';

const byId = (id) => document.getElementById(id);
let destination = null;

function routeLabel(route, status) {
  if (route?.mode === 'tailscale' && ['connected', 'checking', 'offline'].includes(status)) {
    const name = route.connectionName || 'Tailscale';
    const label = { connected: '{name} verbunden', checking: '{name} wird geprüft', offline: '{name} nicht erreichbar' };
    return t(label[status], { name });
  }
  const labels = {
    checking: 'Verbindung wird geprüft',
    connected: route?.mode === 'galaxy' ? 'Galaxy A52 verbunden' : 'Proxy verbunden',
    offline: route?.mode === 'galaxy' ? 'Galaxy A52 nicht erreichbar' : 'Proxy nicht erreichbar',
    direct: route?.pinned ? 'Normal · Direkt über VM' : 'Normal · Direkt',
    unconfigured: 'Internetzugang wählen',
    unavailable: 'Verbindung nicht bestätigt'
  };
  return t(labels[status]);
}

function routeHint(route) {
  if (route?.mode === 'unconfigured') return t('Wähle in den Einstellungen, wie Pull auf das Internet zugreift. Deine Mediathek ist auch offline verfügbar.');
  if (route?.mode === 'galaxy' || route?.mode === 'tailscale') return t('Downloads wegen fehlender VPN-Verbindung pausiert. Die Mediathek bleibt verfügbar.');
  if (route?.mode === 'proxy') return t('Downloads pausiert. Prüfe die Proxy-Verbindung. Die Mediathek bleibt verfügbar.');
  return t('Pull konnte die Verbindung nicht prüfen. Die Mediathek bleibt verfügbar.');
}

// Ignore stale polls after a settings change. Only the server can authorize
// a connection or grant access to the selected Taildrop destination.
export function createRouting(onChange) {
  let current;
  let previousConfig;
  let blocked = true;
  let request = 0;
  let timer;

  function display(route) {
    ++request;
    const valid = (route?.mode === 'normal' && route.status === 'direct')
      || (route?.mode === 'unconfigured' && route.status === 'unconfigured')
      || (['galaxy', 'proxy', 'tailscale'].includes(route?.mode) && ['connected', 'checking', 'offline'].includes(route.status));
    current = valid ? route : null;
    const status = current?.status || 'unavailable';
    const label = routeLabel(current, status);
    const config = current && [current.mode, current.connectionId, current.proxyPort, current.auth?.youtube, current.auth?.other].join(':');
    const changed = config && previousConfig && config !== previousConfig;
    if (config) previousConfig = config;
    const target = current?.canSend && current.deviceName ? current : null;
    const targetChanged = target?.deviceName !== destination?.deviceName || target?.transferTarget !== destination?.transferTarget;
    destination = target;
    const wasBlocked = blocked;
    blocked = !current || current.paused !== false || !['connected', 'direct'].includes(status);
    byId('vpn-pause').hidden = !blocked || status === 'checking';
    byId('setup-routing').hidden = status !== 'unconfigured';
    byId('check-routing').hidden = status === 'unconfigured';
    byId('check-routing').disabled = false;
    byId('routing-state').dataset.connection = status;
    for (const [id, text] of [['vpn-reason', label], ['routing-label', label], ['vpn-note', routeHint(current)]]) {
      if (byId(id).textContent !== text) byId(id).textContent = text;
    }
    onChange({ status, label, blocked, changed, wasBlocked, targetChanged });
    clearTimeout(timer);
    if (!document.hidden) timer = setTimeout(refresh, 10_000);
  }

  async function refresh() {
    const id = ++request;
    clearTimeout(timer);
    byId('check-routing').disabled = true;
    const route = await api('/api/routing', { cache: 'no-store', signal: AbortSignal.timeout(25_000) }).catch(() => null);
    if (id === request) display(route);
  }

  byId('check-routing').onclick = refresh;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(timer);
    else refresh();
  });
  return { refresh, display, get status() { return current; }, get blocked() { return blocked; } };
}

export function galaxyAction(job) {
  if (!destination || job.status !== 'complete' || job.mode !== 'video') return '';
  const status = job.galaxyTransfer?.status;
  const sending = status === 'sending';
  const sent = status === 'sent';
  const galaxy = (destination.pinned && !destination.transferTarget) || destination.deviceName === 'Galaxy A52';
  const label = t(sending ? 'Sendet …' : sent ? 'Gesendet' : galaxy ? 'Aufs Galaxy' : 'Senden');
  const hint = escapeHtml(t(sending ? 'Übertragung an {device} läuft' : sent ? 'Erneut an {device} senden' : 'Kopie an {device} senden',
    { device: destination.deviceName }));
  return `<button class="item-button send-galaxy" type="button" data-send-id="${escapeHtml(job.id)}"
    title="${hint}" aria-label="${label} · ${hint}" data-transfer="${escapeHtml(status || '')}" ${sending ? 'disabled' : ''}>
    <svg aria-hidden="true"><use href="/icons.svg#${sent ? 'check' : sending ? 'refresh' : 'phone'}"/></svg><span>${label}</span>
  </button>`;
}

export function galaxyError(job) {
  return job.galaxyTransfer?.status === 'error'
    ? serverMessage(job.galaxyTransfer.error || 'Übertragung fehlgeschlagen.') : '';
}
