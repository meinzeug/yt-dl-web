import { api } from './media.js';
import { getLanguage, setLanguage } from './i18n.js';
import { initEnrollment } from './enrollment.js';

const byId = id => document.getElementById(id);
const local = (de, en) => getLanguage() === 'en' ? en : de;
const authSources = ['youtube', 'other'];

function fillSources(route, source) {
  const select = byId('auth-' + source);
  const selected = route.auth[source];
  const names = {
    none: local('Ohne Anmeldung', 'Signed out'),
    cookies: local('Cookie-Datei', 'Cookie file'),
    auto: local('Automatische Auswahl', 'Automatic selection')
  };
  const preset = [local('Servervorgabe', 'Server default'), names[route.authDefaults?.[source]]].filter(Boolean).join(' · ');
  select.replaceChildren(new Option(preset, 'default'), new Option(names.none, 'none'));
  const hasCookies = route.cookies[source];
  if (hasCookies) select.add(new Option(names.cookies, 'cookies'));
  const state = byId('cookie-' + source);
  state.dataset.available = String(hasCookies);
  state.textContent = hasCookies ? local('Verfügbar', 'Available') : local('Nicht eingerichtet', 'Not configured');
  if (route.profiles.length) {
    const group = document.createElement('optgroup');
    group.label = local('Browserprofile auf dem Server', 'Browser profiles on the server');
    for (const profile of route.profiles) group.append(new Option(profile.label, profile.value));
    select.append(group);
  }
  // A temporarily missing profile must never switch a user to a different login.
  if (![...select.options].some(option => option.value === selected)) {
    select.add(new Option(local('Auswahl nicht verfügbar', 'Selection unavailable'), selected));
  }
  select.value = selected;
}

function optionTitle(item) {
  const name = item.proxyPort ? item.label + ' · 127.0.0.1:' + item.proxyPort : item.label;
  return item.available === false ? name + local(' · Nicht erreichbar', ' · Offline') : name;
}

function upsertOption(select, value, item) {
  const option = [...select.options].find(option => option.value === value) || new Option('', value);
  option.textContent = optionTitle(item);
  if (item.proxyPort) option.dataset.port = String(item.proxyPort);
  if (!option.parentNode) select.add(option);
}

function fillDevices(route) {
  const target = byId('transfer-target');
  const standard = route.pinned ? local('Galaxy A52 · Standard', 'Galaxy A52 · Default') : local('Ausgeschaltet', 'Off');
  target.replaceChildren(new Option(standard, ''));
  for (const item of route.targets) {
    if (item.value !== 'galaxy') upsertOption(target, item.value, item);
  }
  if (route.transferTarget && !route.targets.some(item => item.value === route.transferTarget)) {
    target.add(new Option(local('Gerät nicht verfügbar', 'Device unavailable'), route.transferTarget));
  }
  target.value = route.transferTarget;
  byId('target-picker').hidden = false;
  byId('target-hint').textContent = route.targets.length || route.pinned
    ? local('Wähle, welches Gerät eine Kopie aus der Mediathek erhalten soll.',
      'Choose which device receives a copy from the library.')
    : local('Füge über den Assistenten einen Empfänger oder einen Internetzugang hinzu.',
      'Use the setup guide to add a receiver or an internet connection.');
  const connection = byId('connection-id');
  connection.replaceChildren();
  for (const item of route.connections || []) upsertOption(connection, item.value, item);
  if (route.connectionId) connection.value = route.connectionId;
  byId('tailscale-choice').hidden = !connection.options.length;
}

