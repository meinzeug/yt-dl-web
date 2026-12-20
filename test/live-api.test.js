import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Only replace the platform requests. Use real transport streams and the
// application's FFmpeg process to verify that a stopped clip is downloadable.
const fakeDownloader = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('test'); process.exit(0); }
const url = new URL(args.at(-1));
const tiktok = url.hostname === 'www.tiktok.com';
if (args.includes('--dump-single-json')) {
  const id = url.searchParams.get('v');
  const watch = id === 'abcdefghijk';
  const live = watch || id === 'JqSsssTRnuM' || url.pathname.endsWith('/live');
  console.log(JSON.stringify({
    id: tiktok ? '1234567890123456789' : id || 'abcdefghijk',
    title: 'Testvideo',
    uploader: id === 'JqSsssTRnuM' ? 'DMAX' : 'Testkanal',
    extractor_key: tiktok ? 'TikTokLive' : 'Youtube',
    webpage_url: url.href,
    formats: url.pathname === '/@replay/live' ? [{
      protocol: 'm3u8_native', height: 720, vcodec: 'avc1', acodec: 'mp4a',
      url: 'https://test.googlevideo.com/list.m3u8?signature=fake-dvr-key'
    }] : [],
    ...(tiktok || watch ? { is_live: live } : { live_status: live ? 'is_live' : 'not_live' })
  }));
} else {
  const output = args[args.indexOf('-o') + 1];
  if (path.dirname(path.dirname(output)) !== process.env.PULL_DOWNLOAD_ROOT) process.exit(2);
  const stream = path.join(path.dirname(output), 'recording.ts');
  fs.copyFileSync(__dirname + '/recording.ts', stream);
  fs.copyFileSync(__dirname + '/recording.m3u8', output);
  if (!args.some(arg => arg.includes('-t 2'))) {
    process.on('SIGINT', () => process.exit(0));
    setTimeout(() => process.exit(1), 15000);
  }
  console.log('out_time_us=2000000\\ntotal_size=' + fs.statSync(stream).size + '\\nprogress=continue');
}`;

let server;
let base;
let directory;

before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'pull-live-'));
  const executable = path.join(directory, 'yt-dlp.cjs');
  await writeFile(executable, fakeDownloader, { mode: 0o700 });
  execFileSync('ffmpeg', [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x72:rate=10',
    '-f', 'lavfi', '-i', 'sine', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac',
    '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'event',
    '-hls_flags', 'single_file+omit_endlist', path.join(directory, 'recording.m3u8')
  ]);
  // The fake extractor never accesses the network. Test offline without
  // depending on a real phone or changing the user's routing preference.
  process.env.XDG_CONFIG_HOME = directory;
  await mkdir(path.join(directory, 'yt-dl-web'));
  await writeFile(path.join(directory, 'yt-dl-web', 'routing.json'),
    JSON.stringify({ version: 1, mode: 'normal', confirmDirect: true }));
  process.env.YTDLP_BIN = executable;
  process.env.PULL_DOWNLOAD_ROOT = path.join(directory, 'downloads');
  delete process.env.YTDLP_COOKIES;
  delete process.env.YTDLP_COOKIES_FROM_BROWSER;
  delete process.env.YTDLP_COOKIES_AUTO;
  const { app, youtube } = await import('../server.js');
  // The fake livestream exits after 15 seconds. Exercise the real queue with a
  // short gap here. The production interval is covered in youtube-guard.test.js.
  youtube.intervalMs = 20;
  // The server must have initialized the isolated root before submitting jobs.
  await access(process.env.PULL_DOWNLOAD_ROOT);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await request('/api/downloads'), []);
});

after(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function request(endpoint, method = 'GET', status = 200, body) {
  const response = await fetch(base + endpoint, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = response.status === 204 ? null : await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}

async function waitForJob(id, status, ready = () => true, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const job = await request(`/api/downloads/${id}`);
    if (job.status === status && ready(job)) return job;
    assert.notEqual(job.status, 'error', job.error);
    await delay(40);
  }
  assert.fail(`Status „${status}“ nicht erreicht.`);
}

test('YouTube-Kanal aufnehmen, währenddessen einen Clip schneiden und die Aufnahme als MP4 speichern', async () => {
  const media = await request('/api/info', 'POST', 200, { url: 'https://www.youtube.com/@BerlinBerlinTV' });
  assert.equal(media.live, true);
  const { id } = await request('/api/downloads', 'POST', 202, { ...media, mode: 'video', quality: '720' });
  // The file monitor and FFmpeg progress pipe can report in either order.
  const job = await waitForJob(id, 'recording', (item) => item.size > 0 && item.elapsedSeconds > 0);
  assert.equal(job.live, true);
  assert.ok(job.size > 0);
  assert.equal(job.elapsedSeconds, 2);
  assert.equal(job.recordingDuration, null);
  assert.equal(job.downloadUrl, null);
  const watch = await request('/api/info', 'POST', 200, { url: 'https://www.youtube.com/watch?v=abcdefghijk' });
  const sameStream = await request('/api/downloads', 'POST', 202, watch);
  assert.equal(sameStream.id, id, 'Kanal- und Watch-Link dürfen keine parallelen Aufnahmen erzeugen.');
  const studio = `${base}/api/downloads/${id}/studio/recording`;
  const playlist = await fetch(studio + '.m3u8');
  assert.equal(playlist.status, 200);
  assert.match(playlist.headers.get('content-type'), /application\/(?:vnd\.apple\.mpegurl|x-mpegurl)/i);
  assert.match(playlist.headers.get('cache-control'), /no-store/i);
  const text = await playlist.text();
  assert.match(text, /^#EXT-X-BYTERANGE:\d+@0$/m);
  assert.match(text, /^recording\.ts$/m);
  const sample = await readFile(path.join(directory, 'recording.ts'));
  await verifyRange(studio + '.ts', sample);
  const clipEndpoint = `/api/downloads/${id}/clip`;
  await request(clipEndpoint, 'POST', 400, { clipStart: '0', clipEnd: '3' });
  const clip = await request(clipEndpoint, 'POST', 202, { clipStart: '0', clipEnd: '1' });
  assert.notEqual(clip.id, id);
  assert.equal(clip.sourceJobId, id);
  assert.ok(clip.clipLabel);
  await verifyMp4(await waitForJob(clip.id, 'complete'), 1);
  await verifyNoPreview(clip.id);
  assert.equal((await request(`/api/downloads/${id}`)).status, 'recording');
  await request(`/api/downloads/${id}/stop`, 'POST', 202);
  const recording = await verifyMp4(await waitForJob(id, 'complete'), 2);
  await verifyNoPreview(id);
  const secondClip = await request(clipEndpoint, 'POST', 202, { clipStart: '1', clipEnd: '2' });
  assert.equal(secondClip.sourceJobId, id);
  await verifyMp4(await waitForJob(secondClip.id, 'complete'), 1);
  await request(`/api/downloads/${secondClip.id}`, 'DELETE', 204);
  // The original must still be readable after the clip and its hard link are gone.
  const headers = await verifyRange(studio + '.mp4', recording);
  assert.match(headers.get('content-type'), /video\/mp4/i);
  assert.doesNotMatch(headers.get('content-disposition') || '', /attachment/i);
});

async function verifyNoPreview(id) {
  for (const ext of ['m3u8', 'ts']) {
    const response = await fetch(`${base}/api/downloads/${id}/studio/recording.${ext}`);
    assert.equal(response.status, 404);
    await response.body?.cancel();
  }
}

async function verifyRange(url, expected) {
  const response = await fetch(url, { headers: { Range: 'bytes=188-375' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), `bytes 188-375/${expected.length}`);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected.subarray(188, 376));
  return response.headers;
}

async function verifyMp4(finished, expectedDuration) {
  const response = await fetch(base + finished.downloadUrl);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /video\/mp4/);
  const video = Buffer.from(await response.arrayBuffer());
  assert.equal(video.length, finished.size);
  assert.equal(video.toString('ascii', 4, 8), 'ftyp');
  const info = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-of', 'json', '-show_entries', 'stream=codec_type:format=duration', 'pipe:0'
  ], { input: video }));
  assert.deepEqual(info.streams.map(stream => stream.codec_type), ['video', 'audio']);
  assert.ok(Math.abs(Number(info.format.duration) - expectedDuration) < 0.3);
  return video;
}

test('YouTube-Rückschau ab Sendebeginn ohne vorherige Aufnahme als MP4 speichern', async (t) => {
  const originalFetch = globalThis.fetch;
  const sample = await readFile(path.join(directory, 'recording.ts'));
  const playlist = [
    '#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:0', '#EXTINF:2.0,',
    'https://test.googlevideo.com/first.ts?signature=fake-dvr-key',
    '#EXTINF:2.0,', 'https://test.googlevideo.com/next.ts?signature=fake-dvr-key'
  ].join('\n');
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { hostname, pathname } = new URL(url);
    if (!hostname.endsWith('.googlevideo.com')) return originalFetch(url, options);
    if (pathname === '/list.m3u8') return new Response(playlist);
    if (pathname === '/first.ts') return new Response(sample);
    throw new Error('Das zweite Segment gehört nicht zum Ausschnitt.');
  });
  const media = await request('/api/info', 'POST', 200, { url: 'https://www.youtube.com/@replay' });
  assert.equal(media.dvr, true);
  assert.equal(media.dvrStartSeconds, 0);
  assert.equal(media.liveElapsedSeconds, 4);
  const body = { ...media, liveClip: true, clipStart: '0', clipEnd: '1' };
  await request('/api/downloads', 'POST', 400, { ...body, clipEnd: '1:00' });
  await request('/api/downloads', 'POST', 400, { ...body, clipStart: '2' });
  const job = await request('/api/downloads', 'POST', 202, body);
  assert.equal(job.live, false);
  assert.ok(job.clipLabel);
  const finished = await waitForJob(job.id, 'complete');
  assert.doesNotMatch(JSON.stringify([media, job, finished]), /googlevideo\.com|fake-dvr-key/);
  await verifyMp4(finished, 1);
});

test('TikTok-Profil mit Zeitlimit aufnehmen und eine weitere Aufnahme verwerfen', async () => {
  const media = await request('/api/info', 'POST', 200, { url: 'https://www.tiktok.com/@demo' });
  assert.equal(media.live, true);
  const timed = await request('/api/downloads', 'POST', 202, { ...media, recordingDuration: '00:02' });
  assert.equal(timed.recordingDuration, 2);
  assert.ok((await waitForJob(timed.id, 'complete')).size > 0);
  const { id } = await request('/api/downloads', 'POST', 202, media);
  await waitForJob(id, 'recording');
  await request(`/api/downloads/${id}`, 'DELETE', 204);
  await request(`/api/downloads/${id}`, 'GET', 404);
  await assert.rejects(access(path.join(process.env.PULL_DOWNLOAD_ROOT, id)), { code: 'ENOENT' });
});

test('YouTube erkennt Watch-Links mit is_live und DMAX allein an live_status', async () => {
  const health = await request('/api/health');
  assert.equal(health.capabilities.liveRecording, true);
  assert.equal(health.capabilities.persistentLibrary, true);
  for (const id of ['abcdefghijk', 'JqSsssTRnuM']) {
    const url = `https://www.youtube.com/watch?v=${id}`;
    const media = await request('/api/info', 'POST', 200, { url });
    assert.equal(media.live, true);
    if (id === 'JqSsssTRnuM') assert.equal(media.uploader, 'DMAX');
    const job = await request('/api/downloads', 'POST', 202, { ...media, recordingDuration: '2' });
    assert.equal(job.live, true);
    await verifyMp4(await waitForJob(job.id, 'complete'), 2);
  }
});

