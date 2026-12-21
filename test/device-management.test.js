import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const active = { value: 'a'.repeat(64), label: 'Mobil', proxyPort: 19101 };
const inactive = { value: 'b'.repeat(64), label: 'Zuhause', proxyPort: 19102 };
const auth = { youtube: 'none', other: 'none' };

async function fixture(t, { pinned = false, ...settings } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pull-devices-'));
  const config = join(root, 'config/yt-dl-web');
  const routing = join(config, 'routing.json');
  const phone = join(root, '.local/share/yt-a52/phone');
  const socket = join(root, 'yt-a52/daemon.sock');
  const id = randomUUID();
  const video = join(root, 'downloads', id, 'Film.mp4');
  const tablet = { ID: 'nOther', HostName: 'Tablet', UserID: 1, OS: 'android', TaildropTarget: 1 };
  const writes = [];
  const daemon = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/localapi/v0/status') {
      writes.push(req.method + ' ' + req.url);
      return res.writeHead(403).end();
    }
    res.end(JSON.stringify({ BackendState: 'Running', Self: { ID: 'nSelf', UserID: 1 },
      Peer: { tablet, phone: pinned ? { ...tablet, ID: 'nGalaxy', HostName: 'Galaxy A52', ExitNode: true } : undefined },
      ExitNodeStatus: pinned ? { ID: 'nGalaxy' } : undefined }));
  });
  let child, base;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  t.after(async () => {
    await stop();
    if (daemon.listening) await new Promise(resolve => daemon.close(resolve));
    await rm(root, { force: true, recursive: true });
    assert.deepEqual(writes, [], 'Keine Änderungen am Tailscale-Dienst und keine Übertragungen');
  });

  for (const dir of [config, join(root, 'yt-a52'), join(root, 'downloads', id)]) {
    await mkdir(dir, { recursive: true });
  }
  await writeFile(video, 'Testvideo');
  if (pinned) {
    await mkdir(join(root, '.local/share/yt-a52'), { recursive: true });
    await writeFile(phone, 'nGalaxy\n');
    await writeFile(join(config, 'media-proxy'), 'http://127.0.0.1:17853');
  }
  await writeFile(routing, JSON.stringify({ version: 1, mode: pinned ? 'galaxy' : 'normal',
    confirmDirect: !pinned, auth, ...settings }));
  await once(daemon.listen(socket), 'listening');

  // Use fresh module state on every restart. An empty PATH prevents discovery
  // of real daemons and downloaders. Only the fake LocalAPI socket is used.
  async function restart() {
    await stop();
    child = spawn(process.execPath, ['--input-type=module', '--eval', `
      import { app, gateway } from './server.js';
      gateway.probe = async () => true;
      const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port));
    `], {
      cwd: new URL('../', import.meta.url), stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: { HOME: root, PATH: root, XDG_CONFIG_HOME: join(root, 'config'), XDG_RUNTIME_DIR: root,
        XDG_CACHE_HOME: join(root, 'cache'), PULL_DOWNLOAD_ROOT: join(root, 'downloads'), PULL_TAILSCALE_SOCKET: socket }
    });
    const [port] = await once(child, 'message', { signal: AbortSignal.timeout(15_000) });
    base = 'http://127.0.0.1:' + port;
  }
  await restart();

  async function call(path, method = 'GET', body, status = 200, headers = {}) {
    const all = { 'Content-Type': 'application/json', Origin: base, 'Sec-Fetch-Site': 'same-origin', ...headers };
    for (const key of Object.keys(all)) if (all[key] === undefined) delete all[key];
    const response = await fetch(base + '/api/' + path, { method, headers: all, body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  const remove = (kind, value, status, headers) =>
    call('tailscale/devices', 'DELETE', { kind, value, confirm: true }, status, headers);
  async function verifyDisabled() {
    assert.equal((await call('downloads/' + id)).status, 'complete');
    const result = await call('downloads/' + id + '/galaxy', 'POST', {}, 409);
    assert.match(result.error, /Tailscale-Gerät/);
    assert.equal(await readFile(video, 'utf8'), 'Testvideo');
  }
  return { call, remove, restart, verifyDisabled, tablet, phone, routing };
}

test('Entfernen erfordert eine ausdrückliche Bestätigung im selben lokalen Dashboard', async t => {
  const { call, remove, routing } = await fixture(t, { connections: [inactive] });
  const before = await readFile(routing);
  for (const confirm of [undefined, false, 'true']) {
    await call('tailscale/devices', 'DELETE', { kind: 'connection', value: inactive.value, confirm }, 403);
  }
  for (const headers of [{ Origin: undefined }, { Origin: 'https://example.invalid' },
    { 'Sec-Fetch-Site': undefined }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Content-Type': 'text/plain' }]) {
    await remove('connection', inactive.value, 403, headers);
  }
  await remove('connection', active.value, 404);
  await remove('target', inactive.value, 404);
  await remove('galaxy', 'galaxy', 404);
  assert.deepEqual(await readFile(routing), before);
});

test('Nur das Entfernen des aktiven Ausgangs pausiert Downloads, auch nach einem Neustart', async t => {
  const { call, remove, restart } = await fixture(t, { pinned: true, mode: 'tailscale',
    connections: [active, inactive], connectionId: active.value });
  const current = await remove('connection', inactive.value);
  assert.deepEqual(current.connections, [active]);
  assert.equal(current.mode, 'tailscale');
  assert.equal(current.connectionId, active.value);
  assert.equal(current.proxyPort, active.proxyPort);
  assert.equal(current.paused, false);
  function checkPaused(state) {
    assert.equal(state.mode, 'unconfigured');
    assert.equal(state.paused, true);
    assert.equal(state.proxyPort, null);
    assert.equal(state.connectionId, '');
    assert.deepEqual(state.connections, []);
    assert.deepEqual(state.auth, auth);
    assert.equal(state.canSend, true);
  }
  checkPaused(await remove('connection', active.value));
  await restart();
  checkPaused(await call('routing'));
  await call('info', 'POST', { url: 'https://example.invalid/video.mp4' }, 503);
});

test('Ein entferntes Taildrop-Ziel bleibt verborgen und kann im Assistenten erneut hinzugefügt werden', async t => {
  const { call, remove, restart, verifyDisabled } = await fixture(t);
  const [target] = (await call('routing')).targets;
  const select = () => call('routing', 'PUT', { mode: 'normal', transferTarget: target.value });
  const selected = await select();
  assert.equal(selected.canSend, true);
  assert.deepEqual(selected.savedTargets, [target]);
  function checkHidden(state) {
    assert.equal(state.mode, 'normal');
    assert.equal(state.transferTarget, '');
    assert.equal(state.canSend, false);
    assert.deepEqual(state.targets, []);
    assert.deepEqual(state.savedTargets, []);
  }
  checkHidden(await remove('target', target.value));
  await restart();
  checkHidden(await call('routing'));
  await verifyDisabled();
  await remove('target', target.value, 404);
  assert.deepEqual((await call('tailscale')).targets, [target]);
  const restored = await select();
  assert.deepEqual(restored.targets, [target]);
  assert.deepEqual(restored.savedTargets, [target]);
  assert.equal(restored.transferTarget, target.value);
  assert.equal(restored.canSend, true);
});

test('Ein offline entferntes Ziel fällt beim Wiederverbinden nicht auf das Galaxy zurück', async t => {
  const { call, remove, restart, tablet, verifyDisabled } = await fixture(t, { pinned: true });
  const [target] = (await call('routing')).targets;
  await call('routing', 'PUT', { mode: 'galaxy', transferTarget: target.value });
  tablet.TaildropTarget = 0;
  const offline = await call('routing');
  assert.deepEqual(offline.targets, []);
  assert.deepEqual(offline.savedTargets, [target]);
  const removed = await remove('target', target.value);
  assert.equal(removed.mode, 'galaxy');
  assert.equal(removed.transferTarget, 'off');
  assert.equal(removed.canSend, false);
  tablet.TaildropTarget = 1;
  await restart();
  const after = await call('routing');
  assert.deepEqual(after.savedTargets, []);
  assert.deepEqual(after.targets, []);
  assert.equal(after.transferTarget, 'off');
  assert.equal(after.canSend, false);
  await verifyDisabled();
});

test('Galaxy entfernen deaktiviert beide Rollen dauerhaft und erhält die lokale Gateway-Konfiguration', async t => {
  const { call, remove, restart, verifyDisabled, phone } = await fixture(t, { pinned: true });
  const before = await call('routing');
  assert.equal(before.mode, 'galaxy');
  assert.equal(before.canSend, true);
  function checkRemoved(state) {
    assert.equal(state.pinned, true);
    assert.equal(state.galaxyHidden, true);
    assert.equal(state.mode, 'unconfigured');
    assert.equal(state.paused, true);
    assert.equal(state.canSend, false);
    assert.equal(state.transferTarget, 'off');
    assert.deepEqual(state.targets, before.targets);
  }
  checkRemoved(await remove('galaxy', 'galaxy'));
  await restart();
  checkRemoved(await call('routing'));
  await remove('galaxy', 'galaxy', 404);
  await verifyDisabled();
  assert.equal(await readFile(phone, 'utf8'), 'nGalaxy\n');
});
