// The explorer's mining module: off on mainnet, and on a real OysBio node the relayer submits a
// solution found by the mining core, the reward reaches the miner minus the relay fee, the stats and
// leaderboard show it, and bad, replayed, stale or redirected solutions are refused before any gas.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { keccak256, concat, bytesToHex, parseEther, formatEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain } from '../../contracts/test/devchain.mjs';
import { createSearch } from '../web/src/lib/mining-core.js';

const require = createRequire(import.meta.url);
const { createMining } = require('../lib/mining.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ART = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'contracts', 'artifacts', `${n}.json`), 'utf8'));
const M = ART('OysBioMining');
const SHOP = ART('OysBioBoosterShop');
const TOKEN = ART('MockERC20');
const TWO256 = 1n << 256n;
const httpError = (status, message) => Object.assign(new Error(message), { status });

function make({ testnet, env = {}, registry = null, rpc, root = path.join(os.tmpdir(), 'oys-mining-none') }) {
  const calls = [];
  const m = createMining({
    NETWORK: testnet ? 'testnet' : 'mainnet', network: { name: 'x', symbol: 'tOYS', chainId: rpc ? 69789 : 1, testnet, blockPeriodSeconds: 3 }, ROOT: root,
    rpc: rpc || (async (method) => {
      calls.push(method);
      throw new Error('no node in this test');
    }),
    systemContracts: () => registry, envFor: (name) => env[name] || '', httpError, rateLimit: () => {},
    readJson: async (req) => req.body, clientIp: (req) => req.ip || '127.0.0.1', log: () => {},
  });
  return { m, calls };
}

test('Mainnet: mining stays off, whatever the registry says; nothing asks the node', async () => {
  const { m, calls } = make({ testnet: false, registry: { mining: { address: '0x' + '11'.repeat(20), deployBlock: 1 } } });
  assert.equal(m.enabled, false);
  const info = await m.apiInfo();
  assert.equal(info.enabled, false);
  assert.match(info.reason, /testnet only/);
  await assert.rejects(m.apiSubmit({ body: {} }), (e) => e.status === 404);
  await assert.rejects(m.apiAccount('0x' + '11'.repeat(20)), (e) => e.status === 404);
  assert.equal(m.metrics(), null);
  assert.equal(m.relayer, null);
  assert.deepEqual(calls, []);
});

test('Testnet without a deployment, MINING=off, or a broken registry entry: reported, nothing called', async () => {
  for (const [env, registry, re] of [
    [{}, null, /not deployed/],
    [{ MINING: 'off' }, { mining: { address: '0x' + '11'.repeat(20), deployBlock: 1 } }, /switched off/],
    [{}, { mining: { address: '0x12', deployBlock: 1 } }, /not deployed/],
    [{}, { mining: { address: '0x' + '11'.repeat(20) } }, /not deployed/],
  ]) {
    const { m, calls } = make({ testnet: true, env, registry });
    assert.match((await m.apiInfo()).reason, re);
    assert.deepEqual(calls, []);
  }
});

function keystore(privateKey, password) {
  const salt = crypto.randomBytes(32);
  const dk = crypto.pbkdf2Sync(Buffer.from(password), salt, 2, 32, 'sha256');
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv);
  const ct = Buffer.concat([c.update(Buffer.from(privateKey.slice(2), 'hex')), c.final()]);
  const mac = keccak256(concat([bytesToHex(dk.subarray(16, 32)), bytesToHex(ct)])).slice(2);
  return JSON.stringify({
    address: privateKeyToAccount(privateKey).address.slice(2).toLowerCase(), version: 3, id: crypto.randomUUID(),
    crypto: { cipher: 'aes-128-ctr', ciphertext: ct.toString('hex'), cipherparams: { iv: iv.toString('hex') }, kdf: 'pbkdf2', kdfparams: { c: 2, dklen: 32, prf: 'hmac-sha256', salt: salt.toString('hex') }, mac },
  });
}

let C;
let S;
let G;
let root;
let mining;
let address;
let relayer;
let shop;
let usd;
const PER_IP = 6;