test('Watch-Link erfordert ausdrückliche Aufnahme und eine aktuelle Live-Analyse', async (t) => {
  const url = 'https://www.youtube.com/watch?v=abcdefghijk';
  const media = await request('/api/info', 'POST', 200, { url });
  const jobs = await request('/api/downloads');
  await request('/api/downloads', 'POST', 400, { url, authSession: media.authSession });
  await request('/api/downloads', 'POST', 400, { ...media, live: false });
  await request('/api/downloads', 'POST', 400, { url, live: true });
  const expired = Date.now() + 31 * 60 * 1000;
  t.mock.method(Date, 'now', () => expired);
  await request('/api/downloads', 'POST', 400, media);
  assert.deepEqual(await request('/api/downloads'), jobs);
});

test('Live-Aufnahmen erfordern eine passende Analyse, gültige Dauer und keinen Clip', async () => {
  const video = await request('/api/info', 'POST', 200, { url: 'https://www.youtube.com/watch?v=xyz' });
  assert.equal(video.live, false);
  const media = await request('/api/info', 'POST', 200, { url: 'https://www.tiktok.com/@demo/live' });
  for (const body of [
    { ...video, live: true },
    { ...media, authSession: '' },
    { ...media, url: 'https://www.tiktok.com/@other/live' },
    { ...media, recordingDuration: '00:00' },
    { ...media, recordingDuration: '00:78' },
    { ...media, clipStart: '0:10' }
  ]) {
    await request('/api/downloads', 'POST', 400, body);
  }
});

