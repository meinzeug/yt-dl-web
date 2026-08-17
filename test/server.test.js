import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildDownloadArgs,
  formatDuration,
  getAudioFormat,
  getVideoFormat,
  isAuthenticationError,
  parseClipRange,
  validateMediaUrl
} from '../server.js';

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
  assert.ok(args.includes('--remote-components'));
  assert.ok(args.includes('*0:10-0:20'));
  assert.ok(args.includes('--force-keyframes-at-cuts'));
  assert.ok(args.includes('--embed-metadata'));
  assert.ok(args.includes('--embed-thumbnail'));
  assert.ok(args.includes('--embed-subs'));
  assert.ok(args.includes('--sponsorblock-remove'));
  assert.ok(args.includes('chrome:Profile 5'));
});

test('erkennt YouTube-Authentifizierungsfehler für den Profil-Fallback', () => {
  assert.equal(isAuthenticationError(new Error('Sign in to confirm you’re not a bot')), true);
  assert.equal(isAuthenticationError(new Error('The provided cookies are no longer valid')), true);
  assert.equal(isAuthenticationError(new Error('kwallet-query failed with return code 1')), true);
  assert.equal(isAuthenticationError(new Error('failed to decrypt cookie')), true);
  assert.equal(isAuthenticationError(new Error('Requested format is not available')), false);
});
