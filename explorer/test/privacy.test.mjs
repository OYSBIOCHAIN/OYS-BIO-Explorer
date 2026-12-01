import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createPrivacy } = require('../lib/privacy.js');

const httpError = (status, message) => Object.assign(new Error(message), { status });
function make({ testnet, env = {}, registry = null }) {
  const calls = [];
  const p = createPrivacy({
    NETWORK: testnet ? 'testnet' : 'mainnet', network: { name: 'x', symbol: 'OYS', chainId: 1, testnet }, ROOT: path.join(os.tmpdir(), 'oys-privacy-none'), DATA_DIR: path.join(os.tmpdir(), 'oys-privacy-none', 'data'),
    rpc: async (m) => {
      calls.push(m);
      throw new Error('no node in this test');
    },
    systemContracts: () => registry, envFor: (name) => env[name] || '', httpError, rateLimit: () => {}, readJson: async () => ({}), clientIp: () => '127.0.0.1', log: () => {},
  });
  return { p, calls };
}

test('Mainnet: private transactions stay off, whatever the registry says', async () => {
  const { p, calls } = make({ testnet: false, registry: { privacy: { entrypoint: '0x' + '11'.repeat(20), pool: '0x' + '22'.repeat(20), deployBlock: 1 } } });
  assert.equal(p.enabled, false);
  const info = await p.apiInfo();
  assert.equal(info.available, false);
  assert.match(info.reason, /testnet only/);
  await assert.rejects(p.apiEvents(), (e) => e.status === 404);
  await assert.rejects(p.apiSet(), (e) => e.status === 404);
  await assert.rejects(p.apiRelay({}), (e) => e.status === 404);
  assert.equal(p.metrics(), null);
  assert.equal(p.relayer, null);
  assert.equal(p.postman, null);
  p.start();
  p.stop();
  assert.deepEqual(calls, [], 'the chain node is never asked');
});

test('Testnet without a deployment: reported as not deployed, nothing is called', async () => {
  const { p, calls } = make({ testnet: true });
  assert.equal(p.enabled, true);
  const info = await p.apiInfo();
  assert.equal(info.available, false);
  assert.match(info.reason, /not deployed/);
  await assert.rejects(p.apiRelay({}), (e) => e.status === 404);
  assert.deepEqual(calls, []);
});

test('PRIVACY=off switches the module off on the testnet too', async () => {
  const { p } = make({ testnet: true, env: { PRIVACY: 'off' }, registry: { privacy: { entrypoint: '0x' + '11'.repeat(20), pool: '0x' + '22'.repeat(20), deployBlock: 1 } } });
  assert.equal(p.enabled, false);
  assert.match((await p.apiInfo()).reason, /switched off/);
});

test('a registry entry with a bad address or without a deploy block is ignored', async () => {
  for (const privacy of [{ entrypoint: '0x12', pool: '0x' + '22'.repeat(20), deployBlock: 1 }, { entrypoint: '0x' + '11'.repeat(20), pool: '0x' + '22'.repeat(20) }, { entrypoint: '0x' + '11'.repeat(20), pool: 'x', deployBlock: 3 }]) {
    const { p, calls } = make({ testnet: true, registry: { privacy } });
    assert.equal((await p.apiInfo()).available, false);
    assert.deepEqual(calls, []);
  }
});
