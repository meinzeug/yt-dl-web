import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The server reads saved browser choices and restores its library on import.
// Test the defaults without consulting the local user's profile or media.
const root = await mkdtemp(join(tmpdir(), 'pull-server-'));
Object.assign(process.env, { HOME: root, XDG_CONFIG_HOME: root, PULL_DOWNLOAD_ROOT: join(root, 'downloads') });
for (const name of ['DOWNLOAD_PROXY', 'PULL_MEDIA_PROXY', 'PULL_YOUTUBE_COOKIES',
  'YTDLP_COOKIES', 'YTDLP_COOKIES_FROM_BROWSER', 'YTDLP_COOKIES_AUTO']) delete process.env[name];
test.after(() => rm(root, { force: true, recursive: true }));
const {
  buildDownloadArgs,
  fetchMediaInfo,
  formatDuration,
  getAudioFormat,
  getVideoFormat,
  isAuthenticationError,
  parseClipRange,
  validateMediaUrl
} = await import('../server.js');

test('akzeptiert normale HTTPS-Medienlinks', () => {
  assert.equal(
    validateMediaUrl('https://example.com/watch?v=123'),
    'https://example.com/watch?v=123'
  );
});

test('blockiert lokale und private Ziele', () => {
  for (const url of [
    'http://localhost/video',
    'http://127.0.0.1/video',
    'http://10.0.0.2/video',
    'http://192.168.1.4/video',
    'http://[::1]/video'
  ]) {
    assert.throws(() => validateMediaUrl(url), /nicht erlaubt/);
  }
});

test('formatiert Laufzeiten für kurze und lange Videos', () => {
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3661), '1:01:01');
  assert.equal(formatDuration(undefined), null);
});

test('verwendet bekannte Formate und sichere Standardwerte', () => {
  assert.match(getVideoFormat('1080').selector, /height<=1080/);
  assert.match(getVideoFormat('1080').selector, /\/best$/);
  assert.equal(getVideoFormat('unbekannt').label, 'Beste Qualität');
  assert.equal(getAudioFormat('opus').value, 'opus');
  assert.equal(getAudioFormat('unbekannt').value, 'mp3');
});

test('liest optionale Clip-Zeitbereiche', () => {
  assert.deepEqual(parseClipRange('01:30', '02:05'), {
    start: 90,
    end: 125,
    section: '*1:30-2:05',
    label: '1:30–2:05'
  });
  assert.equal(parseClipRange('', ''), null);
  assert.deepEqual(parseClipRange('1:00', ''), {
    start: 60,
    end: null,
    section: '*1:00-inf',
    label: '1:00–Ende'
  });
  assert.throws(() => parseClipRange('2:00', '1:00'), /nach der Startzeit/);
  assert.throws(() => parseClipRange('1:75', '2:00'), /ungültigen/);
});

test('übergibt nur freigegebene Werkzeuge an yt-dlp', () => {
  const args = buildDownloadArgs({
    url: 'https://example.com/video',
    mode: 'video',
    quality: '720',
    authenticationArgs: ['--cookies-from-browser', 'chrome:Profile 5'],
    clip: parseClipRange('00:10', '00:20'),
    tools: {
      preciseCut: true,
      embedMetadata: true,
      embedThumbnail: true,
      embedSubtitles: true,
      subtitleLanguage: 'de-en',
      removeSponsors: true
    }
  }, '/tmp/%(title)s.%(ext)s');

  assert.ok(args.includes('--download-sections'));
  assert.ok(args.includes('--ignore-config'));
  assert.ok(args.includes('--js-runtimes'));
  assert.ok(args.includes(`node:${process.execPath}`));
  assert.ok(args.includes('--remote-components'));
  assert.ok(args.includes('*0:10-0:20'));
  assert.ok(args.includes('--force-keyframes-at-cuts'));
  assert.ok(args.includes('--embed-metadata'));
  assert.ok(args.includes('--embed-thumbnail'));
  assert.ok(args.includes('--embed-subs'));
  assert.ok(args.includes('--sponsorblock-remove'));
  assert.ok(args.includes('chrome:Profile 5'));
});

test('erkennt Authentifizierungsfehler für den Profil-Fallback anderer Anbieter', () => {
  assert.equal(isAuthenticationError(new Error('Sign in to confirm you’re not a bot')), true);
  assert.equal(isAuthenticationError(new Error('The provided cookies are no longer valid')), true);
  assert.equal(isAuthenticationError(new Error('kwallet-query failed with return code 1')), true);
  assert.equal(isAuthenticationError(new Error('failed to decrypt cookie')), true);
  assert.equal(isAuthenticationError(new Error('Requested format is not available')), false);
});

