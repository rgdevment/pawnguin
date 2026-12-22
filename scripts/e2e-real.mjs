// Plays the trials, checkers and chess against the private anticheat running beside this Worker, each in its own room at the same time.
// Fails unless each player's verdict is `ok` and came from that Worker rather than from the empty fallback.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const anticheatDir = resolve(process.env.ANTICHEAT_DIR ?? '../pawnguin-anticheat');
const anticheatConfig = resolve(anticheatDir, 'wrangler.jsonc');
const FILES = 'abcdefgh';
const LO_SHU = [2, 7, 6, 9, 5, 1, 4, 3, 8];
const CHECKERS_WIN =
  'c3-b4 f6-g5 g3-h4 b6-c5 h4xf6 g7xe5 e3-d4 e5xc3xa5 b2-c3 a7-b6 f2-g3 h6-g5 e1-f2 g5-f4 g3xe5 d6xf4 c3-b4 a5xc3xe1xg3 a3-b4 c5xa3 a1-b2 b8-a7 c1-d2 a3xc1xe3 g1-f2 g3xe1 h2-g3 e1xh4';
const FOOLS_MATE = 'f2f3 e7e5 g2g4 d8h4';
const OPENING = 'e2e4 e7e5 g1f3 b8c6';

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

  const games = [
    ["knight's tour, given up", () => knightTour(origin)],
    ['magic square, solved', () => magicSquare(origin)],
    ['checkers, won by black', () => duel(origin, 'checkers', CHECKERS_WIN, { kind: 'win', seat: 1, reason: 'no-moves' })],
    ['chess, won by black', () => duel(origin, 'chess', FOOLS_MATE, { kind: 'win', seat: 1, reason: 'checkmate' })],
    ['chess, drawn by agreement', () => duel(origin, 'chess', OPENING, { kind: 'draw', reason: 'agreement' }, agreeToDraw)],
  ];
  const results = await Promise.allSettled(games.map(([, play]) => play()));
  const problems = results.flatMap((result, i) => {
    const [name] = games[i];
    const reviews = result.value ?? [];
    const found = result.status === 'rejected' ? [String(result.reason?.message ?? result.reason)] : reviews.flatMap(problemOf);
    console.log(`${found.length === 0 ? '✔' : '✖'} ${name}`);
    for (const { attempt_id: id, verdict, source, reasons } of reviews) console.log(`    ${id}: verdict ${verdict}, source ${source}, reasons ${reasons}`);
    return found.map((problem) => `${name}: ${problem}`);
  });
  if (problems.length > 0) throw new Error(problems.join('\n  '));
  console.log('\n✔ e2e:real: every room got its verdicts from the real anticheat.');
}

async function newRoom(origin) {
  const created = await fetch(`${origin}/api/rooms`, { method: 'POST' });
  if (created.status !== 201) throw new Error(`creating a room answered ${created.status}`);
  const { code } = await created.json();
  const join = async (name) => {
    const socket = await openSocket(`${origin.replace('http', 'ws')}/api/rooms/${code}/ws`);
    const welcome = socket.next((m) => m.t === 'welcome');
    socket.send({ t: 'hello', name });
    return { ...socket, id: (await welcome).you.id };
  };
  return { code, join };
}

// Sends a message and resolves with the first state that shows its effect.
async function act(player, message, seen) {
  const next = player.next((m) => m.t === 'state' && seen(m.state));
  player.send(message);
  return (await next).state;
}

// Uneven pauses, mostly short with some long ones: a steady pace reads as a machine.
function think() {
  return sleep(500 + 1700 * Math.random() ** 2);
}

async function knightTour(origin) {
  const room = await newRoom(origin);
  const player = await room.join('e2e');
  await act(player, { t: 'pick', game: 'knight-tour' }, (s) => s.game === 'knight-tour');
  let state = await act(player, { t: 'start' }, (s) => s.trial?.mine);
  for (let jump = 0; jump < 5; jump++) {
    const { size, path } = state.trial.mine;
    const [target] = knightTargets(path.at(-1), size, new Set(path));
    if (target === undefined) break;
    await think();
    const move = { t: 'move', move: { to: squareName(target, size) }, clientTime: Date.now() };
    state = await act(player, move, (s) => s.trial?.mine?.path.length === path.length + 1);
  }
  if (state.trial.attempts[0]?.status === 'playing') await act(player, { t: 'quit' }, (s) => s.trial?.attempts[0]?.status === 'quit');
  player.close();
  return waitForReviews(origin, room.code, 1);
}

