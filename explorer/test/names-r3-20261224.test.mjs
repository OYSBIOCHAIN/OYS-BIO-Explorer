// The free name relay and the name look-up against a stand-in node (no chain): look-alike warnings with the wider skeleton, since
// when a holder has a name, one gasless registration per wallet and the registration limits, /held past stale tokens, and
// reverted relayed transactions and the per-name lock.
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
const { decodeFunctionData, encodeFunctionResult, encodeEventTopics, encodeAbiParameters, parseAbi, keccak256, toHex } = require('viem');
const { privateKeyToAccount, generatePrivateKey } = require('viem/accounts');
const { createNames } = require('../lib/names-relay.js');
const { wideSkeleton, nameOfKey, lookalikesOf } = require('../lib/names-lookalike.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));

const NAMES = '0x' + '5a'.repeat(20);
const ZERO = '0x' + '0'.repeat(40);
const ABI = parseAbi([
  'function difficulty() view returns (uint8)', 'function period() view returns (uint64)', 'function grace() view returns (uint64)',
  'function fee() view returns (uint256)', 'function feeVault() view returns (address)', 'function VERSION() view returns (string)',
  'function expiryOf(string name) view returns (uint64)', 'function commits(bytes32 commitment) view returns (uint64 block, uint64 time)',
  'function addressOf(string name) view returns (address)',
  'function statusOf(string name) view returns (uint8 status, address owner, uint64 expiry, string conflict)',
  'function namesOf(address owner, uint256 start, uint256 max) view returns (string[] names, uint64[] expiries, uint256 total)',
  'function heldBy(address addr) view returns (string name, uint64 expiry)',
  'function registrationFee(address owner) view returns (uint256)',
  'function freeRenewalFrom(address owner) view returns (uint64)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
  'event Registered(bytes32 indexed key, string name, address indexed owner, uint64 expiry, uint256 paid)',
  'event Released(bytes32 indexed key, string name, address indexed owner)',
]);
const GWEI = 1_000_000_000n;
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
const httpError = (status, message) => Object.assign(new Error(message), { status });
async function refused(p, status, re) {
  try { await p; } catch (e) { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return e; }
  assert.fail('expected a refusal');
}
const nowS = () => Math.floor(Date.now() / 1000);

// a stand-in node with the names a test sets: status[name] = [status, owner, expiry], tokens[owner] = [{ name, expiry, held }]
function node(over = {}) {
  const st = { price: 1n * GWEI, gas: 46_000n, sent: [], receipts: {}, logs: [], blockTime: nowS() - 3600, latest: 1000, status: {}, tokens: {}, primary: {}, fee: {}, ...over };
  st.rpc = async (method, params = []) => {
    if (method === 'eth_call') {
      const { functionName, args } = decodeFunctionData({ abi: ABI, data: params[0].data });
      let v;
      if (functionName === 'statusOf') { const s = st.status[args[0]]; v = s ? [s[0], s[1], s[2], ''] : [2, ZERO, 0n, '']; }
      else if (functionName === 'addressOf') { const s = st.status[args[0]]; v = s && s[0] === 3 ? s[1] : ZERO; }
      else if (functionName === 'namesOf') {
        const all = st.tokens[args[0].toLowerCase()] || [];
        const end = Math.min(all.length, Number(args[1] + args[2]));
        const win = all.slice(Number(args[1]), end).filter((t) => t.held);
        v = [win.map((t) => t.name), win.map((t) => t.expiry), BigInt(all.length)];
      } else if (functionName === 'heldBy') v = st.primary[args[0].toLowerCase()] || ['', 0n];
      else if (functionName === 'registrationFee') v = st.fee[args[0].toLowerCase()] || 0n;
      else if (functionName === 'freeRenewalFrom') v = 0n;
      else v = { difficulty: 8, period: 86400n * 365n, grace: 86400n * 30n, fee: 10n ** 21n, feeVault: '0x' + '11'.repeat(20), VERSION: '1.5.0', expiryOf: 0n, commits: [0n, 0n] }[functionName];
      return encodeFunctionResult({ abi: ABI, functionName, result: v });
    }
    if (method === 'eth_estimateGas') { if (st.gasFails) throw new Error(st.gasFails); return toHex(st.gas); }
    if (method === 'eth_getTransactionCount') return toHex(st.sent.length);
    if (method === 'eth_gasPrice') return toHex(st.price);
    if (method === 'eth_getBalance') return toHex(10n ** 18n);
    if (method === 'eth_sendRawTransaction') { const h = keccak256(params[0]); st.sent.push(h); return h; }
    if (method === 'eth_getTransactionReceipt') return st.receipts[params[0]] || null;
    if (method === 'eth_blockNumber') return toHex(st.latest);
    if (method === 'eth_getBlockByNumber') return { number: params[0], timestamp: toHex(st.blockTime) };
    if (method === 'eth_getLogs') {
      if (st.logsDown) throw new Error('logs down');
      return st.logs.filter((l) => Number(l.blockNumber) >= Number(params[0].fromBlock) && Number(l.blockNumber) <= Number(params[0].toBlock));
    }
    throw new Error(`stand-in: ${method}`);
  };
  return st;
}
function relay({ testnet = false, env = {}, st = node() } = {}) {
  const network = { name: testnet ? 'testnet' : 'mainnet', testnet, chainId: testnet ? 69798 : 69797, symbol: 'OYS' };
  const db = new DatabaseSync(':memory:');
  const logs = [];
  const n = createNames({
    NETWORK: network.name, network, ROOT: os.tmpdir(), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'names-r3-')), db, rpc: st.rpc,
    systemContracts: () => ({ contracts: { OysBioNames: { address: NAMES, block: 1 } } }), envFor: (k) => ({ NAMES_RELAY_RPC_MS: '300', NAMES_RELAY_COMMIT_BITS: '0', ...env })[k], httpError,
    rateLimit: () => {}, readJson: async (r) => r.body, clientIp: (r) => r.ip, log: (m) => logs.push(m), relayAccount: privateKeyToAccount(generatePrivateKey()),
  });
  return { n, st, db, logs, chainId: network.chainId };
}
const key = (name) => N.nameTokenId(name);
let li = 0;
function logOf(eventName, args, data, block) {
  return { address: NAMES, blockNumber: toHex(block), logIndex: toHex(li++ % 50), transactionHash: '0x' + (li.toString(16)).padStart(64, '0'), data, topics: encodeEventTopics({ abi: ABI, eventName, args }) };
}
const registered = (name, owner, block, expiry = BigInt(nowS() + 300 * 86400)) =>
  logOf('Registered', { key: '0x' + BigInt(key(name)).toString(16).padStart(64, '0'), owner }, encodeAbiParameters([{ type: 'string' }, { type: 'uint64' }, { type: 'uint256' }], [name, expiry, 0n]), block);
