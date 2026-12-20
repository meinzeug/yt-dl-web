import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { thumbnailFor } from '../public/media.js';
import { browserThumbnail, installYouTubeThumbnails, sourceThumbnail } from '../youtube-thumbnails.js';
import { YouTubePause } from '../youtube-guard.js';

const original = 'https://i.ytimg.com/vi_webp/AbCDE-fG1_2/maxresdefault_live.webp?signature=secret';
const local = '/api/youtube-thumbnail/AbCDE-fG1_2';
const canonical = 'https://i.ytimg.com/vi/AbCDE-fG1_2/hqdefault.jpg';
const jpeg = Buffer.from([255, 216, 255, 224, 255, 217]);
const headers = { 'content-type': 'image/jpeg' };

function proxyMode(t) {
  const previous = process.env.PULL_MEDIA_PROXY;
  process.env.PULL_MEDIA_PROXY = 'http://127.0.0.1:17853';
  t.after(() => {
    if (previous === undefined) delete process.env.PULL_MEDIA_PROXY;
    else process.env.PULL_MEDIA_PROXY = previous;
  });
}

async function fixture(t, fetchImage) {
  proxyMode(t);
  const guard = {
    reason: null,
    check() { if (this.reason) throw new YouTubePause({ reason: this.reason, pausedUntil: new Date().toISOString() }); },
    async pause(reason) { this.reason = reason; this.check(); }
  };
  const app = express();
  installYouTubeThumbnails(app, guard, fetchImage);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const get = (path, init) => fetch('http://127.0.0.1:' + server.address().port + path, init);
  assert.equal(browserThumbnail(original), local);
  return { guard, get };
}

test('externe Bilder werden im Proxymodus unterdrückt oder auf eine lokale YouTube-ID reduziert', (t) => {
  proxyMode(t);
  assert.equal(browserThumbnail(original), local);
  assert.equal(sourceThumbnail(local), canonical);
  assert.equal(browserThumbnail(canonical), local);
  assert.equal(thumbnailFor({ thumbnail: local }, true), null);
  assert.equal(thumbnailFor({ thumbnail: local }, false), local);
  for (const invalid of ['https://other.example/thumbnail.jpg', original.replace('.com/', '.com.example/'),
    original.replace('https:', 'http:'), original.replace('vi_webp/', 'vi_webp/../'),
    original.replace('maxresdefault_live.webp', 'playlist.m3u8'), 'data:image/svg+xml,<svg/>']) {
    assert.equal(browserThumbnail(invalid), null);
  }
  delete process.env.PULL_MEDIA_PROXY;
  assert.equal(browserThumbnail(original), local);
});

test('Bilder werden ohne fremde Parameter abgerufen, parallel zusammengefasst und während der Pause gesperrt', async (t) => {
  const calls = [];
  const { get, guard } = await fixture(t, async (url, init) => {
    calls.push({ url, init });
    await new Promise((resolve) => setTimeout(resolve, 25));
    return new Response(jpeg, { headers });
  });
  for (const path of [local+'?url=https://other.example', local+'x', local+'/a', '/api/youtube-thumbnail/ABCDEFGHIJK']) {
    assert.equal((await get(path)).status, 404);
  }
  assert.equal((await get(local, { method: 'HEAD' })).status, 404);
  assert.equal(calls.length, 0);
  const results = await Promise.all([get(local), get(local)]);
  results.push(await get(local));
  for (const res of results) {
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), jpeg);
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, canonical);
  assert.equal(calls[0].init.redirect, 'manual');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  guard.reason = 'blocked';
  assert.equal((await get(local)).status, 429);
  assert.equal(calls.length, 1);
  delete process.env.PULL_MEDIA_PROXY;
  assert.equal((await get(local)).status, 429);
});

test('kein Redirect, keine fremden oder zu großen Inhalte, keine direkte Wiederholung bei Proxyfehlern', async (t) => {
  const responses = [
    Response.redirect('https://other.example/'),
    new Response('<html>', { headers }),
    new Response(jpeg, { headers: { 'content-type': 'text/html' } }),
    new Response(jpeg, { headers: { ...headers, 'content-length': '900000' } }),
    new Response(Buffer.concat([jpeg, Buffer.alloc(524288)]), { headers })
  ];
  let calls = 0;
  const { get } = await fixture(t, async () => {
    calls++;
    if (!responses.length) throw new Error('Proxy offline');
    return responses.shift();
  });
  for (let i = 0; i < 5; i++) assert.equal((await get(local)).status, 502);
  assert.equal((await get(local)).status, 503);
  assert.equal(calls, 6);
});

test('ein 429 vom Bildserver löst die YouTube-Schutzpause vor dem nächsten Abruf aus', async (t) => {
  let calls = 0;
  const { get, guard } = await fixture(t, async () => {
    calls++;
    return new Response(null, { status: 429 });
  });
  assert.equal((await get(local)).status, 429);
  assert.equal(guard.reason, 'blocked');
  assert.equal((await get(local)).status, 429);
  assert.equal(calls, 1);
});
