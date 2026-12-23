// Batch E of the P/A plan (audit/continuous-20261222/p-and-a-plan.md), 23 Dec 2026: explorer backend rows that were
// Dimitigasi or Diterima and are now fixed in code. One test (or more) per row; behaviour on stubs where possible.
//   node --test explorer/test/batch-e-20261223.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { encodeAbiParameters, encodeFunctionResult, parseAbi, toEventSelector } from 'viem';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXPLORER = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);
const src = (f) => fs.readFileSync(path.join(EXPLORER, f), 'utf8');
const httpError = (code, message) => Object.assign(new Error(message), { status: code, code });

// ---- OYS-994: the rate-limit map has a hard size with LRU eviction ----
test('OYS-994: rate limiter keeps at most maxKeys counters and evicts the least recently used', () => {
  const { createRateLimiter } = require('../lib/ratelimit.js');
  let t = 1_000_000_000;
  const rl = createRateLimiter({ httpError, maxKeys: 100, now: () => t });
  // many IPv6 /64 blocks from one /48
  for (let i = 0; i < 1000; i++) rl.hit(`b|2001:db8:1:${i.toString(16)}::/64`, 5, 60);
  assert.ok(rl.size() <= 100, `map size ${rl.size()} is above the cap`);
  // a client that keeps hitting stays counted: it is moved to the end on every hit
  for (let i = 0; i < 5; i++) rl.hit('b|9.9.9.9', 5, 60);
  for (let i = 0; i < 99; i++) rl.hit(`b|2001:db8:2:${i.toString(16)}::/64`, 5, 60);
  assert.throws(() => rl.hit('b|9.9.9.9', 5, 60), (e) => e.status === 429);
  // finished windows go first
  t += 120_000;
  rl.hit('b|fresh', 5, 60);
  assert.equal(rl.size(), 1);
});

test('OYS-994: server.js uses the bounded limiter', () => {
  const s = src('server.js');
  assert.match(s, /createRateLimiter\(\{ httpError, maxKeys:/);
  assert.doesNotMatch(s, /const hits = new Map\(\)/);
});

// ---- OYS-796: chat reads have a node budget per request, a log cache and a per-client limit ----
test('OYS-796: chat message list calls the node at most CHAT_NODE_CALLS times per request and caches block logs', async () => {
  const { createChat } = require('../lib/chat.js');
  const ABI = parseAbi(['function lastIn(address) view returns (uint64)']);
  const T_MESSAGE = toEventSelector('Message(address,address,uint256,bytes,uint64,uint64)');
  const chatAddr = '0x' + 'c'.repeat(40);
  const me = '0x' + '1'.repeat(40);
  const other = '0x' + '2'.repeat(40);
  const pad = (a) => '0x' + a.slice(2).padStart(64, '0');
  let getLogs = 0;
  const rpc = async (method, params) => {
    if (method === 'eth_call') return encodeFunctionResult({ abi: ABI, functionName: 'lastIn', result: 1000n });
    if (method === 'eth_getLogs') {
      getLogs++;
      const b = Number(BigInt(params[0].fromBlock));
      return [{
        address: chatAddr, blockNumber: '0x' + b.toString(16), logIndex: '0x0', transactionHash: '0x' + 'ab'.repeat(32),
        topics: [T_MESSAGE, pad(other), pad(me)],
        data: encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }, { type: 'uint64' }, { type: 'uint64' }], [0n, '0x01', BigInt(b - 1), 0n]),
      }];
    }
    throw new Error('unexpected ' + method);
  };
  const hits = new Map();
  const rateLimit = (req, bucket, max) => { const k = bucket + req.ip; const n = (hits.get(k) || 0) + 1; hits.set(k, n); if (n > max) throw httpError(429, 'Too many requests.'); };
  const env = { CHAT_NODE_CALLS: '10', CHAT_READ_PER_MIN: '3' };
  const chat = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 1, testnet: true }, ROOT: '/nonexistent', rpc,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: 1, version: '1.0.0' } } }),
    envFor: (n) => env[n] || '', httpError, rateLimit, readJson: async () => ({}), log: () => {},
  });
  const p = new URLSearchParams({ addr: me, dir: 'in' });
  const r1 = await chat.get('/messages', p);
  assert.equal(getLogs, 10, 'node reads per request are capped');
  assert.equal(r1.messages.length, 10);
  assert.equal(r1.next, 990, 'the page goes on from where the budget ended');
  // same list again: the first ten blocks come from the cache (no node reads), the budget goes to ten older ones
  const r2 = await chat.get('/messages', p);
  assert.equal(getLogs, 20);
  assert.equal(r2.messages.length, 20);
  assert.equal(r2.next, 980);
  // next page: fresh budget, never more than ten node reads
  const r3 = await chat.get('/messages', new URLSearchParams({ addr: me, dir: 'in', before: String(r2.next) }));
  assert.equal(r3.messages[0].block, 980);
  assert.equal(getLogs, 30);
  // per-client limit on reads when the server passes the request
  const req = { ip: '1.2.3.4' };
  for (let i = 0; i < 3; i++) await chat.get('/messages', p, req);
  await assert.rejects(chat.get('/messages', p, req), (e) => e.status === 429);
  assert.match(src('server.js'), /chat\.get\(p\.slice\(5\), params, req\)/);
});

// ---- OYS-1006: the privacy relay keeps its own nonce ----
test('OYS-1006: nonce keeper gives quick sends different nonces when the node lags, and goes back after a gap', () => {
  const { createNonceKeeper } = require('../lib/nonce.js');
  const k = createNonceKeeper({ gapMs: 30_000 });
  const A = '0x' + 'aa'.repeat(20);
  let n = k.pick(A, 5, 0);
  assert.equal(n, 5);
  k.sent(A, n);
  // the node behind a gateway still says 5: we use 6
  n = k.pick(A, 5, 1000);
  assert.equal(n, 6);
  k.sent(A, n);
  // chain caught up and ahead: take the chain
  assert.equal(k.pick(A, 9, 2000), 9);
  k.sent(A, 9);
  // chain stays behind for longer than the gap: go back to the chain
  assert.equal(k.pick(A, 8, 10_000), 10);
  assert.equal(k.pick(A, 8, 41_000), 8);
  // a refused send asks the chain again
  k.sent(A, 8);
  k.reset(A);
  assert.equal(k.pick(A, 3, 50_000), 3);
  // accounts are separate
  assert.equal(k.pick('0x' + 'bb'.repeat(20), 0, 0), 0);
});

test('OYS-1006: privacy sendRaw signs with the kept nonce, not the raw pending count', () => {
  const s = src('lib/privacy.js');
  const body = s.slice(s.indexOf('async function sendRaw'), s.indexOf('async function waitReceipt'));
  assert.match(body, /const nonce = nonces\.pick\(account\.address, numh\(pending\)\)/);
  assert.match(body, /nonces\.sent\(account\.address, nonce\)/);
  assert.match(body, /nonces\.reset\(account\.address\)/);
  assert.doesNotMatch(body, /nonce: numh\(/);
});
