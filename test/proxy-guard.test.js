import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);

describe('Linux-Netzwerkschutz für Medienprozesse', { skip: process.platform !== 'linux' }, () => {
  let directory, guard;
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'pull-guard-'));
    guard = join(directory, 'guard');
    const source = fileURLToPath(new URL('../proxy-guard.c', import.meta.url));
    await execute('cc', ['-O2', '-Wall', '-Wextra', '-Werror', source, '-o', guard]);
  });
  after(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('erlaubt nur den festen Proxy und lokale Unix-Sockets, auch in Threads und Unterprozessen', async t => {
    let direct = 0, local = 0;
    const target = createServer(socket => { direct++; socket.destroy(); });
    const unix = createServer(socket => { local++; socket.end('ok'); });
    const path = join(directory, 'unix.sock');
    t.after(() => { target.close(); unix.close(); });
    await once(target.listen(0, '127.0.0.1'), 'listening');
    await once(unix.listen(path), 'listening');
    // No HTTP requests. The permitted loopback port may be closed on CI.
    const program = `
import concurrent.futures, errno, socket, subprocess, sys
def probe():
    with socket.socket(socket.AF_UNIX) as s:
        s.connect(sys.argv[1])
        assert s.recv(2) == b'ok'
    for address in [('127.0.0.1', int(sys.argv[2])), ('127.0.0.2', 17853)]:
        with socket.socket() as s:
            assert s.connect_ex(address) == errno.EACCES
    for family, kind in [(socket.AF_INET, socket.SOCK_DGRAM), (socket.AF_INET6, socket.SOCK_STREAM)]:
        try:
            socket.socket(family, kind)
        except OSError as error:
            assert error.errno in (errno.EACCES, errno.EAFNOSUPPORT)
        else:
            raise AssertionError('socket allowed')
probe()
with concurrent.futures.ThreadPoolExecutor(1) as pool:
    pool.submit(probe).result()
if len(sys.argv) == 3:
    with socket.socket() as s:
        s.setblocking(False)
        assert s.connect_ex(('127.0.0.1', 17853)) in (0, errno.EINPROGRESS, errno.ECONNREFUSED)
    subprocess.run([sys.executable, '-c', sys.orig_argv[2], *sys.argv[1:], 'child'], check=True)
`;
    await execute(guard, ['17853', 'python3', '-c', program, path, String(target.address().port)], { timeout: 15_000 });
    assert.equal(direct, 0);
    assert.equal(local, 4);
  });

  it('reicht den manuellen Aufnahme-Stopp und den Exitcode durch', async t => {
    const child = spawn(guard, ['17853', process.execPath, '-e', `
      process.once('SIGINT', () => process.exit(23));
      setInterval(() => {}, 1000);
      console.log('ready');
    `], { stdio: ['ignore', 'pipe', 'inherit'], detached: true });
    t.after(() => {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    });
    const signal = AbortSignal.timeout(10_000);
    await once(child.stdout, 'data', { signal });
    const finished = once(child, 'close', { signal });
    child.kill('SIGINT');
    assert.deepEqual(await finished, [23, null]);
  });
});
