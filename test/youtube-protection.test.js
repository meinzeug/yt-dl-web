import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Every extractor invocation is observable, including unintended retries.
// The fake only uses the URL to choose its answer and never makes a request.
const fakeDownloader = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const url = new URL(args.at(-1));
const mode = args.includes('--dump-single-json') ? 'info' : 'download';
fs.appendFileSync(__dirname + '/calls', mode + ' ' + url.hostname + '\\n');
if (url.hostname === 'example.com') {
  console.log(JSON.stringify({ title: 'Andere Plattform', extractor_key: 'Generic' }));
} else if (mode === 'info') {
  console.error('ERROR: [youtube] abcdefghijk: Sign in to confirm you’re not a bot');
  process.exitCode = 1;
} else {
  // Keep the first download open until a second request has joined the queue.
  const deadline = Date.now() + 10_000;
  const timer = setInterval(() => {
    if (!fs.existsSync(__dirname + '/release') && Date.now() < deadline) return;
    clearInterval(timer);
    console.error('ERROR: unable to download video data: HTTP Error 429: Too Many Requests');
    process.exitCode = 1;
  }, 20);
}`;

const watch = 'https://www.youtube.com/watch?v=abcdefghijk';
const short = 'https://youtu.be/QWERTY98765';

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pull-guard-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, '.config/yt-dl-web'), { recursive: true });
  await writeFile(path.join(dir, '.config/yt-dl-web/routing.json'),
    JSON.stringify({ version: 1, mode: 'normal', confirmDirect: true }));
  const bin = path.join(dir, 'fake.cjs');
  await writeFile(bin, fakeDownloader, { mode: 0o700 });
  const calls = async () => (await readFile(path.join(dir, 'calls'), 'utf8')).trim().split('\n');

  async function withServer(run) {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
      env: {
        PATH: process.env.PATH, HOME: dir, PORT: '0',
        PULL_DOWNLOAD_ROOT: path.join(dir, 'downloads'), YTDLP_BIN: bin
      },
      stdio: ['ignore', 'pipe', 'inherit']
    });
    const output = createInterface({ input: child.stdout });
    try {
      const [line] = await once(output, 'line', { signal: AbortSignal.timeout(20_000) });
      const port = Number(line.match(/localhost:(\d+)/)?.[1]);
      assert.ok(port > 0, line);
      return await run(async (endpoint, status = 200, body) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/${endpoint}`, {
          method: body ? 'POST' : 'GET',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(20_000)
        });
        const data = await response.json();
        assert.equal(response.status, status, JSON.stringify(data));
        if (status === 429) {
          assert.ok(Number(response.headers.get('retry-after')) > 0);
          assert.ok(data.error);
          assert.ok(data.youtube.reason);
          assert.ok(Date.parse(data.youtube.pausedUntil) > Date.now());
        }
        return data;
      });
    } finally {
      output.close();
      if (child.exitCode === null && !child.signalCode) {
        const exit = once(child, 'exit', { signal: AbortSignal.timeout(20_000) });
        child.kill('SIGTERM');
        const [code] = await exit.finally(() => {
          if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
        });
        assert.equal(code, 0);
      }
    }
  }
  return { calls, withServer, release: () => writeFile(path.join(dir, 'release'), '') };
}

test('Bot-Hinweis pausiert nur YouTube und übersteht einen Serverneustart', async (t) => {
  const { calls, withServer } = await fixture(t);
  const until = await withServer(async (request) => {
    const initial = await request('youtube-status');
    assert.equal(initial.active, false);
    assert.equal(initial.pausedUntil, null);
    assert.equal(initial.reason, null);
    assert.ok(initial.minIntervalSeconds > 0);
    assert.ok(initial.hourlyLimit > 0);
    assert.equal(initial.hourlyRemaining, initial.hourlyLimit);

    const blocked = await request('info', 429, { url: watch });
    assert.equal(blocked.youtube.active, false);
    await request('info', 429, { url: short });
    await request('downloads', 429, { url: short, extractor: 'TikTok' });
    assert.deepEqual(await request('downloads'), []);
    assert.deepEqual(await calls(), ['info www.youtube.com']);
    return blocked.youtube.pausedUntil;
  });

  await withServer(async (request) => {
    const status = await request('youtube-status');
    assert.equal(status.pausedUntil, until);
    assert.ok(status.reason);
    await request('info', 429, { url: 'https://music.youtube.com/watch?v=QWERTY98765' });
    await request('downloads', 429, { url: watch });
    const other = await request('info', 200, { url: 'https://example.com/video' });
    assert.equal(other.title, 'Andere Plattform');
    assert.equal((await request('youtube-status')).pausedUntil, until);
    assert.deepEqual(await calls(), ['info www.youtube.com', 'info example.com']);
  });
});

test('HTTP 429 beim Download stoppt wartende Jobs und blockiert weitere YouTube-Aufrufe', async (t) => {
  const { calls, withServer, release } = await fixture(t);
  await withServer(async (request) => {
    const job = await request('downloads', 202, { url: short, mode: 'video' });
    const queued = await request('downloads', 202, { url: watch });
    assert.equal(queued.status, 'queued');
    await release();
    const deadline = Date.now() + 20_000;
    let updated = [job, queued];
    while (updated.some(item => item.status !== 'error') && Date.now() < deadline) {
      await delay(30);
      updated = await request('downloads');
    }
    assert.equal(updated.length, 2);
    for (const item of updated) {
      assert.equal(item.status, 'error');
      assert.ok(item.error);
    }
    const status = await request('youtube-status');
    assert.ok(Date.parse(status.pausedUntil) > Date.now());
    await request('info', 429, { url: watch });
    await request('downloads', 429, { url: watch });
    assert.deepEqual(await calls(), ['download youtu.be']);
  });
});
