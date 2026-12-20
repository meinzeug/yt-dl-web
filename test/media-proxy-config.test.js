import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GALAXY_PROXY, loadLocalMediaProxy, mediaProxy, mediaEnvironment, saveRoutingMode } from '../media-proxy.js';

test('ohne Konfiguration gilt Galaxy, nur die bestätigte Direktwahl übersteht den Neustart', t => {
  const env = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), 'pull-config-'));
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, '.local/share/yt-a52'), {recursive:true});
  writeFileSync(join(dir, '.local/share/yt-a52/phone'), 'pinned');
  Object.assign(process.env, { HOME: dir, XDG_CONFIG_HOME: dir, NO_PROXY: '*', https_proxy: 'http://example.org' });
  delete process.env.PULL_MEDIA_PROXY;
  delete process.env.DOWNLOAD_PROXY;
  assert.equal(loadLocalMediaProxy(), GALAXY_PROXY);
  mkdirSync(join(dir, 'yt-dl-web'));
  const file = join(dir, 'yt-dl-web', 'media-proxy');
  for (const invalid of ['', 'http://example.org:8080', 'http://127.0.0.1:99999', 'http://127.0.0.1:8080/other', 'http://127.0.0.1:17854']) {
    writeFileSync(file, invalid);
    assert.throws(loadLocalMediaProxy, /Ungültiger/);
    assert.equal(mediaProxy(), GALAXY_PROXY);
  }
  writeFileSync(file, GALAXY_PROXY + '/\n');
  assert.equal(loadLocalMediaProxy(), GALAXY_PROXY);
  assert.equal(mediaEnvironment().https_proxy, mediaProxy());
  assert.equal(mediaEnvironment().NO_PROXY, undefined);
  assert.equal(process.env.NO_PROXY, '*');
  process.env.PULL_MEDIA_PROXY = 'http://127.0.0.1:8081';
  assert.throws(loadLocalMediaProxy, /Ungültiger/);
  process.env.DOWNLOAD_PROXY = GALAXY_PROXY;
  assert.equal(loadLocalMediaProxy(), GALAXY_PROXY);
  assert.throws(() => saveRoutingMode('normal', 'true'));
  assert.throws(() => saveRoutingMode('invalid', true));
  saveRoutingMode('normal', true);
  assert.equal(loadLocalMediaProxy(), '');
  assert.equal(mediaEnvironment().https_proxy, undefined);
  const pref = join(dir, 'yt-dl-web', 'routing.json');
  assert.equal(statSync(pref).mode & 0o777, 0o600);
  for (const bad of ['{', '{"mode":"normal"}', '{"version":1,"mode":"normal","confirmDirect":"false"}']) {
    writeFileSync(pref, bad);
    assert.equal(loadLocalMediaProxy(), GALAXY_PROXY);
  }
  saveRoutingMode('galaxy');
  assert.equal(loadLocalMediaProxy(), GALAXY_PROXY);
});
