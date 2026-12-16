import assert from 'node:assert/strict';
import test from 'node:test';
import { channelFromUrl, clipWindow, mediaKind, mediaUrl, parseClientTime, readLiveRange } from '../public/media.js';
import { liveInputUrl } from '../live-dvr.js';

test('Schnellstart unterscheidet Namen, Kanal-Links und direkte Watch-Links', () => {
  const dmax = 'https://www.youtube.com/watch?v=JqSsssTRnuM';
  assert.equal(mediaUrl(dmax, 'tiktok', true), dmax);
  assert.equal(mediaUrl('youtube.com/watch?v=JqSsssTRnuM'), dmax.replace('www.', ''));
  assert.equal(mediaUrl(' @BerlinBerlinTV ', 'youtube', true), 'https://www.youtube.com/@BerlinBerlinTV');
  assert.equal(mediaUrl('kanal.name', 'tiktok', true), 'https://www.tiktok.com/@kanal.name');
  assert.equal(liveInputUrl('https://youtube.com/%40BerlinBerlinTV'), 'https://www.youtube.com/@BerlinBerlinTV/live');
  assert.throws(() => mediaUrl('@nurlink'));
  assert.throws(() => mediaUrl('javascript:alert(1)', 'youtube', true));
});

test('Favoriten merken nur öffentliche Kanalpfade ohne Anmeldedaten oder Abfrageparameter', () => {
  assert.deepEqual(channelFromUrl('https://m.youtube.com/@Kanal/live?foo=bar#secret'), {
    platform: 'youtube', name: '@Kanal', url: 'https://www.youtube.com/@Kanal'
  });
  assert.equal(channelFromUrl('https://www.tiktok.com/@demo/live').name, '@demo');
  for (const url of ['https://youtube.com.evil.example/@live', 'https://youtube.com/watch?v=JqSsssTRnuM',
    'https://user:pw@youtube.com/@live', 'https://youtube.com/@bad%2fpath', 'kein Link']) {
    assert.equal(channelFromUrl(url), null);
  }
});

test('Clip-Vorgaben und manuelle Zeiten berücksichtigen das Rückschaufenster', () => {
  assert.deepEqual(clipWindow(0, 20, '30'), { start: 0, end: 20 });
  assert.deepEqual(clipWindow(500, 930, '300'), { start: 630, end: 930 });
  assert.deepEqual(clipWindow(500, 930, 'all'), { start: 500, end: 930 });
  assert.equal(clipWindow(500, 500, '30'), null);
  assert.equal(parseClientTime('01:05:12'), 3912);
  assert.ok(Number.isNaN(parseClientTime('01:60')));
  const range = (start, end) => readLiveRange({ value: start }, { value: end }, 90, 15);
  assert.deepEqual(range('15', '01:30'), { clipStart: '15', clipEnd: '01:30' });
  assert.throws(() => range('14', '75'), /ab 00:00:15/);
  assert.throws(() => range('60', '91'), /bis 00:01:30/);
  assert.throws(() => range('60', '60'), /nach der Startzeit/);
});

test('Mediathek unterscheidet Aufnahmen, Clips, Audio und Video', () => {
  assert.equal(mediaKind({ live: true }), 'live');
  assert.equal(mediaKind({ liveClip: true }), 'clip');
  assert.equal(mediaKind({ clipLabel: '1:00–2:50' }), 'clip');
  assert.equal(mediaKind({ mode: 'audio' }), 'audio');
  assert.equal(mediaKind({ mode: 'video' }), 'video');
});
