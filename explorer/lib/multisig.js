const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { encodeFunctionData, decodeFunctionResult, toEventSelector, getAddress, keccak256, toHex } = require('viem');
const { decodeParams, decodeLog } = require('./abi-safe.js');
const { listedTokens } = require('./addresses.js');
const { createTtlCache } = require('./ttlcache.js');

const CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'multisig-core.js')).href;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RE_HASH = /^0x[0-9a-fA-F]{64}$/;
// waiting transactions: one owner alone (a stolen key too) never fills the list, and an owner change or a rejection has room of its own
const MAX_PENDING_PER_SAFE = 100;
const MAX_PENDING_PER_OWNER = 25;
const MAX_CHANGES_PER_OWNER = 40;
const MAX_ROWS_PER_SAFE = 200; // everything together, former owners included
const NONCE_AHEAD = 50;
const MAX_UINT256 = 2n ** 256n - 1n;
// the code of every Safe 1.4.1 (SafeProxy), the same on every chain: a contract with other code is not one, whatever it says
const SAFE_PROXY_CODE = '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c';
// Hybrid accounts (transaction type 0x50, docs/hybrid-pq-accounts.md 3.4 and 8.11). The ecrecover precompile gives nothing for an
// enrolled address, so the Safe's checkSignatures refuses an enrolled owner's ECDSA signature (GS026) although viem still
// recovers it off chain. Such a signature is never stored, a stored one from an owner who enrolled later does not count, and an
// owner approves on chain instead (approveHash, read here from the Safe's ApproveHash events; the signature is then the v = 1
// form).
const PQ_TTL_MS = 15000;
const hybridOwnerText = (owner, pq) => `${getAddress(owner)} is a hybrid account (hybrid signatures, ECDSA + ML-DSA-44${pq && pq.sinceBlock != null ? `, since block ${pq.sinceBlock}` : ''}). `
  + 'The Safe checks owner signatures with ecrecover, which gives nothing for a hybrid account, so this signature would fail on chain (GS026). '
  + 'Approve the transaction on chain instead: "Approve on chain" on the Multisig page sends approveHash from this account.';
const approvedSignature = (owner) => '0x' + String(owner).toLowerCase().slice(2).padStart(64, '0') + '0'.repeat(64) + '01';

