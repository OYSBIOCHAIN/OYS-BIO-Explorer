// Pages: a Multi-Send continued from a second tab, transfers stored by two tabs, a private bridge quote below the figure shown, the
// pinned Names contract, and numbers and hex data of "Write contract".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { coerce } from '../web/src/lib/abiInput.js';
import { beforeSending } from '../web/src/lib/multisend-core.js';
import * as jobsLib from '../web/src/lib/bridge-job.js';
import { NAMES_PINS } from '../web/src/nft/name-guard.js';

const read = (f) => fs.readFileSync(fileURLToPath(new URL(`../web/src/${f}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
function piece(src, first) {
  const at = src.indexOf(first);
  assert.ok(at >= 0, first);
  return src.slice(at, src.indexOf('\n}', at) + 2);
}
const line = (src, first) => { const at = src.indexOf(first); assert.ok(at >= 0, first); return src.slice(at, src.indexOf('\n', at)); };
const make = (code, names, give) => new Function(...Object.keys(names), `${code}\nreturn ${give};`)(...Object.values(names));
const ref = (value) => ({ value });
const shelf = (data = {}) => ({ data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } });

// one browser: a store, locks and a chain, shared by the tabs that are opened on it
function multiSend() {
  const src = read('pages/MultiSend.vue');
  const box = shelf(), paid = [], held = new Set();
  const navigator = { locks: { request: async (name, o, fn) => {
    if (held.has(name)) return fn(null);
    held.add(name);
    try { return await fn({}); } finally { held.delete(name); }
  } } };
  const at = src.indexOf('let unsaved') >= 0 ? src.indexOf('let unsaved') : src.indexOf('function saveJob(');
  const code = `${src.slice(at, src.indexOf('\nconst recipientsDone', at))}\n` + (src.includes('async function alone(') ? src.slice(src.indexOf('async function alone('), src.indexOf('async function startNow(')) : '')
    + piece(src, 'async function runFrom(') + '\n' + piece(src, 'function settle(') + '\n' + piece(src, src.includes('async function retryNow(') ? 'async function retryNow(' : 'async function retry(');
  const wire = { answers: true, pay: async () => {} };
  const tab = () => {
    const job = ref(JSON.parse(box.getItem('k'))), said = [];
    const names = {
      job, box, localStorage: box, STORE_KEY: 'k', navigator, running: ref(false), stopAsked: ref(false), beforeSending, toast: (t) => said.push(t),
      findPaid: async (rpc, { batchId }) => { if (!wire.answers) throw new Error('no answer'); return paid.includes(batchId) ? { transactionHash: batchId } : null; },
      rpcCall: async (m, [h]) => (m === 'eth_getTransactionReceipt' && paid.includes(h) ? { transactionHash: h, blockNumber: '0x1', gasUsed: '0x1', status: '0x1' } : null),
      sendTransaction: async ({ data }) => { await wire.pay(data); paid.push(data); return data; },
      waitForReceipt: async (h) => ({ transactionHash: h, blockNumber: '0x1', gasUsed: '0x1', status: '0x1' }),
      checkReceipt: () => ({ ok: true }), refreshBalances: async () => {}, loadInfo: () => {}, connect: async () => {}, ensureChain: async () => {}, wallet: { account: '0xme' }, walletError: (e) => e.message,
    };
    return { job, said, retry: make(code, names, 'retry') };
  };
  const batch = (n) => ({ index: n, count: 1, total: '1', value: '1', data: `b${n}`, batchId: `b${n}`, gasLimit: '1', status: 'queued', hash: null, error: '' });
  box.setItem('k', JSON.stringify({ id: 'job', fromBlock: 1, sender: '0xme', contract: '0xc', batches: [1, 2, 3].map(batch) }));
  return { tab, paid, wire, box };
}

test('Multi-Send: a second tab with the same job pays no batch again', async () => {
  const w = multiSend();
  const a = w.tab(), b = w.tab();
  await a.retry();
  assert.deepEqual(w.paid, ['b1', 'b2', 'b3']);
  await b.retry();
  assert.deepEqual(w.paid, ['b1', 'b2', 'b3'], 'each batch once');
  assert.ok(b.job.value.batches.every((x) => x.status === 'confirmed'));
});

test('Multi-Send: while one tab runs, another one sends nothing', async () => {
  const w = multiSend();
  const a = w.tab(), b = w.tab();
  w.wire.pay = () => new Promise((ok) => setTimeout(ok, 20)); // the wallet is open for a moment
  const run = a.retry();
  await b.retry();
  await run;
  assert.match(String(b.said[0]), /already running/);
  assert.deepEqual(w.paid, ['b1', 'b2', 'b3']);
});

test('Multi-Send: a continued batch the page never asked for is checked on the chain as well', async () => {
  const w = multiSend();
  const old = w.box.getItem('k');
  await w.tab().retry();
  w.box.setItem('k', old); // the store did not keep what the first run did
  w.wire.answers = false;
  const b = w.tab();
  await b.retry();
  assert.equal(b.job.value.batches[0].status, 'unknown');
  w.wire.answers = true;
  await b.retry();
  assert.deepEqual(w.paid, ['b1', 'b2', 'b3']);
});

test('transfers of two tabs: neither list drops an open one of the other, nor a payment', () => {
  const { mergeJobs } = jobsLib;
  const o = { id: 'depositAddress', open: (j) => j.status !== 'SUCCESS', max: 2, keep: ['payTx'] };
  const stored = JSON.stringify([{ depositAddress: 'x', status: 'PENDING', payTx: '0xpaid', created: 1 }, { depositAddress: 'y', status: 'PENDING', created: 3 }, { depositAddress: 'z', status: 'SUCCESS', created: 2 }]);
  assert.deepEqual(mergeJobs(stored, [{ depositAddress: 'x', status: 'PENDING', created: 1 }], o), [{ depositAddress: 'y', status: 'PENDING', created: 3 }, { depositAddress: 'x', status: 'PENDING', created: 1, payTx: '0xpaid' }]);
  // finished ones make room, open ones stay
  const four = [['a', 'SUCCESS'], ['b', 'PENDING'], ['c', 'SUCCESS'], ['d', 'PENDING'], ['e', 'PENDING']].map(([depositAddress, status], i) => ({ depositAddress, status, created: 9 - i }));
  assert.deepEqual(mergeJobs(null, four, o).map((j) => j.depositAddress), ['b', 'd', 'e']);
  assert.deepEqual(mergeJobs('{broken', four.slice(0, 1), o), four.slice(0, 1));
  for (const [f, fns] of [['pages/Bridge.vue', ['function xSave(', 'function sSave(']]]) for (const fn of fns) assert.match(line(read(f), fn), /mergeJobs\(localStorage/);
  for (const f of ['pages/Bridge.vue', 'pages/Private.vue']) assert.match(piece(read(f), 'function saveJobs('), /mergeJobs\(localStorage/);
});

test('private bridge: a transfer paid in another tab, or past its time, is not paid again', async () => {
  const src = read('pages/Bridge.vue'), sent = [], xMsg = ref('');
  const store = shelf({ oys_xchain_jobs: JSON.stringify([{ depositAddress: '0xd', payTx: '0xpaid' }]) });
  const names = {
    ...jobsLib, localStorage: store, xStored: () => store.getItem('oys_xchain_jobs'), xKey: 'oys_xchain_jobs', xMsg, xBusy: ref(''), xA: () => ({ id: 'base-eth', evm: true, chain: 'Base', chainId: 8453 }), wallet: { account: '0xme' },
    PINS: { 1: { xchain: {} } }, xi: ref({ chainId: 1 }), sendOnChain: async (c, t) => { sent.push(t.to); return '0xh'; }, xUpdate: () => {}, walletError: (e) => e.message,
  };
  const pay = make(piece(src, 'async function xPay('), names, 'xPay');
  const j = { depositAddress: '0xd', from: 'base-eth', amount: '1', endsAt: Date.now() + 60000 };
  await pay(j);
  assert.deepEqual(sent, []);
  assert.match(xMsg.value, /already paid/);
  await pay({ ...j, depositAddress: '0xe', endsAt: Date.now() - 1 });
  assert.deepEqual(sent, []);
  await pay({ ...j, depositAddress: '0xe' });
  assert.deepEqual(sent, ['0xe']);
});

test('private bridge: a quote below the figure shown is not paid until it was seen', async () => {
  const src = read('pages/Bridge.vue'), paid = [], xMsg = ref(''), xEst = ref({ amountOut: '1000', minAmountOut: '950' }), xJobs = ref([]);
  let out = '940';
  const wallet = { account: '0xme' };
  const names = {
    xMsg, xEst, xJobs, wallet, xAction: ref({ ok: true }), evmOrigin: ref(true), autoPay: ref(true), x: ref({ from: 'a', to: 'b', amount: '1', recipient: 'r' }), xUnits: ref(1n), refundOf: () => '0xme', xBusy: ref(''),
    requestXQuote: async () => ({}), verifyXQuote: () => ({ depositAddress: '0xd', amountOut: out, minAmountOut: out, lossBps: 1 }), xi: ref({ chainId: 1 }), xSave: () => {}, xFollow: () => {}, walletError: (e) => e.message,
    xPay: async (j) => paid.push(j.amountOut), xFmt: String, xTo: ref({ symbol: 'SOL' }),
  };
  const go = make(`${src.includes('function priceMoved(') ? piece(src, 'function priceMoved(') : ''}\n${piece(src, 'async function xGo(')}`, names, 'xGo');
  await go();
  assert.deepEqual([paid, xJobs.value], [[], []]);
  assert.match(xMsg.value, /delivers about 940 SOL\. Nothing was sent; press again/);
  assert.equal(xEst.value.amountOut, '940');
  await go();
  assert.deepEqual(paid, ['940']);
  xEst.value = null; // no figure on the page yet
  await go();
  assert.equal(paid.length, 1);
  await go();
  assert.equal(paid.length, 2);
  out = '930'; // within 2%
  await go();
  assert.equal(paid.length, 3);
  assert.match(piece(src, 'async function sGo('), /priceMoved\(v, r\.amountOut/);
});

test('Names: the fee and signatures go only to the pinned contract', async () => {
  const src = read('pages/Names.vue'), sent = [];
  const info = ref({ chainId: 69797, contract: '0x' + '11'.repeat(20) });
  let chainId = 69797;
  const own = make(`${src.includes('async function sureContract(') ? piece(src, 'async function sureContract(') : ''}\n${piece(src, 'async function own(')}`, {
    info, NAMES_PINS, NAMES_ABI: [], network: async () => ({ chainId }), encodeFunctionData: () => '0x', sendTransaction: async (t) => sent.push(t.to),
  }, 'own');
  await assert.rejects(own('0xme', 'register', [], 1n), /another OysBio Names contract/);
  info.value = { chainId: 69797, contract: NAMES_PINS[69797] };
  chainId = 69798;
  await assert.rejects(own('0xme', 'register', [], 1n), /another OysBio Names contract/);
  assert.deepEqual(sent, []);
  chainId = 69797;
  await own('0xme', 'register', [], 1n);
  assert.deepEqual(sent, [NAMES_PINS[69797]]);
  for (const f of ['async function signed(', 'async function signCommit(']) assert.match(piece(src, f), /\n {2}await sureContract\(\);\n/);
});

test('Write contract: every digit of a number in a list is kept, and a missing hex digit is refused', () => {
  const ids = { type: 'uint256[]', name: 'ids' };
  assert.deepEqual(coerce(ids, '[1000000000000000001, 12345678901234567890, 5]'), [1000000000000000001n, 12345678901234567890n, 5n]);
  assert.deepEqual(coerce({ type: 'int256[]' }, '[-1000000000000000001]'), [-1000000000000000001n]);
  assert.deepEqual(coerce({ type: 'string[]' }, '["1000000000000000001 \\" 1000000000000000001"]'), ['1000000000000000001 " 1000000000000000001']);
  const pay = { type: 'tuple', name: 'pay', components: [{ type: 'address', name: 'to' }, { type: 'uint256', name: 'amount' }] };
  assert.equal(coerce(pay, `{"to":"0x${'11'.repeat(20)}","amount":2500000000000000001}`).amount, 2500000000000000001n);
  assert.throws(() => coerce(ids, '[1e21]'), /all its digits/);
  assert.throws(() => coerce(ids, '[true]'), /not a whole number/);
  for (const type of ['bytes32', 'bytes']) assert.throws(() => coerce({ type, name: 'role' }, '0x' + 'ab'.repeat(31) + 'c'), /a hex digit is missing/);
  assert.equal(coerce({ type: 'bytes' }, '0x'), '0x');
});
