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
const { createVerifier } = require('../lib/verify.js');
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

test('sourcify api: the verifier queue refuses an API caller -> 429/503 at once with too_many_requests, no job (OYS-246)', async () => {
  const seenWho = [];
  const api = createSourcifyApi({
    chainId: 69797,
    rpc: async (m) => (m === 'eth_getCode' ? '0x6080' : null),
    verify: async ({ address }, who) => { seenWho.push(who); return { address, match: 'exact', name: 'C', file: 'src/C.sol', compiler: 'v0.8.38', abi: [], sources: {}, settings: {} }; },
    refusal: (who) => (who.caller === 'ip:1.2.3.4' ? Object.assign(new Error('You already have 2 verifications waiting.'), { status: 429 }) : null),
    callerKey: (r) => r.headers['x-test-ip'],
    getContract: () => null, getCreatorTx: () => null, save: () => {}, readJson, rateLimit: () => {},
  });
  const busy = req('POST', GOOD);
  busy.headers['x-test-ip'] = '1.2.3.4';
  await assert.rejects(api.handle(busy, `/v2/verify/69797/${ADDR}`), (e) => e.status === 429 && e.body.customCode === 'too_many_requests');
  const ok = req('POST', GOOD);
  ok.headers['x-test-ip'] = '5.6.7.8';
  const sub = await api.handle(ok, `/v2/verify/69797/${ADDR}`);
  assert.equal(sub.status, 202);
  await until(api, sub.body.verificationId);
  assert.deepEqual(seenWho, [{ caller: 'ip:5.6.7.8', anonymous: true }], 'the job reaches the verifier as an anonymous caller keyed by its IP');
});

test('sourcify api: five submits at once from one IP make two jobs; three get 429 and no job (review 12 Dec 2026)', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const v = createVerifier({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oys-verify-')) });
  let open;
  const hold = new Promise((r) => { open = r; });
  let jobs = 0;
  const api = createSourcifyApi({
    chainId: 69797,
    rpc: async (m) => (m === 'eth_getCode' ? '0x6080' : null),
    verify: async ({ address }, who, ticket) => { jobs++; await hold; if (ticket) ticket.release(); return { address, match: 'exact', name: 'C', file: 'src/C.sol', compiler: 'v0.8.38', abi: [], sources: {}, settings: {} }; },
    refusal: (w) => v.refusal(w), reserve: (w) => v.reserve(w), callerKey: (r) => r.headers['x-test-ip'],
    getContract: () => null, getCreatorTx: () => null, save: () => {}, readJson, rateLimit: () => {},
  });
  const one = () => {
    const r = req('POST', GOOD);
    r.headers['x-test-ip'] = '7.7.7.7';
    return api.handle(r, `/v2/verify/69797/${ADDR}`).then((s) => ({ status: s.status, id: s.body.verificationId }), (e) => ({ status: e.status, code: e.body.customCode }));
  };
  const res = await Promise.all(Array.from({ length: 5 }, one));
  assert.deepEqual(res.map((x) => x.status).sort(), [202, 202, 429, 429, 429]);
  assert.ok(res.filter((x) => x.status === 429).every((x) => x.code === 'too_many_requests'));
  assert.equal(v.queued(), 2, 'two places taken, by the two accepted jobs');
  open();
  for (const x of res.filter((y) => y.status === 202)) await until(api, x.id);
  assert.equal(jobs, 2, 'only the accepted requests reached the verifier');
  assert.equal(v.queued(), 0, 'both places given back');
});

test('sourcify api: a creation hash from the caller counts only when that transaction created the address (EB2)', async () => {
  const H = (n) => '0x' + String(n).repeat(64);
  const inputs = { [H(1)]: '0xREAL', [H(2)]: '0xFAKE' };
  const created = { [H(1)]: ADDR, [H(2)]: null };
  const run = async (hash, indexed = null) => {
    const seen = [];
    const api = createSourcifyApi({
      chainId: 69797,
      rpc: async (m, p) => (m === 'eth_getCode' ? '0x6080' : m === 'eth_getTransactionReceipt' ? { contractAddress: created[p[0]] } : m === 'eth_getTransactionByHash' ? { input: inputs[p[0]] } : null),
      verify: async ({ address, creationInput }) => { seen.push(creationInput); return { address, match: 'exact', name: 'C', file: 'src/C.sol', compiler: 'v0.8.38', abi: [], sources: {}, settings: {} }; },
      getContract: () => null, getCreatorTx: () => indexed, save: () => {}, readJson, rateLimit: () => {},
    });
    const s = await api.handle(req('POST', { ...GOOD, creationTransactionHash: hash }), `/v2/verify/69797/${ADDR}`);
    await until(api, s.body.verificationId);
    return seen[0];
  };
  assert.equal(await run(H(1)), '0xREAL', 'the transaction that created the address');
  assert.equal(await run(H(2)), null, 'a transaction that only carries the code is ignored');
  assert.equal(await run(H(2), H(1)), '0xREAL', 'the indexed creator wins over the caller');
});