const transfer = (name, from, to, block) => logOf('Transfer', { from, to, tokenId: BigInt(key(name)) }, '0x', block);
const released = (name, owner, block) => logOf('Released', { key: '0x' + BigInt(key(name)).toString(16).padStart(64, '0'), owner }, encodeAbiParameters([{ type: 'string' }], [name]), block);
async function commitReq(r, ip, account = privateKeyToAccount(generatePrivateKey())) {
  const commitment = N.newSecret();
  const deadline = nowS() + 600;
  const sig = await account.signTypedData(N.namesTypedData('commit', { chainId: r.chainId, contract: NAMES, owner: account.address, commitment, deadline }));
  return { body: { owner: account.address, commitment, deadline, sig }, ip };
}
async function registerReq(r, ip, name, account = privateKeyToAccount(generatePrivateKey())) {
  const { powNonce } = await N.minePow({ name, owner: account.address, chainId: r.chainId, contract: NAMES, difficulty: N.nameDifficulty(name, 8) });
  return { body: { action: 'register', name, owner: account.address, deadline: nowS() + 600, powNonce: String(powNonce), secret: N.newSecret(), sig: '0x' + '1'.repeat(130) }, ip };
}
const releaseReq = (name, account, ip) => ({ body: { action: 'release', name, owner: account.address, deadline: nowS() + 600, sig: '0x' + '1'.repeat(130) }, ip });
const REVERT = { status: '0x0', gasUsed: toHex(40_000n), effectiveGasPrice: toHex(GWEI) };

