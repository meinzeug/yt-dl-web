import { api } from './media.js';

const byId = id => document.getElementById(id);
const localOnly = { mode: 'same-origin', redirect: 'error', cache: 'no-store' };

// Account inventory is informational. Only the local discovery and connection
// test in the next wizard step can enable an exit node or a Taildrop recipient.
export function initEnrollment(local) {
  const list = byId('tailnet-devices');
  const state = byId('tailnet-state');
  const guide = byId('tailnet-guide');
  const refresh = byId('tailnet-refresh');
  const panel = byId('enroll-panel');
  const consent = byId('enroll-consent');
  const create = byId('enroll-create');
  const copy = byId('enroll-copy');
  const message = byId('enroll-message');
  const clipboardHint = local('Öffne Pull über localhost, um Schlüssel sicher zu kopieren.',
    'Open Pull on localhost to copy keys securely.');
  const copyLabel = copy.textContent;
  let kind, inventory, devices, issuing, timer, key, expires;
  let canEnroll = false;

  // Never render response payloads from key management, including errors.
  function failure(error, fallback) {
    if (error.status === 429) return local('Zu viele Anfragen. Warte vor dem nächsten Versuch mindestens eine Minute.',
      'Too many requests. Wait at least a minute before trying again.');
    if (error.status === 403) return local('Zugriff verweigert. Prüfe den API-Schlüssel und die Berechtigungen in Tailscale.',
      'Access denied. Check the API key and permissions in Tailscale.');
    if (error.status === 400) return local('Pull kann den Tailscale-API-Schlüssel auf dem Server nicht lesen. Prüfe die Schlüsseldatei.',
      'Pull cannot read the Tailscale API key on the server. Check the key file.');
    return fallback;
  }

  function deviceRow(device) {
    const row = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = device.label;
    if (devices && !devices.has(device.value)) {
      const badge = document.createElement('small');
      badge.className = 'new-device';
      badge.textContent = local('Neu', 'New');
      name.append(badge);
    }
    const os = document.createElement('small');
    os.textContent = device.os;
    const status = document.createElement('span');
    status.dataset.online = String(device.online);
    status.textContent = device.online === null ? local('Status offen', 'Status unknown') : device.online ? 'Online' : 'Offline';
    const role = document.createElement('span');
    if (!device.authorized) role.textContent = local('Freigabe nötig', 'Approval required');
    else if (device.exitApproved) {
      role.textContent = local('Exit Node freigegeben', 'Exit node approved');
      role.className = 'exit-approved';
    } else if (device.exitCapable) role.textContent = local('Exit Node ausstehend', 'Exit node pending');
    else role.textContent = local('Angemeldet', 'Registered');
    row.append(name, os, status, role);
    return row;
  }

  function controls() {
    panel.hidden = !canEnroll && !key;
    refresh.disabled = Boolean(inventory || issuing);
    consent.disabled = Boolean(!canEnroll || issuing || inventory || !navigator.clipboard?.writeText);
    create.disabled = consent.disabled || !consent.checked || Boolean(key);
    byId('enroll-request').hidden = Boolean(key);
    byId('enroll-available').hidden = !key;
  }

  function forget(note = '') {
    issuing?.abort();
    issuing = null;
    clearTimeout(timer);
    key = null;
    expires = 0;
    consent.checked = false;
    copy.textContent = copyLabel;
    byId('enroll-bash').open = false;
    byId('enroll-expiry').textContent = '';
    message.textContent = note;
    controls();
  }

  function expired() {
    forget(local('Der Schlüssel ist abgelaufen.', 'The key has expired.'));
  }

  function leave() {
    inventory?.abort();
    inventory = null;
    devices = null;
    canEnroll = false;
    forget();
    panel.open = false;
    list.replaceChildren();
    state.textContent = guide.textContent = '';
  }

  async function load() {
    if (inventory || issuing) return;
    const controller = new AbortController();
    inventory = controller;
    controls();
    state.textContent = local('Rufe die Geräteliste ab …', 'Fetching devices…');
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    try {
      const account = await api('/api/tailscale/account', { ...localOnly, signal });
      if (controller.signal.aborted) return;
      if (!account.configured) {
        state.textContent = local(
          'Für die optionale Geräteliste und Einmalschlüssel lege den API-Schlüssel auf dem Server in ~/tail.txt ab oder setze PULL_TAILSCALE_API_KEY_FILE.',
          'For the optional device list and one-time keys, save your API key on the server in ~/tail.txt or set PULL_TAILSCALE_API_KEY_FILE.');
      } else {
        if (!account.connected) throw new Error();
        list.replaceChildren(...account.devices.map(deviceRow));
        devices = new Set(account.devices.map(device => device.value));
        list.querySelector('.new-device')?.closest('li').scrollIntoView({ block: 'nearest' });
        state.textContent = account.devices.length
          ? local('Tailscale-API verbunden · Angaben bis zu 15 Sekunden alt', 'Tailscale API connected · Data may be up to 15 seconds old')
          : local('Noch keine Geräte. Melde dein Gerät an und aktualisiere die Liste.', 'No devices yet. Sign in on your device and refresh the list.');
        guide.textContent = kind === 'connection'
          ? local('Im nächsten Schritt sucht Pull nach lokalen Proxys für freigegebene Exit Nodes.',
            'Next, Pull searches for local proxies using approved exit nodes.')
          : local('Im nächsten Schritt prüft Pull, welche Geräte über den lokalen Tailscale-Dienst Dateien empfangen können.',
            'Next, Pull checks which devices can receive files through the local Tailscale service.');
        if (!account.canEnroll) guide.textContent += local(' Schlüssel lassen sich hier nicht erstellen.', ' Key creation is unavailable here.');
        canEnroll = account.canEnroll === true;
        if (canEnroll && !navigator.clipboard?.writeText) message.textContent = clipboardHint;
        return;
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      state.textContent = failure(error, local('Die Tailscale-API ist nicht erreichbar. Prüfe Verbindung und API-Schlüssel.',
        'Cannot reach the Tailscale API. Check the connection and API key.'));
    } finally {
      if (inventory === controller) {
        inventory = null;
        controls();
      }
    }
    list.replaceChildren();
    guide.textContent = local('Du kannst mit der lokalen Suche fortfahren.', 'You can continue with local discovery.');
    canEnroll = false;
    controls();
  }

  consent.onchange = controls;
  create.onclick = async event => {
    if (!event.isTrusted || !panel.open || panel.hidden || !consent.checked || create.disabled || issuing || key) return;
    const controller = new AbortController();
    issuing = controller;
    controls();
    message.textContent = local('Erstelle Einmalschlüssel …', 'Creating one-time key…');
    try {
      const data = await api('/api/tailscale/enroll', {
        ...localOnly, method: 'POST', body: JSON.stringify({ confirm: true }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)])
      });
      if (controller.signal.aborted || !panel.open) return;
      const end = Date.parse(data.expiresAt);
      if (!/^tskey-auth-[\w-]+$/.test(data.key) || !Number.isFinite(end) || end <= Date.now()) throw new Error();
      key = data.key;
      expires = end;
      timer = setTimeout(expired, end - Date.now());
      const time = new Date(end).toLocaleTimeString(local('de-DE', 'en-GB'));
      byId('enroll-expiry').textContent = local('Gültig bis ', 'Valid until ') + time;
      message.textContent = '';
    } catch (error) {
      if (controller.signal.aborted) return;
      message.textContent = failure(error, local('Kein Schlüssel erhalten. Prüfe die Berechtigungen und vorhandenen Schlüssel in Tailscale.',
        'No key received. Check permissions and existing keys in Tailscale.'));
    } finally {
      if (issuing === controller) {
        issuing = null;
        consent.checked = false;
        controls();
        if (key) copy.focus();
      }
    }
  };
  copy.onclick = async event => {
    if (!event.isTrusted || !key || !panel.open) return;
    if (Date.now() >= expires) return expired();
    const current = expires;
    try {
      await navigator.clipboard.writeText(key);
      if (current === expires) {
        copy.textContent = local('Kopiert', 'Copied');
        message.textContent = local('Füge den Schlüssel auf deinem neuen Gerät ein.', 'Paste the key on your new device.');
      }
    } catch {
      if (current === expires) {
        copy.textContent = copyLabel;
        message.textContent = local('Gib der Seite Zugriff auf die Zwischenablage und kopiere erneut.',
          'Allow clipboard access and try copying again.');
        message.scrollIntoView({ block: 'nearest' });
      }
    }
  };
  byId('enroll-clear').onclick = () => forget(local('Aus Pull entfernt. Leere auch die Zwischenablage.',
    'Removed from Pull. Clear the clipboard too.'));
  panel.ontoggle = () => {
    if (!panel.open) return forget();
    if (!navigator.clipboard?.writeText) message.textContent = clipboardHint;
    panel.scrollIntoView({ block: 'nearest' });
  };
  refresh.onclick = load;
  window.addEventListener('pagehide', leave);
  return { enter(type) { kind = type; load(); }, leave };
}
