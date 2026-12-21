import { getLanguage } from './i18n.js';
import { api } from './media.js';

const local = (de, en) => getLanguage() === 'en' ? en : de;
const byId = id => document.getElementById(id);
const localOnly = { mode: 'same-origin', redirect: 'error', cache: 'no-store' };

// Only this fixed template is HTML. No credentials, device names, or server
// responses are interpolated into the markup.
const accountTemplate = `
  <div class="account-row">
    <h3 data-en="Tailscale account">Tailscale-Konto</h3>
    <div id="account-state" role="status"></div>
    <button id="account-retry" type="button" class="text-button">
      <svg aria-hidden="true"><use href="/icons.svg#refresh"/></svg><span data-en="Check">Prüfen</span>
    </button>
  </div>
  <div id="account-route" hidden>
    <p id="account-route-note"></p>
    <button type="button" class="text-button" id="account-connection" data-en="Internet settings">Internetzugang einrichten</button>
  </div>
  <div id="account-linked" hidden>
    <p id="account-summary"></p>
    <div class="account-row" id="account-actions">
      <button type="button" class="quiet" id="account-change" data-en="Change API key">API-Key ändern</button>
      <button type="button" class="text-button" id="account-disconnect" data-en="Disconnect account">Konto trennen</button>
    </div>
    <div id="account-confirmation" hidden>
      <strong data-en="Disconnect this account from Pull?">Konto jetzt von Pull trennen?</strong>
      <p id="account-disconnect-note"></p>
      <p data-en="Your tunnel and devices stay connected. To revoke the API key itself, use Tailscale’s key settings.">Dein Tunnel und deine Geräte bleiben verbunden. Den API-Key selbst kannst du in der Schlüsselverwaltung von Tailscale widerrufen.</p>
      <div class="account-row">
        <button id="account-disconnect-cancel" class="quiet" type="button" data-en="Cancel">Abbrechen</button>
        <button id="account-disconnect-confirm" class="quiet" type="button" data-en="Disconnect now">Jetzt trennen</button>
      </div>
    </div>
  </div>
  <div id="account-setup" hidden>
    <div id="account-external" hidden>
      <p data-en="An API key file is still available on this server. You can reconnect without entering a new key.">Auf dem Server gibt es noch eine Schlüsseldatei. Du kannst dein Konto damit erneut verbinden.</p>
      <button type="button" class="quiet" id="account-reconnect" data-en="Reconnect using file">Über Datei erneut verbinden</button>
    </div>
    <p id="account-intro" data-en="Connect your account to see devices in the setup guide. Tailscale links open in a new browser tab.">Verbinde dein Konto, um Geräte im Assistenten zu sehen. Tailscale-Links öffnen sich in einem neuen Tab deines Browsers.</p>
    <p id="account-replace-note" data-en="The key settings open in a new browser tab. Pull keeps your existing key until the new one has been verified.">Die Schlüsselverwaltung öffnet sich in einem neuen Tab deines Browsers. Pull ersetzt den bisherigen API-Key erst nach erfolgreicher Prüfung.</p>
    <ol class="account-steps">
      <li id="account-start">
        <strong data-en="Sign up or sign in">Registrieren oder anmelden</strong>
        <p><a href="https://login.tailscale.com/start" target="_blank" rel="noopener noreferrer" data-en="Create a Tailscale account">Tailscale-Konto erstellen</a> <span data-en="or">oder</span> <a href="https://login.tailscale.com/admin" target="_blank" rel="noopener noreferrer" data-en="sign in">anmelden</a></p>
      </li>
      <li id="account-install">
        <strong data-en="Set up your devices if needed">Bei Bedarf Geräte einrichten</strong>
        <p><a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer" data-en="Get Tailscale">Tailscale herunterladen</a><span data-en=". Sign in on the Pull server and your device with the same account.">. Melde den Pull-Server und dein Gerät mit demselben Konto an.</span></p>
      </li>
      <li>
        <strong data-en="Create an API key">API-Key erstellen</strong>
        <p><a id="account-keys" href="https://login.tailscale.com/admin/settings/keys" target="_blank" rel="noopener noreferrer" data-en="Open key settings">Zur Schlüsselverwaltung</a><span data-en=". Select ">. Wähle </span><b>API access tokens → Generate access token</b><span data-en=". Choose an expiry, confirm and copy the token immediately. Return to Pull and paste it below.">. Wähle die Gültigkeitsdauer, bestätige und kopiere den Token sofort. Komm zurück zu Pull und füge ihn unten ein.</span></p>
        <p data-en="If this option is missing, ask your Tailscale administrator about permissions.">Fehlt die Option, frage deinen Tailscale-Administrator nach der Berechtigung.</p>
      </li>
    </ol>
    <label for="account-token" data-en="API key for Pull">API-Key für Pull</label>
    <div class="account-row account-input">
      <input id="account-token" type="password" placeholder="tskey-api-…" maxlength="1024" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="account-token-hint" data-lpignore="true" data-1p-ignore="true">
      <button type="button" id="account-connect" class="quiet"></button>
      <button type="button" class="text-button" id="account-change-cancel" data-en="Cancel" hidden>Abbrechen</button>
    </div>
    <p id="account-token-hint" data-en="The API access token gives Pull access to your account. Pull stores it on this server after verification. An auth key is for device registration. You can generate one later in the setup guide.">Der API access token gibt Pull Zugriff auf dein Konto. Pull speichert ihn nach der Prüfung auf diesem Server. Einen Auth Key zur Geräteanmeldung kannst du später im Assistenten erstellen.</p>
  </div>
  <p id="account-message" role="alert" class="form-error"></p>
  <div id="account-next" hidden>
    <div id="account-guide">
      <div>
        <strong data-en="Send files with Taildrop">Dateien per Taildrop senden</strong>
        <p data-en="Enable “Send Files” in Tailscale and choose one of your devices as the recipient in the setup guide.">Aktiviere „Send Files“ bei Tailscale und wähle im Assistenten eines deiner Geräte als Empfänger.</p>
      </div>
      <div>
        <strong data-en="Use an exit node">Exit Node nutzen</strong>
        <p data-en="Approve your device as an exit node in Tailscale, then test its local proxy in the setup guide.">Gib dein Gerät in Tailscale als Internetzugang frei und prüfe im Assistenten den zugehörigen lokalen Proxy.</p>
      </div>
    </div>
    <button type="button" id="account-wizard" class="text-button"><span></span><svg aria-hidden="true"><use href="/icons.svg#arrow"/></svg></button>
  </div>`;

