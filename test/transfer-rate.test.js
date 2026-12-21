import test from 'node:test';
import assert from 'node:assert/strict';
import { TransferRate } from '../transfer-rate.js';
import { downloadDetails, formatSpeed } from '../public/media.js';
import { setLanguage } from '../public/i18n.js';

test('aktive Downloads zeigen Größe und Geschwindigkeit auch ohne Prozentangabe und bei Clips', () => {
  const job = { size: 12 * 1024 ** 2, speed: 1.5 * 1024 ** 2, progress: 0 };
  assert.equal(downloadDetails(job), '12,0 MB geladen · 1,5 MB/s');
  assert.match(downloadDetails({ ...job, liveClip: true }), /1,5 MB\/s/);
  assert.match(downloadDetails({ ...job, clipLabel: '1–5' }), /1,5 MB\/s · Ausschnitt/);
  assert.equal(downloadDetails({ ...job, progress: 50, downloadedBytes: job.size / 2, eta: 4 }),
    '6,0 MB / 12,0 MB · 1,5 MB/s · 4s');
  assert.equal(formatSpeed(8192), '8 KB/s');
  assert.equal(formatSpeed(0), '0 B/s');
  assert.equal(formatSpeed(null), '— MB/s');
  setLanguage('en');
  try {
    assert.equal(downloadDetails(job), '12.0 MB downloaded · 1.5 MB/s');
  } finally { setLanguage('de'); }
});

test('native Rate hat Vorrang, Segmentgrößen werden geglättet und Stillstand fällt auf null', () => {
  let now = 0;
  const rate = new TransferRate(() => now);
  assert.equal(rate.read(), null);
  now = 1000;
  rate.update(2048, 3200);
  assert.equal(rate.read(), 3200);
  now = 2000;
  rate.update(2048);
  now = 3000;
  rate.update(3072);
  assert.equal(rate.read(), 1024);
  now = 9000;
  assert.equal(rate.read(), 0);
});

test('Quellenwechsel und zurückgesetzte Zähler erzeugen keine falsche Geschwindigkeit', () => {
  let now = 0;
  const rate = new TransferRate(() => now);
  now = 1000;
  rate.update(800);
  assert.equal(rate.read(), 800);
  now = 2000;
  rate.update(1000000, null, 'disk');
  assert.equal(rate.read(), null);
  now = 3000;
  rate.update(1001024, 1024, 'disk');
  assert.equal(rate.read(), 1024);
  now = 4000;
  rate.update(100, null, 'disk');
  assert.equal(rate.read(), null);
  for (now = 5000; now <= 11000; now += 1000) rate.update(100, null, 'disk');
  assert.equal(rate.read(), 0);
});
