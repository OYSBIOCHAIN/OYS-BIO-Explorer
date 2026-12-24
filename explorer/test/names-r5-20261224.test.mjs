// Round 5 of 24 Dec 2026, OYS-1172: the name buy guard (contracts/src/OysBioNameBuyGuard.sol) in the explorer. /api/names
// and /api/names/kind name the guard of the network only when contracts.OysBioNameBuyGuard is bound to this Names contract
// and to the registry's market; the pages pin its address per chain (recomputed here from the artifact, since it is a
// deterministic deployment) and buy a listed name through it with the mintBlock the buyer was shown; the checkout compares
// the mintBlock in its second read as well. The guard itself, on a real node, is in contracts/test/name-buy-guard.test.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { FUNDS, fundsMismatch } from '../web/src/lib/pins.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { decodeFunctionData, encodeFunctionResult, encodeAbiParameters, getContractAddress, parseAbi, toHex } = require('viem');
const { privateKeyToAccount, generatePrivateKey } = require('viem/accounts');
const { createNames } = require('../lib/names-relay.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const src = (p) => fs.readFileSync(path.join(HERE, '..', p), 'utf8');
const reg = (net) => JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', net, 'contracts.json'), 'utf8'));

const NAMES = '0x' + '6b'.repeat(20);
const MARKET = '0x' + '7c'.repeat(20);
const GUARD = '0x' + '8d'.repeat(20);
const ABI = parseAbi([
  'function difficulty() view returns (uint8)', 'function period() view returns (uint64)', 'function grace() view returns (uint64)',
  'function fee() view returns (uint256)', 'function feeVault() view returns (address)', 'function VERSION() view returns (string)',
  'function statusOf(string name) view returns (uint8 status, address owner, uint64 expiry, string conflict)',
  'function registrant(bytes32 key) view returns (address)', 'function mintBlock(bytes32 key) view returns (uint64)',
  'function freeRenewalFrom(address owner) view returns (uint64)',
]);
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
const httpError = (status, message) => Object.assign(new Error(message), { status });

function relay(registry, version = '1.6.0') {
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 300 * 86400);
  const rpc = async (method, params = []) => {
    if (method === 'eth_call') {
      const { functionName } = decodeFunctionData({ abi: ABI, data: params[0].data });
      const v = {
        difficulty: 8, period: 86400n * 365n, grace: 86400n * 30n, fee: 10n ** 21n, feeVault: '0x' + '11'.repeat(20), VERSION: version,
        statusOf: [3, '0x' + '33'.repeat(20), expiry, ''], registrant: '0x' + '33'.repeat(20), mintBlock: 9876n, freeRenewalFrom: 0n,
      }[functionName];
      return encodeFunctionResult({ abi: ABI, functionName, result: v });
    }
    if (method === 'eth_getBalance') return toHex(10n ** 18n);
    if (method === 'eth_blockNumber') return toHex(5000);
    if (method === 'eth_getLogs') return [];
    if (method === 'eth_gasPrice') return toHex(10n ** 9n);
    if (method === 'eth_getTransactionCount') return toHex(0);
    if (method === 'eth_getBlockByNumber') return { number: params[0], timestamp: toHex(Math.floor(Date.now() / 1000)) };
    if (method === 'eth_getTransactionReceipt') return null;
    if (method === 'oys_pqAccount') return null;
    throw new Error(`stand-in: ${method}`);
  };
  const network = { name: 'testnet', testnet: true, chainId: 69798, symbol: 'OYS' };
  return createNames({
    NETWORK: network.name, network, ROOT: os.tmpdir(), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'names-r5-')), db: new DatabaseSync(':memory:'), rpc,
    systemContracts: () => registry, envFor: () => undefined, httpError,
    rateLimit: () => {}, readJson: async (r) => r.body, clientIp: (r) => r.ip, log: () => {}, relayAccount: privateKeyToAccount(generatePrivateKey()),
  });
}
const registry = (guard = {}, market = MARKET) => ({
  contracts: { OysBioNames: { address: NAMES, block: 1 }, ...(guard ? { OysBioNameBuyGuard: { address: GUARD, version: '1.0.0', names: NAMES, market: MARKET, ...guard } } : {}) },
  ...(market ? { market: { address: market } } : {}),
});

test('OYS-1172: /api/names and /kind name the buy guard only when it is bound to this Names contract and the market', async () => {
  const want = { address: GUARD, market: MARKET, version: '1.0.0' };
  const ok = relay(registry());
  assert.deepEqual((await ok.get('', new URLSearchParams())).buyGuard, want);
  const k = await ok.get('/kind', new URLSearchParams({ name: 'guarded01' }));
  assert.deepEqual([k.buyGuard, k.mintBlock, k.kind], [want, 9876, 'Free']);
  // upper-case addresses in the registry are the same contracts
  assert.deepEqual((await relay(registry({ address: GUARD.toUpperCase().replace('0X', '0x'), names: NAMES.toUpperCase().replace('0X', '0x') })).get('', new URLSearchParams())).buyGuard, want);
  // no guard, a guard of another Names contract or of another market, a registry without a market, a broken address, an
  // older Names contract: none named, so the pages buy from the market directly as before
  for (const [why, r, v] of [
    ['no entry', registry(null)],
    ['other names', registry({ names: '0x' + '99'.repeat(20) })],
    ['other market', registry({ market: '0x' + '98'.repeat(20) })],
    ['registry market moved', registry({}, '0x' + '97'.repeat(20))],
    ['no market', registry({}, null)],
    ['bad address', registry({ address: '0x1234' })],
    ['1.5.0', registry(), '1.5.0'],
  ]) {
    assert.equal((await relay(r, v).get('', new URLSearchParams())).buyGuard, null, why);
  }
  assert.equal((await relay(registry({ names: '0x' + '99'.repeat(20) })).get('/kind', new URLSearchParams({ name: 'guarded01' }))).buyGuard, null);
});

