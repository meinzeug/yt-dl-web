import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

// Keep both the project and the browser home isolated. The stub stands in
// for the local Python helper, whose URL filtering is tested separately.
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pull-cookie-test-'));
  const original = { ...process.env };
  const config = join(root, 'config');
  Object.assign(process.env, { HOME: root, XDG_CONFIG_HOME: config, PULL_TAILSCALE_SOCKET: join(root, 'no.sock') });
  for (const key of ['PULL_DOWNLOAD_ROOT','PULL_YOUTUBE_COOKIES','YTDLP_COOKIES','DOWNLOAD_PROXY','PULL_MEDIA_PROXY']) delete process.env[key];
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
    await rm(root, { recursive: true, force: true });
  });
  const project = join(import.meta.dirname, '..');
  for (const name of await readdir(project)) {
    if (name.endsWith('.js') || name === 'package.json') await copyFile(join(project, name), join(root, name));
  }
  await symlink(join(project, 'node_modules'), join(root, 'node_modules'), 'dir');
  const youtube = join(root, 'youtube-cookies.txt');
  const other = join(root, 'cookies.txt');
  for (const name of ['Default', 'Profile 1', 'Profile 2']) await mkdir(join(config, 'google-chrome', name), { recursive: true });
  await writeFile(join(root, 'profile_cookies.py'), String.raw`
import json, os, sys
browser, directory, group = json.load(sys.stdin)
assert browser == 'chrome'
if directory.endswith('Profile 2'):
    print('private-diagnostic', file=sys.stderr)
    sys.exit(3)
label = {'youtube': 'YouTube', 'other': 'Other'}[group]
profile = 'one' if directory.endswith('Default') else 'two'
os.write(3, f'# Netscape HTTP Cookie File\n# Pull {label}\nprivate-{group}-{profile}'.encode())
`);
  const { app } = await import(join(root, 'server.js'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (method, path, body, status = 200, site = 'same-origin') => {
    const response = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', Origin: base, 'Sec-Fetch-Site': site }, body: JSON.stringify(body)
    });
    const text = await response.text();
    assert.doesNotMatch(text, /private|google-chrome|pull-cookie-test-/);
    assert.equal(response.status, status, text);
    if (status === 200) assert.match(response.headers.get('cache-control'), /no-store/);
    return JSON.parse(text);
  };
  const get = () => call('GET', '/api/routing');
  const save = (youtube, other, status, extra) => call('PUT', '/api/routing', {
    mode: 'unconfigured', auth: { youtube, other }, confirmYouTube: true, confirmOther: true, ...extra
  }, status);
  const refresh = (group, profile, status, site, confirm = true) =>
    call('POST', '/api/' + group + '-cookies', { profile, confirm }, status, site);
  const initial = await get();
  assert.equal(initial.youtubeCookieState, 'missing');
  assert.equal(initial.otherCookieState, 'missing');
  const [first, second, empty] = initial.profiles.map(p => p.value);
  const noTemps = async () => assert.ok(!(await readdir(root)).some(name => name.startsWith('.pull-cookies-')));
  return { youtube, other, first, second, empty, save, get, refresh, noTemps };
}

test('Beide Profile werden nur mit Zustimmung gespeichert und bei Fehlern zusammen zurückgesetzt', async t => {
  const { youtube, other, first, second, empty, save, get, refresh, noTemps } = await fixture(t);
  await save(first, second, 400, { confirmYouTube: false });
  await save(first, second, 400, { confirmOther: false });
  await save(first, second, 400, { mode: 'normal' });
  assert.deepEqual((await get()).cookies, { youtube: false, other: false });
  const saved = await save(first, second);
  assert.equal(saved.youtubeCookieState, 'managed');
  assert.equal(saved.otherCookieState, 'managed');
  for (const file of [youtube, other]) assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.match((await save(empty, first, 400)).error, /Keine YouTube-Cookies/);
  await save(second, empty, 400);
  await save(second, first, 400, { mode: 'normal' });
  assert.deepEqual((await get()).auth, { youtube: first, other: second });
  assert.match(await readFile(youtube, 'utf8'), /private-youtube-one/);
  assert.match(await readFile(other, 'utf8'), /private-other-two/);
  await noTemps();
  await save(second, first);
  assert.match(await readFile(youtube, 'utf8'), /private-youtube-two/);
  assert.match(await readFile(other, 'utf8'), /private-other-one/);
  for (const [group, file, selected, wrong] of [['youtube', youtube, second, first], ['other', other, first, second]]) {
    await refresh(group, selected, 403, 'cross-site');
    await refresh(group, selected, 403, 'same-origin', false);
    await refresh(group, wrong, 400);
    await rm(file);
    assert.equal((await get()).cookies[group], false);
    assert.equal((await refresh(group, selected))[group + 'CookieState'], 'managed');
    await appendFile(file, '-stale');
    await refresh(group, selected);
    assert.doesNotMatch(await readFile(file, 'utf8'), /-stale/);
  }
  assert.deepEqual((await save('cookies', 'cookies')).cookies, { youtube: true, other: true });
  assert.deepEqual((await save('cookies', 'none')).cookies, { youtube: true, other: false });
  assert.match(await readFile(youtube, 'utf8'), /private-youtube-two/);
  assert.deepEqual((await save('default', 'default')).cookies, { youtube: false, other: false });
  await noTemps();
});

test('Eigene Cookie-Dateien, Verknüpfungen und externe Vorgaben bleiben geschützt', async t => {
  const { youtube, other, first, save, refresh, noTemps } = await fixture(t);
  await refresh('youtube', first, 400);
  await refresh('other', first, 400);
  await writeFile(other, 'other-private');
  await writeFile(youtube, 'private-manual');
  const manual = await save(first, first);
  assert.equal(manual.youtubeCookieState, 'manual');
  assert.equal(manual.otherCookieState, 'manual');
  await refresh('youtube', first, 400);
  await refresh('other', first, 400);
  await save('default', 'none');
  assert.equal(await readFile(youtube, 'utf8'), 'private-manual');
  assert.equal(await readFile(other, 'utf8'), 'other-private');
  await rm(youtube);
  await symlink(other, youtube);
  assert.equal((await save(first, 'none')).youtubeCookieState, 'manual');
  await refresh('youtube', first, 400);
  await rm(youtube);
  const external = join(dirname(other), 'external-private.txt');
  await writeFile(external, 'external-private');
  process.env.YTDLP_COOKIES = external;
  assert.equal((await save(first, first)).otherCookieState, 'external');
  await refresh('other', first, 400);
  assert.equal(await readFile(other, 'utf8'), 'other-private');
  assert.equal(await readFile(external, 'utf8'), 'external-private');
  await noTemps();
});
