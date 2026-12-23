// OysBio Names 1.6.0 (OYS-1172, OYS-1180, owner approval 24 Dec 2026) in the explorer, against a stand-in node that
// answers VERSION 1.6.0: a free name renews free only for the address that registered it (the relay refuses any other
// holder with a 409 before any gas), /held gives each name its registrant, /kind tells a buyer that it keeps a free name by
// paying the fee once, the client ABI carries makePermanent, registrant, mintBlock and the new errors, and the Names page
// and the market checkout use them. The relay against a real 1.6.0 contract is in contracts/test/names-relay.test.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as N from '../web/src/lib/names.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { decodeFunctionData, encodeFunctionResult, encodeErrorResult, decodeErrorResult, parseAbi, keccak256, toHex } = require('viem');
const { privateKeyToAccount, generatePrivateKey } = require('viem/accounts');
const { createNames } = require('../lib/names-relay.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = (p) => fs.readFileSync(path.join(HERE, '..', p), 'utf8');

const NAMES = '0x' + '6a'.repeat(20);
const ABI = parseAbi([
  'function difficulty() view returns (uint8)', 'function period() view returns (uint64)', 'function grace() view returns (uint64)',
  'function fee() view returns (uint256)', 'function feeVault() view returns (address)', 'function VERSION() view returns (string)',
  'function expiryOf(string name) view returns (uint64)',
  'function namesOf(address owner, uint256 start, uint256 max) view returns (string[] names, uint64[] expiries, uint256 total)',
  'function registrationFee(address owner) view returns (uint256)', 'function freeRenewalFrom(address owner) view returns (uint64)',
  'function heldBy(address addr) view returns (string name, uint64 expiry)',
  'function statusOf(string name) view returns (uint8 status, address owner, uint64 expiry, string conflict)',
  'function registrant(bytes32 key) view returns (address)', 'function mintBlock(bytes32 key) view returns (uint64)',
]);
const PERM = 2n ** 64n - 1n;
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
const httpError = (status, message) => Object.assign(new Error(message), { status });
async function refused(p, status, re) {
  try { await p; } catch (e) { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return e; }
  assert.fail('expected a refusal');
}

// a stand-in 1.6.0 contract: `held` lists the names of one holder, `reg` the registrant per name
function node(over = {}) {
  const now = Math.floor(Date.now() / 1000);
  const st = { sent: [], held: {}, reg: {}, expiry: BigInt(now + 300 * 86400), ...over };
  const byKey = (k) => Object.keys(st.reg).find((n) => N.nameTokenId(n) === BigInt(k).toString() || toHex(BigInt(N.nameTokenId(n)), { size: 32 }) === k);
  st.rpc = async (method, params = []) => {
    if (method === 'eth_call') {
      const { functionName, args } = decodeFunctionData({ abi: ABI, data: params[0].data });
      const owner = (a) => st.held[String(a).toLowerCase()] || [];
      const v = {
        difficulty: 8, period: 86400n * 365n, grace: 86400n * 30n, fee: 10n ** 21n, feeVault: '0x' + '11'.repeat(20), VERSION: '1.6.0',
        expiryOf: st.expiry,
        namesOf: args && functionName === 'namesOf' ? [owner(args[0]).map((x) => x.name), owner(args[0]).map((x) => x.expiry), BigInt(owner(args[0]).length)] : null,
        registrationFee: 0n, freeRenewalFrom: 0n,
        heldBy: ['', 0n],
        statusOf: [3, st.holder || '0x' + '33'.repeat(20), st.expiry, ''],
        registrant: functionName === 'registrant' ? (st.reg[byKey(args[0])] || '0x' + '00'.repeat(20)) : null,
        mintBlock: 4321n,
      }[functionName];
      return encodeFunctionResult({ abi: ABI, functionName, result: v });
    }
    if (method === 'eth_blockNumber') return toHex(5000);
    if (method === 'eth_getBalance') return toHex(10n ** 18n);
    if (method === 'eth_gasPrice') return toHex(10n ** 9n);
    if (method === 'eth_estimateGas') return toHex(100000);
    if (method === 'eth_getTransactionCount') return toHex(st.sent.length);
    if (method === 'eth_getBlockByNumber') return { number: params[0], timestamp: toHex(Math.floor(Date.now() / 1000)) };
    if (method === 'eth_getTransactionReceipt') return null;
    if (method === 'eth_getLogs') return [];
    if (method === 'eth_sendRawTransaction') { const h = keccak256(params[0]); st.sent.push(h); return h; }
    if (method === 'oys_pqAccount') return null;
    throw new Error(`stand-in: ${method}`);
  };
  return st;
}
function relay(st = node()) {
  const network = { name: 'testnet', testnet: true, chainId: 69798, symbol: 'OYS' };
  const n = createNames({
    NETWORK: network.name, network, ROOT: os.tmpdir(), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'names160-')), db: new DatabaseSync(':memory:'), rpc: st.rpc,
    systemContracts: () => ({ contracts: { OysBioNames: { address: NAMES, block: 1 } } }), envFor: () => undefined, httpError,
    rateLimit: () => {}, readJson: async (r) => r.body, clientIp: (r) => r.ip, log: () => {}, relayAccount: privateKeyToAccount(generatePrivateKey()),
  });
  return { n, st };
}

