import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { captureLive } from '../live-capture.js';
import { mediaEnvironment, saveRoutingMode, loadLocalMediaProxy } from '../media-proxy.js';
import { buildDownloadArgs, fetchMediaInfo, parseClipRange } from '../server.js';

const execute = promisify(execFile);
const downloader = fileURLToPath(new URL('../.venv/bin/yt-dlp', import.meta.url));
const python = fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
const youtube = 'https://www.youtube.com/watch?v=abcdefghijk';
const proxy = 'http://127.0.0.1:17853';

function configure(t, value) {
  for (const [key, next] of Object.entries({
    PULL_MEDIA_PROXY: value, NO_PROXY: '*', no_proxy: '*',
    HTTP_PROXY: 'http://old.invalid:8080', https_proxy: 'http://old.invalid:8080'
  })) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    if (next === undefined) delete process.env[key];
    else process.env[key] = next;
  }
}

function inspectArgs(args, expected) {
  assert.equal(args.filter(arg => arg === '--proxy').length, 1);
  assert.equal(args[args.indexOf('--proxy') + 1], expected);
  const input = args.find(arg => arg.startsWith('ffmpeg_i:'));
  assert.ok(input?.startsWith('ffmpeg_i:-http_proxy ' + expected + ' '));
  return input.slice('ffmpeg_i:'.length).split(' ');
}

test('nur der bestätigte Direktmodus verwendet die normale VM ohne geerbte Fremdproxies', async t => {
  configure(t, undefined);
  const old = process.env.XDG_CONFIG_HOME;
  const oldProxy = process.env.DOWNLOAD_PROXY;
  process.env.DOWNLOAD_PROXY = proxy;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pull-direct-'));
  process.env.XDG_CONFIG_HOME = dir;
  t.after(async () => {
    if (oldProxy === undefined) delete process.env.DOWNLOAD_PROXY;
    else process.env.DOWNLOAD_PROXY = oldProxy;
    if (old === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = old;
    await rm(dir, { recursive: true, force: true });
    loadLocalMediaProxy();
  });
  assert.equal(loadLocalMediaProxy(), proxy);
  saveRoutingMode('normal', true);
  const args = buildDownloadArgs({ url: youtube, tools: {} }, 'test.mp4');
  assert.ok(!args.includes('--proxy'));
  assert.ok(!args.some(arg => arg.startsWith('ffmpeg_i:')));
  assert.equal(mediaEnvironment().HTTP_PROXY, undefined);
  assert.equal(args[args.indexOf('-f') + 1], 'bv*+ba/b');
});

test('alle Plattformen und Clipausschnitte verwenden den lokalen Proxy ohne Ausnahmen', async t => {
  configure(t, proxy);
  loadLocalMediaProxy();
  for (const url of [youtube, 'https://example.com/movie', 'https://www.tiktok.com/@example/live']) {
    const info = await fetchMediaInfo(url, { run: async (_command, args) => ({ args }), candidates: [[]] });
    inspectArgs(info.args, proxy);
    for (const clip of [null, parseClipRange('0', '10')]) {
      const args = buildDownloadArgs({ url, clip, mode: 'video', tools: {} }, 'test.mp4');
      inspectArgs(args, proxy);
      assert.equal(args.includes('--download-sections'), Boolean(clip));
      assert.match(args[args.indexOf('-f') + 1], /\[protocol~=/);
    }
  }
  const env = mediaEnvironment();
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    assert.equal(env[key], proxy);
  }
  assert.ok(!env.NO_PROXY && !env.no_proxy);
  assert.equal(process.env.NO_PROXY, '*');
});

test('Live-Aufnahme reicht FFmpeg den Eingabe-Proxy zusätzlich zum Ausgabeformat weiter', async t => {
  configure(t, proxy);
  loadLocalMediaProxy();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pull-live-proxy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'fake.cjs');
  await writeFile(bin, `#!/usr/bin/env node
const { http_proxy, https_proxy, NO_PROXY, no_proxy } = process.env;
require('node:fs').writeFileSync(__dirname + '/args', JSON.stringify({
  args: process.argv.slice(2), http_proxy, https_proxy, NO_PROXY, no_proxy
}));
console.error('ProxyError: connection refused');
process.exitCode = 1;`, { mode: 0o700 });
  const info = await fetchMediaInfo(youtube, { run: async (_command, args) => ({ args }) });
  const baseArgs = info.args.slice(0, info.args.indexOf('--dump-single-json'));
  const job = { liveId: 'abcdefghijk', sourceUrl: youtube, authenticationArgs: [] };
  await assert.rejects(captureLive(job, bin, baseArgs, path.join(dir, 'recording.ts')), /Proxy|VPN/i);
  const call = JSON.parse(await readFile(path.join(dir, 'args'), 'utf8'));
  inspectArgs(call.args, proxy);
  assert.ok(call.args.some(arg => arg.startsWith('ffmpeg_o:-progress')));
  assert.match(call.args[call.args.indexOf('-f') + 1], /\[protocol~=/);
  assert.equal(call.http_proxy, proxy);
  assert.equal(call.https_proxy, proxy);
  assert.ok(!call.no_proxy && !call.NO_PROXY);
});

test('yt-dlp akzeptiert nur per HTTP(S) übertragbare Video- und Audioformate', {
  skip: !existsSync(downloader) || !existsSync(python)
}, async t => {
  configure(t, proxy);
  loadLocalMediaProxy();
  const selectors = ['video', 'audio'].map(mode => {
    const args = buildDownloadArgs({ url: youtube, mode, tools: {} }, 'test.mp4');
    return args[args.indexOf('-f') + 1];
  });
  // Use the installed selector parser on synthetic formats, with no extraction.
  await execute(python, ['-c', `
import sys
from yt_dlp import YoutubeDL
with YoutubeDL({'quiet': True}, auto_init=False) as ydl:
    for selector in sys.argv[1:]:
        choose = ydl.build_format_selector(selector)
        for protocol, url, allowed in [
            ('https', 'https://example.invalid/x', True),
            ('http_dash_segments', 'https://example.invalid/x', True),
            ('m3u8_native', 'https://example.invalid/x', True),
            ('rtmp', 'rtmp://example.invalid/x', False),
            ('rtmp', 'https://example.invalid/x', False),
            ('https', 'rtsp://example.invalid/x', False),
        ]:
            fmt = dict(format_id='test', url=url, protocol=protocol, ext='mp4', acodec='aac', vcodec='h264')
            results = list(choose({'formats': [fmt], 'has_merged_format': True, 'incomplete_formats': False}))
            assert bool(results) == allowed, (selector, protocol, url)
`, ...selectors], { timeout: 15_000 });
});

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return '127.0.0.1:' + server.address().port;
}

