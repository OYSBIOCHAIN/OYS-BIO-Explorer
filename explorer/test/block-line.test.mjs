// The line of blocks on the explorer's home page (web/src/lib/block-line.js): order, states, gaps, bursts and the tiles.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HYBRID, KEEP, filled, fromList, label, seals, stateOf, tiles, travel, withBlocks } from '../web/src/lib/block-line.js';

const list = (head, n, txs = 0) => Array.from({ length: n }, (_, i) => ({ number: head - i, txCount: txs }));
const numbers = (line) => line.map((b) => b.n);
const run = (head) => Array.from({ length: KEEP }, (_, i) => head - i);

test('newest first, no doubles, whatever the order of the answer', () => {
  assert.deepEqual(numbers(fromList([...list(100, 20)].reverse())), run(100));
  assert.deepEqual(numbers(fromList([...list(100, 20), ...list(99, 3)])), run(100));
  assert.deepEqual(numbers(fromList(list(2, 3))), [2, 1, 0], 'a young chain has a short line');
  assert.deepEqual(fromList([]), []);
  assert.deepEqual(fromList(undefined), []);
});

test('new blocks join in order; a gap is filled with real numbers whose content is not read yet', () => {
  const line = fromList(list(100, 20, 1));
  assert.deepEqual(numbers(withBlocks(line, [{ number: 101, txCount: 2 }, { number: 102, txs: [{}, {}, {}] }])), run(102));
  assert.deepEqual(withBlocks(line, [{ number: 101, txCount: 2 }, { number: 102, txs: [{}, {}, {}] }]).slice(0, 3).map((b) => b.txs), [3, 2, 1]);
  const far = withBlocks(line, [{ number: 105, txCount: 0 }]);
  assert.deepEqual(numbers(far), run(105));
  assert.deepEqual(far.slice(0, 6).map((b) => b.txs), [0, null, null, null, null, 1]);
  assert.deepEqual(filled(far, list(110, 12, 4)).slice(0, 6).map((b) => b.txs), [0, 4, 4, 4, 4, 1], 'only what was missing is filled in, the line stays');
});

test('a block with a number that is there already replaces it and what stood above it', () => {
  const line = withBlocks(fromList(list(100, 20, 1)), [{ number: 99, txCount: 7 }]);
  assert.deepEqual(numbers(line), run(99));
  assert.equal(line[0].txs, 7);
});

test('states: next, latest, sealed, final', () => {
  assert.deepEqual([101, 100, 99, 96, 95, 90].map((n) => stateOf(n, 100, 95)), ['next', 'now', 'old', 'old', 'final', 'final']);
  assert.equal(stateOf(99, 100, null), 'old', 'nothing is called final before the final block is known');
  assert.equal(stateOf(100, 100, 100), 'now');
});

test('up to three blocks move, a longer pause does not run through all of them', () => {
  assert.deepEqual([[null, 5], [5, 6], [5, 8], [5, 9], [5, 5], [5, 4]].map(([a, b]) => travel(a, b)), ['swap', 'move', 'move', 'swap', 'swap', 'swap']);
});

test('one tile per transaction, up to three full layers, drawn far to near', () => {
  assert.deepEqual(tiles(0), []);
  assert.deepEqual(tiles(null), []);
  assert.deepEqual(tiles(1), [{ c: 0, r: 0, y: 0 }]);
  for (const n of [1, 5, 9, 10, 27]) {
    const t = tiles(n);
    assert.equal(t.length, n);
    assert.equal(new Set(t.map((x) => `${x.c},${x.r},${x.y}`)).size, n);
    for (let i = 1; i < n; i++) assert.ok(t[i].y > t[i - 1].y || (t[i].y === t[i - 1].y && t[i].c + t[i].r >= t[i - 1].c + t[i - 1].r));
  }
  assert.equal(tiles(312).length, 27);
});

test('the two seals from the block at which every node checks both, and the words of a screen reader', () => {
  assert.deepEqual([seals(HYBRID.mainnet - 1), seals(HYBRID.mainnet), seals(HYBRID.testnet - 1, true), seals(HYBRID.testnet, true)], [1, 2, 1, 2]);
  assert.equal(label({ n: 1200, txs: 0 }, 'now', () => '1,200'), 'Block 1,200, latest, no transactions');
  assert.equal(label({ n: 7, txs: 1 }, 'final'), 'Block 7, final, 1 transaction');
  assert.equal(label({ n: 7, txs: null }, 'old'), 'Block 7, sealed');
});

test('the home page carries the line and no film', () => {
  const read = (p) => fs.readFileSync(fileURLToPath(new URL('../web/src/' + p, import.meta.url)), 'utf8');
  assert.match(read('pages/Home.vue'), /<BlockLine :blocks="last50" :safe="safeHead" :period="period" \/>/);
  assert.doesNotMatch(read('pages/Home.vue') + read('components/BlockLine.vue'), /\.mp4|\.webp|<video/);
});
