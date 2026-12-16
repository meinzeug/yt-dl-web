import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadCompletedJobs, saveCompletedJob } from '../library.js';

async function library(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pull-library-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function add(files, id = randomUUID()) {
    const directory = path.join(root, id);
    await mkdir(directory);
    for (const file of files) await writeFile(path.join(directory, file), 'media');
    const filePath = files.length ? path.join(directory, files[0]) : null;
    return { directory, job: { id, filePath, status: 'complete' } };
  }
  return { root, add };
}

test('stellt Aufnahmen mit lokalen Metadaten ohne Zugangsdaten wieder her', async (t) => {
  const { root, add } = await library(t);
  const { directory, job } = await add(['Öffentliche Sendung.mp4', 'recording.ts']);
  const finishedAt = '2026-03-04T19:00:00.000Z';
  await saveCompletedJob(directory, {
    ...job, title: 'Sendung', uploader: 'Kanal', live: true, elapsedSeconds: 17,
    recordingDuration: 20, formatLabel: 'Bis 1080p', finishedAt,
    url: 'https://www.youtube.com/watch?v=abcdefghijk&token=secret#secret',
    authSession: 'secret', authenticationArgs: ['--cookies', '/secret'],
    sourceUrl: 'https://example.com/secret', thumbnail: 'https://example.com/secret?sig=secret',
    warning: 'https://cdn.example.com/secret', size: 9999
  });
  const contents = await readFile(path.join(directory, '.pull.json'), 'utf8');
  assert.ok(!contents.includes(root));
  assert.doesNotMatch(contents, /secret|authSession|authenticationArgs|cookies/);
  assert.deepEqual((await readdir(directory)).sort(), ['.pull.json', 'recording.ts', 'Öffentliche Sendung.mp4']);
  const [restored] = await loadCompletedJobs(root);
  assert.equal(restored.id, job.id);
  assert.equal(restored.status, 'complete');
  assert.equal(restored.title, 'Sendung');
  assert.equal(restored.uploader, 'Kanal');
  assert.equal(restored.url, 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(restored.filePath, job.filePath);
  assert.equal(restored.size, 5);
  assert.equal(restored.finishedAt, finishedAt);
  assert.equal(restored.elapsedSeconds, 17);
  assert.equal(restored.recordingDuration, 20);
  assert.equal(restored.live, true);
  assert.equal(restored.formatLabel, 'Bis 1080p');
});

test('erhält Clip-Zuordnung und ersetzt das Manifest atomar', async (t) => {
  const { root, add } = await library(t);
  const { directory, job } = await add(['Clip.mp4']);
  const sourceJobId = randomUUID();
  await saveCompletedJob(directory, job);
  await saveCompletedJob(directory, {
    ...job, sourceJobId, liveClip: true, clipLabel: '0:01–0:03',
    url: 'https://cdn.example.org/secret/video?signed=secret',
    thumbnail: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg?sig=secret'
  });
  const [clip] = await loadCompletedJobs(root);
  assert.equal(clip.clip.label, '0:01–0:03');
  assert.equal(clip.sourceJobId, sourceJobId);
  assert.equal(clip.liveClip, true);
  assert.equal(clip.url, 'https://cdn.example.org');
  assert.equal(clip.thumbnail, 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg');
  assert.deepEqual((await readdir(directory)).sort(), ['.pull.json', 'Clip.mp4']);
  await rm(job.filePath);
  assert.deepEqual(await loadCompletedJobs(root), []);
});

test('liest ältere Einzeldateien ohne Änderungen und ignoriert unklare oder unfertige Downloads', async (t) => {
  const { root, add } = await library(t);
  const video = await add(['Film.webm', 'Cover.jpg']);
  const audio = await add(['Musik.mp3']);
  await add(['eins.mp4', 'zwei.mp4']);
  await add(['recording.ts', 'recording.m3u8']);
  await add(['recording.mp4']);
  await add(['Video.f137.mp4']);
  await add(['Audio.m4a', 'Video.mp4.part']);
  await add(['Video.temp.mp4']);
  await add(['Alt.mp4'], 'kein-auftrag');
  const empty = await add(['Leer.wav']);
  await writeFile(empty.job.filePath, '');
  const entries = await loadCompletedJobs(root);
  assert.equal(entries.length, 2);
  assert.equal(entries.find((entry) => entry.id === video.job.id).title, 'Film');
  assert.equal(entries.find((entry) => entry.id === audio.job.id).mode, 'audio');
  assert.deepEqual(await readdir(audio.directory), ['Musik.mp3']);
  assert.equal(await readFile(audio.job.filePath, 'utf8'), 'media');
});

test('verwirft fremde Pfade und IDs, Symlinks und beschädigte Manifeste unabhängig voneinander', async (t) => {
  const { root, add } = await library(t);
  const valid = await add(['Original.mp4']);
  const traversal = `../${valid.job.id}/Original.mp4`;
  for (const override of [{ file: traversal }, { file: valid.job.filePath }, { id: randomUUID() }, { version: 2 }]) {
    const { directory, job } = await add(['lokal.mp4']);
    await writeFile(path.join(directory, '.pull.json'), JSON.stringify({ version: 1, id: job.id, file: 'lokal.mp4', ...override }));
    await assert.rejects(saveCompletedJob(directory, { ...job, filePath: valid.job.filePath }));
    await assert.rejects(saveCompletedJob(directory, { ...job, id: valid.job.id }));
  }
  await add(['fehler.mp4', '.pull.json']);
  await symlink(valid.directory, path.join(root, randomUUID()), 'dir');
  const linked = await add([]);
  const filePath = path.join(linked.directory, 'Kopie.mp4');
  await symlink(valid.job.filePath, filePath);
  await assert.rejects(saveCompletedJob(linked.directory, { ...linked.job, filePath }));
  const manifestLink = await add(['Film.mp4']);
  await symlink(valid.job.filePath, path.join(manifestLink.directory, '.pull.json'));
  const entries = await loadCompletedJobs(root);
  assert.deepEqual(entries.map((entry) => entry.id), [valid.job.id]);
});