function createMultisig({ db, rpc, rpcBatch = null, systemContracts, network, httpError, rateLimit, readJson, log, now = Date.now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS multisig_safes (address TEXT PRIMARY KEY, block INTEGER, tx TEXT);
    CREATE TABLE IF NOT EXISTS multisig_owner_of (owner TEXT NOT NULL, safe TEXT NOT NULL, PRIMARY KEY (owner, safe));
    CREATE TABLE IF NOT EXISTS multisig_read (safe TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS multisig_proposals (
      safe_tx_hash TEXT PRIMARY KEY, safe TEXT NOT NULL, nonce INTEGER NOT NULL, tx TEXT NOT NULL,
      proposer TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS multisig_proposals_safe ON multisig_proposals(safe, nonce);
    CREATE TABLE IF NOT EXISTS multisig_signatures (
      safe_tx_hash TEXT NOT NULL, owner TEXT NOT NULL, signature TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (safe_tx_hash, owner));
  `);
  const Q = {
    addSafe: db.prepare('INSERT OR IGNORE INTO multisig_safes (address, block, tx) VALUES (?, ?, ?)'),
    safes: db.prepare('SELECT address, block, tx FROM multisig_safes ORDER BY block'),
    safe: db.prepare('SELECT address, block, tx FROM multisig_safes WHERE address = ?'),
    // who owned a Safe when it was read: where to look for the Safes of an address (the chain is asked before one is shown)
    ofOwner: db.prepare('SELECT s.address, s.block, s.tx FROM multisig_owner_of o JOIN multisig_safes s ON s.address = o.safe WHERE o.owner = ? ORDER BY s.block LIMIT 400'),
    addOwner: db.prepare('INSERT OR IGNORE INTO multisig_owner_of (owner, safe) VALUES (?, ?)'),
    unread: db.prepare('SELECT address FROM multisig_safes s WHERE NOT EXISTS (SELECT 1 FROM multisig_read r WHERE r.safe = s.address) ORDER BY block DESC LIMIT 200'),
    setRead: db.prepare('INSERT OR IGNORE INTO multisig_read (safe) VALUES (?)'),
    proposal: db.prepare('SELECT * FROM multisig_proposals WHERE safe_tx_hash = ?'),
    waiting: db.prepare(`SELECT * FROM multisig_proposals WHERE safe = ? AND nonce >= ? ORDER BY nonce DESC, created_at DESC LIMIT ${MAX_ROWS_PER_SAFE}`),
    past: db.prepare('SELECT * FROM multisig_proposals WHERE safe = ? AND nonce < ? ORDER BY nonce DESC, created_at DESC LIMIT 200'),
    // an owner change and a rejection are short; the content of a long call is not read for the count
    pending: db.prepare('SELECT proposer, CASE WHEN length(tx) < 1000 THEN tx END AS tx FROM multisig_proposals WHERE safe = ? AND nonce >= ?'),
    addProposal: db.prepare('INSERT OR IGNORE INTO multisig_proposals (safe_tx_hash, safe, nonce, tx, proposer, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    sigs: db.prepare('SELECT owner, signature, created_at FROM multisig_signatures WHERE safe_tx_hash = ? ORDER BY created_at'),
    addSig: db.prepare('INSERT OR REPLACE INTO multisig_signatures (safe_tx_hash, owner, signature, created_at) VALUES (?, ?, ?, ?)'),
    tokens: db.prepare("SELECT b.token, b.bal, t.symbol, t.decimals FROM token_balances b JOIN tokens t ON t.address = b.token WHERE b.holder = ? AND b.bal != '0' AND t.kind = 'ERC-20' ORDER BY t.symbol LIMIT 50"),
    token: db.prepare("SELECT b.token, b.bal, t.symbol, t.decimals FROM token_balances b JOIN tokens t ON t.address = b.token WHERE b.holder = ? AND b.token = ? AND b.bal != '0' AND t.kind = 'ERC-20'"),
  };
  let core = null;
  const C = async () => core || (core = await import(CORE));

  // oys_pqAccount of one address, kept 15 s: { known, enrolled, sinceBlock }. A node without the method (-32601: a node
  // before 1.6.x, or a network without hybrid accounts) has no enrolled account. Any other failure throws.
  const pqCache = createTtlCache({ ttlMs: PQ_TTL_MS, max: 2000, now });
  async function pqOf(address) {
    const k = String(address).toLowerCase();
    const hit = pqCache.get(k);
    if (hit) return hit;
    let r;
    try {
      const a = await rpc('oys_pqAccount', [getAddress(k), 'latest']);
      if (!a || typeof a !== 'object' || String(a.address || '').toLowerCase() !== k) throw new Error('the node answered oys_pqAccount for another address');
      const since = typeof a.sinceBlock === 'string' && /^0x[0-9a-f]{1,14}$/i.test(a.sinceBlock) ? parseInt(a.sinceBlock, 16) : null;
      r = { known: true, enrolled: a.enrolled === true, sinceBlock: since };
    } catch (e) {
      if (e && e.code === -32601) r = { known: false, enrolled: false, sinceBlock: null };
      else throw e;
    }
    pqCache.set(k, r);
    return r;
  }
  // for the views: an unanswered question counts as "not known", never as enrolled (the signature was checked when kept)
  const pqQuiet = (a) => pqOf(a).catch(() => ({ known: false, enrolled: false, sinceBlock: null, failed: true }));

  function contracts() {
    const r = systemContracts();
    const c = (r && r.contracts) || {};
    const pick = (k) => (c[k] && RE_ADDR.test(c[k].address) ? c[k] : null);
    const e = { SafeL2: pick('SafeL2'), SafeProxyFactory: pick('SafeProxyFactory'), CompatibilityFallbackHandler: pick('CompatibilityFallbackHandler'), MultiSendCallOnly: pick('MultiSendCallOnly') };
    return { e, ok: !!(e.SafeL2 && e.SafeProxyFactory && e.CompatibilityFallbackHandler) };
  }

  async function call(to, abi, functionName, args = []) {
    const out = await rpc('eth_call', [{ to, data: encodeFunctionData({ abi, functionName, args }) }, 'latest']);
    return decodeFunctionResult({ abi, functionName, data: out });
  }

  // What a Safe holds besides its owners: a module can move everything without a signature, a guard can block every transaction, and
  // a foreign fallback handler answers in the name of the Safe. setup() can put them there at the creation, so no queued transaction shows it.
  const word = (v) => '0x' + String(v).slice(-40).toLowerCase();
  const ONE = '0x' + '0'.repeat(39) + '1', ZERO = '0x' + '0'.repeat(40);
  const GUARD_SLOT = keccak256(toHex('guard_manager.guard.address')), HANDLER_SLOT = keccak256(toHex('fallback_manager.handler.address'));
  async function extrasOf(address, handler) {
    const at = async (slot) => {
      const v = await rpc('eth_getStorageAt', [address, slot, 'latest']);
      if (!/^0x[0-9a-f]{40,64}$/i.test(String(v))) throw new Error('the node did not answer for a storage slot');
      return word(v);
    };
    const next = (m) => at(keccak256('0x' + m.slice(2).padStart(64, '0') + '1'.padStart(64, '0'))); // mapping(address => address) modules, slot 1
    const [guard, fallback, first] = await Promise.all([at(GUARD_SLOT), at(HANDLER_SLOT), next(ONE)]);
    const extras = [];
    for (let m = first; m !== ONE && m !== ZERO && extras.length < 10; m = await next(m)) {
      if (extras.some((x) => x.address === m)) break;
      extras.push({ kind: 'module', address: m });
    }
    if (guard !== ZERO) extras.push({ kind: 'guard', address: guard });
    if (fallback !== ZERO && fallback !== String(handler).toLowerCase()) extras.push({ kind: 'handler', address: fallback });
    return extras;
  }

  async function safeState(address) {
    const { SAFE_ABI } = await C();
    const { e, ok } = contracts();
    if (!ok) throw httpError(404, `Multisig is not available on ${network.name} yet.`);
    const code = await rpc('eth_getCode', [address, 'latest']);
    if (!code || code === '0x') return { address, isSafe: false, reason: 'No contract at this address.' };
    if (keccak256(code) !== SAFE_PROXY_CODE) return { address, isSafe: false, reason: 'This contract is not a Safe created from the OysBio Safe contracts.' };
    const slot0 = await rpc('eth_getStorageAt', [address, '0x0', 'latest']);
    const singleton = '0x' + String(slot0).slice(-40);
    if (singleton.toLowerCase() !== e.SafeL2.address.toLowerCase()) return { address, isSafe: false, reason: 'This contract is not a Safe created from the OysBio Safe contracts.' };
    const [owners, threshold, nonce, version, balance, extras] = await Promise.all([
      call(address, SAFE_ABI, 'getOwners'), call(address, SAFE_ABI, 'getThreshold'), call(address, SAFE_ABI, 'nonce'),
      call(address, SAFE_ABI, 'VERSION'), rpc('eth_getBalance', [address, 'latest']), extrasOf(address, e.CompatibilityFallbackHandler.address),
    ]);
    if (Q.safe.get(address.toLowerCase())) for (const o of owners) Q.addOwner.run(o.toLowerCase(), address.toLowerCase());
    return { address, isSafe: true, singleton, owners: owners.map((o) => o.toLowerCase()), threshold: Number(threshold), nonce: Number(nonce), version, balance: BigInt(balance).toString(), extras };
  }

  // the last blocks may still be replaced by others, with another Safe in them: they are read again with every new block
  const REREAD = 64;
  let scanned = null;
  let scanning = null;
  async function scanSafes() {
    const { FACTORY_ABI } = await C();
    const { e, ok } = contracts();
    if (!ok) return;
    const head = Number(BigInt(await rpc('eth_blockNumber')));
    if (scanned == null) {
      const r = systemContracts();
      for (const g of (r && r.genesisSafes) || []) if (RE_ADDR.test(g.address || '')) Q.addSafe.run(g.address.toLowerCase(), 0, null);
      const last = Q.safes.all().at(-1);
      scanned = Math.max((e.SafeProxyFactory.block || 0) - 1, last ? last.block : 0);
    }
    const topic = toEventSelector('ProxyCreation(address,address)');
    if (scanned < head) scanned = Math.max((e.SafeProxyFactory.block || 0) - 1, scanned - REREAD, 0);
    while (scanned < head) {
      const to = Math.min(head, scanned + 20000);
      const logs = await rpc('eth_getLogs', [{ address: e.SafeProxyFactory.address, topics: [topic], fromBlock: '0x' + (scanned + 1).toString(16), toBlock: '0x' + to.toString(16) }]);
      for (const l of logs) {
        const d = decodeLog({ abi: FACTORY_ABI, data: l.data, topics: l.topics });
        // only proxies of the OysBio Safe contract: the factory makes a proxy of any code anybody names
        if (String(d.args.singleton).toLowerCase() !== e.SafeL2.address.toLowerCase()) continue;
        Q.addSafe.run(String(d.args.proxy).toLowerCase(), Number(BigInt(l.blockNumber)), l.transactionHash);
      }
      scanned = to;
    }
  }
  const scan = () => (scanning = scanning || scanSafes().finally(() => (scanning = null)));

  // the owners of Safes that were not read yet, the newest first, a few hundred at a time
  let learning = null;
  async function learnOwners() {
    const { SAFE_ABI } = await C();
    const data = encodeFunctionData({ abi: SAFE_ABI, functionName: 'getOwners' });
    for (let round = 0; round < 50; round++) {
      const list = Q.unread.all().map((r) => r.address);
      if (!list.length) return;
      const calls = list.map((to) => ['eth_call', [{ to, data, gas: '0x7a120' }, 'latest']]);
      const raw = rpcBatch ? await rpcBatch(calls, true) : await Promise.all(calls.map(([m, p]) => rpc(m, p).catch(() => null)));
      db.exec('BEGIN');
      try {
        list.forEach((safe, i) => {
          let owners = [];
          try { owners = decodeFunctionResult({ abi: SAFE_ABI, functionName: 'getOwners', data: raw[i] }); } catch {}
          for (const o of owners.slice(0, 100)) Q.addOwner.run(o.toLowerCase(), safe);
          Q.setRead.run(safe);
        });
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  const ownersCache = new Map();
  async function safesOf(owner) {
    await scan();
    await (learning = learning || learnOwners().finally(() => { learning = null; }));
    const { SAFE_ABI } = await C();
    const { e } = contracts();
    const out = [];
    if (ownersCache.size > 5000) ownersCache.clear();
    // up to 400 Safes (1,200 node calls at most) that name the address, read twenty at a time; a proxy of other code is never one
    // of them
    const rows = Q.ofOwner.all(owner);
    for (let at = 0; at < rows.length; at += 20) {
      await Promise.all(rows.slice(at, at + 20).map(async (s) => {
        let c = ownersCache.get(s.address);
        if (!c || Date.now() - c.at > 30000) {
          try {
            const slot0 = await rpc('eth_getStorageAt', [s.address, '0x0', 'latest']);
            if (('0x' + String(slot0).slice(-40)).toLowerCase() !== e.SafeL2.address.toLowerCase()) c = { at: Date.now(), owners: [], threshold: 0 }; // not a proxy of the OysBio Safe
            else {
              const [owners, threshold] = await Promise.all([call(s.address, SAFE_ABI, 'getOwners'), call(s.address, SAFE_ABI, 'getThreshold')]);
              c = { at: Date.now(), owners: owners.map((o) => o.toLowerCase()), threshold: Number(threshold) };
            }
          } catch {
            // a read that failed says nothing about the owners: the last known ones stay, and it is asked again after 5 s
            c = { owners: [], threshold: 0, ...c, at: Date.now() - 25000 };
          }
          ownersCache.set(s.address, c);
        }
        if (c.owners.includes(owner)) out.push({ address: s.address, owners: c.owners.length, threshold: c.threshold, created: s.block });
      }));
    }
    return out.sort((a, b) => a.created - b.created);
  }

  // A cursor per Safe: blocks older than REORG_DEPTH are read once, in spans, and
  // kept; only the newer blocks are read on each request. At most HISTORY_SAFES Safes are kept, the oldest used goes first.
  const HISTORY_SAFES = 200;
  const LOG_SPAN = 20000;
  const REORG_DEPTH = 64;
  const cursors = new Map(); // safe -> { start, to, byTx }
  // ApproveHash (hybrid accounts): owners who approved a Safe transaction on chain instead of signing it
  const HISTORY_TOPICS = ['ExecutionSuccess(bytes32,uint256)', 'ExecutionFailure(bytes32,uint256)', 'SafeMultiSigTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes,bytes)', 'ApproveHash(bytes32,address)'].map((s) => toEventSelector(s));
  const logsOf = (address, from, to) => rpc('eth_getLogs', [{ address, topics: [HISTORY_TOPICS], fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }]);

  async function history(address, fromBlock) {
    return (await historyFull(address, fromBlock)).list;
  }
  async function historyFull(address, fromBlock) {
    const { SAFE_ABI } = await C();
    const start = Math.max(0, Number(fromBlock) || 0);
    const head = Number(BigInt(await rpc('eth_blockNumber')));
    let c = cursors.get(address);
    if (!c || c.start !== start) c = { start, to: start - 1, byTx: new Map(), approvals: new Map() };
    cursors.delete(address);
    cursors.set(address, c);
    while (cursors.size > HISTORY_SAFES) cursors.delete(cursors.keys().next().value);
    const settled = head - REORG_DEPTH;
    while (c.to < settled) {
      const from = c.to + 1;
      const to = Math.min(settled, from + LOG_SPAN - 1);
      addLogs(SAFE_ABI, c.byTx, await logsOf(address, from, to), c.approvals);
      c.to = Math.max(c.to, to);
    }
    // the newest blocks may still change: read on every request, never kept
    const recent = new Map();
    const approvals = new Map([...c.approvals].map(([h, m]) => [h, new Map(m)]));
    if (head > c.to) addLogs(SAFE_ABI, recent, await logsOf(address, Math.max(start, c.to + 1), head), approvals);
    return { list: [...c.byTx.values(), ...recent.values()].filter((h) => h.safeTxHash).sort((a, b) => b.block - a.block || (b.nonce ?? 0) - (a.nonce ?? 0)), approvals };
  }

  // approvals: safeTxHash -> Map(owner -> block). At most 1,000 hashes per Safe are kept (anyone who once was an owner
  // could otherwise grow it without end); the oldest go first.
  // One chain transaction may run several Safe transactions: each result belongs to the last one begun there and not ended yet.
  function addLogs(SAFE_ABI, byTx, logs, approvals) {
    const begun = new Map(); // chain transaction -> [what it runs]
    for (const l of logs || []) {
      let d;
      let info = [];
      try {
        d = decodeLog({ abi: SAFE_ABI, data: l.data, topics: l.topics });
        // a Safe's own code writes 96 bytes here; code that it called with its own rights may have written anything
        if (d.eventName === 'SafeMultiSigTransaction') info = decodeParams([{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }], d.args.additionalInfo);
      } catch {
        continue;
      }
      if (d.eventName === 'ApproveHash') {
        if (!approvals) continue;
        const h = String(d.args.approvedHash).toLowerCase();
        const m = approvals.get(h) || new Map();
        m.set(String(d.args.owner).toLowerCase(), Number(BigInt(l.blockNumber)));
        approvals.delete(h);
        approvals.set(h, m);
        while (approvals.size > 1000) approvals.delete(approvals.keys().next().value);
        continue;
      }
      const open = begun.get(l.transactionHash) || [];
      begun.set(l.transactionHash, open);
      const at = { txHash: l.transactionHash, block: Number(BigInt(l.blockNumber)) };
      if (d.eventName === 'SafeMultiSigTransaction') {
        const [nonce, sender] = info;
        open.push({ ...at, to: d.args.to.toLowerCase(), value: d.args.value.toString(), data: d.args.data, nonce: Number(nonce), executor: sender.toLowerCase() });
      } else {
        const h = open.pop() || at;
        h.safeTxHash = d.args.txHash;
        h.success = d.eventName === 'ExecutionSuccess';
        byTx.set(`${h.txHash} ${h.safeTxHash}`, h);
      }
    }
  }

  // signatures[]: { owner, signature, at, kind: 'signature' | 'approved', usable, note? }. 'approved' = approveHash on chain
  // (signature is the v = 1 form, block = where it was approved); usable false = an ECDSA signature of an owner who is now a
  // hybrid account (it would fail on chain): shown, never counted, never packed.
  function proposalView(p, state, done, approvals = new Map(), pq = new Map()) {
    const owners = new Set(state.owners);
    const onChain = approvals.get(p.safe_tx_hash) || new Map();
    const sigs = [];
    for (const s of Q.sigs.all(p.safe_tx_hash)) {
      if (!owners.has(s.owner) || onChain.has(s.owner)) continue;
      const h = pq.get(s.owner);
      if (h && h.enrolled) sigs.push({ owner: s.owner, signature: s.signature, at: s.created_at, kind: 'signature', usable: false, note: 'hybrid account: this signature would fail on chain; approve on chain instead' });
      else sigs.push({ owner: s.owner, signature: s.signature, at: s.created_at, kind: 'signature', usable: true });
    }
    for (const [owner, block] of onChain) {
      if (owners.has(owner)) sigs.push({ owner, signature: approvedSignature(owner), at: null, block, kind: 'approved', usable: true });
    }
    const counted = sigs.filter((s) => s.usable).length;
    const ex = done.get(p.safe_tx_hash);
    const status = ex ? (ex.success ? 'executed' : 'failed') : p.nonce < state.nonce ? 'replaced' : counted >= state.threshold ? 'ready' : 'pending';
    return {
      safeTxHash: p.safe_tx_hash, nonce: p.nonce, tx: JSON.parse(p.tx), proposer: p.proposer, note: p.note || '', createdAt: p.created_at,
      signatures: sigs, confirmations: counted, threshold: state.threshold, status, executedTx: ex ? ex.txHash : null,
    };
  }

  // one answer per Safe for 15 s, shared by everyone who asks in that time (also while it is being read); a proposal or a
  // signature drops the Safe's answer at once
  const answers = createTtlCache({ ttlMs: 15000, max: 500, now });
  function apiSafe(address) {
    if (!RE_ADDR.test(address)) throw httpError(400, 'Bad Safe address.');
    address = address.toLowerCase();
    const kept = answers.get(address);
    if (kept) return kept;
    const p = readSafe(address);
    answers.set(address, p);
    p.catch(() => { if (answers.get(address) === p) answers.delete(address); });
    return p;
  }

  // what the Safe holds: the listed tokens first, each asked by its address; anybody can send others, under any name
  function heldTokens(address) {
    const listed = new Set(listedTokens(systemContracts()));
    const first = [...listed].map((t) => Q.token.get(address, t)).filter(Boolean).sort((a, b) => String(a.symbol).localeCompare(String(b.symbol)));
    return [...first, ...Q.tokens.all(address).filter((t) => !listed.has(t.token))].slice(0, Math.max(50, first.length))
      .map((t) => ({ address: t.token, symbol: t.symbol, decimals: t.decimals, balance: t.bal, listed: listed.has(t.token) }));
  }

  // null, or why this owner cannot add another waiting transaction
  function noRoom(k, safe, state, signer, t) {
    const free = (tx) => k.isRejection(tx, safe) || k.isOwnerChange(tx, safe);
    const rows = Q.pending.all(safe, state.nonce);
    if (rows.length >= MAX_ROWS_PER_SAFE) return `This Safe already has ${MAX_ROWS_PER_SAFE} transactions waiting. Execute or replace some first.`;
    const change = free(t);
    const same = rows.filter((r) => state.owners.includes(r.proposer) && (!!r.tx && free(JSON.parse(r.tx))) === change);
    const own = same.filter((r) => r.proposer === signer).length;
    if (own >= (change ? MAX_CHANGES_PER_OWNER : MAX_PENDING_PER_OWNER)) return `You already have ${own} transactions waiting in this Safe. Execute or reject some first.`;
    return !change && same.length >= MAX_PENDING_PER_SAFE ? `This Safe already has ${MAX_PENDING_PER_SAFE} transactions waiting. Execute or replace some first.` : null;
  }

  async function readSafe(address) {
    const state = await safeState(address);
    if (!state.isSafe) return state;
    await scan();
    const row = Q.safe.get(address);
    const { e } = contracts();
    const { list: hist, approvals } = await historyFull(address, row ? row.block : e.SafeProxyFactory.block || 0);
    const done = new Map(hist.map((h) => [h.safeTxHash, h]));
    const rows = [...Q.waiting.all(address, state.nonce), ...Q.past.all(address, state.nonce)];
    // the hybrid state of the owners who signed a waiting proposal (at most the Safe's owners, kept 15 s each)
    const signers = new Set();
    for (const p of rows) if (p.nonce >= state.nonce) for (const s of Q.sigs.all(p.safe_tx_hash)) if (state.owners.includes(s.owner)) signers.add(s.owner);
    const pq = new Map(await Promise.all([...signers].map(async (o) => [o, await pqQuiet(o)])));
    const proposals = rows.map((p) => proposalView(p, state, done, approvals, pq));
    return {
      ...state, created: row ? { block: row.block, tx: row.tx } : null,
      tokens: heldTokens(address),
      queue: proposals.filter((p) => p.status === 'pending' || p.status === 'ready').sort((a, b) => a.nonce - b.nonce || a.createdAt - b.createdAt),
      history: hist.map((h) => ({ ...h, proposal: proposals.find((p) => p.safeTxHash === h.safeTxHash) || null })),
      replaced: proposals.filter((p) => p.status === 'replaced').slice(0, 20),
    };
  }

  async function checked(safe, tx, signature) {
    const k = await C();
    let t;
    try {
      t = k.normalizeTx(tx);
      // the form accepts up to 78 digits; a Safe amount is a uint256
      if (t.value > MAX_UINT256) throw new Error('The amount is too large.');
    } catch (err) {
      throw httpError(400, err.message);
    }
    const state = await safeState(safe);
    if (!state.isSafe) throw httpError(400, state.reason);
    if (t.nonce < BigInt(state.nonce)) throw httpError(409, `Nonce ${t.nonce} is already used: the Safe is at nonce ${state.nonce}.`);
    if (t.nonce > BigInt(state.nonce + NONCE_AHEAD)) throw httpError(400, `Nonce ${t.nonce} is too far ahead of the Safe (nonce ${state.nonce}).`);
    const onChain = await call(safe, k.SAFE_ABI, 'getTransactionHash', [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, t.nonce]);
    const local = k.safeTxHash({ chainId: network.chainId, safe, tx: t });
    if (onChain.toLowerCase() !== local.toLowerCase()) throw httpError(500, 'Safe transaction hash mismatch.');
    let signer;
    try {
      signer = (await k.signerOf({ chainId: network.chainId, safe, tx: t, signature })).toLowerCase();
    } catch (err) {
      throw httpError(400, err.message);
    }
    if (!state.owners.includes(signer)) throw httpError(403, `The signature is from ${getAddress(signer)}, which is not an owner of this Safe.`);
    await refuseHybrid(signer);
    return { t, state, hash: local.toLowerCase(), signer, signature: k.normalizeSignature(signature) };
  }
  // an ECDSA signature of an enrolled owner is refused before it is kept; when the node cannot say, nothing is kept
  async function refuseHybrid(signer) {
    let pq;
    try {
      pq = await pqOf(signer);
    } catch {
      throw httpError(503, 'Could not check whether this owner is a hybrid account (the node did not answer). Nothing was kept. Try again in a minute.');
    }
    if (pq.enrolled) throw httpError(409, hybridOwnerText(signer, pq));
  }
  // A proposal or approval from an owner who approved on chain (approveHash) instead of signing: the Safe itself says so
  async function checkedApproval(safe, tx, owner) {
    const k = await C();
    let t;
    try {
      t = k.normalizeTx(tx);
      // the form accepts up to 78 digits; a Safe amount is a uint256
      if (t.value > MAX_UINT256) throw new Error('The amount is too large.');
    } catch (err) {
      throw httpError(400, err.message);
    }
    if (!RE_ADDR.test(String(owner || ''))) throw httpError(400, 'Bad owner address.');
    const who = String(owner).toLowerCase();
    const state = await safeState(safe);
    if (!state.isSafe) throw httpError(400, state.reason);
    if (t.nonce < BigInt(state.nonce)) throw httpError(409, `Nonce ${t.nonce} is already used: the Safe is at nonce ${state.nonce}.`);
    if (t.nonce > BigInt(state.nonce + NONCE_AHEAD)) throw httpError(400, `Nonce ${t.nonce} is too far ahead of the Safe (nonce ${state.nonce}).`);
    if (!state.owners.includes(who)) throw httpError(403, `${getAddress(who)} is not an owner of this Safe.`);
    const onChain = await call(safe, k.SAFE_ABI, 'getTransactionHash', [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, t.nonce]);
    const local = k.safeTxHash({ chainId: network.chainId, safe, tx: t });
    if (onChain.toLowerCase() !== local.toLowerCase()) throw httpError(500, 'Safe transaction hash mismatch.');
    const approved = await call(safe, k.SAFE_ABI, 'approvedHashes', [getAddress(who), local]);
    if (BigInt(approved) === 0n) throw httpError(409, `${getAddress(who)} has not approved this transaction on chain yet (approveHash). Wait until the approval is in a block, then try again.`);
    return { t, state, hash: local.toLowerCase(), signer: who };
  }
  const txJson = (t) => JSON.stringify({ to: t.to, value: t.value.toString(), data: t.data, operation: 0, nonce: t.nonce.toString() });

  async function apiPropose(req) {
    rateLimit(req, 'multisig', 120, 3600);
    const b = await readJson(req);
    const safe = String(b.safe || '').toLowerCase();
    if (!RE_ADDR.test(safe)) throw httpError(400, 'Bad Safe address.');
    const note = String(b.note || '').slice(0, 200);
    // an owner who approved on chain (approveHash) proposes without a signature: { safe, tx, approvedBy, note }
    const byApproval = b.approvedBy != null && b.signature == null;
    const { t, state, hash, signer, signature } = byApproval ? await checkedApproval(safe, b.tx || {}, b.approvedBy) : await checked(safe, b.tx || {}, b.signature);
    if (!Q.proposal.get(hash)) {
      const full = noRoom(await C(), safe, state, signer, t);
      if (full) throw httpError(429, full);
      Q.addProposal.run(hash, safe, Number(t.nonce), txJson(t), signer, note, Math.floor(Date.now() / 1000));
      log(`Multisig: transaction ${hash.slice(0, 10)} proposed for Safe ${safe} (nonce ${t.nonce}) by ${signer}`);
    }
    if (byApproval) { answers.delete(safe); return { ok: true, safeTxHash: hash, signer, approvedOnChain: true }; }
    Q.addSig.run(hash, signer, signature, Math.floor(Date.now() / 1000));
    answers.delete(safe);
    return { ok: true, safeTxHash: hash, signer };
  }

  async function apiSign(req) {
    rateLimit(req, 'multisig', 120, 3600);
    const b = await readJson(req);
    const hash = String(b.safeTxHash || '').toLowerCase();
    if (!RE_HASH.test(hash)) throw httpError(400, 'Bad transaction hash.');
    const p = Q.proposal.get(hash);
    if (!p) throw httpError(404, 'Unknown proposal.');
    // { safeTxHash, approvedBy }: the owner's approveHash is in a block; the Safe's answer is read again at once
    if (b.approvedBy != null && b.signature == null) {
      const { signer } = await checkedApproval(p.safe, JSON.parse(p.tx), b.approvedBy);
      answers.delete(p.safe);
      return { ok: true, safeTxHash: hash, signer, approvedOnChain: true };
    }
    const { signer, signature } = await checked(p.safe, JSON.parse(p.tx), b.signature);
    Q.addSig.run(hash, signer, signature, Math.floor(Date.now() / 1000));
    answers.delete(p.safe);
    log(`Multisig: ${signer} signed ${hash.slice(0, 10)} (Safe ${p.safe})`);
    return { ok: true, safeTxHash: hash, signer };
  }

  function apiInfo() {
    const { e, ok } = contracts();
    const view = (x) => (x ? { address: x.address.toLowerCase(), verified: !!x.verified, block: x.block ?? null, deployTx: x.deployTx || null } : null);
    return {
      available: ok, chainId: network.chainId, symbol: network.symbol, version: '1.4.1',
      contracts: { SafeL2: view(e.SafeL2), SafeProxyFactory: view(e.SafeProxyFactory), CompatibilityFallbackHandler: view(e.CompatibilityFallbackHandler), MultiSendCallOnly: view(e.MultiSendCallOnly) },
      codeMatchesCanonical: ok ? !!(e.SafeL2.codeMatchesCanonical && e.SafeProxyFactory.codeMatchesCanonical) : false,
      listed: listedTokens(systemContracts()),
    };
  }

  async function apiSafes(params) {
    const owner = String(params.get('owner') || '').toLowerCase();
    if (!RE_ADDR.test(owner)) throw httpError(400, 'Bad owner address.');
    if (!contracts().ok) return { safes: [] };
    return { safes: await safesOf(owner) };
  }

  return { apiInfo, apiSafes, apiSafe, apiPropose, apiSign, history, pqAccount: pqQuiet };
}

module.exports = { createMultisig };
