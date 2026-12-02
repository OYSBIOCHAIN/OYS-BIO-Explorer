// explorer/lib/sourcify-api.js (Sourcify's API v2 on the explorer) with a stand-in verifier: the routes, status codes and
// shapes Foundry and Hardhat read, the job from submitted to done, already verified, bad input, other chains.
// The real compiler run with Foundry is audit/sourcify-20261202/forge-e2e.mjs.
//   node --test explorer/test/sourcify-api.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';

const require = createRequire(import.meta.url);
const { createSourcifyApi } = require('../lib/sourcify-api.js');
const ADDR = '0x00000000000000000000000000000000000c0de1';
const req = (method, body) => Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, headers: {} });
const readJson = (r) => new Promise((resolve) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => resolve(JSON.parse(Buffer.concat(c).toString() || '{}'))); });
const GOOD = { stdJsonInput: { language: 'Solidity', sources: { 'src/C.sol': { content: 'contract C {}' } }, settings: {} }, compilerVersion: '0.8.38+commit.1835d247', contractIdentifier: 'src/C.sol:C' };

function make({ match = 'exact', fail = null } = {}) {
  const store = new Map();
  const seen = [];
  const api = createSourcifyApi({
    chainId: 69797,
    rpc: async (m) => (m === 'eth_getCode' ? '0x6080' : null),
    verify: async ({ address, request }) => { seen.push(request); if (fail) throw Object.assign(new Error(fail), { status: 400 }); return { address, match, name: 'C', file: 'src/C.sol', compiler: 'v0.8.38', abi: [], sources: {}, settings: {} }; },
    getContract: (a) => store.get(a) || null,
    getCreatorTx: () => null,
    save: (r) => store.set(r.address, { match: r.match, name: r.name, file: r.file, verified_at: 1796200000, abi: '[]', sources: '{"src/C.sol":"contract C {}"}', settings: '{}', compiler: 'v0.8.38' }),
    readJson, rateLimit: () => {},
  });
  return { api, store, seen };
}
const until = async (api, id) => { for (let i = 0; i < 50; i++) { const r = await api.handle(req('GET'), `/v2/verify/${id}`); if (r.body.isJobCompleted) return r.body; await new Promise((s) => setTimeout(s, 10)); } throw new Error('job never finished'); };

test('sourcify api: submit, job, lookup; the request reaches the verifier as standard JSON', async () => {
  const { api, store, seen } = make();
  const before = await api.handle(req('GET'), `/v2/contract/69797/${ADDR}`);
  assert.equal(before.status, 404);
  assert.deepEqual([before.body.match, before.body.creationMatch, before.body.runtimeMatch, before.body.chainId], [null, null, null, '69797']);
  const sub = await api.handle(req('POST', GOOD), `/v2/verify/69797/${ADDR}`);
  assert.equal(sub.status, 202);
  assert.match(sub.body.verificationId, /^[0-9a-f-]{36}$/);
  const job = await until(api, sub.body.verificationId);
  assert.equal(job.isJobCompleted, true);
  assert.equal(job.error, undefined);
  assert.equal(job.contract.match, 'exact_match');
  assert.ok(job.verificationId && job.jobStartTime && job.jobFinishTime);
  assert.deepEqual(seen[0], { mode: 'standard-json', standardJson: GOOD.stdJsonInput, compilerVersion: GOOD.compilerVersion, contractName: 'src/C.sol:C' });
  assert.equal(store.get(ADDR).match, 'exact');
  const after = await api.handle(req('GET'), `/v2/contract/69797/${ADDR}`, new URLSearchParams('fields=abi,sources,compilation'));
  assert.equal(after.status, 200);
  assert.deepEqual([after.body.match, after.body.runtimeMatch], ['exact_match', 'exact_match']);
  assert.deepEqual(after.body.sources, { 'src/C.sol': { content: 'contract C {}' } });
  assert.equal(after.body.compilation.fullyQualifiedName, 'src/C.sol:C');
  await assert.rejects(api.handle(req('POST', GOOD), `/v2/verify/69797/${ADDR}`), (e) => e.status === 409 && e.body.customCode === 'already_verified' && !!e.body.errorId);
});

test('sourcify api: a partial match is "match"; a failure is a completed job with an error', async () => {
  const p = make({ match: 'partial' });
  const s1 = await p.api.handle(req('POST', GOOD), `/v2/verify/69797/${ADDR}`);
  assert.equal((await until(p.api, s1.body.verificationId)).contract.match, 'match');
  const f = make({ fail: 'The compiled bytecode does not match the code at 0x…' });
  const s2 = await f.api.handle(req('POST', GOOD), `/v2/verify/69797/${ADDR}`);
  const j = await until(f.api, s2.body.verificationId);
  assert.equal(j.error.customCode, 'no_match');
  assert.ok(j.error.message && j.error.errorId);
  assert.equal(f.store.size, 0);
});

test('sourcify api: bad input, other chains and unknown jobs', async () => {
  const { api } = make();
  const bad = async (body, code) => assert.rejects(api.handle(req('POST', body), `/v2/verify/69797/${ADDR}`), (e) => e.status === 400 && e.body.customCode === code);
  await bad({ ...GOOD, compilerVersion: '0.8.38' }, 'invalid_parameter');
  await bad({ ...GOOD, contractIdentifier: 'C' }, 'invalid_parameter');
  await bad({ ...GOOD, stdJsonInput: { language: 'Vyper', sources: {} } }, 'unsupported_language');
  await bad({ ...GOOD, stdJsonInput: 'x' }, 'invalid_parameter');
  await assert.rejects(api.handle(req('POST', GOOD), `/v2/verify/1/${ADDR}`), (e) => e.body.customCode === 'unsupported_chain');
  await assert.rejects(api.handle(req('GET'), `/v2/contract/1/${ADDR}`), (e) => e.body.customCode === 'unsupported_chain');
  await assert.rejects(api.handle(req('GET'), '/v2/verify/00000000-0000-0000-0000-000000000000'), (e) => e.status === 404);
  await assert.rejects(api.handle(req('GET'), '/v1/whatever'), (e) => e.status === 404);
  await assert.rejects(api.handle(req('DELETE'), `/v2/contract/69797/${ADDR}`), (e) => e.status === 405);
});