before(async () => {
  C = await startChain({ port: 32797, accounts: 3 });
  [S, G] = C.wallets;
  const hash = await S.deployContract({
    abi: M.abi, bytecode: M.bytecode, value: parseEther('100'),
    args: [S.account.address, G.account.address, { startBlock: 0n, epochBlocks: 100n, targetPerEpoch: 50n, maxPerEpoch: 100n, initialTarget: TWO256 / 512n, maxTarget: TWO256 / 16n, baseReward: parseEther('1.5'), durationEpochs: 3000n, maxRelayFeeBps: 1000n, maxBoostBps: 30000n, freeDailyCap: 0n }],
  });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  address = r.contractAddress.toLowerCase();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-mining-'));
  const key = generatePrivateKey();
  relayer = privateKeyToAccount(key).address;
  const dir = path.join(root, 'keys', 'testnet', 'mining-relayer');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'password.txt'), 'pw');
  fs.writeFileSync(path.join(dir, `UTC--test--${relayer.slice(2).toLowerCase()}`), keystore(key, 'pw'));
  const fund = await S.sendTransaction({ to: relayer, value: parseEther('5') });
  await C.pub.waitForTransactionReceipt({ hash: fund });
  let id = 0;
  const rpc = async (method, params = []) => {
    const res = await fetch(C.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const j = await res.json();
    if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { code: j.error.code, data: j.error.data });
    return j.result;
  };
  const w = async (h) => assert.equal((await C.pub.waitForTransactionReceipt({ hash: h })).status, 'success');
  let h = await S.deployContract({ abi: TOKEN.abi, bytecode: TOKEN.bytecode, args: ['Test USD', 'tUSD', 6] });
  usd = (await C.pub.waitForTransactionReceipt({ hash: h })).contractAddress;
  h = await S.deployContract({ abi: SHOP.abi, bytecode: SHOP.bytecode, args: [address, usd, S.account.address, S.account.address, G.account.address] });
  shop = (await C.pub.waitForTransactionReceipt({ hash: h })).contractAddress;
  await w(await S.writeContract({ address, abi: M.abi, functionName: 'setBooster', args: [shop] }));
  await w(await S.writeContract({ address: shop, abi: SHOP.abi, functionName: 'addTier', args: [100_000000n, 11000, 864000n] }));
  await w(await S.writeContract({ address: shop, abi: SHOP.abi, functionName: 'addTier', args: [1000_000000n, 15000, 864000n] }));
  mining = make({ testnet: true, root, rpc, env: { MINING_RELAY_PER_IP: String(PER_IP) }, registry: { mining: { address, deployBlock: Number(r.blockNumber), boosterShop: { address: shop.toLowerCase(), paymentSymbol: 'tUSD', paymentDecimals: 6 } } } }).m;
});
after(async () => {
  if (C) await C.stop();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

const hex = (n) => '0x' + crypto.randomBytes(n).toString('hex');
function find(info, beneficiary, { feeRecipient = info.relayer.address, feeBps = info.relayer.feeBps } = {}) {
  const s = createSearch({ challenge: info.work.challenge, beneficiary, feeRecipient, feeBps, target: BigInt(info.work.target), prefix: hex(24) });
  for (;;) {
    const f = s.run(4096);
    if (f.length) return { epoch: info.work.epoch, beneficiary, feeRecipient, feeBps, nonce: f[0].nonce };
  }
}
const waitTx = (hash) => C.pub.waitForTransactionReceipt({ hash });

test('the relayer submits a solution: the miner is paid minus the relay fee, and the explorer shows it', async () => {
  assert.equal(mining.relayer, relayer);
  const info = await mining.apiInfo();
  assert.equal(info.enabled, true);
  assert.equal(info.relayer.address, relayer);
  assert.equal(info.relayer.feeBps, 200);
  assert.equal(info.work.reward, '1.5');
  assert.equal(info.params.solutionsPerDay, 50 * (86400 / 300));
  assert.equal(info.pool.totalSolutions, 0);
  const B = privateKeyToAccount(generatePrivateKey()).address;
  const res = await mining.apiSubmit({ body: find(info, B), ip: '10.0.0.1' });
  assert.equal(res.ok, true);
  const r = await waitTx(res.txHash);
  assert.equal(r.status, 'success');
  assert.equal(formatEther(await C.pub.getBalance({ address: B })), '1.47', '1.5 minus 2%');
  const again = await mining.apiInfo();
  assert.equal(again.pool.totalSolutions, 1);
  assert.equal(again.stats.solutions24h, 1);
  assert.equal(again.stats.miners24h, 1);
  assert.ok(again.stats.hashrate > 0);
  const recent = await mining.apiRecent();
  assert.equal(recent.items[0].beneficiary, B.toLowerCase());
  assert.equal(recent.items[0].relayed, true);
  assert.equal(recent.leaders[0].address, B.toLowerCase());
  assert.equal(recent.leaders[0].share, 1);
  const acc = await mining.apiAccount(B);
  assert.equal(acc.mined, '1.47');
  assert.equal(acc.solutions, 1);
  const metrics = mining.metrics();
  assert.equal(metrics.relayed, 1);
  assert.equal(metrics.solutions24h, 1);
});

test('two solutions sent back to back both go through (relayer nonce kept locally)', async () => {
  const info = await mining.apiInfo();
  const B = privateKeyToAccount(generatePrivateKey()).address;
  const a = find(info, B);
  let b = find(info, B);
  while (b.nonce === a.nonce) b = find(info, B);
  const [ra, rb] = await Promise.all([mining.apiSubmit({ body: a, ip: '10.0.0.2' }), mining.apiSubmit({ body: b, ip: '10.0.0.2' })]);
  const [xa, xb] = await Promise.all([waitTx(ra.txHash), waitTx(rb.txHash)]);
  assert.equal(xa.status, 'success');
  assert.equal(xb.status, 'success');
  assert.equal((await mining.apiAccount(B)).solutions, 2);
});

test('refused before sending: wrong relayer or fee, redirected reward, replay, stale epoch, bad input', async () => {
  const info = await mining.apiInfo();
  const B = privateKeyToAccount(generatePrivateKey()).address;
  const sol = find(info, B);
  await assert.rejects(mining.apiSubmit({ body: { ...sol, feeBps: 100 } }), (e) => e.status === 400 && /fee/.test(e.message));
  await assert.rejects(mining.apiSubmit({ body: { ...sol, feeRecipient: B } }), (e) => e.status === 400);
  await assert.rejects(mining.apiSubmit({ body: { ...sol, beneficiary: S.account.address } }), (e) => e.status === 400 && /not below the target/.test(e.message));
  await assert.rejects(mining.apiSubmit({ body: { ...sol, epoch: info.work.epoch + 5 } }), (e) => e.status === 409);
  await assert.rejects(mining.apiSubmit({ body: { ...sol, beneficiary: '0x' + '0'.repeat(40) } }), (e) => e.status === 400);
  await assert.rejects(mining.apiSubmit({ body: { ...sol, nonce: 'x' } }), (e) => e.status === 400);
  const ok = await mining.apiSubmit({ body: sol, ip: '10.0.0.3' });
  await waitTx(ok.txHash);
  await assert.rejects(mining.apiSubmit({ body: sol, ip: '10.0.0.3' }), (e) => e.status === 409 && /already paid/.test(e.message));
});

test('a paused contract is refused in simulation (no gas spent); one connection is limited per hour', async () => {
  const before = await C.pub.getTransactionCount({ address: relayer });
  const p = await G.writeContract({ address, abi: M.abi, functionName: 'pause' });
  await waitTx(p);
  const info = await mining.apiInfo();
  const B = privateKeyToAccount(generatePrivateKey()).address;
  await assert.rejects(mining.apiSubmit({ body: find(info, B), ip: '10.0.0.4' }), (e) => e.status === 503 && /paused/.test(e.message));
  assert.equal(await C.pub.getTransactionCount({ address: relayer }), before, 'nothing was sent');
  const u = await S.writeContract({ address, abi: M.abi, functionName: 'unpause' });
  await waitTx(u);
  const fresh = await mining.apiInfo();
  let last;
  for (let i = 0; i < PER_IP; i++) last = await mining.apiSubmit({ body: find(fresh, B), ip: '10.0.0.5' });
  await waitTx(last.txHash);
  await assert.rejects(mining.apiSubmit({ body: find(fresh, B), ip: '10.0.0.5' }), (e) => e.status === 429);
});

test('a booster bought in the shop shows up and the relayed reward is multiplied', async () => {
  const info = await mining.apiInfo();
  assert.equal(info.shop.address, shop.toLowerCase());
  assert.deepEqual(info.shop.tiers.map((t) => [t.price, t.boostBps, t.days, t.active]), [[100, 11000, 30, true], [1000, 15000, 30, true]]);
  const B = privateKeyToAccount(generatePrivateKey()).address;
  const w = async (h) => assert.equal((await C.pub.waitForTransactionReceipt({ hash: h })).status, 'success');
  await w(await S.writeContract({ address: usd, abi: TOKEN.abi, functionName: 'mint', args: [S.account.address, 1000_000000n] }));
  await w(await S.writeContract({ address: usd, abi: TOKEN.abi, functionName: 'approve', args: [shop, 1000_000000n] }));
  await w(await S.writeContract({ address: shop, abi: SHOP.abi, functionName: 'buy', args: [1n, B] }));
  const acc = await mining.apiAccount(B);
  assert.equal(acc.boost.bps, 15000);
  assert.ok(acc.boost.secondsLeft > 29 * 86400);
  const res = await mining.apiSubmit({ body: find(await mining.apiInfo(), B), ip: '10.0.0.9' });
  assert.equal(res.boostBps, 15000);
  assert.equal(res.reward, '2.25');
  await waitTx(res.txHash);
  assert.equal(formatEther(await C.pub.getBalance({ address: B })), '2.205', '1.5 x 1.5 minus 2%');
  const recent = await mining.apiRecent();
  assert.equal(recent.items[0].boostBps, 15000);
});

test('Mainnet before Network Launch: deployed with a future start block, the page reports when it starts', async () => {
  const head = await C.pub.getBlockNumber();
  const hash = await S.deployContract({
    abi: M.abi, bytecode: M.bytecode,
    args: [S.account.address, G.account.address, { startBlock: head + 5000n, epochBlocks: 100n, targetPerEpoch: 25n, maxPerEpoch: 50n, initialTarget: TWO256 / 512n, maxTarget: TWO256 / 16n, baseReward: parseEther('0.5'), durationEpochs: 3000n, maxRelayFeeBps: 1000n, maxBoostBps: 30000n, freeDailyCap: 0n }],
  });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  let id = 0;
  const rpc = async (method, params = []) => {
    const res = await fetch(C.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const j = await res.json();
    if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { code: j.error.code, data: j.error.data });
    return j.result;
  };
  const { m } = make({ testnet: false, rpc, env: { MINING: 'on' }, registry: { mining: { address: r.contractAddress.toLowerCase(), deployBlock: Number(r.blockNumber), startEstimate: '2027-07-01T00:00:00.000Z' } } });
  assert.equal(m.enabled, true);
  const info = await m.apiInfo();
  assert.equal(info.enabled, true);
  assert.equal(info.notStarted, true);
  assert.equal(info.startBlock, Number(head + 5000n));
  assert.ok(info.startsInSeconds > 0);
  assert.equal(info.startEstimate, '2027-07-01T00:00:00.000Z');
  assert.equal(info.params.rewardPerDay, 3600, '25 solutions per 300 s round, 0.5 each = 3,600 a day');
  assert.equal(info.pool.balance, '0');
  assert.equal(m.metrics(), null, 'no mining metrics before the start (and no crash of the metrics endpoint)');
});

test('free mining limit (mining 1.2.0): the API shows it and the relayer refuses the next solution of a capped address', async () => {
  const hash = await S.deployContract({
    abi: M.abi, bytecode: M.bytecode, value: parseEther('100'),
    args: [S.account.address, G.account.address, { startBlock: 0n, epochBlocks: 100n, targetPerEpoch: 50n, maxPerEpoch: 100n, initialTarget: TWO256 / 512n, maxTarget: TWO256 / 16n, baseReward: parseEther('1.5'), durationEpochs: 3000n, maxRelayFeeBps: 1000n, maxBoostBps: 30000n, freeDailyCap: parseEther('1.5') }],
  });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  let id = 0;
  const rpc = async (method, params = []) => {
    const res = await fetch(C.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const j = await res.json();
    if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { code: j.error.code, data: j.error.data });
    return j.result;
  };
  const { m } = make({ testnet: true, root, rpc, registry: { mining: { address: r.contractAddress.toLowerCase(), deployBlock: Number(r.blockNumber) } } });
  const info = await m.apiInfo();
  assert.equal(info.params.freeDailyCap, '1.5');
  const B = privateKeyToAccount(generatePrivateKey()).address;
  const res = await m.apiSubmit({ body: find(info, B), ip: '10.0.0.9' });
  assert.equal((await waitTx(res.txHash)).status, 'success');
  assert.equal((await m.apiAccount(B)).freeLeftToday, '0');
  await assert.rejects(m.apiSubmit({ body: find(await m.apiInfo(), B), ip: '10.0.0.9' }), (e) => e.status === 429 && /free mining limit/.test(e.message));
  // Two solutions found back to back: the relayer counts the first while it is not mined yet and does not
  // send the second (which would fail on chain and cost the relayer gas).
  const D = privateKeyToAccount(generatePrivateKey()).address;
  const i2 = await m.apiInfo();
  const both = await Promise.allSettled([m.apiSubmit({ body: find(i2, D), ip: '10.0.0.10' }), m.apiSubmit({ body: find(i2, D), ip: '10.0.0.10' })]);
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1);
  assert.ok(both.some((x) => x.status === 'rejected' && x.reason.status === 429 && /free mining limit/.test(x.reason.message)));
  await waitTx(both.find((x) => x.status === 'fulfilled').value.txHash);
});
