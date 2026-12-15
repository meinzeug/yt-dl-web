import assert from 'node:assert/strict';
import test from 'node:test';
import { getDvrFormats, liveInputUrl, parsePlaylist, selectSegments } from '../live-dvr.js';

test('leitet nur Kanal- und Profil-Links auf den Livestream um', () => {
  for (const handle of ['@BerlinBerlinTV', 'channel/UC123', 'c/demo', 'user/demo']) {
    assert.equal(liveInputUrl(`https://m.youtube.com/${handle}/?feature=shared`),
      `https://www.youtube.com/${handle}/live`);
  }
  assert.equal(liveInputUrl('https://www.tiktok.com/@demo.name?lang=de'),
    'https://www.tiktok.com/@demo.name/live');
  for (const url of [
    'https://youtube.com/live/abcdefghijk', 'https://youtu.be/abcdefghijk',
    'https://www.tiktok.com/@demo/video/1234', 'https://vm.tiktok.com/example/',
    'https://m.tiktok.com/share/live/12345', 'https://youtube.com.example.org/@demo'
  ]) assert.equal(liveInputUrl(url), url);
});

const playlist = [
  '#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PROGRAM-DATE-TIME:2026-01-01T10:00:20Z',
  '#EXTINF:1.75,', 'https://cdn.googlevideo.com/0.ts',
  '#EXTINF:4.25,', 'https://cdn.googlevideo.com/1.ts',
  '#EXTINF:5,', 'https://cdn.googlevideo.com/2.ts',
  '#EXTINF:5,', 'https://cdn.googlevideo.com/3.ts'
].join('\r\n');

test('berechnet den Schnitt aus echten Segmentlängen mit einem Segment Vorlauf', () => {
  const view = parsePlaylist(playlist);
  assert.equal(view.start, 0);
  assert.equal(view.end, 16);
  const { offset, parts } = selectSegments(view, { start: 7, end: 11 });
  assert.equal(offset, 5.25);
  assert.deepEqual(parts.map((part) => part.start), [1.75, 6]);
  assert.throws(() => selectSegments(view, { start: 5, end: 17 }), /außerhalb/);
});

test('setzt ein verschobenes DVR-Fenster nicht mit dem Sendebeginn gleich', () => {
  const shifted = playlist.replace('SEQUENCE:0', 'SEQUENCE:4');
  const view = parsePlaylist(shifted, Date.parse('2026-01-01T10:00:00Z') / 1000);
  assert.equal(view.start, 20);
  assert.equal(view.end, 36);
  assert.throws(() => selectSegments(view, { start: 0, end: 1 }), /außerhalb/);
  assert.throws(() => parsePlaylist(shifted), /Sendebeginn/);
});

test('verwirft fremde Medienziele, verschlüsselte Wiedergabelisten und reine Audiovarianten', () => {
  const bad = 'https://cdn.googlevideo.com.example.org/stream';
  const video = { protocol: 'm3u8_native', height: 720, url: 'https://cdn.googlevideo.com/index.m3u8' };
  const formats = getDvrFormats({
    extractor_key: 'Youtube',
    formats: [video, { ...video, url: bad }, { ...video, vcodec: 'none' }]
  });
  assert.deepEqual(formats.map((f) => f.url), [video.url]);
  assert.throws(() => parsePlaylist(playlist.replace('https://cdn.googlevideo.com/0.ts', bad)), /ungültiges/);
  assert.throws(() => parsePlaylist(playlist + '\n#EXT-X-KEY:METHOD=AES-128'), /Rückschau/);
});
