import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { liveAudioArgs } from '../live-audio.js';

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args]);
const rate = 48000;

function stats(buffer, channel, start, end, frequency) {
  let sin = 0;
  let cos = 0;
  let squares = 0;
  let spikes = 0;
  for (let n = start; n < end; n++) {
    const x = buffer.readFloatLE((2 * n + channel) * 4);
    sin += x * Math.sin(2 * Math.PI * frequency * n / rate);
    cos += x * Math.cos(2 * Math.PI * frequency * n / rate);
    squares += x * x;
    if (Math.abs(x) > 0.35) spikes++;
  }
  return { amplitude: 2 * Math.hypot(sin, cos) / (end - start), squares, spikes };
}

test('live export reduces hum/noise without losing either stereo channel', () => {
  const d = mkdtempSync(path.join(tmpdir(), 'pull-live-audio-test-'));
  try {
    const raw = path.join(d, 'raw.wav');
    const out = path.join(d, 'clean.m4a');
    const channel = (f, seed) => [
      `if(lt(t,1.1),0.18*sin(2*PI*${f}*t),0)`,
      '0.08*sin(2*PI*32*t)',
      `0.009*(2*random(${seed})-1)`,
      '0.6*eq(mod(n,4871),0)'
    ].join('+');
    ffmpeg('-f', 'lavfi', '-i', `aevalsrc='${channel(600,0)}|${channel(900,1)}':s=${rate}:d=2`, '-c:a', 'pcm_f32le', raw);
    ffmpeg('-i', raw, ...liveAudioArgs(), out);
    const input = ffmpeg('-i', raw, '-f', 'f32le', '-');
    const output = ffmpeg('-i', out, '-f', 'f32le', '-');
    assert.ok(input.length > 700000);
    assert.ok(Math.abs(output.length - input.length) < 16384, 'audio duration preserved');
    for (const [c, f] of [[0, 600], [1, 900]]) {
      const tone = stats(output, c, 9600, 43200, f);
      assert.ok(tone.amplitude > 0.15 && tone.amplitude < 0.20, 'source tone preserved');
      assert.ok(stats(output, c, 9600, 43200, c === 0 ? 900 : 600).amplitude < 0.006, 'channels stay separate');
      const before = stats(input, c, 60000, 93600, 32);
      const after = stats(output, c, 60000, 93600, 32);
      assert.ok(after.amplitude < before.amplitude * 0.42, 'low hum reduced');
      assert.ok(after.squares < before.squares * 0.3, 'noise power reduced');
      assert.ok(after.spikes < before.spikes, 'audible spikes reduced');
    }
    assert.ok(!liveAudioArgs(false).includes('-af'), 'no second filter pass on a completed recording');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('live export keeps clean audio aligned to the picture and preserves video packets', () => {
  const d = mkdtempSync(path.join(tmpdir(), 'pull-live-sync-test-'));
  try {
    const source = path.join(d, 'source.mp4');
    const output = path.join(d, 'export.mp4');
    // Known 250 ms sync pulse on both tracks and different clean audio channels.
    const expected = 'if(between(t,0.250,0.400),0.17*sin(2*PI*700*t),0)';
    ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=128x72:r=40:d=1',
      '-f', 'lavfi', '-i', `aevalsrc='${expected}|${expected.replace('700','1100')}':s=48000:d=1`,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libx264', '-c:a', 'aac', '-b:a', '192k', source);
    ffmpeg('-i', source, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', ...liveAudioArgs(), output);
    const videoHash = file => ffmpeg('-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'streamhash', '-');
    assert.deepEqual(videoHash(output), videoHash(source), 'compressed video packets bit-identical');
    const pcm = file => ffmpeg('-i', file, '-map', '0:a:0', '-f', 'f32le', '-');
    const onset = (b, c) => {
      for (let n = 0; n < b.length / 8; n++) if (Math.abs(b.readFloatLE((2*n+c)*4)) > 0.06) return n;
      return -1;
    };
    const a=pcm(source), b=pcm(output);
    for(const [c,f] of [[0,700],[1,1100]]) {
      const expectedOnset = onset(a,c), actualOnset = onset(b,c);
      assert.ok(Math.abs(expectedOnset - actualOnset) <= rate * 0.010, 'clean audio onset must stay within 10 ms');
      const before = stats(a,c,13200,17400,f).amplitude;
      const after = stats(b,c,13200,17400,f).amplitude;
      assert.ok(Math.abs(before-after) < 0.015, 'clean tone remains unchanged within the quality tolerance');
    }
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
