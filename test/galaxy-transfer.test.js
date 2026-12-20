import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { link, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTaildrop, listTransferTargets, sendToGalaxy } from '../galaxy-transfer.js';
import { inspectDaemon } from '../tailscale-local.js';

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'pull-taildrop-'));
  const id = randomUUID();
  const runtime = path.join(root, 'yt-a52');
  const config = path.join(root, '.local/share/yt-a52');
  const directory = path.join(root, id);
  const pin = path.join(config, 'phone');
  const filePath = path.join(directory, 'Küste #1 + 2?.mp4');
  const contents = Buffer.alloc(512 * 1024, 17);
  const job = { id, filePath, size: contents.length, mode: 'video', status: 'complete' };
  for (const dir of [runtime, config, directory]) await mkdir(dir, { recursive: true });
  await writeFile(pin, 'nGalaxy\n');
  await writeFile(filePath, contents);
  const peer = {
    ID: 'nGalaxy', UserID: 1, OS: 'android', ExitNode: true, TaildropTarget: 1, Online: false
  };
  const status = {
    BackendState: 'Running', Self: { UserID: 1 }, ExitNodeStatus: { ID: 'nGalaxy', Online: false },
    Peer: { other: { ...peer, ID: 'nOther', Online: true }, phone: peer }
  };
  const api = { job, status, peer, contents, pin, uploads: [], result: 200 };
  const daemon = createServer(async (req, res) => {
    assert.equal(req.headers.host, 'local-tailscaled.sock');
    if (req.method === 'GET' && req.url === '/localapi/v0/status') {
      res.end(JSON.stringify(status));
      return;
    }
    const body = [];
    for await (const chunk of req) body.push(chunk);
    api.uploads.push({ method: req.method, url: req.url, body: Buffer.concat(body), size: req.headers['content-length'] });
    res.writeHead(api.result, { Location: 'http://example.invalid/never' });
    res.end(api.result === 200 ? '' : 'sensitive device details');
  });
  daemon.listen(path.join(runtime, 'daemon.sock'));
  await once(daemon, 'listening');
  for (const key of ['HOME', 'XDG_RUNTIME_DIR']) {
    const previous = process.env[key];
    process.env[key] = root;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  t.after(async () => {
    await new Promise(resolve => daemon.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  return api;
}

async function otherInstallation(t) {
  const api = await setup(t);
  await rm(api.pin);
  api.status.Self.ID = 'nSelf';
  api.peer.HostName = 'Handy';
  Object.assign(api.status.Peer.other, {
    HostName: 'Mein PC', OS: 'windows', ExitNode: false,
    TailscaleIPs: ['100.64.0.1'], DNSName: 'privat.tailnet.ts.net'
  });
  const previous = process.env.PULL_TAILSCALE_SOCKET;
  process.env.PULL_TAILSCALE_SOCKET = path.join(process.env.XDG_RUNTIME_DIR, 'yt-a52', 'daemon.sock');
  t.after(() => {
    if (previous === undefined) delete process.env.PULL_TAILSCALE_SOCKET;
    else process.env.PULL_TAILSCALE_SOCKET = previous;
  });
  return api;
}

// Model a second /proc entry with its own local HTTP-over-Unix server. The
// test never enumerates the host's daemons or contacts a real Tailscale node.
async function userspaceFixture(t) {
  const primary = await otherInstallation(t);
  const systemSocket = process.env.PULL_TAILSCALE_SOCKET;
  delete process.env.PULL_TAILSCALE_SOCKET;
  const dir = await mkdtemp(path.join(tmpdir(), 'pull-daemon-'));
  const socketPath = path.join(dir, 'private.sock');
  const status = {
    BackendState: 'Running', Self: { ID: 'nSecondary', UserID: 2 },
    Peer: {
      phone: { ...primary.peer, ID: 'nMobile', HostName: 'Telefon', UserID: 2 },
      otherAccount: primary.peer
    }
  };
  const uploads = [];
  const daemon = createServer(async (req, res) => {
    if (req.method === 'GET') return res.end(JSON.stringify(status));
    for await (const chunk of req) uploads.push(chunk);
    res.end();
  });
  await once(daemon.listen(socketPath), 'listening');
  t.after(async () => {
    await new Promise(resolve => daemon.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const root = path.join(dir, 'proc');
  const socketView = root + '/root' + socketPath;
  for (const child of ['fd', 'ns', 'net']) await mkdir(path.join(root, child), { recursive: true });
  await mkdir(path.dirname(socketView), { recursive: true });
  await link(socketPath, socketView);
  await symlink('/usr/bin/tailscaled', root + '/exe');
  await symlink(await readlink('/proc/self/ns/net'), root + '/ns/net');
  await symlink('socket:[12345]', root + '/fd/7');
  await writeFile(root + '/cmdline', ['tailscaled', '--tun=userspace-networking', '--socket', socketPath, ''].join('\0'));
  await writeFile(root + '/net/unix', '0: 2 0 00010000 0001 01 12345 ' + socketPath + '\n');
  const discover = async () => [await inspectDaemon(root, { requireProxy: false })].filter(Boolean);
  const directory = createTaildrop({ systemSocket, discover });
  return { primary, root, socketPath, status, uploads, directory, discover };
}

test('System- und Userspace-Socket liefern nur eigene Geräte, auch ohne aktiven HTTP-Proxy',
  { skip: process.platform !== 'linux' }, async t => {
    const { primary, status, uploads, directory, discover } = await userspaceFixture(t);
    const devices = await directory.listTransferTargets();
    assert.deepEqual(devices.map(item => item.label), ['Handy', 'Mein PC', 'Telefon']);
    assert.doesNotMatch(JSON.stringify(devices), /nMobile|nSecondary|private\.sock|pull-daemon|tailnet/);
    const { value } = devices[2];
    const withoutSystem = createTaildrop({ systemSocket: primary.pin, discover });
    assert.deepEqual(await withoutSystem.listTransferTargets(), [devices[2]]);
    await withoutSystem.checkTransferTarget(value);
    await withoutSystem.sendToGalaxy(primary.job, value);
    assert.deepEqual(Buffer.concat(uploads), primary.contents);
    status.Self.ID = 'nReplacement';
    await assert.rejects(directory.sendToGalaxy(primary.job, value), /gewählte Gerät/);
    assert.deepEqual(Buffer.concat(uploads), primary.contents);
    assert.equal(primary.uploads.length, 0);
  });

test('Werden Besitzer oder Listener nicht bestätigt, entfällt nur der betroffene lokale Dienst',
  { skip: process.platform !== 'linux' }, async t => {
    const { primary, root, socketPath, uploads, directory } = await userspaceFixture(t);
    const target = (await directory.listTransferTargets()).find(item => item.label === 'Telefon');
    assert.equal(await inspectDaemon(root, { requireProxy: true }), null);
    await writeFile(root + '/net/unix', '0: 2 0 00010000 0001 01 9999 ' + socketPath + '\n');
    assert.equal(await inspectDaemon(root, { requireProxy: false }), null);
    assert.equal((await directory.listTransferTargets()).length, 2);
    await assert.rejects(directory.sendToGalaxy(primary.job, target.value), /gewählte Gerät/);
    assert.equal(uploads.length, 0);
    assert.equal(primary.uploads.length, 0);
  });

test('Expliziter Socket und A52-Bindung schließen die Suche nach anderen Diensten aus', async t => {
  const api = await otherInstallation(t);
  let calls = 0;
  const directory = createTaildrop({ systemSocket: api.pin, discover: async () => { calls++; return []; } });
  assert.equal((await directory.listTransferTargets()).length, 2);
  process.env.PULL_TAILSCALE_SOCKET = api.job.filePath;
  await assert.rejects(directory.listTransferTargets(), /Keine Verbindung/);
  await writeFile(api.pin, 'nGalaxy');
  assert.equal((await directory.listTransferTargets()).length, 1);
  assert.equal(calls, 0);
});

test('andere Installationen zeigen nur eigene berechtigte Geräte und opake Werte', async t => {
  const { status, peer, job, uploads } = await otherInstallation(t);
  Object.assign(status.Peer, {
    foreign: { ...peer, ID: 'nForeign', UserID: 2 },
    self: { ...peer, ID: 'nSelf' },
    blocked: { ...peer, ID: 'nBlocked', NoFileSharingReason: 'privat' },
    expired: { ...peer, ID: 'nExpired', Expired: true },
    disabled: { ...peer, ID: 'nDisabled', TaildropTarget: 0 },
    unsafe: { ...peer, ID: '../nOther' }
  });
  const devices = await listTransferTargets();
  assert.deepEqual(devices.map(item => item.label), ['Handy', 'Mein PC']);
  for (const device of devices) {
    assert.deepEqual(Object.keys(device).sort(), ['label', 'value']);
    assert.match(device.value, /^[a-f0-9]{64}$/);
  }
  assert.notEqual(devices[0].value, devices[1].value);
  assert.deepEqual(devices, await listTransferTargets());
  await sendToGalaxy(job, devices[1].value);
  assert.equal(uploads.length, 1);
  assert.match(uploads[0].url, /^\/localapi\/v0\/file-put\/nOther\//);
});

test('Gerätenamen enthalten weder Adressen noch Kennungen und sind bei gleichen Namen unterscheidbar', async t => {
  const { status, peer } = await otherInstallation(t);
  for (const [i, HostName] of ['100.64.0.2', 'fe80::234', 'name@example.com', 'Handy.tailnet.ts.net', 'nSecret4'].entries()) {
    status.Peer['item' + i] = { ...peer, ID: 'nSecret' + i, HostName };
  }
  const devices = await listTransferTargets();
  assert.equal(devices.length, 7);
  assert.equal(new Set(devices.map(device => device.label)).size, devices.length);
  assert.doesNotMatch(JSON.stringify(devices), /100\.64|fe80::|name@|example|tailnet|nSecret|nOther|nGalaxy/);
});

test('eine veraltete oder ungültige Auswahl erlaubt keinen Versand an ein Ersatzgerät', async t => {
  const { status, job, uploads } = await otherInstallation(t);
  const target = (await listTransferTargets()).find(item => item.label === 'Mein PC').value;
  const other = status.Peer.other;
  for (const value of ['', undefined, null, 'nOther', 'Mein PC', '0'.repeat(64), [target]]) {
    await assert.rejects(sendToGalaxy(job, value), /nicht erreichbar/);
  }
  for (const change of [{ UserID: 7 }, { TaildropTarget: 0 }, { ID: 'nReplacement' }, { Expired: true }]) {
    status.Peer.other = { ...other, ...change };
    await assert.rejects(sendToGalaxy(job, target), /gewählte Gerät/);
  }
  delete status.Peer.other;
  await assert.rejects(sendToGalaxy(job, target), /gewählte Gerät/);
  assert.equal(uploads.length, 0);
});

test('A52 bleibt Standard, ein weiteres eigenes Gerät ist als Empfänger wählbar', async t => {
  const { job, uploads, pin } = await otherInstallation(t);
  await writeFile(pin, 'nGalaxy');
  const alternatives = await listTransferTargets();
  assert.equal(alternatives.length, 1);
  assert.equal(alternatives[0].label, 'Mein PC');
  await sendToGalaxy(job, alternatives[0].value);
  assert.match(uploads[0].url, /file-put\/nOther\//);
  await sendToGalaxy(job);
  assert.match(uploads[1].url, /file-put\/nGalaxy\//);
  await writeFile(pin, '');
  await assert.rejects(sendToGalaxy(job, alternatives[0].value), /gewählte Gerät/);
  assert.equal(uploads.length, 2);
});

test('eine externe URL oder eine gewöhnliche Datei kann den Unix-Socket nicht ersetzen', async t => {
  const { job, uploads } = await otherInstallation(t);
  const target = (await listTransferTargets())[0].value;
  for (const invalid of ['http://example.invalid', '', 'relative.sock', job.filePath]) {
    process.env.PULL_TAILSCALE_SOCKET = invalid;
    await assert.rejects(listTransferTargets(), /^Error: Keine Verbindung zum lokalen Tailscale-Dienst\.$/);
    await assert.rejects(sendToGalaxy(job, target), /gewählte Gerät/);
  }
  assert.equal(uploads.length, 0);
});

test('Taildrop sendet das vollständige Video nur an die feste ID, auch bei veraltetem Online-Status', async t => {
  const { job, contents, uploads } = await setup(t);
  const transfer = sendToGalaxy(job);
  await assert.rejects(sendToGalaxy(job), /bereits/);
  await transfer;
  assert.deepEqual(uploads, [{
    method: 'PUT', url: '/localapi/v0/file-put/nGalaxy/K%C3%BCste%20%231%20%2B%202_.mp4',
    body: contents, size: String(contents.length)
  }]);
  assert.deepEqual(await readFile(job.filePath), contents);
});

test('Taildrop verweigert andere Exit-Nodes, fremde Geräte und gesperrte Ziele', async t => {
  const { job, peer, status, uploads, pin } = await setup(t);
  for (const [object, key, invalid] of [
    [status.ExitNodeStatus, 'ID', 'nOther'], [peer, 'ID', 'nNew'], [peer, 'UserID', 42],
    [peer, 'OS', 'linux'], [peer, 'Expired', true], [peer, 'ExitNode', false],
    [peer, 'TaildropTarget', 0], [peer, 'NoFileSharingReason', 'sensitive details']
  ]) {
    const before = object[key];
    object[key] = invalid;
    await assert.rejects(sendToGalaxy(job), /nicht erreichbar/);
    object[key] = before;
  }
  await writeFile(pin, '../nOther');
  await assert.rejects(sendToGalaxy(job), /nicht erreichbar/);
  await rm(pin);
  await assert.rejects(sendToGalaxy(job), /nicht erreichbar/);
  assert.equal(uploads.length, 0);
});

test('Taildrop ignoriert Redirects und gibt keine Daemon-Fehlerdetails weiter', async t => {
  const api = await setup(t);
  for (const code of [307, 503]) {
    api.result = code;
    await assert.rejects(sendToGalaxy(api.job), error => {
      assert.match(error.message, /nicht übertragen/);
      assert.doesNotMatch(error.message, /sensitive|example|daemon.sock/);
      return true;
    });
  }
  api.result = 200;
  await sendToGalaxy(api.job);
  assert.equal(api.uploads.length, 3);
});

test('ohne lokalen Tailscale-Socket gibt es keinen Ausweichversand', async t => {
  const { job, uploads } = await setup(t);
  const runtime = process.env.XDG_RUNTIME_DIR;
  for (const dir of ['', path.join(runtime, 'unavailable')]) {
    process.env.XDG_RUNTIME_DIR = dir;
    await assert.rejects(sendToGalaxy(job), error => {
      assert.match(error.message, /nicht erreichbar/);
      assert.ok(!error.message.includes(runtime));
      return true;
    });
  }
  assert.equal(uploads.length, 0);
  process.env.XDG_RUNTIME_DIR = runtime;
  await sendToGalaxy(job);
  assert.equal(uploads.length, 1);
});

test('Taildrop verwirft ungeeignete und ausgetauschte Videos vor dem Transfer', async t => {
  const { job, uploads } = await setup(t);
  for (const change of [{ mode: 'audio' }, { status: 'recording' }, { id: randomUUID() }, { size: 2 }]) {
    await assert.rejects(sendToGalaxy({ ...job, ...change }), /gespeicherte Videos/);
  }
  const link = path.join(path.dirname(job.filePath), 'link.mp4');
  await symlink(job.filePath, link);
  await assert.rejects(sendToGalaxy({ ...job, filePath: link }), /gespeicherte Videos/);
  assert.equal(uploads.length, 0);
});
