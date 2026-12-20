import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Gateway } from '../gateway.js';
import { GALAXY_PROXY, loadLocalMediaProxy, mediaProxy, routingSettings, saveRoutingMode } from '../media-proxy.js';
import { identifiedExit, processOptions } from '../tailscale.js';
import { selectedAuthentication } from '../profiles.js';
import { getLanguage, setLanguage, t, serverMessage } from '../public/i18n.js';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'pull-route-'));
  const original = { ...process.env };
  Object.assign(process.env, { HOME: root, XDG_CONFIG_HOME: path.join(root, '.config'),
    XDG_RUNTIME_DIR: root, PULL_TAILSCALE_SOCKET: path.join(root, 'missing.sock'),
    PULL_DOWNLOAD_ROOT: path.join(root, 'downloads'), YTDLP_BIN: path.join(root, 'downloader') });
  for (const name of ['DOWNLOAD_PROXY','PULL_MEDIA_PROXY','YTDLP_COOKIES','YTDLP_COOKIES_FROM_BROWSER','PULL_YOUTUBE_COOKIES']) delete process.env[name];
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
    await rm(root, { force: true, recursive: true });
  });
  return root;
}

test('die TLS-Prüfung wird zusammengefasst, ein Ausfall sperrt bis zum nächsten positiven Nachweis', async t => {
  const root = await fixture(t);
  await mkdir(path.join(root, '.local/share/yt-a52'), {recursive:true});
  await writeFile(path.join(root, '.local/share/yt-a52/phone'), 'pinned');
  assert.equal(loadLocalMediaProxy(), GALAXY_PROXY);
  let now = 0, listener = true, phone = true, tls = true, probes = 0;
  const gateway = new Gateway({ now: () => now, listener: async () => listener, phone: async () => phone,
    tunnel: async () => { probes++; return tls; } });
  assert.equal(gateway.status().status, 'checking');
  await Promise.all([gateway.requireConnection(), gateway.requireConnection()]);
  assert.equal(probes, 1);
  now += 5000;
  await gateway.requireConnection();
  assert.equal(probes, 1);
  listener = false; now += 5000;
  await assert.rejects(gateway.requireConnection(), /pausiert/);
  assert.equal(gateway.status().status, 'offline');
  listener = true; tls = false; now += 5000;
  await assert.rejects(gateway.requireConnection(), /pausiert/);
  phone = false; tls = true; now += 5000;
  await assert.rejects(gateway.requireConnection(), /pausiert/);
  phone = true; now += 5000;
  await gateway.requireConnection();
  assert.equal(gateway.status().status, 'connected');
  assert.equal(probes, 3);
});

