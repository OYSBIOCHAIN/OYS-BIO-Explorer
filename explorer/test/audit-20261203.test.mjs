// Fixes from the audit of 3 Dec 2026: numbers from request bodies are checked before BigInt (E2), ENS CCIP-Read only
// reaches public https gateways (E3). E1 (a "//" request target ending the process) is checked against a real server
// process by audit/full-audit-20261203/e1-verify.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { normalizeTx } from '../web/src/lib/multisig-core.js';

const require = createRequire(import.meta.url);
const { ccipRequest } = require('../lib/ens.js');
const TO = '0x' + '12'.repeat(20);

test('E2: a Safe transaction with a number of a million digits is refused at once', () => {
  const t0 = Date.now();
  assert.throws(() => normalizeTx({ to: TO, value: '9'.repeat(1_000_000), nonce: 0 }), /Bad amount/);
  assert.throws(() => normalizeTx({ to: TO, value: 0, nonce: '1'.repeat(1_000_000) }), /Bad nonce/);
  assert.throws(() => normalizeTx({ to: TO, value: 0, nonce: 0, gasPrice: '0x' + 'f'.repeat(100) }), /Bad gasPrice/);
  assert.ok(Date.now() - t0 < 200, `took ${Date.now() - t0} ms`);
  // what the pages send still works: decimal strings, hex, numbers and bigint
  assert.equal(normalizeTx({ to: TO, value: '1000000000000000000', nonce: '0x7' }).nonce, 7n);
  assert.equal(normalizeTx({ to: TO, value: 5n, nonce: 3 }).value, 5n);
  assert.equal(normalizeTx({ to: TO, value: '0x' + 'f'.repeat(64), nonce: 0 }).value, 2n ** 256n - 1n);
  assert.throws(() => normalizeTx({ to: TO, value: '1.5', nonce: 0 }), /Bad amount/);
});

test('E3: CCIP-Read gateways on this server, the private network or plain http are never called', async () => {
  const data = '0x1234';
  const sender = '0x' + 'ab'.repeat(20);
  for (const u of ['http://127.0.0.1:9600/{sender}/{data}', 'https://127.0.0.1/{data}', 'https://10.10.0.1/{data}', 'https://169.254.169.254/latest/{data}', 'https://[::1]/{data}', 'https://localhost/{data}']) {
    await assert.rejects(ccipRequest({ data, sender, urls: [u] }), /only https|private or reserved|not public|standard https port/, u);
  }
  // a gateway that only takes POST is not used (GET only)
  await assert.rejects(ccipRequest({ data, sender, urls: ['https://gateway.example/lookup'] }), /no gateway this explorer may call/);
  await assert.rejects(ccipRequest({ data, sender, urls: [] }), /no gateway/);
});

test('E5: an NFT entry without a picture counts its real size against the media cache cap', async () => {
  const { encodeAbiParameters } = await import('viem');
  const N = require('../lib/nftmedia.js');
  const description = 'x'.repeat(20000);
  const meta = Buffer.from(JSON.stringify({ name: 'Big', description, attributes: Array.from({ length: 40 }, (_, i) => ({ trait_type: 't' + i, value: 'v'.repeat(50) })) })).toString('base64');
  const rpc = async (method, [call]) => {
    if (call.data.startsWith('0xc87b56dd')) return encodeAbiParameters([{ type: 'string' }], ['data:application/json;base64,' + meta]);
    throw new Error('execution reverted');
  };
  const m = N.createNftMedia({ rpc, get: async () => { throw new Error('no fetch expected'); } });
  await m.media('0x' + 'ab'.repeat(20), '1');
  const s = m.metrics();
  assert.equal(s.cacheEntries, 1);
  // the entry keeps a shortened description and the traits (about 4 KB here); before the fix it counted as 200 bytes
  assert.ok(s.cacheBytes > 2000, `counted ${s.cacheBytes} bytes`);
});
