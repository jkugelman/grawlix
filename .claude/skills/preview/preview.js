#!/usr/bin/env node
// Shows a version of Grawlix in the browser. SKILL.md has the usage.
//
// A session's own checkout is served in place, so uncommitted edits show up on
// refresh. Anything else (`next`, a cloud thread's branch) is checked out into a
// worktree this script owns, so no checkout anybody works in is touched.
//
// State lives in ~/.cache/grawlix-preview/<port>/: `target` (the folder shown),
// `label` (its description), `checkout/` (the owned worktree) and `server.log`.

import { execFileSync, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), 'server.js');
const STATE = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'grawlix-preview');
const PORT = Number(process.env.GRAWLIX_PREVIEW_PORT) || 8000;
const COMPARE_PORT = PORT + 1;
const targetFile = port => join(STATE, String(port), 'target');

class PreviewError extends Error {}
const fail = message => { throw new PreviewError(message); };

// ─── Git ──────────────────────────────────────────────────────────────────

const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (cwd, ...args) => { try { return git(cwd, ...args); } catch { return null; } };

function worktrees(cwd) {
  return git(cwd, 'worktree', 'list', '--porcelain').split('\n\n').map(block => ({
    path: block.match(/^worktree (.*)$/m)[1],
    branch: block.match(/^branch refs\/heads\/(.*)$/m)?.[1],
  }));
}

// ─── What to show ─────────────────────────────────────────────────────────

