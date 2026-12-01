// The explorer's staking module: off on mainnet; on a real OysBio node it lists every registered
// validator with status, stake and rewards, checks signing keys against the signer set and flags a
// mismatch in the metrics.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain } from '../../contracts/test/devchain.mjs';

const require = createRequire(import.meta.url);
const { createStaking } = require('../lib/staking.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const K = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'contracts', 'artifacts', 'OysBioValidatorStaking.json'), 'utf8'));
const httpError = (status, message) => Object.assign(new Error(message), { status });

function make({ testnet, env = {}, registry = null, rpc, signers = null }) {
  const calls = [];
  const s = createStaking({
    NETWORK: testnet ? 'testnet' : 'mainnet', network: { name: 'x', symbol: 'tOYS', chainId: 1, testnet },
    rpc: rpc || (async (m) => {
      calls.push(m);
      throw new Error('no node');
    }),
    systemContracts: () => registry, envFor: (n) => env[n] || '', httpError, getSigners: async () => signers, log: () => {},
  });
  return { s, calls };
}

test('Mainnet: staking stays off whatever the registry says; testnet without a deployment or with STAKING=off is reported', async () => {
  const reg = { staking: { address: '0x' + '11'.repeat(20) } };
  const m = make({ testnet: false, registry: reg });
  assert.equal(m.s.enabled, false);
  assert.match((await m.s.apiInfo()).reason, /testnet only/);
  await assert.rejects(m.s.apiOperator('0x' + '22'.repeat(20)), (e) => e.status === 404);
  assert.equal(m.s.metrics(), null);
  assert.deepEqual(m.calls, []);
  assert.match((await make({ testnet: true }).s.apiInfo()).reason, /not deployed/);
  assert.match((await make({ testnet: true, env: { STAKING: 'off' }, registry: reg }).s.apiInfo()).reason, /switched off/);
});

let C;
let address;
const SIGNER_IN = privateKeyToAccount(generatePrivateKey()).address;
const SIGNER_OUT = privateKeyToAccount(generatePrivateKey()).address;
let rpc;

before(async () => {
  C = await startChain({ port: 32801, accounts: 4 });
  const [A, , V1, V2] = C.wallets;
  const w = async (h) => assert.equal((await C.pub.waitForTransactionReceipt({ hash: h })).status, 'success');
  const hash = await A.deployContract({ abi: K.abi, bytecode: K.bytecode, value: parseEther('5000'), args: [A.account.address, A.account.address, A.account.address, A.account.address, parseEther('1000'), 10n, 21n * 86400n, parseEther('1000'), [182n * 86400n, 365n * 86400n, 1095n * 86400n], [1500n, 1700n, 2000n]] });
  address = (await C.pub.waitForTransactionReceipt({ hash })).contractAddress;
  await w(await V1.writeContract({ address, abi: K.abi, functionName: 'register', args: [SIGNER_IN, 'Clinic A', 2n], value: parseEther('1500') }));
  await w(await V2.writeContract({ address, abi: K.abi, functionName: 'register', args: [SIGNER_OUT, 'Clinic B', 0n], value: parseEther('1000') }));
  await w(await A.writeContract({ address, abi: K.abi, functionName: 'activate', args: [V1.account.address] }));
  await w(await A.writeContract({ address, abi: K.abi, functionName: 'activate', args: [V2.account.address] }));
  let id = 0;
  rpc = async (method, params = []) => {
    const res = await fetch(C.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const j = await res.json();
    if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data });
    return j.result;
  };
});
after(async () => {
  if (C) await C.stop();
});

test('lists validators with status, stake and rewards, checks signing keys against the signer set, and flags a mismatch', async () => {
  const { s } = make({ testnet: true, rpc, signers: [SIGNER_IN.toLowerCase()], registry: { staking: { address } } });
  const info = await s.apiInfo();
  assert.equal(info.enabled, true);
  assert.equal(info.params.aprBps, 2000, 'highest term rate');
  assert.deepEqual(info.params.terms.map((t) => [t.days, t.aprBps]), [[182, 1500], [365, 1700], [1095, 2000]]);
  assert.equal(info.params.minStake, '1000');
  assert.equal(info.params.maxValidators, 10);
  assert.equal(info.params.unbondingDays, 21);
  assert.equal(info.totals.active, 2);
  assert.equal(info.totals.staked, '2500');
  assert.equal(info.pool.balance, '5000');
  assert.equal(info.pool.perYear, '350', '20% of 1,000 (cap) + 15% of 1,000');
  assert.ok(info.pool.coverageYears > 14.2 && info.pool.coverageYears <= 14.29);
  assert.equal(info.params.rewardCap, '1000');
  assert.equal(info.params.maxYearlyRewards, '2000');
  const a = info.validators.find((v) => v.name === 'Clinic A');
  const b = info.validators.find((v) => v.name === 'Clinic B');
  assert.equal(a.status, 'Active');
  assert.equal(a.inSignerSet, true);
  assert.equal(b.inSignerSet, false);
  assert.equal(a.stake, '1500');
  assert.equal(a.term, 2);
  assert.equal(a.aprBps, 2000);
  assert.equal(a.termDays, 1095);
  assert.ok(a.lockUntil > Date.now() / 1000 + 1094 * 86400);
  assert.equal(b.aprBps, 1500);
  const one = await s.apiOperator(a.operator);
  assert.equal(one.signer, SIGNER_IN.toLowerCase());
  const m = s.metrics();
  assert.equal(m.active, 2);
  assert.equal(m.signerMismatch, 1, 'Clinic B is active but its key is not sealing');
  await assert.rejects(s.apiOperator('0x12'), (e) => e.status === 400);
});