test('eine neue Installation sperrt externe Anfragen bis zur Wahl und verwendet nur bestätigte Browserprofile', async t => {
  const root = await fixture(t);
  const marker = path.join(root, 'calls');
  await writeFile(process.env.YTDLP_BIN, '#!/bin/sh\necho called >> "' + marker + '"\necho \'{"title":"Test","extractor":"Generic"}\'\n', {mode:0o700});
  const profile = path.join(root, '.config/google-chrome/Profile 2');
  await mkdir(profile, {recursive:true});
  process.env.PULL_YOUTUBE_COOKIES = path.join(root, 'secret-jar');
  await writeFile(process.env.PULL_YOUTUBE_COOKIES, 'fake cookie');
  const { app, gateway } = await import('../server.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (endpoint, status, body, origin) => {
    const response = await fetch(base + '/api/' + endpoint, { method: !body ? 'GET' : endpoint === 'routing' ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin || base }, body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const initial = await call('routing', 200);
  assert.equal(initial.mode, 'unconfigured');
  assert.equal(initial.paused, true);
  assert.equal(initial.pinned, false);
  assert.doesNotMatch(JSON.stringify(initial), /secret-jar|fake cookie|pull-route-|google-chrome/);
  assert.equal(initial.profiles.length, 1);
  const url = 'https://example.org/sample.mp4';
  await call('info', 503, {url});
  await call('downloads', 503, {url});
  assert.deepEqual(await call('downloads', 200), []);
  await assert.rejects(access(marker));
  await call('routing', 403, {mode:'normal',confirmDirect:true}, 'https://example.org');
  await call('routing', 400, {mode:'normal'});
  await call('routing', 400, {mode:'proxy',proxyPort:17854});
  await call('routing', 400, {mode:'tailscale',connectionId:'not-a-device'});
  await call('routing', 400, {mode:'normal',confirmDirect:true,auth:{youtube:'chrome:/secret',other:'none'}});
  const auth = {youtube:initial.profiles[0].value, other:'none'};
  await call('routing', 400, {mode:'normal',confirmDirect:true,auth});
  const direct = await call('routing', 200, {mode:'normal',confirmDirect:true,auth,confirmYouTube:true});
  assert.equal(direct.status,'direct');
  assert.deepEqual(selectedAuthentication('youtube'), ['--cookies-from-browser','chrome:'+profile]);
  assert.deepEqual(selectedAuthentication('other'), []);
  assert.equal(loadLocalMediaProxy(), '');
  assert.deepEqual(routingSettings().auth, auth);
  assert.doesNotMatch(await readFile(path.join(root, '.config/yt-dl-web/routing.json'),'utf8'), /google-chrome|secret-jar|fake cookie|Profile 2/);
  await rm(profile,{recursive:true});
  assert.throws(() => selectedAuthentication('youtube'), /nicht verfügbar/);
  let online = false;
  gateway.listener = async () => online;
  gateway.tunnel = async () => true;
  const paused = await call('routing', 200, {mode:'proxy',proxyPort:19876,auth:{youtube:'none',other:'none'}});
  assert.equal(paused.status, 'offline');
  await call('info', 503, {url});
  await call('downloads', 503, {url});
  await assert.rejects(access(marker));
  assert.equal(loadLocalMediaProxy(), 'http://127.0.0.1:19876');
  online = true;
  gateway.now = () => Date.now() + 5000;
  const recovered = await call('routing', 200);
  assert.equal(recovered.status,'connected');
  await call('info', 200, {url});
  assert.equal((await readFile(marker,'utf8')).trim(), 'called');
  assert.equal(mediaProxy(),'http://127.0.0.1:19876');
});

test('Tailscale-Profile sind an die lokale Userspace-Instanz und den bestätigten Ausgang gebunden', async t => {
  await fixture(t);
  loadLocalMediaProxy();
  const args = ['tailscaled','--tun=userspace-networking','--socket','/tmp/daemon.sock','--outbound-http-proxy-listen=127.0.0.1:19333'];
  assert.equal(processOptions(args).proxyPort, 19333);
  for (const value of ['127.0.0.1:17854','0.0.0.0:1234','[::]:4444','remote:8080']) {
    assert.equal(processOptions([...args.slice(0,-1),'--outbound-http-proxy-listen='+value]), null);
  }
  assert.equal(processOptions(args.slice(2)),null);
  const peer = { ID:'nExit', UserID:1, ExitNode:true, ExitNodeOption:true, HostName:'Studio', AllowedIPs:['0.0.0.0/0','::/0'] };
  const status = {BackendState:'Running',Self:{ID:'nClient',UserID:1},ExitNodeStatus:{ID:'nExit'},Peer:{peer}};
  const entry = identifiedExit(status,19333);
  assert.equal(entry.label,'Studio');
  assert.doesNotMatch(JSON.stringify(entry),/nExit|nClient/);
  assert.notEqual(identifiedExit(status,19334).value,entry.value);
  for (const change of [{HostName:'Redmi'}, {UserID:2},{ID:'nOther'},{Expired:true},{ExitNode:false},{AllowedIPs:[]}]) {
    assert.equal(identifiedExit({...status,Peer:{peer:{...peer,...change}}},19333),null);
  }
  saveRoutingMode('tailscale', false, { connection: entry });
  assert.equal(loadLocalMediaProxy(),'http://127.0.0.1:19333');
  const gateway = new Gateway({listener: async () => true, tunnel:async () => true});
  await assert.rejects(gateway.requireConnection(), /pausiert/);
  assert.equal(gateway.status().mode, 'tailscale');
  saveRoutingMode('normal', true);
  loadLocalMediaProxy();
  assert.equal(routingSettings().connections[0].value,entry.value);
});

test('die Sprache beginnt auf Deutsch, Englisch erfasst Bedienung und bekannte Serverfehler', () => {
  assert.equal(getLanguage(),'de');
  assert.equal(t('Analysieren'),'Analysieren');
  setLanguage('en');
  assert.equal(t('Analysieren'),'Analyze');
  assert.match(t('Stoppen & speichern'),/Stop/i);
  assert.match(serverMessage('Die gewählte Cookie-Datei ist nicht verfügbar.'),/cookie/i);
  setLanguage('de');
});
