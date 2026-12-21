import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TailscaleAccount, TailscaleError } from '../tailscale-api.js';

const admin = 'tskey-api-' + 'test';
const enrollment = 'tskey-auth-' + 'example';
const base = 'https://api.tailscale.com/api/v2/tailnet/-/';
const direct = task => task();
const settings = () => join(process.env.XDG_CONFIG_HOME || join(process.env.HOME, '.config'), 'yt-dl-web', 'tailscale-account.json');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pull-account-'));
  const env = { ...process.env };
  process.env.HOME = root;
  process.env.XDG_CONFIG_HOME = root;
  process.env.PULL_DOWNLOAD_ROOT = join(root, 'downloads');
  process.env.PULL_TAILSCALE_API_KEY_FILE = join(root, 'api');
  delete process.env.DOWNLOAD_PROXY;
  delete process.env.PULL_MEDIA_PROXY;
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await rm(root, { force: true, recursive: true });
  });
  return process.env.PULL_TAILSCALE_API_KEY_FILE;
}

test('Kontostatus bleibt lokal, Trennung übersteht den Neustart und verändert die externe Datei nie', async t => {
  const file = await fixture(t);
  let requests = 0;
  const fetch = async (url, init) => {
    requests++;
    assert.equal(url, base + 'devices?fields=all');
    assert.equal(init.method, 'GET');
    return Response.json({ devices: [] });
  };
  const account = new TailscaleAccount({ fetch });
  const empty = { configured: false, connected: false, source: 'none', canReconnect: false };
  assert.deepEqual(await account.state(), empty);
  await writeFile(file, admin + '\n');
  const before = await stat(file);
  const external = { configured: true, connected: false, source: 'external', canReconnect: true };
  assert.deepEqual(await account.state(), external);
  assert.equal(requests, 0);
  await account.account(direct);
  assert.deepEqual(await account.state(), { ...external, connected: true });
  const disconnected = { ...empty, canReconnect: true };
  assert.deepEqual(await account.disconnect(), disconnected);
  const restarted = new TailscaleAccount({ fetch });
  assert.deepEqual(await restarted.state(), disconnected);
  assert.equal((await restarted.account(direct)).configured, false);
  await assert.rejects(restarted.enroll(direct), { status: 400 });
  assert.equal(requests, 1);
  const result = await restarted.connect(direct);
  assert.equal(result.connected, true);
  assert.deepEqual(await restarted.state(), { ...external, connected: true });
  assert.equal(requests, 2);
  assert.deepEqual(await new TailscaleAccount({ fetch }).state(), external);
  assert.doesNotMatch(await readFile(settings(), 'utf8'), /tskey/);
  assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
  assert.equal(await readFile(file, 'utf8'), admin + '\n');
});

test('nur ein erfolgreich geprüfter Schlüssel wird lokal und atomar mit Modus 0600 gespeichert', async t => {
  const file = await fixture(t);
  delete process.env.XDG_CONFIG_HOME;
  let checked = false;
  let requests = 0;
  const fetch = async (url, init) => {
    requests++;
    assert.ok(checked);
    assert.equal(url, base + 'devices?fields=all');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Basic ' + Buffer.from(admin + ':').toString('base64'));
    if (requests === 1) await assert.rejects(stat(settings()), { code: 'ENOENT' });
    return Response.json({ devices: [{ nodeId: 'nTest', hostname: admin, os: admin }] });
  };
  const account = new TailscaleAccount({ fetch });
  const guarded = async task => {
    checked = true;
    try { return await task(); } finally { checked = false; }
  };
  for (const invalid of [undefined, '', null, {}, [admin], enrollment, admin + '\nextra', admin + 'x'.repeat(1024)]) {
    await assert.rejects(account.connect(guarded, invalid), { status: 400 });
  }
  await assert.rejects(account.connect(async () => { throw new Error('offline'); }, admin), /offline/);
  assert.equal(requests, 0);
  const result = await account.connect(guarded, ' ' + admin + '\n');
  assert.equal(result.connected, true);
  assert.doesNotMatch(JSON.stringify(result), /tskey/);
  assert.equal((await stat(settings())).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(join(process.env.HOME, '.config', 'yt-dl-web')), ['tailscale-account.json']);
  const pull = { configured: true, connected: true, source: 'pull', canReconnect: false };
  assert.deepEqual(await account.state(), pull);
  const restarted = new TailscaleAccount({ fetch });
  assert.deepEqual(await restarted.state(), { ...pull, connected: false });
  await restarted.account(guarded);
  assert.deepEqual(await restarted.state(), pull);
  await restarted.disconnect();
  assert.doesNotMatch(await readFile(settings(), 'utf8'), /tskey|test/);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  assert.equal(requests, 2);
});

