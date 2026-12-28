// Follow-up of the continuous audit of 26 December 2026 (lane AC, the public surface), as tests.
//   node --test explorer/test/continuous-20261226-acfu.test.mjs
// OYS-311: the faucet asks for a proof of work (FAUCET_POW_BITS). The explorer's faucet page and faucet.oys.bio must solve
//          it exactly as the server checks it (explorer/lib/faucet.js checkPow); the SDK has its own test (sdk 0.4.9).
// AC-3:    after a refusal (429, any non-200 answer) the browser closes the EventSource for good. connectLive() now
//          connects again after 30 seconds, with one pending timer and one open connection at most.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const { checkPow } = require('../lib/faucet.js');
const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');

// the zeroBits arrow and the proofOfWork function of a faucet client, run with the given INFO holder
function clientSolver(src) {
  const zb = src.match(/const zeroBits = \(b\) => \{[^\n]+\n/);
  const start = src.indexOf('async function proofOfWork(');
  const end = src.indexOf('\n}\n', start);
  assert.ok(zb && start > 0 && end > start, 'the client has zeroBits and proofOfWork');
  return (info, clockSkew = 0) => new Function('INFO', 'info', 'clockSkew', 'crypto', 'TextEncoder', 'setTimeout', 'working',
    `${zb[0]}${src.slice(start, end + 2)}; return proofOfWork;`)(info, { value: info }, clockSkew, globalThis.crypto, TextEncoder, setTimeout, () => Object.assign(() => {}, { tell() {} })); // working: the waiting line of the page
}

test('OYS-311: the explorer faucet page solves the proof of work the server checks, and sends it only when asked', async () => {
  const vue = read('../web/src/pages/Faucet.vue');
  const solve = clientSolver(vue);
  const A = '0x' + 'Ab'.repeat(20);
  const now = Math.floor(Date.now() / 1000);
  const pow = await solve({ pow: { bits: 12, chainId: 69798 } })(A);
  assert.equal(checkPow({ bits: 12, chainId: 69798, address: A.toLowerCase(), pow, now }), null, 'the server accepts the page\'s work');
  assert.match(checkPow({ bits: 12, chainId: 69797, address: A.toLowerCase(), pow, now }) || '', /not valid/, 'bound to the chain');
  assert.equal(await solve({})(A), null, 'no pow asked, none made');
  // the request carries pow only when GET /faucet showed one, and the page follows the server clock
  assert.match(vue, /post\('\/faucet', \{ address: to, \.\.\.\(info\.value && info\.value\.pow \? \{ pow: await proofOfWork\(to\) \} : \{\}\) \}\)/);
  assert.match(vue, /clockSkew = info\.value\.pow\.serverTime - Math\.floor\(Date\.now\(\) \/ 1000\)/);
});

test('OYS-311: faucet.oys.bio solves it the same way (website/devsite/assets/faucet.js)', async (t) => {
  const p = path.join(HERE, '../../website/devsite/assets/faucet.js');
  if (!fs.existsSync(p)) return t.skip('website not in this copy');
  const solve = clientSolver(fs.readFileSync(p, 'utf8'));
  const A = '0x' + '5c'.repeat(20);
  const pow = await solve({ pow: { bits: 12, chainId: 69798 } }, 120)(A);
  const now = Math.floor(Date.now() / 1000) + 120;
  assert.equal(checkPow({ bits: 12, chainId: 69798, address: A, pow, now }), null);
});

test('OYS-311: the server refuses a request without the work once FAUCET_POW_BITS is set, and a stale one', () => {
  const now = 1767000000;
  assert.equal(checkPow({ bits: 0, chainId: 69798, address: '0x' + '1'.repeat(40), pow: undefined, now }), null, 'off by default');
  assert.match(checkPow({ bits: 16, chainId: 69798, address: '0x' + '1'.repeat(40), pow: undefined, now }), /proof of work/);
  assert.match(checkPow({ bits: 16, chainId: 69798, address: '0x' + '1'.repeat(40), pow: { ts: now - 601, nonce: '1' }, now }), /too old/);
  assert.match(checkPow({ bits: 16, chainId: 69798, address: '0x' + '1'.repeat(40), pow: { ts: now, nonce: '1e5' }, now }), /not valid/);
});

// AC-3: connectLive from web/src/lib/store.js, run with a fake EventSource and fake timers
function liveHarness() {
  const src = read('../web/src/lib/store.js');
  const start = src.indexOf('export const LIVE_RETRY_MS');
  const fn = src.indexOf('export function connectLive()');
  const end = src.indexOf('\n}\n', fn);
  assert.ok(start > 0 && fn > start && end > fn, 'store.js has LIVE_RETRY_MS and connectLive');
  const sources = [];
  const timers = new Map();
  let nextId = 1;
  class FakeEventSource {
    constructor(url) { this.url = url; this.readyState = 0; this.handlers = {}; sources.push(this); }
    addEventListener(type, h) { (this.handlers[type] ||= []).push(h); }
    fire(type, readyState) { if (readyState != null) this.readyState = readyState; for (const h of this.handlers[type] || []) h({ data: '{}' }); }
  }
  const store = { connected: false };
  const api = new Function('EventSource', 'apiBase', 'store', 'blockListeners', 'reorgListeners', 'setTimeout', 'clearTimeout',
    `${src.slice(start, end + 2).replace(/export /g, '')}; return { connectLive, LIVE_RETRY_MS };`)(
    FakeEventSource, () => '/api', store, new Set(), new Set(),
    (f, ms) => { const id = nextId++; timers.set(id, { f, ms }); return id; },
    (id) => timers.delete(id));
  const runTimers = () => { const all = [...timers]; timers.clear(); for (const [, t] of all) t.f(); };
  return { ...api, sources, timers, store, runTimers };
}

test('AC-3: a refused live connection is tried again after 30 seconds, once; a dropped one is left to the browser', () => {
  const h = liveHarness();
  assert.equal(h.LIVE_RETRY_MS, 30000);
  h.connectLive();
  assert.equal(h.sources.length, 1);
  assert.equal(h.sources[0].url, '/api/live');
  h.sources[0].fire('open', 1);
  assert.equal(h.store.connected, true);
  // a dropped connection: the browser reconnects by itself (readyState 0), no timer of ours
  h.sources[0].fire('error', 0);
  assert.equal(h.store.connected, false);
  assert.equal(h.timers.size, 0);
  // a refusal: readyState 2, closed for good: one timer of 30 s, even when error fires again
  h.sources[0].fire('error', 2);
  h.sources[0].fire('error', 2);
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].ms, 30000);
  // a second connectLive() while the source is closed connects at once and drops the pending timer (no double connection)
  h.runTimers();
  assert.equal(h.sources.length, 2, 'one new connection after the delay');
  assert.equal(h.timers.size, 0);
  h.connectLive();
  assert.equal(h.sources.length, 2, 'no second connection while one is connecting or open');
  // refused again: again exactly one timer, never a tight loop
  h.sources[1].fire('error', 2);
  assert.equal(h.timers.size, 1);
  h.connectLive();
  assert.equal(h.timers.size, 0, 'a manual connect clears the pending timer');
  assert.equal(h.sources.length, 3);
  // an old, replaced source that errors later starts nothing
  h.sources[1].fire('error', 2);
  assert.equal(h.timers.size, 0);
});
