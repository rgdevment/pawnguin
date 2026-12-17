// Plays one knight's tour attempt against the private anticheat running beside this Worker, and fails
// unless the room's verdict came from that Worker rather than from the empty fallback.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const anticheatDir = resolve(process.env.ANTICHEAT_DIR ?? '../pawnguin-anticheat');
const anticheatConfig = resolve(anticheatDir, 'wrangler.jsonc');
const FILES = 'abcdefgh';

function fail(message) {
  console.error(`\n✖ e2e:real failed: ${message}\n`);
  process.exitCode = 1;
}

if (!existsSync(anticheatConfig)) {
  fail(`no anticheat at ${anticheatDir}. Clone pawnguin-anticheat there or set ANTICHEAT_DIR.`);
  process.exit();
}
if (!existsSync(resolve(anticheatDir, '.dev.vars'))) {
  fail(`${anticheatDir} has no .dev.vars. Copy .dev.vars.example to .dev.vars and fill it, or every verdict is "suspect".`);
  process.exit();
}

const port = await new Promise((done, reject) => {
  const server = createServer().once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port: free } = server.address();
    server.close(() => done(free));
  });
});

// A private registry so the binding cannot reach some other anticheat already running on this machine.
const registry = mkdtempSync(join(tmpdir(), 'pawnguin-e2e-real-'));
const wrangler = spawn(
  process.execPath,
  [
    'node_modules/wrangler/bin/wrangler.js',
    'dev',
    '-c', 'wrangler.jsonc',
    '-c', anticheatConfig,
    '--ip', '127.0.0.1',
    '--port', String(port),
    '--var', 'DEBUG_REVIEWS:1',
    '--show-interactive-dev-session=false',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_REGISTRY_PATH: registry } },
);
let output = '';
wrangler.stdout.on('data', (chunk) => (output += chunk));
wrangler.stderr.on('data', (chunk) => (output += chunk));

try {
  await run();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  console.error(output.split('\n').slice(-40).join('\n'));
} finally {
  wrangler.kill();
  await new Promise((done) => (wrangler.exitCode === null ? wrangler.once('exit', done) : done()));
  rmSync(registry, { recursive: true, force: true });
}

async function run() {
  const origin = `http://127.0.0.1:${port}`;
  const end = Date.now() + 90_000;
  while (!/Ready on/.test(output)) {
    if (wrangler.exitCode !== null) throw new Error('wrangler dev exited before it was ready');
    if (Date.now() > end) throw new Error('wrangler dev did not start in 90 s');
    await sleep(250);
  }
  const binding = output.split('\n').find((line) => line.includes('env.ANTICHEAT')) ?? '';
  console.log(`binding: ${binding.replace(/\x1b\[[0-9;]*m/g, '').trim()}`);

  const created = await fetch(`${origin}/api/rooms`, { method: 'POST' });
  if (created.status !== 201) throw new Error(`creating a room answered ${created.status}`);
  const { code } = await created.json();
  const socket = await openSocket(`${origin.replace('http', 'ws')}/api/rooms/${code}/ws`);

  socket.send({ t: 'hello', name: 'e2e' });
  await socket.next((m) => m.t === 'welcome');
  socket.send({ t: 'pick', game: 'knight-tour' });
  await socket.next((m) => m.t === 'state' && m.state.game === 'knight-tour');
  socket.send({ t: 'start' });
  let state = (await socket.next((m) => m.t === 'state' && m.state.trial?.mine)).state;

  for (let jump = 0; jump < 5; jump++) {
    const { size, path } = state.trial.mine;
    const targets = knightTargets(path.at(-1), size, new Set(path));
    if (targets.length === 0) break;
    await sleep(700 + Math.random() * 900);
    socket.send({ t: 'move', move: { to: squareName(targets[0], size) }, clientTime: Date.now() });
    state = (await socket.next((m) => m.t === 'state' && m.state.trial?.mine?.path.length === path.length + 1)).state;
  }
  socket.send({ t: 'quit' });
  await socket.next((m) => m.t === 'state' && m.state.trial?.attempts[0]?.status !== 'playing');
  socket.close();

  const review = await waitForReview(`${origin}/api/rooms/${code}/reviews`);
  console.log(`attempt ${review.attempt_id}: verdict ${review.verdict}, source ${review.source}, reasons ${review.reasons}`);
  if (review.source !== 'service') {
    throw new Error(`the verdict came from "${review.source}", not from pawnguin-anticheat: the service binding is not connected.`);
  }
  if (review.verdict === 'suspect') console.warn('verdict is "suspect": check that .dev.vars in the anticheat has every value set.');
  console.log('\n✔ e2e:real: the room got its verdict from the real anticheat.');
}

async function waitForReview(url) {
  const end = Date.now() + 10_000;
  for (;;) {
    const res = await fetch(url);
    if (res.status === 404) throw new Error('reviews endpoint is off: DEBUG_REVIEWS did not reach the Worker');
    const rows = await res.json();
    if (rows.length > 0) return rows[0];
    if (Date.now() > end) throw new Error('no review stored 10 s after the attempt ended');
    await sleep(200);
  }
}

function openSocket(url) {
  const ws = new WebSocket(url);
  const waiters = [];
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    if (message.t === 'rejected' || message.t === 'error') console.warn('room said', message);
    const index = waiters.findIndex((w) => w.match(message));
    if (index >= 0) waiters.splice(index, 1)[0].done(message);
  });
  return new Promise((done, reject) => {
    ws.addEventListener('error', () => reject(new Error(`socket to ${url} failed`)), { once: true });
    ws.addEventListener('open', () =>
      done({
        send: (message) => ws.send(JSON.stringify(message)),
        close: () => ws.close(1000),
        next: (match) =>
          new Promise((ok, no) => {
            const timer = setTimeout(() => no(new Error('the room did not answer in 5 s')), 5000);
            waiters.push({ match, done: (m) => (clearTimeout(timer), ok(m)) });
          }),
      }),
    );
  });
}

function squareName(index, size) {
  return `${FILES[index % size]}${Math.floor(index / size) + 1}`;
}

function knightTargets(from, size, visited) {
  const jumps = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];
  return jumps
    .map(([df, dr]) => [(from % size) + df, Math.floor(from / size) + dr])
    .filter(([f, r]) => f >= 0 && f < size && r >= 0 && r < size)
    .map(([f, r]) => r * size + f)
    .filter((index) => !visited.has(index));
}