async function withServerProcess(root, run) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: {
      ...process.env, PORT: '0', PULL_DOWNLOAD_ROOT: root,
      YTDLP_COOKIES: path.join(directory, 'private-cookies.txt')
    },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const originalBase = base;
  try {
    const output = createInterface({ input: child.stdout });
    const [line] = await once(output, 'line', { signal: AbortSignal.timeout(15_000) });
    const port = Number(line.match(/localhost:(\d+)/)?.[1]);
    assert.ok(port > 0, line);
    base = `http://127.0.0.1:${port}`;
    return await run();
  } finally {
    base = originalBase;
    if (child.exitCode === null && !child.signalCode) {
      child.kill('SIGTERM');
      const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(20_000) })
        .finally(() => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL'); });
      assert.equal(code, 0);
    }
  }
}

test('Server-Neustart erhält die laufende Aufnahme als MP4, ohne die Sitzung zu speichern', async () => {
  const root = path.join(directory, 'restart');
  const url = 'https://www.youtube.com/watch?v=JqSsssTRnuM&token=transient-test-key';
  const { id, authSession } = await withServerProcess(root, async () => {
    await access(root);
    assert.deepEqual(await request('/api/downloads'), []);
    const media = await request('/api/info', 'POST', 200, { url });
    const { id } = await request('/api/downloads', 'POST', 202, {
      ...media, thumbnail: 'https://example.com/image.jpg?signature=transient-test-key'
    });
    // A standalone server uses the full ten-second gap after the analysis.
    await waitForJob(id, 'recording', job => job.elapsedSeconds > 0 && job.size > 0, 25_000);
    // Let the application's SIGTERM handler finish and save the active recording.
    return { id, authSession: media.authSession };
  });

  const secrets = new RegExp(`${authSession}|private-cookies|transient-test-key|authenticationArgs|authSession`);
  const metadata = (await readdir(root, { recursive: true })).filter((file) => file.endsWith('.json'));
  assert.ok(metadata.length);
  for (const file of metadata) assert.doesNotMatch(await readFile(path.join(root, file), 'utf8'), secrets);

  await withServerProcess(root, async () => {
    const jobs = await request('/api/downloads');
    assert.doesNotMatch(JSON.stringify(jobs), secrets);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].id, id);
    assert.equal(jobs[0].url, 'https://www.youtube.com/watch?v=JqSsssTRnuM');
    assert.equal(jobs[0].uploader, 'DMAX');
    assert.equal(jobs[0].live, true);
    assert.equal(jobs[0].status, 'complete');
    await verifyMp4(jobs[0], 2);
    await request('/api/downloads', 'POST', 400, { url, live: true, authSession });
  });
});
