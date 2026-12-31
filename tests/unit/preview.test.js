import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs the real /preview script on a throwaway repo, state folder and port.

const SCRIPT = fileURLToPath(new URL('../../.claude/skills/preview/preview.js', import.meta.url));
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'grawlix-preview-')));
const repo = join(tmp, 'repo');
const other = join(tmp, 'other');
let port, claim;

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
const page = (cwd, text) => writeFileSync(join(cwd, 'site/index.html'), text);
const commit = (cwd, text) => { page(cwd, text); git(cwd, 'commit', '-qam', text); };
const get = async (path = '/', p = port) => (await fetch(`http://127.0.0.1:${p}${path}`)).text();
const checkout = () => join(tmp, 'cache/grawlix-preview', String(port), 'checkout');

const preview = (...args) => previewFrom(join(tmp, 'cache'), ...args);

function previewFrom(cache, ...args) {
  const env = { ...process.env, XDG_CACHE_HOME: cache, GRAWLIX_PREVIEW_PORT: String(port), CLAUDE_CODE_REMOTE: '' };
  return new Promise(done => execFile(process.execPath, [SCRIPT, ...args], { cwd: repo, env },
    (err, stdout, stderr) => done({ failed: !!err, out: stdout + stderr })));
}

const listen = p => new Promise((ok, no) => {
  const server = createServer((req, res) => res.end('mine')).on('error', no).listen(p, '0.0.0.0', () => ok(server));
});

const close = server => new Promise(done => { server.close(done); server.closeAllConnections(); });

// /preview takes a port and the next one up, and binds them itself, so this test
// can't hold them open. It holds the port below them instead, for the whole run,
// which keeps other copies of this test off all three. They sit below the range
// the system hands out, so a random port never lands on one.
async function claimPorts() {
  for (let p = 20000; p < 32000; p += 3) {
    const claimed = await listen(p).catch(() => null);
    if (!claimed) continue;
    const pair = await Promise.all([p + 1, p + 2].map(n => listen(n).catch(() => null)));
    await Promise.all(pair.map(server => server && close(server)));
    if (pair.every(Boolean)) return { claim: claimed, port: p + 1 };
    await close(claimed);
  }
  throw new Error('no free ports');
}

before(async () => {
  ({ claim, port } = await claimPorts());
  mkdirSync(join(repo, 'site/sub'), { recursive: true });
  writeFileSync(join(repo, 'site/sub/index.html'), 'sub');
  page(repo, 'main');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'main');
  git(tmp, 'init', '-q', '--bare', 'origin.git');
  git(repo, 'remote', 'add', 'origin', join(tmp, 'origin.git'));
  git(repo, 'push', '-q', 'origin', 'main', 'main:next');
  git(tmp, 'clone', '-q', '-b', 'next', join(tmp, 'origin.git'), 'other');
  commit(other, 'next 1');
  git(other, 'push', '-q');
});

after(async () => {
  await preview('stop');
  await close(claim);
  rmSync(tmp, { recursive: true, force: true });
});

test('/preview switches one address between versions', async () => {
  page(repo, 'edited');
  const mine = await preview();
  assert.match(mine.out, /Showing: main at .*plus 1 uncommitted file\n/);
  assert.equal(await get(), 'edited');
  page(repo, 'edited again');
  assert.equal(await get(), 'edited again');

  assert.match((await preview('next')).out, /Showing: next at .* next 1\n/);
  assert.equal(await get(), 'next 1');
  commit(other, 'next 2');
  git(other, 'push', '-q');
  await preview('next');
  assert.equal(await get(), 'next 2');

  await preview('compare', 'main');
  assert.equal(await get('/', port + 1), 'edited again');
  assert.equal(await get(), 'next 2');
  await preview('stop', 'compare');
  await assert.rejects(get('/', port + 1));
  assert.equal(await get(), 'next 2');

  await preview();
  assert.equal(await get(), 'edited again');
  assert.ok(!existsSync(checkout()), 'leaves no worktree behind');

  const unknown = await preview('no-such-branch');
  assert.ok(unknown.failed);
  assert.match(unknown.out, /no branch or checkout called "no-such-branch"/);
  assert.equal(await get(), 'edited again');
});

test('/preview serves folders as GitHub Pages does, and nothing outside site/', async () => {
  await preview();
  assert.equal(await get('/sub'), 'sub');
  assert.equal(await get('/..%2f.git/config'), 'Not found');
  mkdirSync(join(repo, 'site/empty'), { recursive: true });
  assert.equal(await get('/empty/'), 'Not found');
});

test("/preview leaves another program's port alone", async () => {
  await preview('stop');
  const theirs = await listen(port);
  try {
    const result = await preview('next');
    assert.ok(result.failed);
    assert.match(result.out, /another program is using port/);
    await preview('stop');
    assert.equal(await get(), 'mine');
  } finally {
    await close(theirs);
  }
});

test('/preview leaves the server of a preview with other state alone', async () => {
  const theirs = join(tmp, 'other-cache');
  assert.ok(!(await previewFrom(theirs, 'next')).failed);
  try {
    const result = await preview('main');
    assert.ok(result.failed);
    assert.match(result.out, /another program is using port/);
    await preview('stop');
    assert.equal(await get(), 'next 2');
  } finally {
    await previewFrom(theirs, 'stop');
  }
});

test('/preview stop returns once the address is free', async () => {
  await preview('next');
  await preview('stop');
  await close(await listen(port));
});
