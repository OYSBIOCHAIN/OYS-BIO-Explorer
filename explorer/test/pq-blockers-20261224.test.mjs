// Hybrid accounts (transaction type 0x50) on the Mainnet: the explorer side of blockers B3 and B5 of
// audit/agents-20261224/pq-mainnet-impact.md, against stand-in nodes (no chain).
//   B3: the multisig server refuses an ECDSA signature of an enrolled owner (409), keeps nothing when the node cannot
//       say (503), accepts a node without hybrid accounts (-32601), counts on-chain approvals (approveHash) and never
//       counts an old signature of an owner who enrolled later; packSignatures/queueExport follow.
//   B5: the free name relay sends a hybrid account to the direct path (409) before it spends gas, also when the account
//       enrolled while the request was on its way (BadSignature on the estimate).
//   node --test explorer/test/pq-blockers-20261224.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SAFE_ABI, safeTxHash, approvedSignature, packSignatures, queueExport, safeTxTypedData } from '../web/src/lib/multisig-core.js';
import * as N from '../web/src/lib/names.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { decodeFunctionData, encodeFunctionResult, encodeEventTopics, encodeErrorResult, parseAbi, keccak256, toHex, pad, getAddress } = require('viem');
const { privateKeyToAccount, generatePrivateKey } = require('viem/accounts');
const { createMultisig } = require('../lib/multisig.js');
const { createNames } = require('../lib/names-relay.js');
// the Safe proxy code is in contracts/ of the full repository; without it the Safe checks below are skipped
const PROXY_FILE = path.join(import.meta.dirname, '..', '..', 'contracts', 'vendor', 'safe-1.4.1', 'SafeProxy.json');
const PROXY_CODE = fs.existsSync(PROXY_FILE) ? require(PROXY_FILE).deployedBytecode : null;
const NEEDS_SAFE = { skip: PROXY_CODE ? false : 'needs contracts/vendor of the full repository' };

const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
const httpError = (status, message) => Object.assign(new Error(message), { status });
async function refused(p, status, re) {
  try { await p; } catch (e) { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return e; }
  assert.fail('expected a refusal');
}
const notFound = () => Object.assign(new Error('the method oys_pqAccount does not exist/is not available'), { code: -32601 });

// ---------------------------------------------------------------- B3: multisig
const SAFE = '0x' + 'a1'.repeat(20);
const SINGLETON = '0x' + '11'.repeat(20);
const FACTORY = '0x' + '22'.repeat(20);
const CHAIN_ID = 69797;
const A = privateKeyToAccount('0x' + '01'.repeat(32));
const B = privateKeyToAccount('0x' + '02'.repeat(32));
const C = privateKeyToAccount('0x' + '03'.repeat(32));
const lc = (a) => a.toLowerCase();

