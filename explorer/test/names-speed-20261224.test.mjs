// OysBio Names, speed (24 Dec 2026): the proofs of work of a registration on Web Workers. The fast search
// (web/src/lib/names-pow-core.js) must give nonces that the hashes of names.js (and so the contract and the relay)
// accept; the worker reports them; the pool checks them and falls back to names.js without Web Workers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as N from '../web/src/lib/names.js';
import { createJobSearch, createTailSearch, jobMessage } from '../web/src/lib/names-pow-core.js';
import { keccak256 } from '../web/src/lib/mining-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = (p) => fs.readFileSync(path.join(HERE, '..', p), 'utf8');
const owner = '0x7C1dB8a4aAbBcCdDeEfF00112233445566778899';
const contract = '0xa459cb73a9b8d8d8201b989647585eea740c9245';
const commitment = '0x' + '5a'.repeat(32);
const find = (job, start = 0n) => { const s = createJobSearch(job, start); let n = null; while (n === null) n = s.next(4096); return { n, tries: s.tries }; };

test('SPEED: the messages are the preimages of powHash and commitPowHash', () => {
  for (const nonce of [0n, 1n, 123456789n, (1n << 40n) + 77n, 2n ** 255n + 5n]) {
    const name = { kind: 'name', name: 'arnod07', owner, chainId: 69797, contract, round: 0, bits: 8 };
    assert.equal(keccak256(jobMessage(name, nonce)), N.powHash('arnod07', owner, 69797, contract, nonce, 0));
    const ren = { ...name, name: 'abcdefghij', round: 1798046196n };
    assert.equal(keccak256(jobMessage(ren, nonce)), N.powHash('abcdefghij', owner, 69797, contract, nonce, 1798046196n));
    const com = { kind: 'commit', commitment, owner, chainId: 69798, contract, day: 20810, bits: 8 };
    assert.equal(keccak256(jobMessage(com, nonce)), N.commitPowHash(commitment, owner, 69798, contract, 20810, nonce));
  }
});

test('SPEED: the fast search finds nonces that names.js accepts (name 5 and 10 characters, renewal round, reservation)', () => {
  const jobs = [
    { kind: 'name', name: 'bunny', owner, chainId: 69797, contract, round: 0, bits: 12 },
    { kind: 'name', name: 'abcdefghij', owner, chainId: 69798, contract, round: '1798046196', bits: 11 },
    { kind: 'commit', commitment, owner, chainId: 69797, contract, day: 20811, bits: 12 },
  ];
  for (const job of jobs) {
    for (const start of [0n, 3n << 40n, (1n << 32n) - 3n]) {
      const { n } = find(job, start);
      assert.ok(n >= start, 'the nonce is in the thread\'s own range');
      const h = job.kind === 'commit' ? N.commitPowHash(commitment, owner, job.chainId, contract, job.day, n) : N.powHash(job.name, owner, job.chainId, contract, n, job.round);
      assert.ok(N.powOk(h, job.bits), `${job.kind} ${n} meets ${job.bits} bits`);
    }
  }
});

test('SPEED: the first nonce found is the first valid one (the same as names.js minePow)', async () => {
  const job = { kind: 'name', name: 'arnod07', owner, chainId: 69797, contract, round: 0, bits: 10 };
  const { n } = find(job);
  const slow = await N.minePow({ name: 'arnod07', owner, chainId: 69797, contract, difficulty: 10 });
  assert.equal(n, slow.powNonce);
  const cj = { kind: 'commit', commitment, owner, chainId: 69797, contract, day: 20811, bits: 10 };
  const sc = await N.mineCommitPow({ commitment, owner, chainId: 69797, contract, bits: 10, day: 20811 });
  assert.equal(find(cj).n.toString(), sc.workNonce);
});

test('SPEED: bits 0 takes the first nonce; more than 64 bits is refused', () => {
  assert.equal(createTailSearch(jobMessage({ kind: 'commit', commitment, owner, chainId: 1, contract, day: 1 }), 0).run(5, 10), 5);
  assert.throws(() => createTailSearch(jobMessage({ kind: 'commit', commitment, owner, chainId: 1, contract, day: 1 }), 65), /bits/);
});

