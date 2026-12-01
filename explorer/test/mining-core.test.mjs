// The mining core (Keccak-256 and the nonce search used by the browser and command-line miners)
// against viem's Keccak-256, which the contract's hashOf matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak256 as vk, encodePacked } from 'viem';
import { keccak256, solutionDigest, createSearch, hashesPerSolution } from '../web/src/lib/mining-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const hex = (n) => '0x' + crypto.randomBytes(n).toString('hex');
const packed = (j, nonce) => vk(encodePacked(['bytes32', 'address', 'address', 'uint16', 'uint256'], [j.challenge, j.beneficiary, j.feeRecipient, j.feeBps, BigInt(nonce)]));

test('the generated Keccak-f file is up to date', () => {
  execFileSync(process.execPath, [path.join(HERE, '..', 'web', 'scripts', 'gen-keccak.mjs'), '--check'], { stdio: 'pipe' });
});

test('Keccak-256 matches viem for every length around the block boundaries', () => {
  assert.equal(keccak256(new Uint8Array(0)), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  for (const len of [0, 1, 31, 32, 105, 106, 135, 136, 137, 271, 272, 273, 500, 1000]) {
    for (let k = 0; k < 25; k++) {
      const b = crypto.randomBytes(len);
      assert.equal(keccak256(b), vk(b), `length ${len}`);
    }
  }
});

test('solution digest equals keccak256(abi.encodePacked(...)) for random inputs', () => {
  for (let k = 0; k < 300; k++) {
    const j = { challenge: hex(32), beneficiary: hex(20), feeRecipient: hex(20), feeBps: crypto.randomInt(0, 65536) };
    const nonce = BigInt(hex(32));
    assert.equal(solutionDigest({ ...j, nonce }), packed(j, nonce));
  }
  const j = { challenge: hex(32), beneficiary: hex(20), feeBps: 0 };
  assert.equal(solutionDigest({ ...j, nonce: 7n }), packed({ ...j, feeRecipient: '0x' + '0'.repeat(40) }, 7n), 'no fee recipient = zero address');
});

test('the search finds exactly the nonces at or below the target, also across the 32-bit counter carry', () => {
  for (const start of [5, 0xfffffe00, 0x1fffffff00]) {
    const j = { challenge: hex(32), beneficiary: hex(20), feeRecipient: hex(20), feeBps: 200, target: (1n << 256n) / 40n, prefix: hex(24), start };
    const S = createSearch(j);
    const found = new Map(S.run(2000).map((f) => [f.nonce, f.digest]));
    let brute = 0;
    for (let c = BigInt(start); c < BigInt(start) + 2000n; c++) {
      const nonce = BigInt(j.prefix + c.toString(16).padStart(16, '0'));
      const d = packed(j, nonce);
      if (BigInt(d) <= j.target) {
        brute++;
        assert.equal(found.get('0x' + nonce.toString(16)), d, `counter ${c.toString(16)}`);
      }
    }
    assert.equal(found.size, brute, 'no extra solutions');
    assert.ok(brute > 10, 'the test target finds solutions');
    assert.equal(S.counter, BigInt(start) + 2000n);
  }
});

test('a target with equal leading words is compared on every word', () => {
  const j = { challenge: hex(32), beneficiary: hex(20), feeRecipient: hex(20), feeBps: 0, prefix: hex(24), start: 0 };
  const nonce = BigInt(j.prefix + '0'.repeat(16));
  const d = BigInt(packed(j, nonce));
  assert.equal(createSearch({ ...j, target: d }).run(1).length, 1, 'digest == target is a solution');
  assert.equal(createSearch({ ...j, target: d - 1n }).run(1).length, 0, 'digest == target + 1 is not');
});

test('hash rate of one thread (informational) and expected work', () => {
  assert.equal(hashesPerSolution((1n << 256n) / 1000n - 1n), 1000);
  const S = createSearch({ challenge: hex(32), beneficiary: hex(20), feeRecipient: hex(20), feeBps: 0, target: 1n, prefix: hex(24) });
  S.run(20000);
  const t0 = performance.now();
  S.run(300000);
  const rate = Math.round(300000 / ((performance.now() - t0) / 1000));
  console.log(`# mining core: ${rate.toLocaleString('en-US')} hashes per second on one thread`);
  assert.ok(rate > 50000);
});