test('fehlerhafte Kontowechsel verwerfen die bisherige Auswahl nicht und geben keine Schlüssel preis', async t => {
  const file = await fixture(t);
  await writeFile(file, admin + 'External');
  const account = new TailscaleAccount({ fetch: async () => Response.json({ devices: [] }) });
  await account.connect(direct, admin);
  const prior = await readFile(settings(), 'utf8');
  for (const fetch of [
    async () => { throw new Error(admin); },
    async () => Response.json({ error: admin }),
    async () => new Response(admin, { status: 403 })
  ]) {
    const attempt = new TailscaleAccount({ fetch });
    await assert.rejects(attempt.connect(direct, admin + 'Other'), error =>
      error instanceof TailscaleError && !error.message.includes(admin));
    assert.equal(await readFile(settings(), 'utf8'), prior);
  }
  assert.equal((await account.state()).source, 'pull');
  await account.connect(direct);
  assert.equal((await account.state()).source, 'external');
  assert.doesNotMatch(await readFile(settings(), 'utf8'), /tskey/);
});

test('beschädigte, unsichere oder mit der externen Datei verwechselte Einstellungen bleiben gesperrt', async t => {
  const file = await fixture(t);
  await writeFile(file, admin);
  await mkdir(join(process.env.HOME, 'yt-dl-web'), { mode: 0o700 });
  let requests = 0;
  const account = new TailscaleAccount({ fetch: async () => { requests++; return Response.json({ devices: [] }); } });
  for (const text of ['{"key":"' + admin, '{}', '{"version":1,"source":"pull","key":"bad"}']) {
    await writeFile(settings(), text, { mode: 0o600 });
    await assert.rejects(account.state(), error => error.status === 400 && !error.message.includes(admin));
    await assert.rejects(account.account(direct), { status: 400 });
    await assert.rejects(account.enroll(direct), { status: 400 });
  }
  await writeFile(settings(), '{"version":1,"source":"external"}');
  await chmod(settings(), 0o644);
  await assert.rejects(account.account(direct), { status: 400 });
  await rm(settings());
  await symlink(file, settings());
  await assert.rejects(account.account(direct), { status: 400 });
  assert.equal(requests, 0);
  await account.disconnect();
  assert.equal(await readFile(file, 'utf8'), admin);
  const before = await readFile(settings(), 'utf8');
  process.env.PULL_TAILSCALE_API_KEY_FILE = settings();
  await assert.rejects(account.disconnect(), { status: 400 });
  assert.equal(await readFile(settings(), 'utf8'), before);
});

test('verbinden, trennen und Geräteanmeldung schließen parallele Wechsel aus', async t => {
  await writeFile(await fixture(t), admin);
  for (const action of ['connect', 'enroll', 'account']) {
    const waiting = Promise.withResolvers();
    const started = Promise.withResolvers();
    const account = new TailscaleAccount({ fetch: async (_url, init) => {
      started.resolve();
      await waiting.promise;
      return Response.json(init.method === 'POST'
        ? { key: enrollment, expires: new Date(Date.now() + 600_000).toISOString() } : { devices: [] });
    } });
    const work = account[action](direct);
    await started.promise;
    await assert.rejects(account.connect(direct, admin), { status: 409 });
    await assert.rejects(account.disconnect(), { status: 409 });
    await assert.rejects(account.enroll(direct), { status: 409 });
    waiting.resolve();
    await work;
    const disconnecting = account.disconnect();
    await assert.rejects(account.connect(direct), { status: 409 });
    await disconnecting;
    await rm(settings());
  }
});

test('die API bleibt ohne Datei optional, lehnt Links und falsche Schlüssel ab und respektiert den Kill-Switch', async t => {
  const file = await fixture(t);
  let requests = 0;
  const account = new TailscaleAccount({ fetch: () => { requests++; } });
  assert.deepEqual(await account.account(direct), { connected: false, configured: false, canEnroll: false, devices: [] });
  await assert.rejects(account.enroll(direct), {status:400});
  await writeFile(file + '.target', admin);
  await symlink(file + '.target', file);
  await assert.rejects(account.account(direct), {status:400});
  await rm(file);
  await writeFile(file, enrollment);
  await assert.rejects(account.account(direct), {status:400});
  await writeFile(file, admin);
  const offline = async () => { throw new Error('offline'); };
  await assert.rejects(account.account(offline), /offline/);
  await assert.rejects(account.enroll(offline), /offline/);
  assert.equal(requests, 0);
});

