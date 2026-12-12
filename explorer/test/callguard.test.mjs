// explorer/lib/callguard.js: the guard on /api/call (OYS-245). Calls at once per client and in total, the line for
// the rest, node time per client a minute, and the 503 when a line is full or a wait is too long.
//   node --test explorer/test/callguard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createCallGuard } = require('../lib/callguard.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const status = (p) => p.then(() => 'ok', (e) => e.status);

test('call guard: 30 calls at once from one page all answer, never more than 4 at a time', async () => {
  const g = createCallGuard({ perClient: 4, total: 16 });
  let now = 0;
  let peak = 0;
  const call = async () => { now++; peak = Math.max(peak, now); await sleep(5); now--; return 'r'; };
  const res = await Promise.all(Array.from({ length: 30 }, () => g.run('ip-a', call)));
  assert.equal(res.length, 30);
  assert.ok(res.every((r) => r === 'r'), 'every call got its answer');
  assert.equal(peak, 4, 'at most 4 at once for one client');
  assert.deepEqual(g.stats(), { running: 0, waiting: 0, clients: 0 }, 'nothing left behind');
});

test('call guard: the explorer runs at most `total` calls at once over all clients', async () => {
  const g = createCallGuard({ perClient: 4, total: 5 });
  let now = 0;
  let peak = 0;
  const call = async () => { now++; peak = Math.max(peak, now); await sleep(5); now--; };
  await Promise.all(['a', 'b', 'c'].flatMap((ip) => Array.from({ length: 8 }, () => g.run(ip, call))));
  assert.equal(peak, 5);
});

test('call guard: node time per client a minute; past it 429 until the next minute; other clients unaffected', async () => {
  let clock = 1_000_000 * 60000;
  const g = createCallGuard({ msPerMinute: 100, now: () => clock });
  const heavy = async () => { clock += 150; return 'done'; }; // a call that keeps the node busy 150 ms
  assert.equal(await g.run('ip-a', heavy), 'done', 'the first heavy call runs');
  assert.equal(g.used('ip-a'), 150);
  assert.equal(await status(g.run('ip-a', heavy)), 429, 'the next one is refused: the minute is used up');
  assert.equal(await g.run('ip-b', async () => 'b'), 'b', 'another client still gets answers');
  clock += 60000;
  assert.equal(await g.run('ip-a', async () => 'again'), 'again', 'a new minute, a new budget');
});

test('call guard: calls that waited in line are checked against the budget when their turn comes', async () => {
  let clock = 5 * 60000;
  const g = createCallGuard({ perClient: 1, msPerMinute: 100, now: () => clock });
  const first = g.run('ip-a', async () => { await sleep(5); clock += 200; return 1; });
  const second = status(g.run('ip-a', async () => 2));
  assert.equal(await first, 1);
  assert.equal(await second, 429, 'the waiting call is refused: the call ahead of it used the minute');
});

test('call guard: a full line answers 503 at once, a wait longer than waitMs answers 503', async () => {
  const g = createCallGuard({ perClient: 1, clientWaiting: 2, waitMs: 60 });
  let release;
  const blocker = g.run('ip-a', () => new Promise((r) => { release = r; }));
  const w1 = status(g.run('ip-a', async () => 'w1'));
  const w2 = status(g.run('ip-a', async () => 'w2'));
  assert.equal(await status(g.run('ip-a', async () => 'w3')), 503, 'the line holds two: the third is refused at once');
  assert.deepEqual([await w1, await w2], [503, 503], 'the two in line give up after waitMs');
  release('x');
  assert.equal(await blocker, 'x');
  assert.equal(await g.run('ip-a', async () => 'later'), 'later', 'the client is served again afterwards');
  assert.equal(g.stats().clients, 0);
});

test('call guard: an error of the call is passed on and its slot is freed', async () => {
  const g = createCallGuard({ perClient: 1 });
  await assert.rejects(g.run('ip-a', async () => { throw new Error('node said no'); }), /node said no/);
  assert.equal(await g.run('ip-a', async () => 'ok'), 'ok');
  assert.deepEqual(g.stats(), { running: 0, waiting: 0, clients: 0 });
});

test('call guard: all clients\' lines together hold at most clientsWaiting calls; a client with a free slot still runs (review 12 Dec 2026)', async () => {
  const g = createCallGuard({ perClient: 1, clientsWaiting: 3, total: 100 });
  const releases = [];
  const block = (ip) => g.run(ip, () => new Promise((r) => releases.push(r)));
  const calls = [block('a'), block('b'), block('a'), block('a'), block('b')];
  await sleep(0);
  assert.deepEqual(g.stats(), { running: 2, waiting: 3, clients: 2 }, 'two run, three wait in their own lines (counted in waiting)');
  assert.equal(await status(block('b')), 503, 'a fourth call waiting in any line is refused at once');
  calls.push(block('c'));
  await sleep(0);
  assert.equal(g.stats().running, 3, 'a new client with a free slot is not held back by the cap');
  for (let i = 0; i < 20 && releases.length; i++) {
    releases.splice(0).forEach((r) => r('x'));
    await sleep(1);
  }
  assert.deepEqual(await Promise.all(calls), ['x', 'x', 'x', 'x', 'x', 'x']);
  assert.deepEqual(g.stats(), { running: 0, waiting: 0, clients: 0 }, 'the counter of the lines is back to zero');
});