test('1.6.0: /api/names says free renewals are for the registrant and makePermanent exists', async () => {
  const { n } = relay();
  const i = await n.get('', new URLSearchParams());
  assert.equal(i.version, '1.6.0');
  assert.equal(i.renewByRegistrant, true);
  assert.equal(i.makePermanent, true);
  assert.match(i.renewals, /renews free for the wallet that registered it/);
  assert.match(i.renewals, /paying the fee once to make it permanent before it expires/);
});

test('1.6.0: the relay refuses a free renewal for a holder that did not register the name (409, nothing sent)', async () => {
  const st = node();
  const { n } = relay(st);
  const a = privateKeyToAccount(generatePrivateKey());
  st.reg.gotname1 = '0x' + '22'.repeat(20);
  const { powNonce } = await N.minePow({ name: 'gotname1', owner: a.address, chainId: 69798, contract: NAMES, difficulty: 8, round: st.expiry });
  const body = { action: 'renew', name: 'gotname1', owner: a.address, deadline: Math.floor(Date.now() / 1000) + 600, sig: '0x' + '1'.repeat(130), powNonce: String(powNonce) };
  await refused(n.apiRelay({ body, ip: '198.51.100.91' }), 409, /^Only the wallet that registered this name renews it free\. Keep it by paying 1000 OYS once to make it permanent before it expires/);
  assert.equal(st.sent.length, 0);
});

test('1.6.0: /held gives each free name its registrant and whether it renews free for this wallet', async () => {
  const st = node();
  const { n } = relay(st);
  const me = '0x' + '44'.repeat(20);
  st.held[me] = [{ name: 'mine0001', expiry: st.expiry }, { name: 'gotname2', expiry: st.expiry }, { name: 'bought01', expiry: PERM }];
  st.reg.mine0001 = me;
  st.reg.gotname2 = '0x' + '55'.repeat(20);
  const h = await n.get('/held', new URLSearchParams({ address: me }));
  const by = Object.fromEntries(h.names.map((x) => [x.name, x]));
  assert.deepEqual([by.mine0001.registrant, by.mine0001.renewsFree], [me, true]);
  assert.deepEqual([by.gotname2.registrant, by.gotname2.renewsFree], ['0x' + '55'.repeat(20), false]);
  assert.deepEqual([by.bought01.registrant, by.bought01.renewsFree, by.bought01.permanent], [null, false, true]);
});

test('1.6.0: /kind tells a buyer that did not register a free name to make it permanent; the registrant keeps the old answer', async () => {
  const st = node();
  const { n } = relay(st);
  const holder = '0x' + '66'.repeat(20);
  st.holder = holder;
  st.reg.sellme01 = holder;
  const buyer = '0x' + '77'.repeat(20);
  const k = await n.get('/kind', new URLSearchParams({ name: 'sellme01', buyer }));
  assert.deepEqual([k.kind, k.registrantOnly, k.registrant, k.mintBlock, k.keepFee], ['Free', true, holder, 4321, '1000']);
  assert.deepEqual([k.buyer.renewal, k.buyer.keepBy], ['make-permanent', k.expiry]);
  const own = await n.get('/kind', new URLSearchParams({ name: 'sellme01', buyer: holder }));
  assert.equal(own.buyer.renewal, 'in-time');
});