test('OYS-1158: the wider skeleton folds the close pairs the contract keeps apart, and everything the contract folds', () => {
  for (const [a, b] of [['bunny07', 'bvmy0t'], ['summer', 'surnrner'], ['uuxyz', 'wxyz'], ['g9qxx', 'qqgxx'], ['b6abc', 'bbabc'], ['z2abc', 'zzabc'], ['t7abc', 'ttabc'], ['jiabc', 'llabc'], ['anna01', 'ama0l']]) {
    assert.equal(wideSkeleton(a), wideSkeleton(b), `${a} ~ ${b}`);
  }
  assert.notEqual(wideSkeleton('arnod07'), wideSkeleton('arnod08'));
  // whatever the contract counts as the same name, this counts too (it only adds pairs)
  for (const [a, b] of [['arnod07', 'arn0do7'], ['clever', 'dever'], ['wwwww', 'vvvvvvvvvv'], ['l1i11', 'iiiii'], ['s5s5s', 'sssss']]) {
    assert.equal(N.skeleton(a), N.skeleton(b), `contract: ${a} ~ ${b}`);
    assert.equal(wideSkeleton(a), wideSkeleton(b), `wide: ${a} ~ ${b}`);
  }
  assert.equal(nameOfKey(N.nameTokenId('arnod07') && '0x' + BigInt(N.nameTokenId('arnod07')).toString(16).padStart(64, '0')), 'arnod07');
  assert.equal(nameOfKey('0x' + 'ff'.repeat(32)), '');
  assert.deepEqual(lookalikesOf('bunny07', ['bunny07', 'bvmy0t', 'other99', 'buuny07']), ['bvmy0t']);
});

test('OYS-1158/1159: /resolve lists held look-alikes and says the name changed hands recently, and still answers when that fails', async () => {
  const st = node({ latest: 2000, blockTime: nowS() - 10 * 86400 });
  const P = '0x' + '21'.repeat(20), X = '0x' + '31'.repeat(20), Y = '0x' + '41'.repeat(20);
  st.status.bunny07 = [3, X, BigInt(nowS() + 200 * 86400)];
  st.status.bvmy0t = [3, Y, 2n ** 64n - 1n];
  st.status.bunnyo7x = [2, ZERO, 0n]; // registered once, free again: never listed
  st.logs.push(registered('bunny07', P, 100), transfer('bunny07', P, X, 1500), registered('bvmy0t', Y, 900), registered('bunnyo7x', Y, 950));
  const r = relay({ st });
  const a = await r.n.get('/resolve', new URLSearchParams({ name: 'bunny07' }));
  assert.equal(a.address, X.toLowerCase());
  assert.deepEqual(a.lookalikes, [{ name: 'bvmy0t', address: Y.toLowerCase(), status: 'active', permanent: true }]);
  assert.equal(a.holder.how, 'transfer');
  assert.equal(a.holder.previous, P.toLowerCase());
  assert.equal(a.holder.block, 1500);
  assert.equal(a.holder.recent, true);
  // the first holder, never moved: nothing to warn about
  const b = await r.n.get('/resolve', new URLSearchParams({ name: 'bvmy0t' }));
  assert.deepEqual([b.holder.how, b.holder.previous, b.holder.recent], ['registered', null, false]);
  assert.deepEqual(b.lookalikes.map((x) => x.name), ['bunny07']);
  // the logs cannot be read: the address still comes back
  const st2 = node({ logsDown: true });
  st2.status.bunny07 = [3, X, BigInt(nowS() + 86400)];
  const c = await relay({ st: st2 }).n.get('/resolve', new URLSearchParams({ name: 'bunny07' }));
  assert.equal(c.address, X.toLowerCase());
  assert.equal(c.holder, null);
});

