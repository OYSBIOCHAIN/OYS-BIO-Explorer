// The signing pages: what the explorer says about waiting, queued and executed transactions of a Safe and its timelock, and what
// the owners read before they sign. Real modules on a stand-in chain; the page's own functions are cut out of MultiSig.vue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import * as M from '../web/src/lib/multisig-core.js';
import * as G from '../web/src/lib/governance-core.js';
import { FUNDS } from '../web/src/lib/pins.js';

const require = createRequire(import.meta.url);
const V = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { DatabaseSync } = require('node:sqlite');
const { createMultisig } = require('../lib/multisig.js');
const { createGovernance } = require('../lib/governance.js');
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const page = read('../web/src/pages/MultiSig.vue');
const cut = (from) => { const s = page.slice(page.indexOf(from)); return s.slice(0, s.indexOf('\n}\n') + 2); };
let PROXY = null;
try {
  const walk = (x) => (typeof x === 'string' ? [x.startsWith('0x') ? x : `0x${x}`] : x && typeof x === 'object' ? Object.values(x).flatMap(walk) : []);
  PROXY = walk(JSON.parse(read('../../contracts/vendor/safe-1.4.1/SafeProxy.json'))).find((h) => /^0x([0-9a-f]{2}){50,}$/i.test(h) && V.keccak256(h) === '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c');
} catch { /* not the full repository */ }
const full = { skip: PROXY ? false : 'needs contracts/vendor of the full repository' };