// pq[owner lower case]: true (enrolled), false, 'missing' (-32601), 'down' (node error)
function safeChain(over = {}) {
  const ch = { head: 1000, nonce: 5n, threshold: 2n, owners: [A.address, B.address, C.address], pq: {}, approved: new Set(), logs: [], calls: [], ...over };
  ch.rpc = async (m, p = []) => {
    ch.calls.push(m);
    if (m === 'eth_blockNumber') return toHex(ch.head);
    if (m === 'eth_getCode') return lc(p[0]) === SAFE ? PROXY_CODE : '0x';
    if (m === 'eth_getStorageAt') return pad(SINGLETON, { size: 32 });
    if (m === 'eth_getBalance') return '0x0';
    if (m === 'eth_getLogs') {
      if (lc(p[0].address) !== SAFE) return [];
      const f = parseInt(p[0].fromBlock, 16), t = parseInt(p[0].toBlock, 16);
      return ch.logs.filter((l) => { const b = parseInt(l.blockNumber, 16); return b >= f && b <= t; });
    }
    if (m === 'oys_pqAccount') {
      const s = ch.pq[lc(p[0])];
      if (s === 'missing' || s === undefined) throw notFound();
      if (s === 'down') throw new Error('node down');
      return { address: p[0], active: true, enrolled: s === true, sinceBlock: s === true ? '0xd9490' : null, forkBlock: '0xd9490' };
    }
    if (m === 'eth_call') {
      const { functionName, args } = decodeFunctionData({ abi: SAFE_ABI, data: p[0].data });
      const result = {
        getOwners: () => ch.owners, getThreshold: () => ch.threshold, nonce: () => ch.nonce, VERSION: () => '1.4.1',
        getTransactionHash: () => safeTxHash({ chainId: CHAIN_ID, safe: SAFE, tx: { to: args[0], value: args[1], data: args[2], operation: Number(args[3]), nonce: args[9] } }),
        approvedHashes: () => (ch.approved.has(`${lc(args[0])}:${lc(args[1])}`) ? 1n : 0n),
      }[functionName];
      if (!result) throw new Error('stand-in: ' + functionName);
      return encodeFunctionResult({ abi: SAFE_ABI, functionName, result: result() });
    }
    throw new Error('stand-in: ' + m);
  };
  return ch;
}
function msig(ch, { now = () => Date.now() } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE tokens (address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER);
           CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder));`);
  return createMultisig({
    db, rpc: ch.rpc, network: { name: 'mainnet', chainId: CHAIN_ID, symbol: 'OYS' }, httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {}, now,
    systemContracts: () => ({
      contracts: { SafeL2: { address: SINGLETON }, SafeProxyFactory: { address: FACTORY, block: 0 }, CompatibilityFallbackHandler: { address: '0x' + '33'.repeat(20) } },
      genesisSafes: [{ address: SAFE }],
    }),
  });
}
const TX = { to: '0x' + '44'.repeat(20), value: '1', data: '0x', operation: 0, nonce: '5' };
const HASH = lc(safeTxHash({ chainId: CHAIN_ID, safe: SAFE, tx: TX }));
const sign = (acc, tx = TX) => acc.signTypedData(safeTxTypedData({ chainId: CHAIN_ID, safe: SAFE, tx }));
let logN = 0;
const approveLog = (owner, hash, block) => ({
  address: SAFE, blockNumber: toHex(block), logIndex: '0x0', transactionHash: '0x' + (++logN).toString(16).padStart(64, '0'), data: '0x',
  topics: encodeEventTopics({ abi: SAFE_ABI, eventName: 'ApproveHash', args: { approvedHash: hash, owner } }),
});

test('B3: an ECDSA signature of an enrolled owner is refused (409) and nothing is kept', NEEDS_SAFE, async () => {
  const ch = safeChain();
  ch.pq[lc(A.address)] = true;
  const M = msig(ch);
  const e = await refused(M.apiPropose({ body: { safe: SAFE, tx: TX, signature: await sign(A) } }), 409, /hybrid account/);
  assert.doesNotMatch(e.message, /quantum-[s]afe/i);
  const s = await M.apiSafe(SAFE);
  assert.equal(s.queue.length, 0);
});

test('B3: a node without hybrid accounts (-32601) is no reason to refuse; a node that does not answer keeps nothing (503)', NEEDS_SAFE, async () => {
  const ch = safeChain();
  ch.pq[lc(B.address)] = 'missing';
  ch.pq[lc(C.address)] = 'down';
  const M = msig(ch);
  const ok = await M.apiPropose({ body: { safe: SAFE, tx: TX, signature: await sign(B) } });
  assert.equal(ok.safeTxHash, HASH);
  assert.ok(!ok.approvedOnChain);
  await refused(M.apiSign({ body: { safeTxHash: HASH, signature: await sign(C) } }), 503, /Nothing was kept/);
  const s = await M.apiSafe(SAFE);
  assert.deepEqual(s.queue[0].signatures.map((x) => [x.owner, x.kind, x.usable]), [[lc(B.address), 'signature', true]]);
  assert.equal(s.queue[0].confirmations, 1);
  assert.equal(s.queue[0].status, 'pending');
});

test('B3: an owner who approved on chain proposes and approves without a signature; the Safe must say so first', NEEDS_SAFE, async () => {
  const ch = safeChain();
  ch.pq[lc(A.address)] = true;
  ch.pq[lc(B.address)] = false;
  let t = 1_000_000;
  const M = msig(ch, { now: () => t });
  await refused(M.apiPropose({ body: { safe: SAFE, tx: TX, approvedBy: A.address } }), 409, /has not approved this transaction on chain yet/);
  ch.approved.add(`${lc(A.address)}:${HASH}`);
  const p = await M.apiPropose({ body: { safe: SAFE, tx: TX, approvedBy: A.address, note: 'pay' } });
  assert.deepEqual([p.safeTxHash, p.signer, p.approvedOnChain], [HASH, lc(A.address), true]);
  // not an owner: refused
  await refused(M.apiSign({ body: { safeTxHash: HASH, approvedBy: '0x' + '55'.repeat(20) } }), 403, /not an owner/);
  // the approval is in a block: it counts as a confirmation, packed as v = 1
  ch.logs.push(approveLog(A.address, HASH, 990));
  await M.apiSign({ body: { safeTxHash: HASH, signature: await sign(B) } });
  const s = await M.apiSafe(SAFE);
  const q = s.queue[0];
  assert.equal(q.confirmations, 2);
  assert.equal(q.status, 'ready');
  const byOwner = Object.fromEntries(q.signatures.map((x) => [x.owner, x]));
  assert.equal(byOwner[lc(A.address)].kind, 'approved');
  assert.equal(byOwner[lc(A.address)].signature, approvedSignature(A.address));
  assert.equal(byOwner[lc(A.address)].block, 990);
  assert.equal(byOwner[lc(B.address)].kind, 'signature');
  const packed = packSignatures(q.signatures, { threshold: q.threshold });
  assert.equal(packed.owners.length, 2);
  assert.ok(packed.signatures.includes(approvedSignature(A.address).slice(2)), 'the v = 1 form of the approving owner is packed');
  // the saved queue carries signatures only, never the v = 1 forms (they are read from the chain again)
  const file = queueExport({ chainId: CHAIN_ID, safe: SAFE, queue: s.queue });
  assert.equal(file.proposals[0].signatures.length, 1);
});

test('B3: a signature kept before its owner enrolled is shown as void and not counted', NEEDS_SAFE, async () => {
  const ch = safeChain();
  ch.pq[lc(B.address)] = false;
  ch.pq[lc(C.address)] = false;
  let t = 2_000_000;
  const M = msig(ch, { now: () => t });
  await M.apiPropose({ body: { safe: SAFE, tx: TX, signature: await sign(B) } });
  await M.apiSign({ body: { safeTxHash: HASH, signature: await sign(C) } });
  let q = (await M.apiSafe(SAFE)).queue[0];
  assert.equal(q.status, 'ready');
  // C enrols; after the caches (15 s) the old signature no longer counts
  ch.pq[lc(C.address)] = true;
  t += 16_000;
  q = (await M.apiSafe(SAFE)).queue[0];
  const c = q.signatures.find((x) => x.owner === lc(C.address));
  assert.equal(c.usable, false);
  assert.match(c.note, /approve on chain/);
  assert.equal(q.confirmations, 1);
  assert.equal(q.status, 'pending');
  const packed = packSignatures(q.signatures, { threshold: q.threshold });
  assert.deepEqual(packed.owners, [lc(B.address)], 'the void signature is never packed');
  assert.equal(queueExport({ chainId: CHAIN_ID, safe: SAFE, queue: [q] }).proposals[0].signatures.length, 1);
  // C approves on chain instead: ready again
  ch.logs.push(approveLog(C.address, HASH, 995));
  t += 16_000;
  q = (await M.apiSafe(SAFE)).queue[0];
  assert.equal(q.confirmations, 2);
  assert.deepEqual(q.signatures.filter((x) => x.owner === lc(C.address)).map((x) => x.kind), ['approved'], 'the on-chain approval replaces the void signature');
  // the node stops answering: the view still loads (nothing is treated as enrolled)
  ch.pq[lc(B.address)] = 'down';
  t += 16_000;
  q = (await M.apiSafe(SAFE)).queue[0];
  assert.equal(q.signatures.find((x) => x.owner === lc(B.address)).usable, true);
});

test('B3: packSignatures orders owners, builds v = 1 for approved and executor, skips void entries', () => {
  const o1 = '0x' + '0a'.repeat(20), o2 = '0x' + '0b'.repeat(20), o3 = '0x' + '0c'.repeat(20);
  const sig = '0x' + '12'.repeat(64) + '1b';
  const r = packSignatures([
    { owner: o3, signature: sig, kind: 'signature' },
    { owner: o1, signature: approvedSignature(o1), kind: 'approved' },
    { owner: o2, signature: sig, kind: 'signature', usable: false },
  ], { threshold: 3, executor: o2 });
  assert.deepEqual(r.owners, [o1, o2, o3]);
  assert.equal(r.signatures, '0x' + approvedSignature(o1).slice(2) + approvedSignature(o2).slice(2) + sig.slice(2));
  assert.equal(approvedSignature(getAddress(o1)), pad(o1, { size: 32 }) + '0'.repeat(64) + '01');
});

// ---------------------------------------------------------------- B5: names relay
const NAMES = '0x' + '5a'.repeat(20);
const ZERO = '0x' + '0'.repeat(40);
const NABI = parseAbi([
  'function difficulty() view returns (uint8)', 'function period() view returns (uint64)', 'function grace() view returns (uint64)',
  'function fee() view returns (uint256)', 'function feeVault() view returns (address)', 'function VERSION() view returns (string)',
  'function expiryOf(string name) view returns (uint64)', 'function commits(bytes32 commitment) view returns (uint64 block, uint64 time)',
  'function addressOf(string name) view returns (address)',
  'function statusOf(string name) view returns (uint8 status, address owner, uint64 expiry, string conflict)',
  'function namesOf(address owner, uint256 start, uint256 max) view returns (string[] names, uint64[] expiries, uint256 total)',
  'function heldBy(address addr) view returns (string name, uint64 expiry)',
  'function registrationFee(address owner) view returns (uint256)',
  'function freeRenewalFrom(address owner) view returns (uint64)',
  'error BadSignature()',
]);
const nowS = () => Math.floor(Date.now() / 1000);
function namesNode(over = {}) {
  const st = { sent: [], pq: {}, pqCalls: 0, badSig: false, ...over };
  st.rpc = async (method, params = []) => {
    if (method === 'oys_pqAccount') {
      st.pqCalls++;
      const s = typeof st.pq === 'function' ? st.pq(lc(params[0]), st.pqCalls) : st.pq[lc(params[0])];
      if (s === undefined || s === 'missing') throw notFound();
      if (s === 'down') throw new Error('node down');
      return { address: params[0], active: true, enrolled: s === true };
    }
    if (method === 'eth_call') {
      const { functionName, args } = decodeFunctionData({ abi: NABI, data: params[0].data });
      let v;
      if (functionName === 'statusOf') v = [2, ZERO, 0n, ''];
      else if (functionName === 'addressOf') v = ZERO;
      else if (functionName === 'namesOf') v = [[], [], 0n];
      else if (functionName === 'heldBy') v = ['', 0n];
      else if (functionName === 'registrationFee' || functionName === 'freeRenewalFrom') v = 0n;
      else v = { difficulty: 8, period: 86400n * 365n, grace: 86400n * 30n, fee: 10n ** 21n, feeVault: '0x' + '11'.repeat(20), VERSION: '1.5.0', expiryOf: 0n, commits: [0n, 0n] }[functionName];
      void args;
      return encodeFunctionResult({ abi: NABI, functionName, result: v });
    }
    if (method === 'eth_estimateGas') {
      if (st.badSig) throw Object.assign(new Error('execution reverted'), { data: encodeErrorResult({ abi: NABI, errorName: 'BadSignature' }) });
      return toHex(46_000n);
    }
    if (method === 'eth_getTransactionCount') return toHex(st.sent.length);
    if (method === 'eth_gasPrice') return toHex(1_000_000_000n);
    if (method === 'eth_getBalance') return toHex(10n ** 18n);
    if (method === 'eth_sendRawTransaction') { const h = keccak256(params[0]); st.sent.push(h); return h; }
    if (method === 'eth_getTransactionReceipt') return null;
    if (method === 'eth_blockNumber') return toHex(1000);
    if (method === 'eth_getBlockByNumber') return { number: params[0], timestamp: toHex(nowS() - 3600) };
    if (method === 'eth_getLogs') return [];
    throw new Error(`stand-in: ${method}`);
  };
  return st;
}
function namesRelay(st) {
  const network = { name: 'mainnet', testnet: false, chainId: 69797, symbol: 'OYS' };
  return createNames({
    NETWORK: network.name, network, ROOT: os.tmpdir(), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'names-pq-')), db: new DatabaseSync(':memory:'), rpc: st.rpc,
    systemContracts: () => ({ contracts: { OysBioNames: { address: NAMES, block: 1 } } }), envFor: (k) => ({ NAMES_RELAY_RPC_MS: '300', NAMES_RELAY_COMMIT_BITS: '0' })[k], httpError,
    rateLimit: () => {}, readJson: async (r) => r.body, clientIp: (r) => r.ip, log: () => {}, relayAccount: privateKeyToAccount(generatePrivateKey()),
  });
}
async function commitReq(account, ip) {
  const commitment = N.newSecret();
  const deadline = nowS() + 600;
  const sig = await account.signTypedData(N.namesTypedData('commit', { chainId: 69797, contract: NAMES, owner: account.address, commitment, deadline }));
  return { body: { owner: account.address, commitment, deadline, sig }, ip };
}
const relayReq = (action, name, account, ip) => ({ body: { action, name, owner: account.address, deadline: nowS() + 600, powNonce: '0', secret: N.newSecret(), sig: '0x' + '1'.repeat(130) }, ip });

test('B5: the relay sends a hybrid account to the direct path before it spends gas', async () => {
  const hy = privateKeyToAccount(generatePrivateKey());
  const st = namesNode();
  st.pq[lc(hy.address)] = true;
  const n = namesRelay(st);
  const e = await refused(n.apiCommit(await commitReq(hy, '203.0.113.1')), 409, /^This account is a hybrid account: register directly \(gas applies\)/);
  assert.match(e.message, /ECDSA \+ ML-DSA-44/);
  assert.doesNotMatch(e.message, /quantum-[s]afe/i);
  await refused(n.apiRelay(relayReq('register', 'hybridab', hy, '203.0.113.1')), 409, /register directly \(gas applies\)/);
  await refused(n.apiRelay(relayReq('renew', 'hybridab', hy, '203.0.113.1')), 409, /renew directly/);
  await refused(n.apiRelay(relayReq('release', 'hybridab', hy, '203.0.113.1')), 409, /release the name directly/);
  assert.equal(st.sent.length, 0, 'nothing was sent');
});

test('B5: a node without hybrid accounts, or one that does not answer, changes nothing for a plain wallet', async () => {
  for (const s of ['missing', 'down', false]) {
    const acc = privateKeyToAccount(generatePrivateKey());
    const st = namesNode();
    st.pq[lc(acc.address)] = s;
    await namesRelay(st).apiCommit(await commitReq(acc, '203.0.113.2'));
    assert.equal(st.sent.length, 1, `sent with pq=${s}`);
  }
});

test('B5: an owner who enrolled while the request waited gets the hybrid answer instead of "try again"', async () => {
  const acc = privateKeyToAccount(generatePrivateKey());
  // the first question (upfront) says "not enrolled", the second (after BadSignature) says enrolled
  const st = namesNode({ badSig: true, pq: (a, i) => (a === lc(acc.address) ? i > 1 : undefined) });
  await refused(namesRelay(st).apiCommit(await commitReq(acc, '203.0.113.3')), 409, /^This account is a hybrid account: register directly/);
  // a plain BadSignature (not enrolled) keeps the old text
  const st2 = namesNode({ badSig: true });
  await refused(namesRelay(st2).apiCommit(await commitReq(privateKeyToAccount(generatePrivateKey()), '203.0.113.4')), 400, /signature does not match/);
  assert.equal(st.sent.length + st2.sent.length, 0);
});

// ---------------------------------------------------------------- pages (static)
test('B4/B5/B3: the pages detect a hybrid account and say what to do', () => {
  const src = (f) => fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'src', 'pages', f), 'utf8');
  for (const f of ['Private.vue', 'Shielded.vue', 'Names.vue', 'MultiSig.vue']) {
    const s = src(f);
    assert.match(s, /pqFromApi/, f);
    assert.match(s, /\/pq-account\//, f);
    assert.match(s, /hybrid signatures, ECDSA \+ ML-DSA-44/, f);
    assert.doesNotMatch(s, /quantum-[s]afe|quantum [s]afe/i, f);
  }
  assert.match(src('Private.vue'), /data-test="pr-hybrid"/);
  assert.match(src('Private.vue'), /if \(hybrid\.value\) \{\s*unlock\.error = HYBRID_UNLOCK/);
  const sh = src('Shielded.vue');
  assert.match(sh, /data-test="sh-hybrid"/);
  assert.equal((sh.match(/if \(hybrid\.value\) throw hybridStop\(\)/g) || []).length, 3, 'withdrawal, claim-back and registration stop before the wallet is asked');
  assert.match(src('Names.vue'), /data-test="names-register-direct"/);
  assert.match(src('MultiSig.vue'), /data-test="ms-hybrid"/);
});

test('B4 in the wallet: the wallet build of the Private page never refuses a hybrid account, the explorer page does', async () => {
  const sh = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'src', 'pages', 'Shielded.vue'), 'utf8');
  const m = sh.match(/const IN_WALLET = ([^;]+);/);
  assert.ok(m, 'Shielded.vue tells the wallet build from the explorer build');
  assert.match(sh, /const hybrid = computed\(\(\) => !IN_WALLET && /);
  assert.match(sh, /if \(!a \|\| IN_WALLET\) return;/, 'inside the wallet the page does not even ask the explorer');
  const inWallet = (location, wallet) => new Function('location', 'wallet', `return ${m[1]};`)(location, wallet);
  const { reactive } = createRequire(path.join(import.meta.dirname, '..', 'web', 'package.json'))('vue');
  // the two wallet objects as the two builds declare them (read, not imported: both modules talk to the browser)
  const declared = (file) => {
    if (!fs.existsSync(file)) return null;
    const lit = fs.readFileSync(file, 'utf8').match(/export const wallet = reactive\((\{[^}]*\})\)/);
    return lit ? reactive(new Function(`return ${lit[1]};`)()) : null;
  };
  const shim = declared(path.join(import.meta.dirname, '..', '..', 'wallet', 'src', 'private', 'wallet.js'));
  const ext = declared(path.join(import.meta.dirname, '..', 'web', 'src', 'lib', 'wallet.js'));
  assert.ok(ext, 'the explorer lib/wallet.js declares its wallet object');
  // the wallet's own page (chrome-extension:) and the wallet's shim object both count as the wallet
  assert.equal(inWallet({ protocol: 'chrome-extension:' }, reactive({ account: null })), true);
  assert.equal(inWallet(undefined, reactive({ account: null, name: '', unlocked: false, exists: true })), true);
  if (shim) assert.equal(inWallet(undefined, shim), true, 'the wallet shim wallet.js');
  // the explorer web page keeps the refusal
  assert.equal(inWallet({ protocol: 'https:' }, reactive({ session: null, account: null, chainId: null, busy: false })), false);
  assert.equal(inWallet({ protocol: 'https:' }, ext), false, 'the explorer lib/wallet.js');
  assert.equal(inWallet(undefined, ext), false, 'the explorer lib/wallet.js, server side');
});