function failure(status) {
  if (status === 409) return local('Eine andere Kontoanfrage läuft. Versuche es in einem Moment erneut.',
    'Another account request is in progress. Try again in a moment.');
  if (status === 400) return local('Prüfe, ob du den vollständigen API access token kopiert hast.',
    'Check that you copied the entire API access token.');
  if (status === 403 || status === 401) return local('Tailscale verweigert den Zugriff. Prüfe den API-Key und die Berechtigungen.',
    'Tailscale denied access. Check the API key and permissions.');
  if (status === 429) return local('Zu viele Anfragen. Warte vor dem nächsten Versuch mindestens eine Minute.',
    'Too many requests. Wait at least a minute before trying again.');
  return local('Pull konnte die Anfrage nicht abschließen. Prüfe deinen Internetzugang und versuche es erneut.',
    'Pull could not complete the request. Check internet access and try again.');
}

export function initAccount({ openWizard, showConnection }) {
  const panel = byId('account-controls');
  panel.innerHTML = accountTemplate;
  for (const el of panel.querySelectorAll('[data-en]')) el.textContent = local(el.textContent, el.dataset.en);
  const input = byId('account-token');
  const message = byId('account-message');
  const status = byId('account-state');
  const connect = byId('account-connect');
  const retry = byId('account-retry');
  let session, route, state;
  let busy = false;
  let submitting = false;

  function routeHint() {
    const missing = route?.mode === 'unconfigured';
    const blocked = !route || missing || route.paused || !['connected', 'direct'].includes(route.status);
    byId('account-route').hidden = !blocked;
    byId('account-route-note').textContent = missing
      ? local('Wähle zuerst einen Internetzugang und speichere die Einstellungen. Öffne danach wieder Tailscale.',
        'Choose an internet connection and save your settings first. Then return to Tailscale.')
      : local('Der Internetzugang von Pull ist nicht verfügbar. Prüfe die Verbindung und klicke dann auf „Prüfen“.',
        'Pull has no internet access. Check your connection, then click “Check”.');
    return blocked;
  }

  function progress(label) {
    busy = Boolean(label);
    for (const el of panel.querySelectorAll('button, input')) el.disabled = busy;
    input.disabled = connect.disabled = byId('account-reconnect').disabled = busy || !byId('account-route').hidden;
    if (busy) {
      status.dataset.state = 'checking';
      status.textContent = label;
      message.textContent = '';
    } else {
      status.dataset.state = state?.connected ? 'connected' : state?.configured ? 'offline' : 'none';
      status.textContent = !state ? local('Unbekannt', 'Unknown')
        : state.connected ? local('Verbunden', 'Connected')
        : state.configured ? local('Nicht bestätigt', 'Unverified')
        : local('Nicht verbunden', 'Disconnected');
    }
  }

  function view(action = '') {
    input.value = '';
    message.textContent = '';
    const linked = Boolean(state?.configured);
    const changing = action === 'change';
    const confirming = action === 'disconnect';
    byId('account-linked').hidden = !linked;
    byId('account-summary').textContent = state?.source === 'external'
      ? local('Der API-Key stammt aus einer externen Datei auf diesem Server.', 'The API key comes from an external file on this server.')
      : local('Der API-Key ist in Pull auf diesem Server gespeichert.', 'Pull stores the API key on this server.');
    byId('account-disconnect-note').textContent = state?.source === 'external'
      ? local('Pull verwendet die externe Schlüsseldatei danach nicht mehr. Die Datei bleibt erhalten.',
        'Pull will stop using the external key file. The file stays in place.')
      : local('Pull löscht den gespeicherten API-Key.', 'Pull will delete its saved API key.');
    byId('account-actions').hidden = Boolean(action);
    byId('account-confirmation').hidden = !confirming;
    byId('account-setup').hidden = !state || (linked && !changing);
    byId('account-external').hidden = linked || !state?.canReconnect;
    byId('account-start').hidden = byId('account-install').hidden = changing;
    byId('account-intro').hidden = changing;
    byId('account-replace-note').hidden = !changing;
    byId('account-change-cancel').hidden = !changing;
    connect.textContent = changing ? local('API-Key ersetzen', 'Replace API key') : local('Konto verbinden', 'Connect account');
    byId('account-next').hidden = Boolean(action) || !state;
    byId('account-guide').hidden = !state?.connected;
    byId('account-wizard').querySelector('span').textContent = linked
      ? local('Einrichtungsassistent öffnen', 'Open setup guide') : local('Lokale Einrichtung ohne API-Key', 'Local setup without an API key');
    progress();
  }

  function leave() {
    session?.abort();
    session = state = route = null;
    submitting = false;
    input.value = '';
    message.textContent = '';
  }

  async function open(currentRoute) {
    leave();
    route = currentRoute;
    routeHint();
    session = new AbortController();
    const { signal } = session;
    view();
    progress(local('Prüfe Konto …', 'Checking account…'));
    try {
      const current = await api('/api/tailscale/state', { ...localOnly, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
      if (signal.aborted) return;
      state = { ...current, connected: false };
      if (routeHint() || !state.configured) return;
      const account = await api('/api/tailscale/account', { ...localOnly, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
      if (!signal.aborted) state.connected = account.connected === true;
    } catch (error) {
      if (!signal.aborted) {
        view();
        message.textContent = error.status === 400
          ? local('Pull kann die Kontoeinstellungen auf dem Server nicht lesen. Prüfe die Schlüsseldatei und Dateirechte.',
            'Pull cannot read the account settings on the server. Check the key file and its permissions.')
          : failure(error.status);
      }
    } finally {
      if (!signal.aborted && !message.textContent) view();
    }
  }

  async function submit(action) {
    if (!session || busy || !state) return;
    if (action === 'disconnect' && byId('account-confirmation').hidden) return;
    if (action !== 'disconnect' && (connect.disabled || byId('account-setup').hidden)) return;
    if (action === 'connect' && !/^tskey-api-[a-zA-Z0-9_-]+$/.test(input.value.trim())) {
      input.value = '';
      message.textContent = local('Hier brauchst du den API access token mit dem Anfang „tskey-api-“. Öffne die Schlüsselverwaltung für einen neuen API-Key.',
        'Enter an API access token starting with “tskey-api-”. Open key settings to create an API key.');
      input.focus();
      return;
    }
    const disconnect = action === 'disconnect';
    const { signal } = session;
    submitting = true;
    progress(disconnect ? local('Trenne Konto …', 'Disconnecting…') : local('Verbinde Konto …', 'Connecting…'));
    try {
      const request = api('/api/tailscale/' + (disconnect ? 'disconnect' : 'connect'), {
        ...localOnly, method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
        body: JSON.stringify(action === 'connect' ? { confirm: true, key: input.value.trim() } : { confirm: true })
      });
      input.value = '';
      const result = await request;
      if (signal.aborted) return;
      state = disconnect ? result : { configured: true, connected: result.connected, source: action === 'reconnect' ? 'external' : 'pull' };
      view();
      status.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (signal.aborted) return;
      progress();
      message.textContent = failure(error.status);
      if (!error.status) message.textContent = local('Keine Bestätigung erhalten. Prüfe den Kontostatus erneut.', 'No confirmation received. Check the account status again.');
      else if (state.configured && !disconnect) message.textContent += local(' Der bisherige API-Key bleibt erhalten.', ' Your existing API key is unchanged.');
      message.scrollIntoView({ block: 'nearest' });
    } finally {
      if (!signal.aborted) submitting = false;
    }
  }

  function preventSave() {
    if (!session) return false;
    if (submitting) {
      status.scrollIntoView({ block: 'nearest' });
      return true;
    }
    if (!input.value.trim()) return false;
    message.textContent = state?.configured
      ? local('Klicke auf „API-Key ersetzen“ oder leere das Feld.', 'Select “Replace API key” or clear the field.')
      : local('Klicke auf „Konto verbinden“ oder leere das Feld.', 'Select “Connect account” or clear the field.');
    connect.focus();
    message.scrollIntoView({ block: 'nearest' });
    return true;
  }

  retry.onclick = async () => {
    input.value = '';
    if (!session || busy) return;
    const { signal } = session;
    progress(local('Prüfe Verbindung …', 'Checking connection…'));
    const updated = await api('/api/routing', { ...localOnly, signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]) }).catch(() => null);
    if (!signal.aborted) open(updated);
  };
  byId('account-connection').onclick = showConnection;
  byId('account-wizard').onclick = openWizard;
  byId('account-change').onclick = () => { view('change'); input.focus(); };
  byId('account-disconnect').onclick = () => { view('disconnect'); byId('account-disconnect-cancel').focus(); };
  byId('account-disconnect-cancel').onclick = byId('account-change-cancel').onclick = () => { view(); byId('account-change').focus(); };
  byId('account-disconnect-confirm').onclick = () => submit('disconnect');
  byId('account-reconnect').onclick = () => submit('reconnect');
  connect.onclick = () => submit('connect');
  input.oninput = () => { message.textContent = ''; };
  input.onkeydown = event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    connect.focus();
  };
  window.addEventListener('pagehide', leave);
  return { open, leave, preventSave };
}