const CHAIN = 69797, A = (n) => '0x' + n.toString(16).padStart(2, '0').repeat(20), H = (n) => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const keys = [1, 2, 3, 4, 5].map((n) => privateKeyToAccount('0x' + String(n).repeat(64)));
const SAFE = A(0x77), GUARD = A(0x78), LOCK = A(0x88), SINGLE = A(0x11), FACT = A(0x22), OYSD = A(0xd1), EVIL = A(0xee);
const registry = {
  contracts: { SafeL2: { address: SINGLE }, SafeProxyFactory: { address: FACT, block: 0 }, CompatibilityFallbackHandler: { address: A(0x33) } }, genesisSafes: [{ address: SAFE }, { address: GUARD }],
  swap: { listed: [OYSD] },
  governance: { delaySeconds: 172800, guardian: { address: GUARD, block: 0 }, timelocks: [{ address: LOCK, label: 'Mining (timelock)', proposer: SAFE, cancellers: [SAFE, GUARD], block: 0 }], pausable: [], treasury: [] },
};
function world() {
  const ch = { later: 0, nonce: 0, logs: [], owners: keys.slice(0, 4).map((k) => k.address), hybrid: new Set() };
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE tokens (address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER);
    CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder)); CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);`);
  const abi = [...M.SAFE_ABI, ...G.TIMELOCK_ABI].filter((x) => x.type === 'function');
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return V.toHex(1000);
    if (m === 'eth_getBlockByNumber') { const n = p[0] === 'latest' ? 1000 : Number(p[0]); return { number: V.toHex(n), timestamp: V.toHex(1_800_000_000 + n) }; }
    if (m === 'eth_getLogs') { const a = [].concat(p[0].address).map((x) => x.toLowerCase()), t = [].concat(p[0].topics[0]); return ch.logs.filter((l) => a.includes(l.address) && t.includes(l.topics[0]) && Number(l.blockNumber) >= Number(p[0].fromBlock) && Number(l.blockNumber) <= Number(p[0].toBlock)); }
    if (m === 'eth_getCode') return PROXY;
    if (m === 'eth_getStorageAt') return V.pad(SINGLE, { size: 32 });
    if (m === 'eth_getBalance') return '0x0';
    if (m === 'oys_pqAccount') return { address: p[0], enrolled: ch.hybrid.has(p[0].toLowerCase()), sinceBlock: '0x1' };
    if (m === 'eth_call') {
      const { functionName: f, args } = V.decodeFunctionData({ abi, data: p[0].data });
      const r = { getOwners: () => ch.owners, getThreshold: () => 3n, nonce: () => BigInt(p[0].to.toLowerCase() === GUARD ? 0 : ch.nonce), VERSION: () => '1.4.1', getMinDelay: () => 172800n, hasRole: () => false,
        getTransactionHash: () => M.safeTxHash({ chainId: CHAIN, safe: p[0].to, tx: { to: args[0], value: args[1], data: args[2], nonce: args[9] } }) }[f]();
      return V.encodeFunctionResult({ abi, functionName: f, result: r });
    }
    throw new Error(m);
  };
  const base = { db, rpc, systemContracts: () => registry, network: { name: 'T', chainId: CHAIN, symbol: 'OYS' }, log: () => {} };
  const ms = createMultisig({ ...base, httpError: (status, message) => Object.assign(new Error(message), { status }), rateLimit: () => {}, readJson: async (r) => r, now: () => Date.now() + ch.later });
  const gov = createGovernance({ ...base, labels: {}, pqAccount: ms.pqAccount });
  const plain = (t) => ({ to: t.to, value: String(t.value), data: t.data, operation: 0, nonce: String(t.nonce) });
  const sign = async (safe, tx, who, note = '') => ms.apiPropose({ safe, tx: plain(tx), note, signature: await keys[who].signTypedData(M.safeTxTypedData({ chainId: CHAIN, safe, tx })) });
  let li = 0;
  const emit = (address, eventName, args, block, tx) => {
    const list = address === LOCK ? G.TIMELOCK_ABI : M.SAFE_ABI, inp = list.find((x) => x.type === 'event' && x.name === eventName).inputs.filter((i) => !i.indexed);
    ch.logs.push({ address, topics: V.encodeEventTopics({ abi: list, eventName, args }), data: V.encodeAbiParameters(inp, inp.map((i) => args[i.name])), blockNumber: V.toHex(block), transactionHash: tx, logIndex: V.toHex(li++) });
  };
  const begin = (tx, block, hash) => emit(SAFE, 'SafeMultiSigTransaction', { to: tx.to, value: tx.value, data: tx.data, operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: V.zeroAddress, refundReceiver: V.zeroAddress, signatures: '0x', additionalInfo: V.encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }], [tx.nonce, A(9), 3n]) }, block, hash);
  const end = (tx, block, hash) => emit(SAFE, 'ExecutionSuccess', { txHash: M.safeTxHash({ chainId: CHAIN, safe: SAFE, tx }), payment: 0n }, block, hash);
  const ran = (tx, block, hash) => { begin(tx, block, hash); end(tx, block, hash); };
  const queued = (q, action, salt, block, tx) => { emit(LOCK, 'CallScheduled', { id: q.id, index: 0n, target: action.target, value: action.value, data: action.data, predecessor: V.zeroHash, delay: 172800n }, block, tx); emit(LOCK, 'CallSalt', { id: q.id, salt }, block, tx); };
  return { ch, db, ms, gov, sign, emit, begin, end, ran, queued };
}
const send = (to, amount, nonce) => M.normalizeTx({ ...M.templates.sendNative({ to, amount }), nonce: BigInt(nonce) });
const pay = G.actions.sendNative({ to: A(0xa1), amount: '1000' }), salt = G.saltOf('real'), Q = G.scheduleTx({ timelock: LOCK, action: pay, salt });

test('an operation has the state of its last event: queued again after a cancel it waits, and it can be cancelled or run', full, async () => {
  const w = world();
  w.queued(Q, pay, salt, 10, H(1));
  w.emit(LOCK, 'Cancelled', { id: Q.id }, 20, H(2));
  const one = async (x) => (await x.gov.apiGovernance()).operations.find((o) => o.id === Q.id);
  assert.equal((await one(w)).status, 'cancelled');
  const v = world();
  v.ch.logs = w.ch.logs;
  v.queued(Q, pay, salt, 30, H(3));
  const o = await one(v);
  assert.deepEqual([o.status, o.scheduled.block, o.cancelled, o.calls.length, o.salt], ['queued', 30, null, 1, salt]);
  const u = world();
  u.ch.logs = v.ch.logs;
  u.emit(LOCK, 'CallExecuted', { id: Q.id, index: 0n, target: pay.target, value: pay.value, data: '0x' }, 40, H(4));
  assert.equal((await one(u)).status, 'executed');
});
test('queued and run without a cancel stays executed', full, async () => {
  const w = world();
  w.queued(Q, pay, salt, 10, H(1));
  w.emit(LOCK, 'CallExecuted', { id: Q.id, index: 0n, target: pay.target, value: pay.value, data: '0x' }, 20, H(2));
  assert.equal((await w.gov.apiGovernance()).operations[0].status, 'executed');
});

test('two Safe transactions in one chain transaction are both in the history, also one inside the other', full, async () => {
  for (const nested of [false, true]) {
    const w = world(), one = send(A(0xa1), '1000', 0), two = send(A(0xa2), '5', 1);
    for (const t of [one, two]) await w.sign(SAFE, t, 0);
    if (nested) { w.begin(one, 50, H(1)); w.ran(two, 50, H(1)); w.end(one, 50, H(1)); } else { w.ran(one, 50, H(1)); w.ran(two, 50, H(1)); }
    w.ch.nonce = 2;
    const s = await w.ms.apiSafe(SAFE);
    assert.deepEqual(s.history.map((h) => [h.nonce, h.value, h.success, h.proposal.status]), [[1, two.value.toString(), true, 'executed'], [0, one.value.toString(), true, 'executed']]);
    assert.deepEqual(s.replaced, []);
  }
});

test('"Execute all" takes a signed rejection, never what it rejects, and stops where an owner has to choose', () => {
  const row = (tx, confirmations = 3) => ({ nonce: Number(tx.nonce), tx, confirmations, threshold: 3 });
  const a = row(send(A(0xa1), '1000', 0)), no = row(send(SAFE, '0', 0)), b = row(send(A(0xa2), '5', 1)), c = row(send(A(0xa3), '6', 1));
  const go = (queue, sound) => M.readyInOrder({ queue, nonce: 0, safe: SAFE, ...(sound ? { sound } : {}) });
  assert.deepEqual(go([a, no, b]), { list: [no, b], choose: null });
  assert.deepEqual(go([a, { ...no, confirmations: 2 }, b]).list, [a, b]);
  assert.deepEqual(go([a, b, c]), { list: [a], choose: 1 });
  assert.deepEqual(go([a, b], (p) => p !== a), { list: [], choose: 0 });
});

test('the hash an owner approves is computed in the browser; another one from the server is refused', async () => {
  const shown = send(A(0xa1), '1', 0), evil = send(EVIL, '900000', 0), sent = [];
  const h = (tx) => M.safeTxHash({ chainId: CHAIN, safe: SAFE, tx });
  const row = (hash, nonce = 0) => ({ safeTxHash: hash, nonce, tx: { to: shown.to, value: shown.value.toString(), data: '0x', operation: 0, nonce: '0' } });
  assert.equal(M.rowMismatch({ chainId: CHAIN, safe: SAFE, p: row(h(shown)) }), null);
  for (const p of [row(h(evil)), row(h(shown), 1), { ...row(h(shown)), tx: { ...row('').tx, operation: 1 } }]) assert.match(M.rowMismatch({ chainId: CHAIN, safe: SAFE, p }), /cannot be signed/);
  const me = keys[0].address.toLowerCase(), said = [];
  const env = { hybrid: { value: true }, busy: { value: '' }, wallet: { account: me }, connect: 0, ensureChain: async () => ({}), sendTransaction: async (t) => { sent.push(t); return '0x1'; }, safeAddr: { value: SAFE }, info: { value: { chainId: CHAIN } },
    encodeFunctionData: V.encodeFunctionData, SAFE_ABI: M.SAFE_ABI, toast: (t) => said.push(t), waitForReceipt: async () => ({ status: '0x1' }), post: async () => ({}), me: { value: me }, approve: 0, normalizeTx: M.normalizeTx, safeTxHash: M.safeTxHash, rowMismatch: M.rowMismatch, loadSafe: async () => {}, walletError: (e) => e.message };
  const refusedLine = (page.match(/^const refused = .*$/m) || [''])[0];
  const signProposal = new Function(...Object.keys(env), `${refusedLine}\n${cut('async function approveOnChain(hash)')}\n${cut('async function signProposal(p)')}\nreturn signProposal;`)(...Object.values(env));
  await signProposal(row(h(evil)));
  assert.equal(sent.length, 0);
  assert.match(said.at(-1), /cannot be signed/);
  await signProposal(row(h(shown)));
  assert.equal(V.decodeFunctionData({ abi: M.SAFE_ABI, data: sent[0].data }).args[0], h(shown));
  assert.match(page, /<div v-if="!p\.bad" class="mg-row">/);
});

test('listed tokens stand first whatever else is sent to the Safe, and the others are marked', full, async () => {
  const w = world(), tok = w.db.prepare('INSERT INTO tokens VALUES (?,?,?,?,?,?)'), bal = w.db.prepare('INSERT INTO token_balances VALUES (?,?,?,?)');
  tok.run(OYSD, 'OysBio Dollar', 'OYSD', 6, 'ERC-20', 1); bal.run(OYSD, SAFE, '5000000', '');
  for (let i = 0; i < 600; i++) { const x = '0xcc' + i.toString(16).padStart(38, '0'); tok.run(x, 'x', i ? 'AAA' + i : 'OYSD', 6, 'ERC-20', 1); bal.run(x, SAFE, '1', ''); }
  const list = (await w.ms.apiSafe(SAFE)).tokens;
  assert.equal(list.length, 50);
  assert.deepEqual(list[0], { address: OYSD, symbol: 'OYSD', decimals: 6, balance: '5000000', listed: true });
  assert.ok(list.slice(1).every((t) => t.listed === false));
  assert.deepEqual(w.gov.heldListed(w.gov.config(), SAFE).map((t) => t.token), [OYSD]);
});

test('calls in a timelock keep their warnings, and a call nobody can read has one', () => {
  const vault = FUNDS[CHAIN].feeVault, call = (abi, functionName, args) => V.encodeFunctionData({ abi, functionName, args });
  const say = (target, data, more = {}, opts = {}) => G.describeTimelock(G.decodeTimelockTx(G.scheduleTx({ timelock: LOCK, action: { target, value: 0n, data }, salt, ...more }), LOCK), { label: 'L', ...opts });
  assert.match(say(OYSD, call(M.ERC20_ABI, 'approve', [EVIL, 2n ** 256n - 1n])).warn, /Unlimited approval/);
  const own = say(vault, call(G.VAULT_ABI, 'transferOwnership', [EVIL]));
  assert.match(own.text, new RegExp(`Name ${EVIL} as the next owner of the fee vault`, 'i'));
  assert.match(own.warn, /take everything/);
  assert.match(say(vault, call(G.VAULT_ABI, 'withdrawAll', [EVIL])).text, new RegExp(`everything .* to ${EVIL}`, 'i'));
  assert.match(say(vault, call(G.VAULT_ABI, 'withdrawToken', [OYSD, EVIL, 5000000n]), {}, { tokens: { [OYSD]: { symbol: 'OYSD', decimals: 6, listed: true } } }).text, /Withdraw 5 OYSD from the fee vault/);
  assert.equal(say(A(5), '0x12345678').warn, M.UNREAD_CALL);
  assert.equal(M.describeTx({ safe: SAFE, tx: { to: A(5), value: 0n, data: '0x12345678', nonce: 1 } }).warn, M.UNREAD_CALL);
  assert.equal(say(A(5), '0x').warn, null);
  assert.match(say(A(5), '0x', { predecessor: H(7) }).warn, new RegExp(`only after operation ${H(7)}`));
  const token = say(OYSD, call(M.ERC20_ABI, 'transfer', [A(5), 1000000000n]), {}, { tokens: { [OYSD]: { symbol: 'OYSD', decimals: 6, listed: true } } });
  assert.match(token.text, /Send 1000 OYSD to/);
});
test('a cancel says what it cancels, in words made from the calls of that operation', () => {
  const d = G.decodeTimelockTx(G.cancelTx({ timelock: LOCK, id: Q.id }), LOCK), op = { id: Q.id, status: 'queued', title: 'false', calls: [{ ...pay, value: pay.value.toString() }], predecessor: V.zeroHash, salt };
  const good = G.describeTimelock(d, { operations: [op] });
  assert.match(good.text, new RegExp(`^Cancel queued operation ${Q.id} in the timelock: Send 1000 OYS to `));
  assert.equal(good.warn, null);
  for (const operations of [[], [{ ...op, calls: [{ ...op.calls[0], value: '1' }] }], [{ ...op, status: 'executed' }]]) assert.match(G.describeTimelock(d, { operations }).warn, /does not find/);
});
test('the page shows the warning of the timelock call and gives it the tokens it knows', () => {
  assert.match(page, /describeTimelock\(decodeTimelockTx\(tx, t\.address\)/);
  assert.match(page, /text: say\.text \+ also, warn: say\.warn/);
  assert.match(page, /outer\.flatMap\(inner\)/);
});

test('one owner alone cannot fill the list; an owner change and a rejection still pass, up to a ceiling', full, async () => {
  const w = world(), swap = (who, n) => M.normalizeTx({ ...M.templates.replaceOwner({ safe: SAFE, owners: w.ch.owners, oldOwner: w.ch.owners[3], newOwner: '0x55' + who.toString(16).padStart(38, '0') }), nonce: BigInt(n) });
  for (let i = 0; i < 25; i++) await w.sign(SAFE, send(EVIL, String(i + 1), i), 3);
  await assert.rejects(w.sign(SAFE, send(EVIL, '99', 0), 3), { status: 429 });
  await w.sign(SAFE, send(SAFE, '0', 0), 3);
  for (let i = 0; i < 39; i++) await w.sign(SAFE, swap(i + 1, i), 3);
  await assert.rejects(w.sign(SAFE, swap(77, 0), 3), { status: 429 });
  await w.sign(SAFE, send(A(5), '1', 0), 0);
  await w.sign(SAFE, swap(200, 0), 0);
  // the same transaction again is only another signature
  await w.sign(SAFE, send(EVIL, '1', 0), 0);
  assert.equal((await w.ms.apiSafe(SAFE)).queue.length, 67);
  // a former owner no longer takes places of the others
  for (const k of [0, 1, 2]) for (let i = 0; i < 24; i++) await w.sign(SAFE, send(A(0x60 + k), String(i + 2), i), k);
  await w.sign(SAFE, send(A(6), '1', 1), 1);
  await w.sign(SAFE, send(A(7), '1', 1), 2);
  await assert.rejects(w.sign(SAFE, send(A(8), '1', 1), 2), { status: 429 });
  w.ch.owners = [...w.ch.owners.slice(0, 3), keys[4].address];
  await w.sign(SAFE, send(A(9), '1', 1), 4);
});

test('the title of an operation is the note of the transaction that queued it, and signatures are counted as the Safe counts them', full, async () => {
  const w = world(), tx = M.normalizeTx({ to: Q.to, value: 0n, data: Q.data, nonce: 0n });
  await w.sign(SAFE, tx, 0, 'Pay the auditor');
  w.ran(tx, 10, H(1));
  w.queued(Q, pay, salt, 10, H(1));
  w.ch.nonce = 1;
  await w.sign(GUARD, tx, 3, 'False title');
  const next = send(A(5), '1', 1);
  for (const k of [0, 1, 2]) await w.sign(SAFE, next, k);
  w.ch.hybrid.add(keys[2].address.toLowerCase());
  w.ch.owners = [keys[0].address, keys[2].address, keys[3].address, keys[4].address];
  w.emit(SAFE, 'ApproveHash', { approvedHash: M.safeTxHash({ chainId: CHAIN, safe: SAFE, tx: next }), owner: keys[4].address }, 20, H(5));
  w.ch.later = 60000; // the kept answers about hybrid accounts are older than 15 s
  const g = await w.gov.apiGovernance();
  assert.equal(g.operations[0].title, 'Pay the auditor');
  assert.equal(g.operations[0].queuedBy.safe, SAFE);
  assert.deepEqual(g.collecting.find((p) => p.safe === SAFE).signers.map((s) => s.owner), [keys[0], keys[4]].map((k) => k.address.toLowerCase()));
});
test('without such a note there is no title: the page then shows what the operation does', full, async () => {
  const w = world();
  w.queued(Q, pay, salt, 10, H(1));
  await w.sign(GUARD, M.normalizeTx({ to: Q.to, value: 0n, data: Q.data, nonce: 0n }), 3, 'False title');
  const o = (await w.gov.apiGovernance()).operations[0];
  assert.equal(o.title, null);
  assert.match(o.calls[0].text, /^Send 1000 OYS to/);
  assert.match(read('../web/src/pages/Governance.vue'), /o\.calls\[0\]\?\.text/);
});
test('an operation that queues payments says each payment and when it runs', full, async () => {
  const w = world(), inner = G.scheduleTx({ timelock: LOCK, action: pay, salt, delay: 86400 * 164 });
  w.queued(G.scheduleTx({ timelock: LOCK, action: { target: LOCK, value: 0n, data: inner.data }, salt }), { target: LOCK, value: 0n, data: inner.data }, salt, 10, H(1));
  assert.match((await w.gov.apiGovernance()).operations[0].calls[0].text, /^Queue: Send 1000 OYS to 0x[0-9a-fA-F]{40}, 164 days after this runs$/);
});