test('OYS-1161/1171/1175 a: one gasless registration per wallet on Mainnet; a wallet that had a name registers itself', async () => {
  const st = node({ latest: 3000 });
  const had = privateKeyToAccount(generatePrivateKey());
  const moved = privateKeyToAccount(generatePrivateKey());
  const freed = privateKeyToAccount(generatePrivateKey());
  st.logs.push(registered('firstone', had.address, 10), transfer('movedone', moved.address, '0x' + '99'.repeat(20), 20), released('freedone', freed.address, 30));
  const r = relay({ st });
  const info = (await r.n.get('', new URLSearchParams())).relay;
  assert.deepEqual([info.oneFreePerWallet, info.registrationsPerIpPerWeek, info.registrationsPerDay], [true, 3, 100]);
  for (const [i, acc] of [had, moved, freed].entries()) {
    await refused(r.n.apiCommit(await commitReq(r, `203.0.113.${i + 1}`, acc)), 409, /had a name before/);
    await refused(r.n.apiRelay(await registerReq(r, `203.0.113.${i + 1}`, 'newnamex', acc)), 409, /from the wallet itself/);
    const h = await r.n.get('/held', new URLSearchParams({ address: acc.address }));
    assert.equal(h.relayFree, false);
  }
  assert.equal(st.sent.length, 0, 'nothing was sent for them');
  // a fresh wallet: reservation and registration go through, and the relay's own record counts from then on
  const fresh = privateKeyToAccount(generatePrivateKey());
  assert.equal((await r.n.get('/held', new URLSearchParams({ address: fresh.address }))).relayFree, true);
  await r.n.apiCommit(await commitReq(r, '203.0.113.9', fresh));
  st.receipts[st.sent[0]] = { status: '0x1', gasUsed: toHex(40_000n), effectiveGasPrice: toHex(GWEI) };
  await r.n.apiRelay(await registerReq(r, '203.0.113.9', 'freshname', fresh));
  assert.equal(st.sent.length, 2);
  await refused(r.n.apiCommit(await commitReq(r, '203.0.113.10', fresh)), 409, /had a name before/);
  // a wallet with a primary name: /held does not ask (the price is the fee anyway). /held answers are cached until a names log
  // names the address, so the stand-in logs the change the way the chain does
  st.fee[had.address.toLowerCase()] = 10n ** 21n;
  st.logs.push(transfer('extraone', ZERO, had.address, 3001));
  st.latest = 3001;
  assert.equal((await r.n.get('/held', new URLSearchParams({ address: had.address }))).relayFree, true);
  // the index far behind and the node's logs down: refused, never a guess
  const st3 = node({ latest: 900_000, logsDown: true });
  await refused(relay({ st: st3 }).n.apiCommit(await commitReq(r, '203.0.113.11')), 503, /cannot check this wallet/);
  // Testnet (wallet 0.10.12): off unless set
  const t = relay({ testnet: true, st: node({ latest: 3000, logs: st.logs }) });
  assert.equal((await t.n.get('', new URLSearchParams())).relay.oneFreePerWallet, false);
  await t.n.apiCommit(await commitReq(t, '203.0.113.12', had));
});

