import { api } from './media.js';

const byId = id => document.getElementById(id);
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  if (tag === 'button') node.type = 'button';
  return node;
};

// Connections and recipients have independent IDs. Never match by display
// name, even if a phone is both a Taildrop recipient and an exit node.
export function recipients(route) {
  const devices = new Map((route.savedTargets || []).map(item => [item.value, { ...item, available: false }]));
  const id = route.transferTarget;
  if (id && id !== 'off' && !devices.has(id)) devices.set(id, { value: id, available: false });
  for (const item of route.targets) {
    if (item.value !== 'galaxy') devices.set(item.value, item);
  }
  return [...devices.values()];
}

export function initDevices(local, onChange, setBusy) {
  const list = byId('device-list');
  const message = byId('device-result');
  const hint = byId('device-hint');
  let active;
  function reset() {
    active?.();
    byId('device-admin').open = false;
    message.textContent = '';
  }

  function render(route) {
    reset();
    list.replaceChildren();
    const exit = local('Internetzugang', 'Internet access');
    const target = local('Empfänger', 'Recipient');
    const devices = [];
    if (route.pinned && !route.galaxyHidden) {
      devices.push({ kind: 'galaxy', value: 'galaxy', label: 'Galaxy A52',
        roles: [exit, target], inUse: route.mode === 'galaxy', receiving: !route.transferTarget });
    }
    for (const item of route.connections) {
      devices.push({ ...item, kind: 'connection', roles: [exit, '127.0.0.1:' + item.proxyPort],
        inUse: route.connectionId === item.value });
    }
    for (const item of recipients(route)) {
      devices.push({ ...item, kind: 'target', roles: [target], receiving: route.transferTarget === item.value });
    }
    hint.textContent = devices.length
      ? local('Entfernte Geräte kannst du über den Assistenten erneut hinzufügen. Die Geräte bleiben in deinem Tailscale-Netz.',
        'You can add removed devices again in the setup guide. They stay in your Tailscale network.')
      : local('Noch keine Geräte in Pull. Füge einen Internetzugang oder Empfänger hinzu.',
        'No devices in Pull yet. Add internet access or a receiving device.');
    for (const item of devices) list.append(row(item));
  }

  function row({ kind, label, value, roles, inUse, receiving, available }) {
    const name = label || local('Nicht verfügbares Gerät', 'Unavailable device');
    const li = element('li');
    const info = element('div');
    if (inUse) roles.push(local('Aktiver Zugang', 'Current connection'));
    if (receiving) roles.push(local('Ausgewählter Empfänger', 'Selected recipient'));
    if (available === false) roles.push(local('Nicht erreichbar', 'Unavailable'));
    info.append(element('strong', name), element('small', roles.join(' · ')));
    const remove = element('button', local('Entfernen', 'Remove'), 'text-button device-remove');
    remove.setAttribute('aria-label', name + ' · ' + roles[0] + ' · ' + remove.textContent);
    li.append(info, remove);
    remove.onclick = () => {
      reset();
      const confirmation = element('div', '', 'device-confirm');
      const warning = [local('Aus Pull entfernen?', 'Remove from Pull?')];
      if (inUse) warning.push(local('Downloads pausieren, bis du einen neuen Internetzugang wählst.',
        'Downloads will pause until you choose another connection.'));
      if (receiving) warning.push(local('Der Versand wird ausgeschaltet.', 'Sending will be turned off.'));
      const cancel = element('button', local('Abbrechen', 'Cancel'), 'quiet');
      const confirm = element('button', local('Aus Pull entfernen', 'Remove from Pull'), 'quiet device-delete');
      confirmation.append(element('p', warning.join(' ')), cancel, confirm);
      remove.hidden = true;
      li.append(confirmation);
      cancel.focus();
      active = () => { confirmation.remove(); remove.hidden = false; active = null; };
      cancel.onclick = () => { reset(); remove.focus(); };
      confirm.onclick = async () => {
        setBusy(true);
        cancel.disabled = confirm.disabled = true;
        try {
          const data = await api('/api/tailscale/devices', {
            method: 'DELETE', mode: 'same-origin', cache: 'no-store', redirect: 'error',
            signal: AbortSignal.timeout(90_000), body: JSON.stringify({ kind, value, confirm: true })
          });
          onChange(data);
          render(data);
          message.textContent = name + local(' wurde aus Pull entfernt.', ' was removed from Pull.');
          byId('device-heading').focus();
        } catch (reason) {
          cancel.disabled = confirm.disabled = false;
          message.textContent = reason.message;
          message.scrollIntoView({ block: 'nearest' });
        } finally { setBusy(false); }
      };
    };
    return li;
  }

  return { render, reset };
}