async function magicSquare(origin) {
  const room = await newRoom(origin);
  const player = await room.join('e2e');
  await act(player, { t: 'pick', game: 'magic-square' }, (s) => s.game === 'magic-square');
  let state = await act(player, { t: 'start' }, (s) => s.trial?.mine);
  const { cells, fixed } = state.trial.mine;
  const solution = loShuSymmetries().find((grid) => fixed.every((cell) => grid[cell] === cells[cell]));
  if (!solution) throw new Error(`no solution fits the given cells ${JSON.stringify(cells)}`);
  for (const [cell, value] of solution.entries()) {
    if (fixed.includes(cell)) continue;
    await think();
    state = await act(player, { t: 'move', move: { cell, value }, clientTime: Date.now() }, (s) => s.trial?.mine?.cells[cell] === value);
  }
  const { status } = state.trial.attempts[0];
  if (status !== 'won') throw new Error(`the solved square ended as "${status}"`);
  player.close();
  return waitForReviews(origin, room.code, 1);
}

async function duel(origin, game, codes, expected, finish) {
  const room = await newRoom(origin);
  const players = [await room.join('Ann'), await room.join('Bob')];
  await act(players[0], { t: 'pick', game }, (s) => s.game === game);
  for (const [seat, player] of players.entries()) await act(player, { t: 'sit' }, (s) => s.seats[seat] === player.id);
  let state;
  for (const [ply, move] of codes.split(' ').entries()) {
    await think();
    state = await act(players[ply % 2], { t: 'move', move, clientTime: Date.now() }, (s) => s.duel?.plies === ply + 1);
  }
  if (finish) state = await finish(players);
  const outcome = JSON.stringify(state.duel.outcome);
  if (outcome !== JSON.stringify(expected)) throw new Error(`ended as ${outcome}, not ${JSON.stringify(expected)}`);
  players.forEach((player) => player.close());
  return waitForReviews(origin, room.code, 2);
}

async function agreeToDraw([ann, bob]) {
  await act(ann, { t: 'draw' }, (s) => s.duel?.drawOffer === 0);
  await think();
  return act(bob, { t: 'draw' }, (s) => s.duel?.outcome);
}

function problemOf({ attempt_id: id, verdict, source, reasons, duel }) {
  if (source !== 'service') return [`${id} got its verdict from "${source}": the service binding is not connected`];
  if (verdict !== 'ok') return [`${id} is "${verdict}" for ${reasons}; if every verdict is "suspect", check the values in the anticheat's .dev.vars`];
  // One player's moves cannot prove how a game for two ended, and the anticheat says so.
  if (duel && !JSON.parse(reasons).includes('replay:result_unverified')) return [`${id} lacks replay:result_unverified: ${reasons}`];
  return [];
}

async function waitForReviews(origin, code, players) {
  const end = Date.now() + 10_000;
  for (;;) {
    const res = await fetch(`${origin}/api/rooms/${code}/reviews`);
    if (res.status === 404) throw new Error('reviews endpoint is off: DEBUG_REVIEWS did not reach the Worker');
    const rows = await res.json();
    if (rows.length >= players) return rows.map((row) => ({ ...row, duel: players === 2 }));
    if (Date.now() > end) throw new Error(`${rows.length} of ${players} verdicts stored 10 s after the game ended`);
    await sleep(300);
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

function loShuSymmetries() {
  const turn = (grid) => grid.map((_, i) => grid[(2 - (i % 3)) * 3 + Math.floor(i / 3)]);
  const mirror = (grid) => grid.map((_, i) => grid[Math.floor(i / 3) * 3 + 2 - (i % 3)]);
  const turned = [LO_SHU];
  while (turned.length < 4) turned.push(turn(turned.at(-1)));
  return [...turned, ...turned.map(mirror)];
}