test('1.6.0: the client ABI has makePermanent, registrant, mintBlock and the new errors (the three library copies match)', () => {
  const fn = (name) => N.NAMES_ABI.find((x) => x.type === 'function' && x.name === name);
  assert.equal(fn('makePermanent').stateMutability, 'payable');
  assert.deepEqual(fn('registrant').inputs.map((x) => x.type), ['bytes32']);
  assert.deepEqual(fn('mintBlock').outputs.map((x) => x.type), ['uint64']);
  for (const e of ['NotRegistrant', 'RemintSameBlock', 'BadSeed', 'NotHolder', 'NameExpired', 'Permanent', 'WrongPayment']) {
    const data = encodeErrorResult({ abi: N.NAMES_ABI, errorName: e, args: e === 'WrongPayment' ? [10n ** 21n] : [] });
    assert.equal(decodeErrorResult({ abi: N.NAMES_ABI, data }).errorName, e);
  }
  const art = path.join(HERE, '..', '..', 'contracts', 'artifacts', 'OysBioNames.json');
  if (fs.existsSync(art)) {
    const abi = JSON.parse(fs.readFileSync(art, 'utf8')).abi;
    for (const x of N.NAMES_ABI) assert.ok(abi.some((y) => y.type === x.type && y.name === x.name), `${x.type} ${x.name} is in the contract`);
  }
  const r = src('lib/names-relay.js');
  for (const s of ["'function makePermanent(string name) payable'", "'function registrant(bytes32 key) view returns (address)'", "'function mintBlock(bytes32 key) view returns (uint64)'", "'error RemintSameBlock()', 'error NotRegistrant()', 'error BadSeed()'"]) assert.ok(r.includes(s), s);
  assert.match(r, /NotRegistrant: 'Only the wallet that registered this name renews it free\./);
  assert.match(r, /RemintSameBlock: 'This name was given up in this same block\./);
  assert.match(r, /Permanent: 'This name never expires \(its fee was paid once\); it needs no renewal\.'/);
});

test('1.6.0: the Names page renews free only for the registrant, makes a free name permanent for the fee, reads refusals plainly', () => {
  const v = src('web/src/pages/Names.vue');
  assert.match(v, /const renewsFree = \(n\) => !forever\(n\) && n\.renewsFree !== false;/);
  assert.match(v, /const canKeep = \(n\) => !!info\.value && info\.value\.makePermanent === true && !forever\(n\) && !n\.grace;/);
  assert.match(v, /own\(owner, 'makePermanent', \[a\.name\], parseEther\(String\(info\.value\.fee\)\)\)/);
  assert.match(v, /data-test="names-keep" @click="askKeep\(n\)">Make permanent for \{\{ price \}\}/);
  assert.match(v, /v-if="renewsFree\(n\)" class="btn sm primary"/);
  assert.doesNotMatch(v, /Renew, pay the network fee/);
  assert.doesNotMatch(v, /renewSelf/);
  for (const e of ['NotRegistrant', 'RemintSameBlock', 'BadSeed']) assert.match(v, new RegExp(`\\n  ${e}: \\(\\) => '`));
  assert.match(v, /decodeErrorResult\(\{ abi: NAMES_ABI, data \}\)/);
  assert.match(v, /function failed\(e\) \{[\s\S]{0,200}msg\.value = namesError\(e\);/);
  assert.match(v, /verAtLeast\(k\.version, '0\.10\.15'\)/);
  const b = src('web/src/nft/components/NBuy.vue');
  assert.match(b, /\['late', 'lost', 'make-permanent'\]\.includes\(kind\.value\.buyer\.renewal\)/);
  assert.match(b, /kind\.buyer\.renewal === 'make-permanent'" class="n-err" data-test="n-name-keep">A free name renews free only for the wallet that registered it\./);
  // the public texts keep the house rules
  for (const t of [v, b, src('web/src/appdocs/names.md'), src('lib/names-relay.js')]) {
    assert.doesNotMatch(t, /\bN[E]AR\b|quantum-[s]afe|F[i]refox|\bE[d]ge\b|\bd[r]aft\b|\bO[B]C\b/);
  }
});