test('OYS-1161: relayed registrations per connection per 7 days and per day', async () => {
  const r = relay({ env: { NAMES_RELAY_REG_WEEK_PER_IP: '1', NAMES_RELAY_PER_IP: '50' } });
  await r.n.apiRelay(await registerReq(r, '203.0.113.20', 'weekone1'));
  await refused(r.n.apiRelay(await registerReq(r, '203.0.113.20', 'weektwo2')), 429, /registered 1 names through the free relay in the last 7 days/);
  await refused(r.n.apiCommit(await commitReq(r, '203.0.113.20')), 429, /last 7 days/);
  // a registration that reverted does not count
  r.db.exec('UPDATE names_relay SET status = 0');
  await r.n.apiRelay(await registerReq(r, '203.0.113.20', 'weekthr3'));
  const d = relay({ env: { NAMES_RELAY_REG_DAILY: '1' } });
  await d.n.apiRelay(await registerReq(d, '203.0.113.21', 'dayone11'));
  await refused(d.n.apiRelay(await registerReq(d, '203.0.113.22', 'daytwo22')), 503, /as many names as it does in a day/);
  // 0: no such limit
  const z = relay({ env: { NAMES_RELAY_REG_WEEK_PER_IP: '0', NAMES_RELAY_REG_DAILY: '0' } });
  for (let i = 0; i < 4; i++) await z.n.apiRelay(await registerReq(z, '203.0.113.23', `zeroname${i}`));
});

test('OYS-1188: a revert counts at once; a wallet with 2 and a connection with 3 reverts wait a day; one request per name at a time', async () => {
  const r = relay({ testnet: true });
  const w = privateKeyToAccount(generatePrivateKey());
  await r.n.apiRelay(releaseReq('revone11', w, '203.0.113.30'));
  r.st.receipts[r.st.sent[0]] = REVERT;
  await r.n.apiRelay(releaseReq('revtwo22', w, '203.0.113.31'));
  r.st.receipts[r.st.sent[1]] = REVERT;
  await refused(r.n.apiRelay(releaseReq('revthr33', w, '203.0.113.32')), 429, /Two requests of this wallet failed/);
  assert.deepEqual(r.db.prepare('SELECT status FROM names_relay ORDER BY id').all().map((x) => x.status), [0, 0], 'settled without the reconcile');
  // a connection: three reverts of three wallets, the fourth request of that connection waits
  const c = relay({ testnet: true, env: { NAMES_RELAY_PER_IP: '50' } });
  for (let i = 0; i < 3; i++) {
    await c.n.apiRelay(releaseReq(`ipname${i}x`, privateKeyToAccount(generatePrivateKey()), '203.0.113.40'));
    c.st.receipts[c.st.sent[i]] = REVERT;
  }
  c.db.exec('UPDATE names_relay SET at = at - 60');
  await c.n.reconcile();
  await refused(c.n.apiRelay(releaseReq('ipname9x', privateKeyToAccount(generatePrivateKey()), '203.0.113.40')), 429, /failed on the chain 3 times/);
  // one name: a second request by another wallet waits while the first is on its way
  const m = relay({ testnet: true });
  await m.n.apiRelay(releaseReq('onename1', privateKeyToAccount(generatePrivateKey()), '203.0.113.50'));
  await refused(m.n.apiRelay(releaseReq('onename1', privateKeyToAccount(generatePrivateKey()), '203.0.113.51')), 429, /request for this name is still on its way/);
  m.st.receipts[m.st.sent[0]] = { status: '0x1', gasUsed: toHex(40_000n), effectiveGasPrice: toHex(GWEI) };
  await m.n.apiRelay(releaseReq('onename1', privateKeyToAccount(generatePrivateKey()), '203.0.113.51'));
  assert.equal(m.st.sent.length, 2);
});

test('OYS-1175 b: /held reads past a window of stale tokens and puts the primary name first', async () => {
  const st = node();
  const o = '0x' + '61'.repeat(20);
  const toks = [];
  for (let i = 0; i < 130; i++) toks.push({ name: `stale${String(i).padStart(3, '0')}`, expiry: 1n, held: false });
  for (let i = 0; i < 7; i++) toks.push({ name: `live${String(i).padStart(4, '0')}`, expiry: 2n ** 64n - 1n, held: true });
  st.tokens[o] = toks;
  st.primary[o] = ['live0006', 2n ** 64n - 1n];
  const h = await relay({ st }).n.get('/held', new URLSearchParams({ address: o }));
  assert.equal(h.total, 137);
  assert.equal(h.names.length, 7);
  assert.equal(h.names[0].name, 'live0006');
  assert.equal(h.names[0].primary, true);
  assert.equal(h.more, false);
});