function configureCookies(t, values) {
  for (const key of ['PULL_YOUTUBE_COOKIES', 'YTDLP_COOKIES', 'YTDLP_COOKIES_FROM_BROWSER', 'YTDLP_COOKIES_AUTO']) {
    const original = process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
}

function downloadArgs(url, authenticationArgs) {
  return buildDownloadArgs({ url, authenticationArgs, mode: 'video', tools: {} }, 'test.%(ext)s');
}

test('bremst YouTube-Analysen und Downloads und trennt fremde Extraktoren', async () => {
  const url = 'https://youtu.be/abcdefghijk';
  const info = await fetchMediaInfo(url, { run: async (_command, args) => ({ args }) });
  for (const args of [info.args, downloadArgs(url)]) {
    for (const option of ['--retries', '--extractor-retries', '--fragment-retries']) {
      assert.equal(args[args.indexOf(option) + 1], '0');
    }
    assert.equal(args[args.indexOf('--sleep-requests') + 1], '2');
    assert.ok(args.includes('--abort-on-unavailable-fragments'));
    assert.ok(!args.includes('--use-extractors'));
  }
  const other = downloadArgs('https://example.com/embedded');
  assert.equal(other[other.indexOf('--use-extractors') + 1], 'default,-youtube.*');
  assert.ok(!other.includes('--sleep-requests'));
});

test('YouTube ignoriert automatische Browserprofile und globale Cookies bei Analyse und Download', async (t) => {
  configureCookies(t, { YTDLP_COOKIES_AUTO: '1', YTDLP_COOKIES_FROM_BROWSER: 'chrome' });
  const profile = ['--cookies-from-browser', 'chrome:Profile 5'];
  const run = async (_command, args) => ({ args, stdout: '{}', stderr: '' });
  // Another site already succeeded with a browser login.
  await fetchMediaInfo('https://example.com/video', { candidates: [profile], run });

  for (const url of ['https://www.youtube.com/@kanal/live', 'https://youtu.be/example']) {
    const info = await fetchMediaInfo(url, { run });
    assert.deepEqual(info.authenticationArgs, []);
    for (const args of [info.args, downloadArgs(url), downloadArgs(url, profile)]) {
      assert.ok(args.includes('--ignore-config'));
      assert.ok(!args.some(arg => arg.startsWith('--cookies')));
    }
    process.env.YTDLP_COOKIES = '/tmp/cookies.txt';
  }
  assert.ok(downloadArgs('https://example.com/video').includes('/tmp/cookies.txt'));
});

test('YouTube verwendet nur die eigens konfigurierte Datei, andere Anbieter erhalten sie nicht', async (t) => {
  const file = '/tmp/youtube-only.txt';
  configureCookies(t, { PULL_YOUTUBE_COOKIES: file, YTDLP_COOKIES_FROM_BROWSER: 'firefox' });
  const url = 'https://music.youtube.com/watch?v=example';
  const info = await fetchMediaInfo(url, { run: async (_command, args) => ({ args }) });
  assert.deepEqual(info.authenticationArgs, ['--cookies', file]);
  for (const args of [info.args, downloadArgs(url), downloadArgs(url, ['--cookies-from-browser', 'chrome'])]) {
    assert.equal(args.filter(arg => arg === '--cookies').length, 1);
    assert.ok(args.includes(file));
    assert.ok(!args.includes('--cookies-from-browser'));
  }
  const other = downloadArgs('https://example.com/video');
  assert.ok(!other.includes(file));
  assert.ok(other.includes('firefox'));
});

test('bei YouTube-Fehlern kein zweites Profil und kein erneuter anonymer Abruf', async (t) => {
  configureCookies(t, { PULL_YOUTUBE_COOKIES: '/tmp/youtube-only.txt' });
  for (const message of [
    'Requested format is not available', 'No video formats found!',
    'Sign in to confirm you’re not a bot', 'The provided cookies are no longer valid',
    'Video unavailable. This content isn’t available.', 'HTTP Error 429: Too Many Requests'
  ]) {
    const calls = [];
    await assert.rejects(fetchMediaInfo('https://youtu.be/example', {
      candidates: [['--cookies-from-browser', 'chrome'], ['--cookies-from-browser', 'chrome:Profile 1'], []],
      run: async (_command, args) => {
        calls.push(args);
        throw new Error(message);
      }
    }), error => {
      assert.ok(error.message.includes(message));
      if (/format/i.test(message)) assert.match(error.message, /keine abspielbaren Formate/);
      return true;
    });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('/tmp/youtube-only.txt'));
    assert.ok(!calls[0].includes('--cookies-from-browser'));
  }
});

test('andere Anbieter können bei Anmeldefehlern weiter ihre konfigurierten Sitzungen prüfen', async () => {
  const calls = [];
  const result = await fetchMediaInfo('https://www.tiktok.com/video', {
    candidates: [['--cookies-from-browser', 'firefox'], []],
    run: async (_command, args) => {
      calls.push(args);
      if (args.includes('--cookies-from-browser')) throw new Error('The provided cookies are no longer valid');
      return { stdout: '{}', stderr: '' };
    }
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(result.authenticationArgs, []);
});

test('wiederholt Formatfehler anderer Anbieter nicht mit weiteren Sitzungen', async () => {
  let calls = 0;
  await assert.rejects(fetchMediaInfo('https://example.com/video', {
    candidates: [['--cookies-from-browser', 'chrome'], []],
    run: async () => {
      calls += 1;
      throw new Error('Requested format is not available');
    }
  }), /Requested format is not available/);
  assert.equal(calls, 1);
});

test('verwendet eine Browser-Kennung nur für TikTok-Downloads und Kurzlinks', () => {
  const argsFor = (url) => buildDownloadArgs({
    url,
    mode: 'video',
    quality: 'best',
    authenticationArgs: [],
    tools: {}
  }, '/tmp/%(title)s.%(ext)s');

  for (const url of [
    'https://www.tiktok.com/@beatforge.official/video/7699538262808956193?is_from_webapp=1&sender_device=pc',
    'https://vm.tiktok.com/example/',
    'https://vt.tiktok.com/example/',
    'https://www.tiktokv.com/share/video/7699538262808956193/'
  ]) {
    const args = argsFor(url);
    const userAgentIndex = args.indexOf('--user-agent');
    assert.notEqual(userAgentIndex, -1, url);
    assert.match(args[userAgentIndex + 1], /^Mozilla\/5\.0 .*Chrome\//);
    assert.equal(args.at(-1), url);
  }

  for (const url of [
    'https://www.youtube.com/watch?v=example',
    'https://example.com/video?url=https://www.tiktok.com/',
    'https://tiktok.com.example.com/video',
    'https://nottiktok.com/video'
  ]) {
    assert.equal(argsFor(url).includes('--user-agent'), false, url);
  }
});