test('Geräteliste nutzt die geschützte Route, entfernt Kontodaten und fasst gleichzeitige Anfragen zusammen', async t => {
  const path = await fixture(t);
  await writeFile(path, admin + '\n');
  const defaults = ['0.0.0.0/0', '::/0'];
  const device = { nodeId: 'private-id', hostname: 'Phone.private-account', user: 'private-name', os: 'android',
    connectedToControl: false, authorized: true, advertisedRoutes: defaults, enabledRoutes: defaults };
  const calls = [];
  let now = 0, routes = 0;
  const account = new TailscaleAccount({ now: () => now, fetch: async (url, init) => {
    calls.push({url, init});
    return Response.json({devices: [device, { ...device, isExternal:true }]});
  } });
  const guarded = async task => { routes++; return task(); };
  const [a,b] = await Promise.all([account.account(guarded), account.account(guarded)]);
  assert.deepEqual(a,b);
  assert.equal(calls.length, 1);
  assert.equal(routes, 1);
  assert.equal(calls[0].url, base + 'devices?fields=all');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.headers.Authorization, 'Basic ' + Buffer.from(admin + ':').toString('base64'));
  assert.doesNotMatch(JSON.stringify(a), /private|tskey/);
  assert.equal(a.devices.length, 1);
  assert.equal(a.devices[0].label, 'Phone');
  assert.equal(a.devices[0].exitApproved, true);
  assert.equal(a.devices[0].online, false);
  now = 16_000;
  await account.account(guarded);
  assert.equal(routes, 2);
  await writeFile(path, admin + '2');
  await account.account(guarded);
  assert.equal(routes, 3);
});

test('nur kurzlebige Einmalschlüssel für ein Gerät, ohne automatische Freigabe und ohne Rückgabe des Verwaltungsschlüssels', async t => {
  await writeFile(await fixture(t), admin);
  const calls = [];
  const expires = new Date(Date.now() + 600_000).toISOString();
  const account = new TailscaleAccount({ fetch: async (url, init) => {
    calls.push({ url, init });
    return Response.json({ key:enrollment, expires, extra:admin, capabilities:JSON.parse(init.body).capabilities });
  } });
  assert.deepEqual(await account.enroll(direct), {key:enrollment, expiresAt:expires});
  await assert.rejects(account.enroll(direct), {status:429});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, base + 'keys');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'error');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.expirySeconds, 600);
  assert.deepEqual(body.capabilities.devices.create, { reusable:false, ephemeral:false, preauthorized:false });
  for (const data of [{key:admin, expires}, {key:enrollment, expires:'2099-12-01'},
    {key:enrollment, expires, capabilities:{devices:{create:{reusable:true}}}}]) {
    const invalid = new TailscaleAccount({fetch:async () => Response.json(data)});
    await assert.rejects(invalid.enroll(direct), {status:503});
  }
});

test('keine Weiterleitung, keine vertraulichen Fehlerdetails oder schnellen Wiederholungen bei API-Sperren', async t => {
  await writeFile(await fixture(t), admin);
  for (const status of [302,401,403,429,500]) {
    let count = 0;
    const account = new TailscaleAccount({fetch:async () => {
      count++;
      return new Response(admin, {status,headers:{'retry-after':'120'}});
    }});
    await assert.rejects(account.account(direct), error => error instanceof TailscaleError && !error.message.includes(admin));
    if ([401,403,429].includes(status)) await assert.rejects(account.enroll(direct), {status:429});
    assert.equal(count, 1);
  }
});

test('lokale API erlaubt keine Anmeldung ohne explizite Bestätigung im selben Ursprung', async t => {
  const path = await fixture(t);
  const {app} = await import('../server.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const info = await fetch(url + '/api/tailscale/account');
  assert.equal(info.status, 200);
  assert.match(info.headers.get('cache-control'), /no-store/);
  assert.equal(info.headers.get('etag'), null);
  assert.equal((await info.json()).configured,false);
  await writeFile(path, admin);
  for (const [origin, site, confirm, status] of [[url, 'same-origin',false,403],
      ['https://example.org','cross-site',true,403], [url,'none',true,403], [url,'same-origin',true,503]]) {
    for (const action of ['enroll', 'connect', 'disconnect']) {
      const res = await fetch(url + '/api/tailscale/' + action, { method:'POST',
        headers:{'content-type':'application/json', origin,'sec-fetch-site':site},
        body:JSON.stringify({confirm, ...(action === 'connect' && { key: admin + 'New' })}) });
      assert.equal(res.status, action === 'disconnect' && status === 503 ? 200 : status);
      assert.doesNotMatch(await res.text(), /tskey/);
    }
  }
  const state = await fetch(url + '/api/tailscale/state');
  assert.match(state.headers.get('cache-control'), /no-store/);
  assert.equal(state.headers.get('etag'), null);
  assert.deepEqual(await state.json(), { configured: false, connected: false, source: 'none', canReconnect: true });
  assert.equal(await readFile(path, 'utf8'), admin);
});