export function initPreferences(routing) {
  const dialog = byId('settings');
  const form = byId('settings-form');
  const tabs = [...form.querySelectorAll('[role=tab]')];
  const submit = form.querySelector('[type=submit]');
  const close = form.querySelector('[data-close]');
  const lang = byId('settings-language');
  const error = byId('settings-error');
  const port = byId('proxy-port');
  const authYoutube = byId('auth-youtube');
  const consent = byId('confirm-direct');
  const consentProfile = byId('confirm-youtube');
  let saved;
  let saving = false;
  let request;
  for (const el of dialog.querySelectorAll('[data-en]')) el.textContent = local(el.textContent, el.dataset.en);
  close.setAttribute('aria-label', local('Schließen', 'Close'));
  setupTailscale(dialog, form, (kind, item) => {
    if (kind === 'target') {
      const target = byId('transfer-target');
      if (item.value !== 'galaxy') upsertOption(target, item.value, item);
      target.value = item.value === 'galaxy' ? '' : item.value;
      target.focus();
    } else {
      const builtin = item.value === 'galaxy';
      if (!builtin) {
        const connection = byId('connection-id');
        upsertOption(connection, item.value, item);
        connection.value = item.value;
        byId('tailscale-choice').hidden = false;
      }
      form.elements.routing.value = builtin ? 'galaxy' : 'tailscale';
      form.querySelector('[name=routing]:checked').focus();
    }
    error.textContent = '';
    byId('pending-wizard').hidden = false;
    showConsent();
  });

  function showTab(tab) {
    for (const button of tabs) {
      const active = tab === button;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      byId(button.getAttribute('aria-controls')).hidden = !active;
    }
    form.querySelector('.preferences-content').scrollTop = 0;
  }
  tabs.forEach((tab, index) => {
    tab.onclick = () => showTab(tab);
    tab.onkeydown = event => {
      const dest = { Home: 0, End: tabs.length - 1, ArrowLeft: index - 1, ArrowRight: index + 1 }[event.key];
      if (dest === undefined) return;
      event.preventDefault();
      const next = tabs[(dest + tabs.length) % tabs.length];
      showTab(next);
      next.focus();
    };
  });

  function showConsent() {
    const mode = form.elements.routing.value;
    byId('port-field').hidden = mode !== 'proxy';
    byId('connection-picker').hidden = mode !== 'tailscale';
    byId('direct-consent').hidden = !saved || mode !== 'normal' || saved.mode === 'normal';
    if (byId('direct-consent').hidden) consent.checked = false;
    const profile = saved?.profiles.some(item => item.value === authYoutube.value);
    byId('profile-consent').hidden = !profile || saved.auth.youtube === authYoutube.value;
    if (byId('profile-consent').hidden) consentProfile.checked = false;
    byId('language-hint').hidden = lang.value === getLanguage();
  }

  function updateControls() {
    for (const id of ['routing-modes', 'connection-id', 'transfer-target', 'add-tailscale', 'auth-youtube', 'auth-other']) byId(id).disabled = !saved || saving;
    for (const el of [lang, port, consent, consentProfile, submit, close, ...form.querySelectorAll('.defaults select')]) el.disabled = saving;
    submit.textContent = saving ? local('Wird gespeichert …', 'Saving…') : local('Einstellungen speichern', 'Save settings');
    showConsent();
  }

  form.addEventListener('input', event => {
    if (event.target === authYoutube) consentProfile.checked = false;
    if (saved) error.textContent = '';
    showConsent();
  });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => request?.abort());

  async function open() {
    showTab(tabs[0]);
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    saved = null;
    lang.value = getLanguage();
    error.textContent = '';
    consent.checked = consentProfile.checked = false;
    byId('routing-modes').querySelectorAll('input').forEach(input => { input.checked = false; });
    for (const id of ['target-picker', 'pending-wizard', 'pinned-choice', 'proxy-choice', 'tailscale-choice', 'normal-choice']) byId(id).hidden = true;
    byId('routing-hint').textContent = local('Einstellungen werden geladen …', 'Loading settings…');
    byId('target-hint').textContent = local('Geräte werden geprüft …', 'Checking devices…');
    for (const source of authSources) {
      byId('auth-' + source).replaceChildren(new Option(local('Wird geladen …', 'Loading…'), ''));
      byId('cookie-' + source).textContent = '';
    }
    updateControls();
    try {
      const route = await api('/api/routing', { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]) });
      if (signal.aborted) return;
      routing.display(route);
      saved = route;
      byId('pinned-choice').hidden = !route.pinned;
      byId('proxy-choice').hidden = route.pinned;
      byId('normal-choice').hidden = false;
      byId('routing-hint').textContent = route.mode === 'unconfigured'
        ? local('Wähle vor dem ersten Download, wie Pull sich mit dem Internet verbinden darf.',
          'Before your first download, choose how Pull may connect to the internet.')
        : local('Gilt für alle externen Anfragen auf diesem Server und bleibt nach einem Neustart erhalten.',
          'Applies to all external requests on this server and persists after restarting Pull.');
      for (const input of byId('routing-modes').querySelectorAll('input')) {
        input.disabled = input.value === (route.pinned ? 'proxy' : 'galaxy');
        input.checked = input.value === route.mode;
      }
      port.value = route.proxyPort ?? '';
      for (const source of authSources) fillSources(route, source);
      fillDevices(route);
      updateControls();
    } catch (reason) {
      if (signal.aborted) return;
      saved = null;
      byId('target-hint').textContent = '';
      byId('routing-hint').textContent = local('Einstellungen nicht verfügbar.', 'Settings unavailable.');
      error.textContent = reason.message;
    }
  }

  function invalid(tab, field, message) {
    showTab(byId('tab-' + tab));
    field.focus();
    error.textContent = message;
    return false;
  }

  async function save() {
    if (saving) return false;
    // Language and download defaults live in this browser, even before setup.
    if (!saved) return true;
    const mode = form.elements.routing.value || 'unconfigured';
    const connection = byId('connection-id');
    const connectionId = mode === 'tailscale' ? connection.value : '';
    const proxyPort = mode === 'tailscale' ? Number(connection.selectedOptions[0]?.dataset.port)
      : mode === 'proxy' ? Number(port.value) : saved.pinned ? 17853 : saved.proxyPort;
    const transferTarget = byId('transfer-target').value;
    const auth = { youtube: authYoutube.value, other: byId('auth-other').value };
    if (mode === saved.mode && connectionId === (saved.connectionId || '') && proxyPort === saved.proxyPort && transferTarget === saved.transferTarget &&
        authSources.every(key => auth[key] === saved.auth[key])) return true;
    if (mode === 'tailscale' && (!connectionId || !Number.isInteger(proxyPort))) {
      return invalid('connection', connection, local('Wähle eine Tailscale-Verbindung.', 'Choose a Tailscale connection.'));
    }
    if (mode === 'proxy' && (!/^\d{1,5}$/.test(port.value) || proxyPort < 1 || proxyPort > 65535 || proxyPort === 17854)) {
      return invalid('connection', port, local('Gib einen gültigen, nicht reservierten Port von 1 bis 65535 ein.',
        'Enter a valid, non-reserved port between 1 and 65535.'));
    }
    if (!byId('direct-consent').hidden && !consent.checked) {
      return invalid('connection', consent, local('Bitte bestätige den direkten Internetzugang.', 'Please confirm direct internet access.'));
    }
    if (!byId('profile-consent').hidden && !consentProfile.checked) {
      return invalid('auth', consentProfile, local('Bitte bestätige die Verwendung des Browserprofils für YouTube.',
        'Please confirm use of this browser profile for YouTube.'));
    }
    saving = true;
    updateControls();
    error.textContent = '';
    try {
      const data = await api('/api/routing', {
        method: 'PUT', signal: AbortSignal.timeout(25_000),
        body: JSON.stringify({ mode, connectionId, proxyPort, transferTarget, auth, confirmDirect: consent.checked, confirmYouTube: consentProfile.checked })
      });
      routing.display(data);
      return true;
    } catch (reason) {
      error.textContent = reason.message;
      return false;
    } finally {
      saving = false;
      updateControls();
    }
  }

  function applyLanguage() {
    if (lang.value === getLanguage()) return;
    setLanguage(lang.value);
    location.reload();
  }
  return { open, save, applyLanguage };
}

