'use strict';
// A Sourcify-compatible verification API on the explorer (2 December 2026). The tools that verify on Sourcify
// (Foundry `forge verify-contract --verifier sourcify`, Hardhat's sourcify option) speak Sourcify's API v2; pointed at
// https://explorer.oys.bio/api/sourcify they verify on OysBio Chain with this explorer's own verifier (the same compiler
// run and bytecode match as the Verify page), and the contract shows as verified here. Until Sourcify itself lists OysBio Chain, this is the Sourcify route for the chain.
//   POST /api/sourcify/v2/verify/{chainId}/{address}   { stdJsonInput, compilerVersion, contractIdentifier,
//                                                        creationTransactionHash? }  -> 202 { verificationId }
//   GET  /api/sourcify/v2/verify/{verificationId}      the job: isJobCompleted, contract, error
//   GET  /api/sourcify/v2/contract/{chainId}/{address} match, creationMatch, runtimeMatch (404 when not verified)
// Matches: an exact match here (metadata included) is Sourcify's "exact_match", a partial one its "match". The creation
// bytecode is not compared, so creationMatch is null. No sign-in: 20 requests an hour per IP, at most 2 jobs per IP
// waiting at once, and these jobs may fill at most half of the shared verifier queue (the rest is kept for signed-in
// users of the Verify page).
const crypto = require('crypto');

const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RE_HASH = /^0x[0-9a-fA-F]{64}$/;
const RE_COMPILER = /^v?\d{1,2}\.\d{1,2}\.\d{1,3}\+commit\.[0-9a-f]{8}$/;
const JOB_TTL_MS = 24 * 3600 * 1000;
const MAX_JOBS = 2000;