// → { path } for a folder served in place, or { ref, name } for a commit to check out.
function resolveVersion(arg, here) {
  if (!arg) return { path: here };
  if (existsSync(join(arg, 'site'))) return { path: resolve(arg) };

  // `next` is always GitHub's: a local checkout of it may be behind.
  const open = arg !== 'next' && worktrees(here).find(w => w.branch === arg && existsSync(w.path));
  if (open) return { path: open.path };

  const fetched = tryGit(here, 'fetch', '--quiet', 'origin', `+refs/heads/${arg}:refs/remotes/origin/${arg}`) !== null;
  const remote = tryGit(here, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${arg}`);
  const local = arg !== 'next' && tryGit(here, 'rev-parse', '--verify', '--quiet', `refs/heads/${arg}`);
  if (remote && !fetched) console.log(`Warning: couldn't fetch ${arg} from GitHub, so this may be out of date.`);
  const localIsAhead = local && (!remote || tryGit(here, 'merge-base', '--is-ancestor', remote, local) !== null);
  const ref = localIsAhead ? local : remote;
  return ref ? { ref, name: arg } : fail(`no branch or checkout called "${arg}", here or on GitHub.`);
}

function describe(checkout, name) {
  const branch = name ?? (git(checkout, 'branch', '--show-current') || 'no branch');
  const edits = git(checkout, 'status', '--porcelain').split('\n').filter(Boolean).length;
  const commit = git(checkout, 'log', '-1', '--format=%h %s');
  return `${branch} at ${commit}${edits ? `, plus ${edits} uncommitted file${edits > 1 ? 's' : ''}` : ''}`;
}

// ─── The owned worktree ───────────────────────────────────────────────────

const ownedCheckout = port => join(STATE, String(port), 'checkout');

function assertClean(checkout) {
  if (git(checkout, 'status', '--porcelain')) fail(`${checkout} has edits in it. Move them somewhere else first.`);
}

function checkOut(port, ref, primary) {
  const checkout = ownedCheckout(port);
  if (existsSync(checkout)) {
    assertClean(checkout);
    git(checkout, 'checkout', '--quiet', '--detach', ref);
  } else {
    // --force: git may still have a deleted checkout registered at this path.
    git(primary, 'worktree', 'add', '--quiet', '--force', '--detach', checkout, ref);
  }
  return checkout;
}

function removeCheckout(port, cwd) {
  const checkout = ownedCheckout(port);
  if (!existsSync(checkout)) return;
  assertClean(checkout);
  git(cwd, 'worktree', 'remove', checkout);
}

// ─── Labs ─────────────────────────────────────────────────────────────────

// Generating lab data downloads its sources. lab.js regenerates only what is
// stale, so a copy of the primary checkout's data usually saves the download.
function seedLabData(primary, checkout) {
  const labs = join(primary, 'site/lab');
  if (!existsSync(labs)) return;
  for (const name of readdirSync(labs)) {
    const data = join(labs, name, 'data');
    const lab = join(checkout, 'site/lab', name);
    if (existsSync(data) && existsSync(lab) && !existsSync(join(lab, 'data'))) {
      cpSync(data, join(lab, 'data'), { recursive: true });
    }
  }
}

function prepareLabs(checkout, primary) {
  if (!existsSync(join(checkout, 'scripts/lab.js'))) return;
  seedLabData(primary, checkout);
  try {
    execFileSync('node', ['scripts/lab.js', '--data'], { cwd: checkout, stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (err) {
    console.log(`Warning: lab setup failed, so lab pages may not work.\n${err.stderr}`);
  }
}

// ─── The server ───────────────────────────────────────────────────────────

// → our server's pid, null when the port is free; throws when it's somebody else's.
// Ours is the one reading our target file: a preview with another state folder
// answers to the same app name, and must not be switched or stopped from here.
async function serverPid(port) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}/__preview`, { signal: AbortSignal.timeout(3000) });
  } catch (err) {
    if (err.cause?.code === 'ECONNREFUSED') return null;
    fail(`another program is using port ${port}. It was left running.`);
  }
  const info = await res.json().catch(() => null);
  const ours = info?.app === 'grawlix-preview' && info.target === targetFile(port);
  return ours ? info.pid : fail(`another program is using port ${port}. It was left running.`);
}

async function startServer(port) {
  const dir = join(STATE, String(port));
  const log = openSync(join(dir, 'server.log'), 'w');
  // Detached, so the preview outlives the session that started it.
  const server = spawn(process.execPath, [SERVER, targetFile(port), String(port)], { cwd: dir, detached: true, stdio: ['ignore', log, log] });
  server.unref();
  closeSync(log);
  for (let i = 0; i < 300 && server.exitCode === null; i++) {
    if (await serverPid(port)) return;
    await sleep(100);
  }
  fail(`the server didn't start:\n${readFileSync(join(dir, 'server.log'), 'utf8')}`);
}

// Returns once the port is free. The signal only asks: until the server is gone
// it still answers, and a new preview would mistake it for one to keep using.
async function stopServer(port) {
  const pid = await serverPid(port).catch(() => null);
  if (!pid) return;
  process.kill(pid);
  for (let i = 0; i < 100; i++) {
    // A connection cut off mid-exit throws, and settles nothing.
    if (await serverPid(port).catch(() => pid) === null) return;
    await sleep(50);
  }
  fail(`the server on port ${port} didn't stop.`);
}

// The address of the interface that holds the default route. Connecting a UDP
// socket picks the route without sending anything.
function lanAddress() {
  return new Promise(done => {
    const socket = createSocket('udp4');
    const finish = address => { socket.close(); done(address); };
    socket.on('error', () => finish(null));
    socket.connect(53, '192.0.2.1', () => finish(socket.address().address));
  });
}

async function printLinks(port) {
  console.log(`Mac:     http://localhost:${port}/`);
  const address = await lanAddress();
  if (!address) return console.log('Phone:   no network connection');
  const url = `http://${address}:${port}/`;
  const answers = await fetch(url, { signal: AbortSignal.timeout(3000) }).then(r => r.ok, () => false);
  console.log(`Phone:   ${url} ${answers ? '(same Wi-Fi)' : '(not answering; check the firewall)'}`);
}

// ─── Commands ─────────────────────────────────────────────────────────────

async function show(port, arg, here) {
  const running = await serverPid(port);
  const primary = worktrees(here)[0].path;
  const version = resolveVersion(arg, here);
  const dir = join(STATE, String(port));
  mkdirSync(dir, { recursive: true });

  const checkout = version.path ?? checkOut(port, version.ref, primary);
  const label = describe(checkout, version.name);
  prepareLabs(checkout, primary);
  writeFileSync(targetFile(port), join(checkout, 'site'));
  writeFileSync(join(dir, 'label'), label);
  if (version.path && resolve(version.path) !== ownedCheckout(port)) removeCheckout(port, primary);
  if (!running) await startServer(port);

  console.log(`Showing: ${label}`);
  await printLinks(port);
}

async function status() {
  let showing = false;
  for (const port of [PORT, COMPARE_PORT]) {
    if (!await serverPid(port).catch(() => null)) continue;
    showing = true;
    console.log(`Showing: ${readFileSync(join(STATE, String(port), 'label'), 'utf8')}`);
    await printLinks(port);
  }
  if (!showing) console.log('Nothing is being shown.');
}

async function stop(ports, here) {
  for (const port of ports) {
    await stopServer(port);
    removeCheckout(port, here);
  }
  console.log('Stopped.');
}

async function main([command, ...rest]) {
  if (process.env.CLAUDE_CODE_REMOTE === 'true') {
    fail('a cloud session has no address a browser can reach. Push the branch, then run /preview <branch> on the Mac.');
  }
  const here = tryGit(process.cwd(), 'rev-parse', '--show-toplevel') ?? fail('run this inside a Grawlix checkout.');
  if (command === 'status') return status();
  if (command === 'stop') return stop(rest[0] === 'compare' ? [COMPARE_PORT] : [PORT, COMPARE_PORT], here);
  if (command === 'compare') return show(COMPARE_PORT, rest[0], here);
  return show(PORT, command, here);
}

main(process.argv.slice(2)).catch(err => {
  console.error(`preview: ${err instanceof PreviewError ? err.message : err.stderr || err.stack}`);
  process.exitCode = 1;
});
