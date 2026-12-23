// OysBio Studio verification (lib/studio.js): a contract whose creation input is exactly a Studio template
// plus constructor arguments is verified without a sign-in; anything else is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { encodeDeployData, parseEther } from 'viem';

const require = createRequire(import.meta.url);
const { createStudio } = require('../lib/studio.js');
const T = require('../web/src/lib/studio-templates.json');

const ADDR = '0x' + 'ab'.repeat(20);
const OWNER = '0x' + '11'.repeat(20);

function harness(input, { to = null, code = '0x6001' } = {}) {
  const saved = [];
  const Q = {
    contract: { get: () => null },
    creator: { get: (a) => (a === ADDR ? { hash: '0xfeed', sender: OWNER } : null) },
    saveContract: { run: (...args) => saved.push(args) },
  };
  const db = { prepare: () => ({ all: () => [], get: () => ({ n: 0 }) }) };
  const rpc = async (method) => {
    if (method === 'eth_getCode') return code;
    if (method === 'eth_getTransactionByHash') return { hash: '0xfeed', to, input };
    throw new Error(method);
  };
  const httpError = (status, message) => Object.assign(new Error(message), { status });
  const studio = createStudio({ db, Q, rpc, rateLimit: () => {}, readJson: async () => ({ address: ADDR }), httpError, log: () => {} });
  return { studio, saved };
}

test('a token deployed from the template is verified exactly, with its constructor decoded', async () => {
  const { abi, bytecode } = T.templates.token;
  const input = encodeDeployData({ abi, bytecode, args: ['Kopi', 'KOPI', 18, parseEther('1000'), parseEther('5000'), OWNER, ''] });
  const { studio, saved } = harness(input);
  const r = await studio.apiVerify({});
  assert.equal(r.name, 'OysBioStudioToken');
  assert.equal(r.template, 'token');
  assert.equal(saved.length, 1);
  const row = saved[0];
  assert.equal(row[0], ADDR);
  assert.equal(row[8], 'exact');
  assert.equal(row[15], 'OysBio Studio');
  const decoded = JSON.parse(row[13]);
  assert.deepEqual(decoded.map((d) => d.value), ['Kopi', 'KOPI', 18, parseEther('1000').toString(), parseEther('5000').toString(), OWNER, '']);
  assert.ok(Object.keys(JSON.parse(row[10])).some((f) => f.endsWith('OysBioStudioToken.sol')), 'sources published');
  assert.equal(decoded.length, 7);
});

test('NFT collection and token lock templates are recognised too', async () => {
  const nft = T.templates.nft;
  const a = harness(encodeDeployData({ abi: nft.abi, bytecode: nft.bytecode, args: ['Reef', 'REEF', 100n, OWNER, 500, OWNER, 'ipfs://folder/', ''] }));
  assert.equal((await a.studio.apiVerify({})).template, 'nft');
  const v = T.templates.vesting;
  const b = harness(encodeDeployData({ abi: v.abi, bytecode: v.bytecode, args: [OWNER, 1800000000n, 0n, 0n] }));
  assert.equal((await b.studio.apiVerify({})).template, 'vesting');
});

test('other code, a changed template byte, or a contract made by another contract is refused', async () => {
  const { abi, bytecode } = T.templates.token;
  const good = encodeDeployData({ abi, bytecode, args: ['A', 'A', 18, 1n, 1n, OWNER, ''] });
  const flipped = good.slice(0, 100) + (good[100] === '0' ? '1' : '0') + good.slice(101);
  await assert.rejects(harness(flipped).studio.apiVerify({}), /not made with an OysBio Studio template/);
  await assert.rejects(harness('0x6080604052').studio.apiVerify({}), /not made with an OysBio Studio template/);
  await assert.rejects(harness(good, { to: '0x' + '22'.repeat(20) }).studio.apiVerify({}), /not created directly/);
  await assert.rejects(harness(good, { code: '0x' }).studio.apiVerify({}), /no contract/);
});

test('a token lock made with the earlier template (before renounceOwnership was turned off) is still verified', async () => {
  const S = require('../lib/studio-sources.json');
  const old = S.templates['OysBioStudioVesting-1.0.0'];
  assert.ok(old && old.earlier, 'the earlier lock template is shipped to the explorer');
  assert.notEqual(old.bytecode, T.templates.vesting.bytecode, 'the page deploys the new template');
  const input = encodeDeployData({ abi: old.abi, bytecode: old.bytecode, args: [OWNER, 1800000000n, 0n, 0n] });
  const { studio, saved } = harness(input);
  const r = await studio.apiVerify({});
  assert.equal(r.name, 'OysBioStudioVesting');
  assert.equal(r.template, 'vesting');
  assert.equal(saved[0][1], 'OysBioStudioVesting');
  assert.ok(!JSON.parse(saved[0][9]).some((x) => x.name === 'RenounceDisabled'), 'published with its own ABI');
  // the new one is published with the new ABI, and the list of templates names each kind once
  const v = T.templates.vesting;
  const b = harness(encodeDeployData({ abi: v.abi, bytecode: v.bytecode, args: [OWNER, 1800000000n, 0n, 0n] }));
  await b.studio.apiVerify({});
  assert.ok(JSON.parse(b.saved[0][9]).some((x) => x.name === 'RenounceDisabled'));
  assert.deepEqual(studio.info().templates.map((t) => t.key).sort(), ['nft', 'token', 'vesting']);
});

test('an NFT collection made with the earlier template (before setBaseURI was always logged, OYS-276) is still verified', async () => {
  const S = require('../lib/studio-sources.json');
  const old = S.templates['OysBioStudioNFT-1.0.0'];
  assert.ok(old && old.earlier, 'the earlier NFT template is shipped to the explorer');
  assert.notEqual(old.bytecode, T.templates.nft.bytecode, 'the page deploys the new template');
  const args = ['Reef', 'REEF', 100n, OWNER, 500, OWNER, 'ipfs://folder/', ''];
  const { studio, saved } = harness(encodeDeployData({ abi: old.abi, bytecode: old.bytecode, args }));
  const r = await studio.apiVerify({});
  assert.equal(r.name, 'OysBioStudioNFT');
  assert.equal(r.template, 'nft');
  assert.equal(saved[0][1], 'OysBioStudioNFT');
  assert.ok(!JSON.parse(saved[0][9]).some((x) => x.name === 'BaseURIChanged'), 'published with its own ABI');
  // a collection made from the page now is published with the new ABI (BaseURIChanged), and each kind is listed once
  const nft = T.templates.nft;
  const b = harness(encodeDeployData({ abi: nft.abi, bytecode: nft.bytecode, args }));
  assert.equal((await b.studio.apiVerify({})).template, 'nft');
  assert.ok(JSON.parse(b.saved[0][9]).some((x) => x.name === 'BaseURIChanged'));
  assert.deepEqual(studio.info().templates.map((t) => t.key).sort(), ['nft', 'token', 'vesting']);
});