test('SPEED: the worker reports progress and a nonce that names.js accepts', async () => {
  const msgs = [];
  let done;
  const got = new Promise((ok) => { done = ok; });
  globalThis.self = { postMessage: (m) => { msgs.push(m); if (m.type === 'found' || m.type === 'error') done(m); } };
  await import('../web/src/lib/names-pow-worker.js');
  const job = { kind: 'name', name: 'speedy1', owner, chainId: '69797', contract, round: '0', bits: 14 };
  globalThis.self.onmessage({ data: { type: 'job', gen: 7, job, start: (2n << 40n).toString() } });
  const m = await got;
  assert.equal(m.type, 'found');
  assert.equal(m.gen, 7);
  const n = BigInt(m.nonce);
  assert.ok(n >= 2n << 40n);
  assert.ok(N.powOk(N.powHash('speedy1', owner, 69797, contract, n, 0), 14));
  assert.ok(msgs.some((x) => x.type === 'progress' && x.hashes > 0));
  delete globalThis.self;
});

test('SPEED: without Web Workers the pool falls back to names.js; it checks nonces and can be stopped', async () => {
  const { startPow, powJobOk, powThreads, powSeconds } = await import('../web/src/lib/names-pow-pool.js');
  assert.equal(typeof globalThis.Worker, 'undefined');
  const job = { kind: 'commit', commitment, owner, chainId: 69797, contract, day: 20811, bits: 10 };
  const h = startPow(job);
  const r = await h.promise;
  assert.ok(powJobOk(job, r.nonce));
  assert.equal(h.stats.done, true);
  assert.equal(powJobOk({ ...job, bits: 30 }, r.nonce), false, 'a nonce that misses the work is refused');
  const z = await startPow({ ...job, bits: 0 }).promise;
  assert.equal(z.nonce, 0n);
  const long = startPow({ kind: 'name', name: 'abcde', owner, chainId: 69797, contract, round: 0, bits: 40 });
  setTimeout(() => long.cancel(), 50);
  await assert.rejects(long.promise, /stopped/);
  assert.ok(powThreads() >= 1 && powThreads() <= 8);
  assert.equal(powSeconds(20, 2 ** 20), 1);
});

test('SPEED: the pool runs one worker per core (at most 8) on its own range and checks every nonce; the page uses it', () => {
  const pool = src('web/src/lib/names-pow-pool.js');
  assert.match(pool, /hardwareConcurrency/);
  assert.match(pool, /Math\.min\(8, c\)/);
  assert.match(pool, /new Worker\(new URL\('\.\/names-pow-worker\.js', import\.meta\.url\), \{ type: 'module' \}\)/);
  assert.match(pool, /start: \(BigInt\(i\) << 40n\)\.toString\(\)/);
  assert.match(pool, /if \(powJobOk\(plain, nonce\)\) finish\(nonce\);\s*else fallback\(\);/);
  assert.doesNotMatch(src('web/src/lib/names-pow-core.js'), /BigInt\(c\)|from '@noble/);
  const vue = src('web/src/pages/Names.vue');
  assert.match(vue, /import \{ startPow \} from '\.\.\/lib\/names-pow-pool\.js';/);
  assert.doesNotMatch(vue, /\bminePow\b|\bmineCommitPow\b/);
  // the reservation's work runs while the name's work goes on; the name's work is awaited only after the reservation
  assert.match(vue, /const job = nameWork\(n, owner\);[\s\S]*?const cs = await signCommit\(owner, commitment\);[\s\S]*?await waitTwoBlocks\(crc\);\s*const powNonce = await waitWork\(job\);/);
  // the background start for a free name checked available, cancelled when the name or the wallet changes
  assert.match(vue, /c\.status !== 'available' \|\| !wallet\.account \|\| !info\.value \|\| !info\.value\.available \|\| paid\.value/);
  assert.match(vue, /cancelPre\(\);/);
  assert.match(vue, /data-test="names-premine"/);
  assert.match(vue, /about \$\{secs\(eta\.value\)\} more on this device/);
});

test('SPEED: the relay\'s own checks (names-relay.js) accept the nonces: reservation work at the live Mainnet 16 bits, name work', async () => {
  const { createRequire } = await import('node:module');
  const { powOk, commitPowOk } = createRequire(import.meta.url)('../lib/names-relay.js');
  const cj = { kind: 'commit', commitment, owner, chainId: 69797, contract, day: 20811, bits: 16 };
  const c = find(cj).n;
  assert.equal(commitPowOk(commitment, owner, 69797, contract, 20811, c, 16), true);
  assert.equal(commitPowOk(commitment, owner, 69797, contract, 20812, c, 16), false, 'bound to the day');
  const nj = { kind: 'name', name: 'arnod07', owner, chainId: 69797, contract, round: 0, bits: 14 };
  const n = find(nj).n;
  assert.equal(powOk('arnod07', owner, 69797, contract, n, 14), true);
  // the page reads the reservation bits from GET /api/names (relay.commitWork.bits), never a fixed number
  const vue = src('web/src/pages/Names.vue');
  assert.doesNotMatch(vue, /bits: 1[68]\b/);
});
