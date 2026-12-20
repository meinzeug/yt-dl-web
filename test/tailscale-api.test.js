import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TailscaleAccount, TailscaleError } from '../tailscale-api.js';

const admin = 'tskey-api-' + 'test';
const enrollment = 'tskey-auth-' + 'example';
const base = 'https://api.tailscale.com/api/v2/tailnet/-/';
const direct = task => task();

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
    const res = await fetch(url + '/api/tailscale/enroll', { method:'POST',
      headers:{'content-type':'application/json', origin,'sec-fetch-site':site}, body:JSON.stringify({confirm}) });
    assert.equal(res.status, status);
    assert.doesNotMatch(await res.text(), /tskey/);
  }
});