test('OYS-1172: the pinned guard of each chain is the deterministic address for its Names and market, and the registry entry once deployed', { skip: !fs.existsSync(path.join(ROOT, 'contracts', 'artifacts', 'OysBioNameBuyGuard.json')) && 'needs contracts/ of the full repository' }, () => {
  const art = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'artifacts', 'OysBioNameBuyGuard.json'), 'utf8'));
  const srcSha = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'contracts', art.sourceName))).digest('hex');
  assert.equal(art.sourceSha256, srcSha, 'the artifact is built from the current source');
  for (const net of ['mainnet', 'testnet']) {
    const r = reg(net);
    const names = r.contracts.OysBioNames.address;
    const market = r.market.address;
    const init = art.bytecode + encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [names, market]).slice(2);
    const addr = getContractAddress({ opcode: 'CREATE2', from: '0x4e59b44847b379578588920cA78FbF26c0B4956C', salt: '0x' + '00'.repeat(32), bytecode: init }).toLowerCase();
    assert.equal(FUNDS[Number(r.chainId)].nameBuyGuard, addr, `${net} pin`);
    const e = r.contracts.OysBioNameBuyGuard;
    if (e) {
      assert.deepEqual([e.address, e.names, e.market, e.version, e.sourceSha256], [addr, names.toLowerCase(), market.toLowerCase(), '1.0.0', art.sourceSha256], `${net} registry entry`);
    }
  }
  assert.ok(reg('testnet').contracts.OysBioNameBuyGuard, 'deployed on the Testnet');
  assert.notEqual(FUNDS[69797].nameBuyGuard, FUNDS[69798].nameBuyGuard);
  assert.equal(fundsMismatch(69798, 'nameBuyGuard', FUNDS[69798].nameBuyGuard), null);
  assert.match(fundsMismatch(69798, 'nameBuyGuard', FUNDS[69797].nameBuyGuard), /another name buy guard contract than this page knows/);
  assert.match(fundsMismatch(69797, 'nameBuyGuard', '0x' + '12'.repeat(20)), /another name buy guard contract/);
});

test('OYS-1172: the pages buy a name through the pinned guard with the mintBlock shown, and compare it before buying', () => {
  const lib = src('web/src/nft/lib.js');
  const buy = lib.slice(lib.indexOf('export async function buy(')).split('\nexport ')[0];
  assert.match(buy, /await pinnedMarket\(marketAddr\);/);
  // round 6 (NEW-services-01): the guard is decided from the pinned Names contract and guard as well (nft/name-guard.js)
  assert.match(buy, /const guard = await pinnedNameGuard\(marketAddr, item\.collection\);/);
  assert.match(buy, /functionName: 'buy', args: \[BigInt\(item\.tokenId\), BigInt\(e\.mintBlock\), !!e\.permanent\]/);
  assert.ok(buy.indexOf('pinnedNameGuard') < buy.indexOf('send(guard'), 'the guard is checked before anything is sent');
  const pin = lib.slice(lib.indexOf('export async function pinnedNameGuard(')).split('\nexport ')[0];
  assert.match(pin, /nameBuyPlan\(\(await network\(\)\)\.chainId, collection, namesInfo, marketAddr\)/);
  assert.match(pin, /if \(plan\.refuse\) throw new Error\(plan\.refuse\);/);
  const ng = src('web/src/nft/name-guard.js');
  assert.match(ng, /fundsMismatch\(chainId, 'nameBuyGuard', s\.buyGuard, funds\)/);
  assert.match(ng, /if \(lc\(s\.buyGuardMarket\) !== lc\(market\)\)/);
  assert.match(lib, /if \(\/NameChanged\/\.test\(m\)\)/);
  const nb = src('web/src/nft/components/NBuy.vue');
  assert.match(nb, /String\(now\.mintBlock\) !== String\(kind\.value\.mintBlock\)/);
  assert.match(nb, /\{ mintBlock: kind\.value\.mintBlock, permanent: !!kind\.value\.permanent \}/);
  assert.match(nb, /await buy\(props\.market, props\.item, \(s\) => \(step\.value = s\), expect\)/);
  assert.match(nb, /data-test="n-name-guard"/);
  const mk = src('web/src/pages/Market.vue');
  assert.match(mk, /import \{ pinnedMarket, buy as buyItem, isNamesContract, loadNamesContract, nameOfToken \} from '\.\.\/nft\/lib\.js';/);
  assert.match(mk, /txHash\.value = await buyItem\(info\.value\.address, l, \(\) => \{\}, expect\);/);
  assert.doesNotMatch(mk, /functionName: 'buy'/);
  const on = src('web/src/lib/oys-names.js');
  assert.match(on, /namesInfo\.buyGuard = \(c && guard && guard\.address\) \|\| ''/);
  for (const t of [nb, mk, lib, src('lib/names-relay.js')]) assert.doesNotMatch(t, /\bN[E]AR\b|quantum-[s]afe|F[i]refox|\bE[d]ge\b|\bd[r]aft\b|\bO[B]C\b/);
});