function createSourcifyApi({ chainId, rpc, verify, refusal = () => null, reserve = null, callerKey = () => '', getContract, getCreatorTx, save, readJson, rateLimit, log = () => {}, now = Date.now }) {
  const jobs = new Map();
  const iso = (ms) => new Date(ms).toISOString();
  const errorBody = (customCode, message) => ({ customCode, message, errorId: crypto.randomUUID() });
  const fail = (status, customCode, message) => Object.assign(new Error(message), { status, body: errorBody(customCode, message) });
  const toMatch = (m) => (m === 'exact' ? 'exact_match' : m === 'partial' ? 'match' : null);
  const lookup = (address, row) => ({
    match: row ? toMatch(row.match) : null,
    creationMatch: null,
    runtimeMatch: row ? toMatch(row.match) : null,
    chainId: String(chainId),
    address,
    verifiedAt: row && row.verified_at ? iso(row.verified_at * 1000) : null,
    matchId: row && row.verified_at ? String(row.verified_at) : null,
  });
  const checkChain = (id) => { if (String(id) !== String(chainId)) throw fail(400, 'unsupported_chain', `This server verifies chain ${chainId} only.`); };
  const prune = () => {
    const t = now();
    for (const [k, j] of jobs) if (t - j.created > JOB_TTL_MS) jobs.delete(k);
    while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value);
  };

  function contractView(address, params) {
    const row = getContract(address.toLowerCase());
    const out = lookup(address, row);
    if (!row) return { status: 404, body: out };
    const fields = String((params && params.get('fields')) || '').split(',').map((x) => x.trim()).filter(Boolean);
    const want = (k) => fields.includes(k) || fields.includes('all');
    if (want('abi')) out.abi = JSON.parse(row.abi || '[]');
    if (want('sources')) out.sources = Object.fromEntries(Object.entries(JSON.parse(row.sources || '{}')).map(([k, v]) => [k, { content: v }]));
    if (want('compilation')) out.compilation = { language: 'Solidity', compiler: 'solc', compilerVersion: String(row.compiler || '').replace(/^v/, ''), compilerSettings: JSON.parse(row.settings || '{}'), name: row.name, fullyQualifiedName: `${row.file}:${row.name}` };
    return { status: 200, body: out };
  }

  async function run(job, address, body, who, ticket) {
    const started = now();
    try {
      const code = await rpc('eth_getCode', [address, 'latest']);
      if (!code || code === '0x') throw fail(400, 'contract_not_deployed', `There is no contract at ${address} on chain ${chainId}.`);
      let creationInput = null;
      // The creation transaction is the one this explorer indexed. A hash the caller names is used only when that
      // transaction itself created this address: any other transaction could carry the creation code with made-up
      // constructor arguments, which an exact match would then show for ever (internal review of 22 December 2026, EB2).
      let txHash = getCreatorTx(address);
      if (!txHash && RE_HASH.test(String(body.creationTransactionHash || ''))) {
        const rc = await rpc('eth_getTransactionReceipt', [body.creationTransactionHash]).catch(() => null);
        if (rc && String(rc.contractAddress || '').toLowerCase() === String(address).toLowerCase()) txHash = body.creationTransactionHash;
      }
      if (txHash) {
        const tx = await rpc('eth_getTransactionByHash', [txHash]).catch(() => null);
        creationInput = tx ? tx.input : null;
      }
      const r = await verify({
        address, code, creationInput,
        request: { mode: 'standard-json', standardJson: body.stdJsonInput, compilerVersion: String(body.compilerVersion), contractName: String(body.contractIdentifier || '') },
      }, who, ticket);
      const prev = getContract(address);
      if (prev && prev.match === 'exact') throw fail(409, 'already_verified', 'The contract is already verified with an exact match.');
      if (prev && prev.match === 'partial' && r.match === 'partial') throw fail(409, 'already_verified', 'The contract already has a partial match. Only an exact match can replace it.');
      save(r);
      job.contract = lookup(address, getContract(address));
      log(`Contract ${address} verified (${r.match}) as ${r.name} through the Sourcify API`);
    } catch (e) {
      const msg = String(e.message || 'Verification failed.').slice(0, 2000);
      job.error = e.body || errorBody(/does not match/.test(msg) ? 'no_match' : /Compilation failed/.test(msg) ? 'compiler_error' : e.status === 503 || e.status === 429 ? 'too_many_requests' : 'internal_error', msg);
      job.contract = lookup(address, getContract(address));
    } finally {
      if (ticket) ticket.release();
      job.isJobCompleted = true;
      job.jobFinishTime = iso(now());
      job.compilationTime = String(now() - started);
    }
  }

  // answers { status, body } for a path under /api/sourcify
  async function handle(req, sub, params) {
    let m;
    if (req.method === 'POST' && (m = sub.match(/^\/v2\/verify\/(\d{1,12})\/(0x[0-9a-fA-F]{40})$/))) {
      checkChain(m[1]);
      // no sign-in here: these callers share at most half of the verifier queue, at most 2 jobs each (OYS-246); a
      // request the queue would refuse anyway is answered before it counts against the hourly limit
      const who = { caller: 'ip:' + callerKey(req), anonymous: true };
      const pre = refusal(who);
      if (pre) throw fail(pre.status || 503, 'too_many_requests', pre.message);
      rateLimit(req, 'sourcify-verify', 20, 3600);
      const body = await readJson(req);
      if (!body || typeof body !== 'object') throw fail(400, 'invalid_parameter', 'Send a JSON body.');
      if (!body.stdJsonInput || typeof body.stdJsonInput !== 'object' || !body.stdJsonInput.sources) throw fail(400, 'invalid_parameter', 'stdJsonInput must be the standard JSON input, with its sources.');
      if (body.stdJsonInput.language && body.stdJsonInput.language !== 'Solidity') throw fail(400, 'unsupported_language', 'Only Solidity is verified here.');
      if (!RE_COMPILER.test(String(body.compilerVersion || ''))) throw fail(400, 'invalid_parameter', 'compilerVersion must look like 0.8.24+commit.e11b9ed9.');
      if (!/^[^:]{1,300}:[A-Za-z_$][\w$]{0,200}$/.test(String(body.contractIdentifier || ''))) throw fail(400, 'invalid_parameter', 'contractIdentifier must be "path/File.sol:ContractName".');
      const address = m[2].toLowerCase();
      const prev = getContract(address);
      if (prev && prev.match === 'exact') throw fail(409, 'already_verified', 'The contract is already verified with an exact match.');
      // the place is taken now, before the RPC reads of the job, so parallel requests cannot all pass the check
      let ticket = null;
      try {
        ticket = reserve ? reserve(who) : null;
        const no = reserve ? null : refusal(who);
        if (no) throw no;
      } catch (e) {
        throw fail(e.status || 503, 'too_many_requests', e.message);
      }
      prune();
      const id = crypto.randomUUID();
      const job = { created: now(), verificationId: id, isJobCompleted: false, jobStartTime: iso(now()), jobFinishTime: null, compilationTime: null, contract: lookup(address, prev), error: undefined };
      jobs.set(id, job);
      run(job, address, body, who, ticket);
      return { status: 202, body: { verificationId: id } };
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw fail(405, 'method_not_allowed', 'Method not allowed.');
    if ((m = sub.match(/^\/v2\/verify\/([0-9a-f-]{36})$/))) {
      const j = jobs.get(m[1]);
      if (!j) throw fail(404, 'job_not_found', 'No verification job with this ID (jobs are kept 24 hours).');
      const { created, ...view } = j;
      if (!view.error) delete view.error;
      return { status: 200, body: view };
    }
    if ((m = sub.match(/^\/v2\/contract\/(\d{1,12})\/(0x[0-9a-fA-F]{40})$/))) {
      checkChain(m[1]);
      return contractView(m[2], params);
    }
    if (sub === '/chains' || sub === '/v2/chains') return { status: 200, body: [{ name: 'OysBio Chain', chainId: Number(chainId), supported: true }] };
    if (sub === '/health' || sub === '/v2/health') return { status: 200, body: { status: 'ok' } };
    throw fail(404, 'not_found', 'Unknown Sourcify API route.');
  }

  return { handle, RE_ADDR };
}

module.exports = { createSourcifyApi };
