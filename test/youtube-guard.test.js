import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isYouTubeUrl, restriction, YouTubeGuard, YouTubePause } from '../youtube-guard.js';
import { loadLocalMediaProxy } from '../media-proxy.js';
import { readPlaylist } from '../live-dvr.js';
import { isYouTubeMedia, thumbnailFor } from '../public/media.js';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'yt-window-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-19T13:00:00Z');
  const now = () => clock;
  const advance = ms => { clock += ms; };
  const make = (sleep = advance) => new YouTubeGuard(root, { now, sleep });
  return { root, make, advance, now };
}

test('erkennt nur echte YouTube-Ziele, auch mobil, Live, Kurzlink und Embed', () => {
  for (const host of ['m.youtube.com', 'youtube.com.', 'youtu.be', 'www.youtube-nocookie.com', 'a.googlevideo.com']) {
    assert.equal(isYouTubeUrl('https://' + host + '/example'), true);
  }
  for (const url of ['https://youtube.com.example.org/', 'https://notyoutube.com/', 'https://example.com/?q=youtube.com']) {
    assert.equal(isYouTubeUrl(url), false);
  }
  const cover = { thumbnail: 'https://i.ytimg.com/vi/test/hqdefault.jpg' };
  assert.ok(isYouTubeMedia(cover));
  assert.equal(thumbnailFor(cover, true), null);
  assert.equal(thumbnailFor(cover, false), null);
  assert.equal(thumbnailFor({thumbnail: 'https://example.org/i.jpg'}, true), null);
});

test('zwei Instanzen teilen Mindestabstand, gleitendes Stundenbudget und Ablauf', async (t) => {
  const { make, advance, now } = await fixture(t);
  const clients = [make(), make()];
  const started = [];
  const start = () => started.push(now());
  const limit = clients[0].status().hourlyLimit;
  for (let i = 0; i < limit; i++) {
    await clients[i % 2].run(i % 2 ? 'analysis' : 'download', start);
  }
  assert.equal(started.length, 20);
  assert.ok(started.slice(1).every((time, i) => time - started[i] === 10_000));
  assert.equal(clients[1].status().hourlyRemaining, 0);
  assert.equal(Date.parse(make().status().pausedUntil), started[0] + 3_600_000);
  await assert.rejects(make().run('analysis', start), YouTubePause);
  assert.equal(started.length, limit);
  advance(started[0] + 3_600_000 - now());
  assert.equal(make().status().hourlyRemaining, 1);
  await make().run('download', start);
  assert.equal(started.length, limit + 1);
});

test('Sperrhinweise bleiben ohne URL, Cookie oder Fehlermeldung gespeichert und laufen ab', async (t) => {
  const { root, make, advance, now } = await fixture(t);
  const guard = make();
  assert.equal(restriction('HTTP Error 403: Forbidden'), 'denied');
  assert.equal(restriction('This content isn’t available.'), 'denied');
  assert.equal(restriction('Private video. Sign in if you have access.'), null);
  assert.equal(restriction('Requested format is not available'), null);
  assert.equal(restriction('Die Aufnahme wurde vor dem Start gestoppt.'), null);
  const start = now();
  await assert.rejects(guard.run('analysis', () => {
    throw new Error('Video unavailable. This content isn’t available. https://example.com/?token=privat');
  }), YouTubePause);
  assert.equal(Date.parse(make().status().pausedUntil), start + 30 * 60_000);
  await guard.pause('blocked');
  await guard.pause('denied');
  assert.equal(Date.parse(make().status().pausedUntil), start + 6 * 3_600_000);
  const content = await readFile(path.join(root, '.pull-youtube.json'), 'utf8');
  assert.doesNotMatch(content, /token|privat|https|unavailable/);
  advance(6 * 3_600_000);
  assert.equal(make().status().pausedUntil, null);
  assert.equal(make().status().reason, null);
});

test('während der Wartezeit gestartete Pause verhindert einen weiteren Prozess', async (t) => {
  const { make, advance } = await fixture(t);
  const other = make();
  await other.run('analysis', () => {});
  const guard = make(async ms => { advance(ms); await other.pause('blocked'); });
  await assert.rejects(guard.run('download', () => assert.fail('darf nicht starten')), YouTubePause);
  assert.equal(guard.status().hourlyRemaining, 19);
  assert.equal(guard.status().active, false);
});

test('parallele Analysen werden zurückgewiesen, Abbruch verbraucht keinen zusätzlichen Start', async (t) => {
  const { make } = await fixture(t);
  const first = make();
  let release;
  const pending = first.run('analysis', () => new Promise(resolve => { release = resolve; }));
  await assert.rejects(first.run('analysis', () => assert.fail()), /bereits/);
  release();
  await pending;
  const controller = new AbortController();
  const waiting = make(async () => { controller.abort(); });
  await assert.rejects(waiting.run('download', () => assert.fail(), controller.signal), { name: 'AbortError' });
  assert.equal(first.status().hourlyRemaining, 19);
});

test('HTTP 429 aus einer Live-Playlist bleibt trotz neutraler Fehlermeldung erkennbar', async (t) => {
  const { make } = await fixture(t);
  const guard = make();
  process.env.DOWNLOAD_PROXY = 'http://127.0.0.1:17853';
  loadLocalMediaProxy();
  t.mock.method(globalThis, 'fetch', async () => new Response('zu oft', { status: 429 }));
  await assert.rejects(guard.run('analysis', () => readPlaylist({ url: 'https://example.invalid/signed' })), YouTubePause);
  assert.match(guard.status().reason, /zu viele/);
});

test('beschädigter Status führt nicht zu ungebremsten Aufrufen', async (t) => {
  const { root, make } = await fixture(t);
  await writeFile(path.join(root, '.pull-youtube.json'), '{');
  await assert.rejects(make().run('download', () => assert.fail()), /nicht lesbar/);
});