// This flow discovers existing devices and userspace services. It never writes
// to the Tailscale daemon. The last step updates the open settings form only.
function setupTailscale(dialog, form, accept) {
  const enrollment = initEnrollment(local);
  const wizard = byId('tailscale-wizard');
  const next = byId('wizard-next');
  const back = byId('wizard-back');
  const refresh = byId('wizard-refresh');
  const note = byId('wizard-note');
  const error = byId('wizard-error');
  const choice = byId('wizard-choice');
  const copy = byId('wizard-copy');
  const pages = ['purpose', 'setup', 'discovery', 'result'];
  let step;
  let kind;
  let items = [];
  let pending;

  function controls() {
    const checking = Boolean(pending);
    if (checking) next.textContent = step === 2 && items.length
      ? local('Prüfe …', 'Checking…') : local('Suche …', 'Searching…');
    else next.textContent = [
      local('Weiter', 'Next'), local('Jetzt suchen', 'Search now'),
      local('Verbindung prüfen', 'Test connection'), local('Übernehmen', 'Use selection')
    ][step];
    next.disabled = checking || (step === 2 && !choice.value);
    refresh.disabled = choice.disabled = checking;
    back.hidden = step === 0;
  }

  function show(stepIndex) {
    pending?.abort();
    pending = null;
    if (step === 1) enrollment.leave();
    step = stepIndex;
    error.textContent = '';
    const receiver = kind === 'target';
    for (const [i, id] of pages.entries()) byId('wizard-' + id).hidden = i !== step;
    const titles = [
      local('Was möchtest du einrichten?', 'What would you like to set up?'),
      receiver ? local('Empfangsgerät vorbereiten', 'Prepare your receiving device') : local('Exit Node vorbereiten', 'Prepare your exit node'),
      receiver ? local('Empfangsgerät auswählen', 'Select a receiving device') : local('Verbindung auswählen', 'Select a connection'),
      receiver ? local('Gerät für Taildrop bestätigt', 'Device verified for Taildrop') : local('Verbindung erfolgreich geprüft', 'Connection verified')
    ];
    byId('wizard-title').textContent = titles[step];
    byId('wizard-title').focus();
    byId('wizard-count').textContent = local('Schritt ' + (step + 1) + ' von 4', 'Step ' + (step + 1) + ' of 4');
    wizard.querySelectorAll('.wizard-progress i').forEach((el, i) => el.classList.toggle('filled', i <= step));
    byId('target-steps').hidden = !receiver;
    byId('connection-steps').hidden = byId('wizard-options').hidden = receiver;
    byId('wizard-content').scrollTop = 0;
    byId('wizard-kind').textContent = receiver ? local('Empfänger', 'Recipient') : local('Zugang', 'Connection');
    if (step === 1) enrollment.enter(kind);
    if (step === 2) return search();
    controls();
  }

  async function run(task) {
    const controller = new AbortController();
    pending = controller;
    controls();
    error.textContent = '';
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    try {
      await task(signal);
    } catch (reason) {
      if (controller.signal.aborted) return;
      error.textContent = signal.aborted
        ? local('Zeitüberschreitung. Prüfe Tailscale und versuche es erneut.', 'Timed out. Check Tailscale and try again.')
        : reason.message;
      if (!items.length) note.textContent = '';
    } finally {
      if (pending === controller) {
        pending = null;
        controls();
      }
    }
  }

  function search() {
    const previous = items.length > 1 ? choice.value : '';
    items = [];
    choice.replaceChildren();
    byId('wizard-selection').hidden = true;
    note.textContent = local('Suche im lokalen Tailscale-Dienst …', 'Searching the local Tailscale service…');
    return run(async signal => {
      const result = await api('/api/tailscale', { cache: 'no-store', signal });
      if (signal.aborted) return;
      const receiver = kind === 'target';
      items = receiver ? result.targets : result.connections;
      for (const item of items) choice.add(new Option(optionTitle(item), item.value));
      const extra = items.find(item => item.value !== 'galaxy');
      choice.value = items.find(item => item.value === previous)?.value || extra?.value || items[0]?.value || '';
      byId('wizard-selection').hidden = !items.length;
      if (extra) {
        note.textContent = receiver
          ? local('Die Prüfung sendet keine Datei. Du wählst das Video später in der Mediathek.',
            'Testing does not send files. You can choose a video from the library later.')
          : local('Pull prüft die gewählte Exit Node und den Internetzugang über ihren lokalen Proxy.',
            'Pull checks the selected exit node and tests internet access through its local proxy.');
      } else {
        const summary = items.length ? local('Bisher wurde nur das Galaxy A52 gefunden. ', 'Only the Galaxy A52 was found. ')
          : receiver ? local('Kein Empfänger gefunden. ', 'No receiver found. ') : local('Kein Zugang gefunden. ', 'No connection found. ');
        note.textContent = summary + (receiver
          ? local('Prüfe das Konto und die Taildrop-Freigabe auf dem neuen Gerät. Suche dann erneut.',
            'Check the account and Taildrop permissions on your new device, then search again.')
          : local('Prüfe die Userspace-Instanz, den lokalen Proxy und die ausgewählte Exit Node auf dem Pull-Server.',
            'Check the userspace instance, local proxy and selected exit node on the Pull server.'));
      }
    });
  }

  function check() {
    const item = items.find(entry => entry.value === choice.value);
    if (!item) return;
    return run(async signal => {
      const result = await api('/api/tailscale/check', {
        method: 'POST', signal, body: JSON.stringify({ kind, value: item.value })
      });
      if (signal.aborted) return;
      if (result.ok !== true) throw new Error(local('Prüfung fehlgeschlagen.', 'Verification failed.'));
      byId('wizard-verified-name').textContent = optionTitle({ ...item, available: true });
      byId('wizard-description').textContent = kind === 'target'
        ? local('Das Gerät kann als Ziel für fertige Videos ausgewählt werden. Es wurde keine Datei gesendet.',
          'You can select this device to receive completed videos. No file was sent.')
        : local('Pull konnte über diesen lokalen Tailscale-Zugang eine sichere Verbindung herstellen.',
          'Pull established a secure connection through this local Tailscale gateway.');
      show(3);
    });
  }

  function finish() {
    enrollment.leave();
    pending?.abort();
    pending = null;
    wizard.hidden = true;
    form.hidden = false;
    dialog.setAttribute('aria-labelledby', 'settings-heading');
    byId('add-tailscale').focus();
  }

  byId('add-tailscale').onclick = () => {
    dialog.setAttribute('aria-labelledby', 'wizard-heading');
    form.hidden = true;
    wizard.hidden = false;
    byId('wizard-target').checked = true;
    byId('wizard-options').open = false;
    copy.textContent = local('Parameter kopieren', 'Copy parameters');
    choice.replaceChildren();
    show(0);
  };
  byId('wizard-close').setAttribute('aria-label', local('Assistent schließen', 'Close setup guide'));
  byId('wizard-cancel').onclick = byId('wizard-close').onclick = finish;
  dialog.addEventListener('cancel', event => {
    if (wizard.hidden) return;
    event.preventDefault();
    finish();
  });
  dialog.addEventListener('close', () => { if (!wizard.hidden) finish(); });
  back.onclick = () => show(step - 1);
  next.onclick = () => {
    if (step === 0) {
      kind = byId('wizard-connection').checked ? 'connection' : 'target';
      items = [];
    }
    if (step < 2) return show(step + 1);
    if (step === 2) return check();
    const item = items.find(entry => entry.value === choice.value);
    finish();
    accept(kind, { ...item, available: true });
  };
  choice.onchange = () => { error.textContent = ''; };
  refresh.onclick = search;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(byId('wizard-flags').textContent);
      copy.textContent = local('Kopiert', 'Copied');
    } catch {
      copy.textContent = local('Bitte Parameter manuell kopieren', 'Please copy the parameters manually');
    }
  };
}