test('HTTPS über CONNECT schlägt bei Ablehnung ohne Direktverbindung fehl', async t => {
  // Both the proxy and the target are local fixtures. There is deliberately
  // no external hostname to resolve, even if a future regression skips CONNECT.
  let direct = 0;
  const target = await listen(t, socket => { direct++; socket.destroy(); });
  const requests = [];
  const local = 'http://' + await listen(t, socket => {
    socket.once('data', chunk => {
      requests.push(chunk.toString().split('\r\n', 1)[0]);
      socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
  });
  configure(t, proxy);
  loadLocalMediaProxy();
  const url = 'https://' + target + '/video.mp4';
  const info = await fetchMediaInfo(url, { run: async (_command, args) => ({ args }), candidates: [[]] });
  // Assert production arguments first. Redirect only these fixture processes
  // to our rejecting test socket, never reconfigure the shared proxy.
  inspectArgs(info.args, proxy);
  info.args = info.args.map(arg => arg.replaceAll(proxy, local));
  const inputArgs = inspectArgs(info.args, local);
  const env = mediaEnvironment();
  for (const key of Object.keys(env)) if (env[key] === proxy) env[key] = local;
  const opts = { env, timeout: 15_000 };
  await assert.rejects(execute('ffmpeg', ['-nostdin', '-loglevel', 'error', ...inputArgs,
    '-i', url, '-f', 'null', '-'], opts));
  assert.ok(requests.length > 0);
  if (existsSync(downloader)) {
    const before = requests.length;
    await assert.rejects(execute(downloader, ['--socket-timeout', '3', '--extractor-retries', '0',
      '--force-generic-extractor', ...info.args], opts));
    assert.ok(requests.length > before);
  }
  assert.ok(requests.every(line => line.startsWith('CONNECT ' + target + ' ')));
  assert.equal(direct, 0);
});
