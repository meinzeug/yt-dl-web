import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { downloadDvrClip, readPlaylist } from '../live-dvr.js';
import { loadLocalMediaProxy } from '../media-proxy.js';
import { mediaFetch } from '../media-fetch.js';

function setProxy(t, url) {
  const original = process.env.PULL_MEDIA_PROXY;
  process.env.PULL_MEDIA_PROXY = url;
  loadLocalMediaProxy();
  t.after(() => {
    if (original === undefined) delete process.env.PULL_MEDIA_PROXY;
    else process.env.PULL_MEDIA_PROXY = original;
  });
}

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return '127.0.0.1:' + server.address().port;
}

test('abgelehnter CONNECT für eine DVR-Playlist führt zu keinem direkten Verbindungsversuch', async t => {
  let direct = 0;
  const origin = createServer((_req, res) => res.end('lokal'));
  origin.on('connection', () => { direct += 1; });
  const host = await listen(t, origin);
  const connects = [];
  const proxy = createServer();
  proxy.on('connect', (request, socket) => {
    connects.push(request.url);
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
  });
  setProxy(t, 'http://127.0.0.1:17853');
  await listen(t, proxy);
  const originalConnect = Socket.prototype.connect;
  // Redirect just the test worker's gateway socket, with the production
  // dispatcher, to the rejecting local test proxy.
  t.mock.method(Socket.prototype, 'connect', function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (Number(options?.port) === 17853 && options.host === '127.0.0.1') options.port = proxy.address().port;
    return originalConnect.apply(this, args);
  });
  await assert.rejects(readPlaylist({ url: 'https://' + host + '/playlist?token=privat' }), /Rückschau/);
  assert.deepEqual(connects, [host]);
  assert.equal(direct, 0);

  // The dispatcher is scoped to mediaFetch. Other Node requests stay local.
  assert.equal(await (await fetch('http://' + host)).text(), 'lokal');
  delete process.env.PULL_MEDIA_PROXY;
  await assert.rejects(mediaFetch('https://' + host));
  assert.equal(direct, 1);
});

test('Playlist und alle DVR-Segmente nutzen denselben Dispatcher und behalten die Abrufoptionen', async t => {
  setProxy(t, 'http://127.0.0.1:17853');
  const folder = await mkdtemp(path.join(os.tmpdir(), 'pull-media-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'clip.ts');
  const base = 'https://test.googlevideo.com/';
  const playlist = ['#EXTM3U', '#EXTINF:2,', base + 'a.ts', '#EXTINF:2,', base + 'b.ts'].join('\n');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init });
    return new Response(url.endsWith('.m3u8') ? playlist : url.slice(-4));
  });
  await downloadDvrClip({
    dvr: { format: { url: base + 'stream.m3u8', userAgent: 'Pull-Test' } },
    clip: { start: 0, end: 4 }, controller: new AbortController(), size: 0
  }, file);
  assert.equal(await readFile(file, 'utf8'), 'a.tsb.ts');
  assert.deepEqual(calls.map(call => call.url), ['stream.m3u8', 'a.ts', 'b.ts'].map(name => base + name));
  for (const { init } of calls) {
    assert.equal(typeof init.dispatcher?.dispatch, 'function');
    assert.equal(init.dispatcher, calls[0].init.dispatcher);
    assert.equal(init.headers['User-Agent'], 'Pull-Test');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
  }
});