test('round 3: the Names page shows the warnings and registers itself when the relay gives no second name', () => {
  const vue = fs.readFileSync(path.join(HERE, '..', 'web', 'src', 'pages', 'Names.vue'), 'utf8');
  assert.match(vue, /names-lookalikes/);
  assert.match(vue, /names-new-holder/);
  assert.match(vue, /relayFree === false/);
  assert.match(vue, /buy\(n, owner, true\)/);
});

test('NR3-08/07: the relay asks for at most 24 bits of reservation work and gives its day and clock', async () => {
  const m = relay({ env: { NAMES_RELAY_COMMIT_BITS: '32' } });
  const i = await m.n.get('', new URLSearchParams());
  assert.equal(i.relay.commitWork.bits, 24);
  assert.equal(i.relay.commitWork.utcDay, Math.floor(nowS() / 86400));
  assert.ok(Math.abs(i.relay.serverTime - nowS()) <= 2);
  const t = await relay({ env: { NAMES_RELAY_COMMIT_BITS: '18' } }).n.get('', new URLSearchParams());
  assert.equal(t.relay.commitWork.bits, 18);
});

test('NR3-01/04/06/07: the Names page notes Mainnet wallets, asks before paying to keep a name, waits two blocks, uses the relay day', () => {
  const vue = fs.readFileSync(path.join(HERE, '..', 'web', 'src', 'pages', 'Names.vue'), 'utf8');
  assert.match(vue, /names-mainnet-wallet/);
  assert.match(vue, /not for the names contract of this network/);
  assert.match(vue, /verAtLeast\(k\.version, '0\.10\.15'\)/);
  assert.match(vue, /MAINNET_ID = 69797/);
  assert.doesNotMatch(vue, /F[i]refox/);
  // a 409 never sends anything from the wallet by itself (it asks before the fee is paid once)
  const renew = vue.slice(vue.indexOf('async function renew('), vue.indexOf('function askKeep('));
  assert.ok(renew.length > 200);
  const on409 = renew.slice(renew.indexOf('e.status !== 409'));
  assert.ok(on409.length > 50);
  assert.doesNotMatch(on409, /own\(owner, /);
  assert.doesNotMatch(on409, /makePermanent'/);
  assert.match(renew, /renewAsk\.value = \{/);
  assert.match(vue, /Keep \{\{ renewAsk\.name \}\}\?/);
  assert.match(vue, /@click="makePermanent">Make permanent for \{\{ price \}\}/);
  const reg = vue.slice(vue.indexOf('async function register('), vue.indexOf('async function buy('));
  assert.match(reg, /waitTwoBlocks\(crc\)/);
  assert.match(vue, /if \(i >= 2 \|\|/);
  assert.match(vue, /MAX_WORK_BITS = 24/);
  assert.match(vue, /bits: Math\.min\(MAX_WORK_BITS, Number\(w\.bits\)\), day,/);
  assert.match(vue, /const deadline = nowSec\(\) \+ 3600;/);
  assert.doesNotMatch(vue, /Math\.floor\(Date\.now\(\) \/ 1000\) \+ 3600/);
  const md = fs.readFileSync(path.join(HERE, '..', 'web', 'src', 'appdocs', 'names.md'), 'utf8');
  assert.match(md, /On Mainnet, OysBio Wallet releases before 0\.10\.15 do not sign Names requests/);
  assert.match(md, /1,000 \{\{SYMBOL\}\} once\*\* to make it permanent/);
});

test('a node that fails is not called a refusal of the chain', async () => {
  const r = relay(), { st } = r;
  const go = async () => r.n.apiCommit(await commitReq(r, '203.0.113.40'));
  st.gasFails = 'fetch failed';
  await refused(go(), 503, /node is slow/);
  st.gasFails = 'execution reverted';
  await refused(go(), 400, /chain refused/);
  st.gasFails = null;
  await go();
  assert.equal(st.sent.length, 1);
});
