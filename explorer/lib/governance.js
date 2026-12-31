const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  encodeFunctionData, decodeFunctionResult, getAddress, hashTypedData, hashMessage, recoverAddress, toEventSelector,
} = require('viem');
const { decodeParams, decodeLog } = require('./abi-safe.js');
const { listedTokens } = require('./addresses.js');
const { createCostCache } = require('./ttlcache.js');
const { ifRefused } = require('./contract-answer.js');

const GOV_CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'governance-core.js')).href;
const MS_CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'multisig-core.js')).href;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const delayText = (s) => { const n = Number(s); return n % 3600 || !n ? `${n} seconds` : `${n / 3600} hour${n === 3600 ? '' : 's'}`; };
const RESCAN = 64;
const CHUNK = 2000;
const MAX_BEHIND = 20; // blocks the events may be behind the node before the answer is refused
// The events the page is made of. No others are read or kept: a Safe also logs every payment to it (SafeReceived), and anybody can
// send it any number of payments of 0.
const USED = ['CallScheduled', 'CallSalt', 'CallExecuted', 'Cancelled', 'MinDelayChange', 'RoleGranted', 'RoleRevoked',
  'Paused', 'Unpaused', 'AdminChanged', 'GuardianChanged', 'SafeMultiSigTransaction', 'ExecutionSuccess', 'ApproveHash'];
const IN_USED = `name IN (${USED.map((n) => `'${n}'`).join(', ')})`;
const CLEAN_ROWS = 5000; // rows of other events (kept by earlier versions) taken out in one scan
const unread = () => Object.assign(new Error('The governance contracts could not be read just now. Try again in a minute.'), { status: 503 });
const SAFE_TX_TYPES = {
  SafeTx: [
    { type: 'address', name: 'to' }, { type: 'uint256', name: 'value' }, { type: 'bytes', name: 'data' }, { type: 'uint8', name: 'operation' },
    { type: 'uint256', name: 'safeTxGas' }, { type: 'uint256', name: 'baseGas' }, { type: 'uint256', name: 'gasPrice' },
    { type: 'address', name: 'gasToken' }, { type: 'address', name: 'refundReceiver' }, { type: 'uint256', name: 'nonce' },
  ],
};
const json = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));
const lc = (a) => String(a || '').toLowerCase();

// pqAccount(address): whether an owner is a hybrid account, whose signature the Safe refuses (lib/multisig.js)
function createGovernance({ db, rpc, systemContracts, network, labels, log, pqAccount = async () => null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS gov_events (
             contract TEXT NOT NULL, block INTEGER NOT NULL, tx TEXT NOT NULL, log_idx INTEGER NOT NULL, ts INTEGER,
             name TEXT NOT NULL, op_id TEXT, args TEXT NOT NULL, PRIMARY KEY (tx, log_idx));
           CREATE INDEX IF NOT EXISTS gov_events_contract ON gov_events (contract, block);
           CREATE INDEX IF NOT EXISTS gov_events_op ON gov_events (op_id);
           CREATE INDEX IF NOT EXISTS gov_events_tx ON gov_events (tx);`);
  const Q = {
    del: db.prepare('DELETE FROM gov_events WHERE block >= ?'),
    ins: db.prepare('INSERT OR REPLACE INTO gov_events (contract, block, tx, log_idx, ts, name, op_id, args) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    clean: db.prepare(`DELETE FROM gov_events WHERE rowid IN (SELECT rowid FROM gov_events WHERE NOT ${IN_USED} LIMIT ${CLEAN_ROWS})`),
    back: db.prepare("UPDATE meta SET v = ? WHERE k LIKE 'gov_scanned:%' AND CAST(v AS INTEGER) > ?"),
    byNames: db.prepare(`SELECT * FROM gov_events WHERE contract = ? AND ${IN_USED} ORDER BY block, log_idx`),
    inTx: db.prepare('SELECT * FROM gov_events WHERE tx = ? ORDER BY log_idx'),
    waiting: db.prepare('SELECT safe_tx_hash, safe, nonce, tx, proposer, note, created_at FROM multisig_proposals WHERE safe = ? AND nonce >= ? ORDER BY nonce DESC LIMIT 200'),
    note: db.prepare('SELECT note FROM multisig_proposals WHERE safe_tx_hash = ?'),
    sigs: db.prepare('SELECT owner, created_at FROM multisig_signatures WHERE safe_tx_hash = ? ORDER BY created_at'),
    meta: db.prepare('SELECT v FROM meta WHERE k = ?'),
    setMeta: db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
    token: db.prepare("SELECT b.token, b.bal, t.symbol, t.decimals FROM token_balances b JOIN tokens t ON t.address = b.token WHERE b.holder = ? AND b.token = ? AND b.bal != '0' AND t.kind = 'ERC-20'"),
  };
  let gov = null;
  let ms = null;
  const core = async () => {
    if (!gov) [gov, ms] = await Promise.all([import(GOV_CORE), import(MS_CORE)]);
    return { gov, ms };
  };

  function config() {
    const r = systemContracts();
    const g = r && r.governance;
    if (!g || !Array.isArray(g.timelocks) || !g.timelocks.length) return null;
    const ok = (x) => x && RE_ADDR.test(x.address || '');
    const listed = new Set(listedTokens(r));
    const timelocks = g.timelocks.filter(ok).map((t) => ({ ...t, address: lc(t.address), proposer: lc(t.proposer), cancellers: (t.cancellers || []).map(lc) }));
    const safes = new Map();
    if (ok(g.governanceSafe)) safes.set(lc(g.governanceSafe.address), { address: lc(g.governanceSafe.address), role: 'governance', label: 'Governance Safe' });
    for (const t of timelocks) if (RE_ADDR.test(t.proposer) && !safes.has(t.proposer)) safes.set(t.proposer, { address: t.proposer, role: 'governance', label: labels[t.proposer] || 'Governance Safe' });
    if (ok(g.guardian)) safes.set(lc(g.guardian.address), { address: lc(g.guardian.address), role: 'guardian', label: 'Guardian Safe' });
    return {
      model: String(g.model || 'Company multisig + timelock').replace(/\s*\([^)]*revision[^)]*\)/i, ''),
      delaySeconds: Number(g.delaySeconds) || null,
      timelocks, listed,
      safes: [...safes.values()],
      guardian: ok(g.guardian) ? lc(g.guardian.address) : null,
      pausable: (g.pausable || []).filter(ok).map((p) => ({ ...p, address: lc(p.address) })),
      treasury: (g.treasury || []).filter(ok).map((t) => ({ ...t, address: lc(t.address) })),
      start: Math.min(...[...timelocks.map((t) => Number(t.block) || 0), ...(g.pausable || []).map((p) => Number(p.block) || 0), Number((g.guardian && g.guardian.block) || 0)].filter((n) => n >= 0)),
    };
  }
  function nameOf(cfg, a) {
    a = lc(a);
    if (labels[a]) return labels[a];
    const t = cfg.timelocks.find((x) => x.address === a);
    if (t) return t.label || 'Timelock';
    const s = cfg.safes.find((x) => x.address === a);
    if (s) return s.label;
    const p = cfg.pausable.find((x) => x.address === a);
    if (p) return p.name;
    const tr = cfg.treasury.find((x) => x.address === a);
    if (tr) return tr.label;
    return null;
  }
  function labelOf(a) {
    const cfg = config();
    return cfg ? nameOf(cfg, a) : null;
  }

  let eventAbi = null;
  let scanning = null;
  let lastScan = 0;
  let scannedHead = -1;
  let rewinds = 0; // counts the reorgs, so a scan that was under way writes nothing
  let cleaned = false;
  async function abi() {
    if (eventAbi) return eventAbi;
    const { gov: g, ms: m } = await core();
    eventAbi = [...g.TIMELOCK_ABI, ...g.PAUSABLE_ABI, ...m.SAFE_ABI].filter((x) => x.type === 'event' && USED.includes(x.name));
    return eventAbi;
  }
  async function scan() {
    const cfg = config();
    if (!cfg) return;
    const rewound = rewinds;
    const addresses = [...new Set([...cfg.timelocks.map((t) => t.address), ...cfg.pausable.map((p) => p.address), ...cfg.safes.map((s) => s.address)])];
    const key = 'gov_scanned:' + addresses.sort().join(',');
    const events = await abi();
    const topics = [...new Set(events.map((e) => toEventSelector(e)))];
    const head = Number(BigInt(await rpc('eth_blockNumber')));
    const done = Number((Q.meta.get(key) || {}).v ?? cfg.start - 1);
    const from = Math.max(cfg.start, done - RESCAN + 1, 0);
    const found = [];
    for (let a = from; a <= head; a += CHUNK) {
      const b = Math.min(head, a + CHUNK - 1);
      const logs = await rpc('eth_getLogs', [{ fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16), address: addresses, topics: [topics] }]);
      for (const l of logs || []) {
        let d;
        try {
          d = decodeLog({ abi: events, data: l.data, topics: l.topics });
        } catch {
          continue;
        }
        found.push({ l, d });
      }
    }
    const ts = new Map();
    for (const n of [...new Set(found.map((f) => f.l.blockNumber))]) {
      const blk = await rpc('eth_getBlockByNumber', [n, false]);
      ts.set(n, blk ? Number(BigInt(blk.timestamp)) : null);
    }
    if (rewound !== rewinds) return; // the index went back meanwhile: read again
    db.exec('BEGIN');
    try {
      if (!cleaned && Q.clean.run().changes < CLEAN_ROWS) cleaned = true;
      Q.del.run(from);
      for (const { l, d } of found) {
        const opId = d.args && d.args.id ? lc(d.args.id) : null;
        Q.ins.run(lc(l.address), Number(BigInt(l.blockNumber)), lc(l.transactionHash), Number(BigInt(l.logIndex)), ts.get(l.blockNumber), d.eventName, opId, json(d.args || {}));
      }
      Q.setMeta.run(key, String(head));
      scannedHead = head;
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    lastScan = Date.now();
  }
  // The events after block `last` belong to a branch that is gone (called when the index goes back; the scan itself reads only the
  // last RESCAN blocks again).
  function onRewind(last) {
    rewinds++;
    Q.del.run(last + 1);
    Q.back.run(String(last), last);
    scannedHead = Math.min(scannedHead, last);
    cache = null;
  }
  // Rejects when the events cannot be read up to `target`: a list without the last operations looks like "nothing is queued".
  async function ensureScanned(target = null) {
    let failed = null;
    for (let pass = 0; pass < 2; pass++) {
      let head = target;
      if (head == null) {
        try {
          head = Number(BigInt(await rpc('eth_blockNumber')));
        } catch {
          head = scannedHead + 1;
        }
      }
      if (scannedHead >= head) return;
      if (scanning) failed = await scanning;
      if (scannedHead >= head) return;
      scanning = scan().then(() => null, (e) => { log(`Governance: scan failed: ${e.message}`); return e; }).finally(() => (scanning = null));
      failed = await scanning;
    }
    if (target != null && (failed || scannedHead < target - MAX_BEHIND)) throw unread();
  }
  function start() {
    setInterval(() => ensureScanned().catch(() => {}), 15000).unref();
    ensureScanned().catch(() => {});
  }

  async function call(to, abiDef, functionName, args = []) {
    const out = await rpc('eth_call', [{ to, data: encodeFunctionData({ abi: abiDef, functionName, args }) }, 'latest']);
    return decodeFunctionResult({ abi: abiDef, functionName, data: out });
  }
  const safeCall = (p) => p.catch(() => null);
  // null only when the contract has no such function. A node that does not answer is an error: without it a role would look empty,
  // or a signature of a former owner would count.
  const readCall = (...a) => call(...a).catch(ifRefused(null)).catch((e) => { log(`Governance: ${a[2]} of ${a[0]} could not be read: ${e.message}`); throw unread(); });

  function signersOf(safe, a) {
    const [nonce, , threshold] = decodeParams([{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }], a.additionalInfo);
    const hash = hashTypedData({
      domain: { chainId: network.chainId, verifyingContract: getAddress(safe) }, types: SAFE_TX_TYPES, primaryType: 'SafeTx',
      message: { to: a.to, value: BigInt(a.value), data: a.data, operation: Number(a.operation), safeTxGas: BigInt(a.safeTxGas), baseGas: BigInt(a.baseGas), gasPrice: BigInt(a.gasPrice), gasToken: a.gasToken, refundReceiver: a.refundReceiver, nonce },
    });
    // the Safe reads the first `threshold` signatures only; anyone may send more behind them, which say nothing
    const sig = String(a.signatures).slice(2, 2 + 130 * Math.min(Number(threshold), 100));
    return { nonce: Number(nonce), threshold: Number(threshold), safeTxHash: hash, signersAsync: (async () => {
      const out = [];
      for (let i = 0; i + 130 <= sig.length; i += 130) {
        const r = '0x' + sig.slice(i, i + 64);
        const s = '0x' + sig.slice(i + 64, i + 128);
        const v = parseInt(sig.slice(i + 128, i + 130), 16);
        let owner;
        let how;
        try {
        if (v === 0 || v === 1) {
          owner = '0x' + r.slice(-40);
          how = v === 0 ? 'contract signature' : 'approved on-chain or sent the transaction';
        } else if (v > 30) {
          owner = await recoverAddress({ hash: hashMessage({ raw: hash }), signature: r + s.slice(2) + (v - 4).toString(16).padStart(2, '0') });
          how = 'signed (eth_sign)';
        } else {
          owner = await recoverAddress({ hash, signature: r + s.slice(2) + v.toString(16).padStart(2, '0') });
          how = 'signed (EIP-712)';
        }
        } catch {
          continue; // not a signature
        }
        out.push({ owner: lc(owner), how });
      }
      return out;
    })() };
  }

  // Holdings of the Treasury and the timelocks: listed tokens only, each asked by its address, so a token anybody can make and
  // send ("USDT", 1,000,000) is never shown as held and cannot push real ones out
  function heldListed(cfg, address) {
    return [...cfg.listed].map((t) => Q.token.get(address, t)).filter(Boolean).sort((a, b) => String(a.symbol).localeCompare(String(b.symbol))).slice(0, 20).map((x) => ({ token: x.token, symbol: x.symbol, decimals: x.decimals, balance: x.bal }));
  }

  let cache = null;
  // one computation at a time, shared by everyone who asks meanwhile
  let computing = null;
  function apiGovernance() {
    return computing || (computing = computeGovernance().finally(() => { computing = null; }));
  }
  async function computeGovernance() {
    const cfg = config();
    if (!cfg) return { available: false, chainId: network.chainId, reason: `No governance contracts on ${network.name} yet. On Mainnet they are part of the launch genesis.` };
    const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
    if (cache && cache.block === latest.number && Date.now() - cache.at < 4000) return cache.body;
    await ensureScanned(Number(BigInt(latest.number)));
    const { gov: g, ms: m } = await core();
    const now = Number(BigInt(latest.timestamp));
    const names = {};
    for (const a of [...cfg.timelocks.map((t) => t.address), ...cfg.safes.map((s) => s.address), ...cfg.pausable.map((p) => p.address), ...cfg.treasury.map((t) => t.address)]) names[a] = nameOf(cfg, a);
    const tokenInfo = {};
    for (const t of db.prepare("SELECT address, symbol, decimals FROM tokens WHERE kind = 'ERC-20'").all()) tokenInfo[t.address] = { symbol: t.symbol, decimals: t.decimals, listed: cfg.listed.has(t.address) };
    const describe = (c) => g.describeAction(c, { symbol: network.symbol, tokens: tokenInfo, names }).text;
    // a queued operation that queues others: each of them in words, with the days it waits after this one
    const inside = (c) => {
      const tl = cfg.timelocks.find((t) => t.address === lc(c.target)), d = tl ? g.decodeTimelockTx({ to: c.target, data: c.data }, tl.address) : null;
      return d && d.kind === 'schedule' ? `Queue: ${describe(d.action)}, ${Math.round(Number(d.delay) / 86400)} days after this runs` : describe(c);
    };
    const batchText = (d, where) => `Queue ${d.calls.length} calls in ${where || 'timelock'}: ${d.calls.slice(0, 20).map((c, i) => `${i + 1}. ${describe(c)}`).join('; ')}${d.calls.length > 20 ? '; and more' : ''}`;

    const safes = [];
    for (const s of cfg.safes) {
      const [owners, threshold, nonce] = await Promise.all([readCall(s.address, m.SAFE_ABI, 'getOwners'), readCall(s.address, m.SAFE_ABI, 'getThreshold'), readCall(s.address, m.SAFE_ABI, 'nonce')]);
      safes.push({ ...s, owners: (owners || []).map(lc), threshold: threshold == null ? null : Number(threshold), nonce: nonce == null ? null : Number(nonce) });
    }
    const safeOf = (a) => safes.find((s) => s.address === lc(a));

    const votes = [];
    for (const s of safes) {
      for (const e of Q.byNames.all(s.address)) {
        if (e.name !== 'SafeMultiSigTransaction') continue;
        const a = JSON.parse(e.args);
        const info = signersOf(s.address, a);
        const signers = await info.signersAsync;
        const inTx = Q.inTx.all(e.tx);
        const ok = inTx.some((x) => x.contract === s.address && x.name === 'ExecutionSuccess' && lc(JSON.parse(x.args).txHash) === lc(info.safeTxHash));
        const tl = cfg.timelocks.find((t) => t.address === lc(a.to));
        const d = tl ? g.decodeTimelockTx({ to: a.to, data: a.data }, tl.address) : null;
        let text;
        if (d && d.kind === 'schedule') text = `Queue in ${names[tl.address] || 'timelock'}: ${describe(d.action)}`;
        else if (d && d.kind === 'scheduleBatch') text = batchText(d, names[tl.address]);
        else if (d && d.kind === 'cancel') text = `Cancel queued operation ${d.id.slice(0, 10)}…`;
        else text = describe({ target: a.to, value: a.value, data: a.data });
        votes.push({
          safe: s.address, safeLabel: s.label, role: s.role, tx: e.tx, block: e.block, timestamp: e.ts, nonce: info.nonce, safeTxHash: info.safeTxHash,
          threshold: info.threshold, signers: signers.map((x) => ({ ...x, label: labels[x.owner] || null })), result: ok ? 'executed' : 'failed', text,
          operationId: d && d.id ? lc(d.id) : null, operationKind: d ? d.kind : null,
        });
      }
    }
    votes.sort((x, y) => y.block - x.block);
    const collecting = [];
    for (const s of safes) {
      if (s.nonce == null) continue;
      const rows = Q.waiting.all(s.address, s.nonce);
      const approved = new Map(); // safeTxHash -> owner -> time of the approval on chain
      if (rows.length) for (const e of Q.byNames.all(s.address)) if (e.name === 'ApproveHash') { const a = JSON.parse(e.args), h = lc(a.approvedHash); approved.set(h, (approved.get(h) || new Map()).set(lc(a.owner), e.ts)); }
      const hybrid = new Map();
      for (const p of rows) {
        const tx = JSON.parse(p.tx);
        // only what the Safe will count: signatures of its owners of today, and their approvals on chain
        const chain = approved.get(p.safe_tx_hash) || new Map(), mine = (o) => !s.owners.length || s.owners.includes(o), signed = [];
        for (const x of Q.sigs.all(p.safe_tx_hash)) {
          if (!mine(x.owner) || chain.has(x.owner)) continue;
          if (!hybrid.has(x.owner)) hybrid.set(x.owner, await safeCall(pqAccount(x.owner)));
          const h = hybrid.get(x.owner);
          if (!h || !h.enrolled) signed.push({ owner: x.owner, label: labels[x.owner] || null, at: x.created_at });
        }
        for (const [owner, at] of chain) if (mine(owner)) signed.push({ owner, label: labels[owner] || null, at });
        const tl = cfg.timelocks.find((t) => t.address === lc(tx.to));
        const d = tl ? g.decodeTimelockTx(tx, tl.address) : null;
        collecting.push({
          safe: s.address, safeLabel: s.label, safeTxHash: p.safe_tx_hash, nonce: p.nonce, note: p.note || '', createdAt: p.created_at,
          signers: signed, threshold: s.threshold,
          text: d && d.kind === 'schedule' ? `Queue in ${names[tl.address] || 'timelock'}: ${describe(d.action)}` : d && d.kind === 'scheduleBatch' ? batchText(d, names[tl.address]) : d && d.kind === 'cancel' ? `Cancel queued operation ${d.id.slice(0, 10)}…` : describe({ target: tx.to, value: tx.value, data: tx.data }),
        });
      }
    }

    const timelocks = [];
    const operations = [];
    for (const t of cfg.timelocks) {
      const [minDelay, balance] = await Promise.all([readCall(t.address, g.TIMELOCK_ABI, 'getMinDelay'), rpc('eth_getBalance', [t.address, 'latest'])]);
      const evs = Q.byNames.all(t.address);
      const who = [...new Set([t.proposer, ...t.cancellers, ...cfg.safes.map((s) => s.address), t.address, '0x0000000000000000000000000000000000000000',
        ...evs.filter((e) => e.name === 'RoleGranted' || e.name === 'RoleRevoked').map((e) => lc(JSON.parse(e.args).account))].filter((a) => RE_ADDR.test(a)))];
      const roles = {};
      for (const [rk, rv] of Object.entries(g.ROLES)) {
        roles[rk] = [];
        for (const a of who) if (await readCall(t.address, g.TIMELOCK_ABI, 'hasRole', [rv, a])) roles[rk].push({ address: a, label: a === '0x0000000000000000000000000000000000000000' ? 'Anyone' : a === t.address ? 'The timelock itself' : nameOf(cfg, a) });
      }
      const ops = new Map();
      for (const e of evs) {
        const a = JSON.parse(e.args);
        if (!e.op_id) continue;
        if (!ops.has(e.op_id)) ops.set(e.op_id, { id: e.op_id, timelock: t.address, calls: [], salt: null, predecessor: null, delay: null, scheduled: null, executed: null, cancelled: null });
        const o = ops.get(e.op_id);
        if (e.name === 'CallScheduled') {
          // a cancelled operation may be queued again under the same id: it begins anew
          if (o.cancelled) Object.assign(o, { calls: [], scheduled: null, cancelled: null });
          o.calls[Number(a.index)] = { target: lc(a.target), value: a.value, data: a.data };
          o.predecessor = a.predecessor;
          o.delay = Number(a.delay);
          if (!o.scheduled) o.scheduled = { block: e.block, tx: e.tx, timestamp: e.ts };
        } else if (e.name === 'CallSalt') o.salt = a.salt;
        else if (e.name === 'CallExecuted') o.executed = { block: e.block, tx: e.tx, timestamp: e.ts };
        else if (e.name === 'Cancelled') o.cancelled = { block: e.block, tx: e.tx, timestamp: e.ts };
      }
      for (const o of ops.values()) {
        if (!o.scheduled) continue;
        o.readyAt = o.scheduled.timestamp + o.delay;
        o.status = o.executed ? 'executed' : o.cancelled ? 'cancelled' : now >= o.readyAt ? 'ready' : 'queued';
        o.secondsLeft = o.status === 'queued' ? o.readyAt - now : 0;
        o.salt = o.salt || '0x' + '0'.repeat(64);
        o.calls = o.calls.filter(Boolean).map((c) => ({ ...c, text: inside(c) }));
        o.timelockLabel = names[t.address];
        // one transaction can run several Safe transactions: the one that queued this operation, else the only one there is
        const inTx = votes.filter((x) => x.tx === o.scheduled.tx), exact = inTx.find((x) => x.operationId === lc(o.id) && /^schedule/.test(x.operationKind));
        const v = exact || (inTx.length === 1 ? inTx[0] : null);
        // the title is the note of the proposal that queued it; a note is not signed, so no other proposal can name it
        o.title = (exact && (Q.note.get(lc(exact.safeTxHash)) || {}).note) || null;
        o.queuedBy = v ? { safe: v.safe, safeLabel: v.safeLabel, signers: v.signers, threshold: v.threshold } : null;
        const vc = o.cancelled ? votes.find((x) => x.tx === o.cancelled.tx && x.operationId === lc(o.id) && x.operationKind === 'cancel') || votes.find((x) => x.tx === o.cancelled.tx) : null;
        o.cancelledBy = o.cancelled ? (vc ? { safe: vc.safe, safeLabel: vc.safeLabel, signers: vc.signers } : null) : null;
        operations.push(o);
      }
      timelocks.push({
        address: t.address, label: names[t.address], minDelay: minDelay == null ? null : Number(minDelay), balance: BigInt(balance).toString(),
        tokens: heldListed(cfg, t.address),
        roles, block: t.block ?? null,
        history: evs.filter((e) => ['MinDelayChange', 'RoleGranted', 'RoleRevoked'].includes(e.name)).map((e) => {
          const a = JSON.parse(e.args);
          const text = e.name === 'MinDelayChange' ? (Number(a.oldDuration) === 0 ? `Delay set to ${delayText(a.newDuration)}` : `Delay changed from ${delayText(a.oldDuration)} to ${delayText(a.newDuration)}`)
            : `${e.name === 'RoleGranted' ? 'Granted' : 'Revoked'} ${g.ROLE_NAME[a.role] || a.role} ${e.name === 'RoleGranted' ? 'to' : 'from'} ${nameOf(cfg, a.account) || a.account}`;
          return { block: e.block, tx: e.tx, timestamp: e.ts, text };
        }),
      });
    }
    operations.sort((x, y) => y.scheduled.block - x.scheduled.block);

    const pausable = [];
    for (const p of cfg.pausable) {
      const [paused, admin, guardian] = await Promise.all([readCall(p.address, g.PAUSABLE_ABI, 'paused'), readCall(p.address, g.PAUSABLE_ABI, 'admin'), readCall(p.address, g.PAUSABLE_ABI, 'guardian')]);
      pausable.push({
        address: p.address, name: p.name, paused: paused == null ? null : !!paused, admin: admin && lc(admin), adminLabel: admin && nameOf(cfg, admin), guardian: guardian && lc(guardian), guardianLabel: guardian && nameOf(cfg, guardian),
        history: Q.byNames.all(p.address).filter((e) => ['Paused', 'Unpaused', 'AdminChanged', 'GuardianChanged'].includes(e.name)).map((e) => {
          const a = JSON.parse(e.args);
          const by = a.by ? nameOf(cfg, a.by) || a.by : null;
          const text = e.name === 'Paused' ? `Paused by ${by}` : e.name === 'Unpaused' ? `Unpaused by ${by}` : e.name === 'AdminChanged' ? `Admin set to ${nameOf(cfg, a.newAdmin) || a.newAdmin}` : `Guardian set to ${nameOf(cfg, a.newGuardian) || a.newGuardian}`;
          return { block: e.block, tx: e.tx, timestamp: e.ts, event: e.name, text };
        }).reverse(),
      });
    }

    const treasury = [];
    for (const t of cfg.treasury) {
      treasury.push({ address: t.address, label: t.label || names[t.address], kind: t.kind || null, balance: BigInt(await rpc('eth_getBalance', [t.address, 'latest'])).toString(), tokens: heldListed(cfg, t.address) });
    }
    const count = (s) => operations.filter((o) => o.status === s).length;
    const body = {
      available: true, chainId: network.chainId, symbol: network.symbol, model: cfg.model, delaySeconds: cfg.delaySeconds, now, block: Number(BigInt(latest.number)),
      safes, guardian: cfg.guardian, timelocks, operations, votes, collecting, pausable, treasury,
      totals: { queued: count('queued'), ready: count('ready'), executed: count('executed'), cancelled: count('cancelled'), treasury: treasury.reduce((s, t) => s + BigInt(t.balance), 0n).toString() },
    };
    cache = { at: Date.now(), block: latest.number, body };
    return body;
  }

  // The movements of the treasury addresses, newest first. Anybody can send them any number of token transfers for next to nothing,
  // so nothing here reads or sorts all of them: each address is read in the order of an index, as a sender and as a recipient (not
  // from another treasury address, that row is the sender's), and the parts are merged into one list of at most MOVES rows, which all
  // pages share: rows that do not count (value 0) are walked once, not once for every page. Token transfers are read per listed
  // token: a token anybody can make and send here is not a movement of the Treasury.
  const MOVES = 10_000;
  const kept = createCostCache({ ttlMs: 3000, max: 1 });
  let parts = { of: '', list: [] };
  function partsOf(addrs, listed) {
    const of = [...addrs, '', ...listed].join();
    if (parts.of === of) return parts.list;
    const others = `(sender IS NULL OR sender NOT IN (${addrs.map(() => '?').join(',')}))`;
    const tables = [
      ["'tx' AS kind, hash AS tx, block, ts, sender, recipient, value, NULL AS token", 'txs', "status = 1 AND value != '0'", 'block DESC, idx DESC'],
      ["'internal' AS kind, tx, block, ts, sender, recipient, value, NULL AS token", 'internal_txs', `value IS NOT NULL AND value != '0' AND (error IS NULL OR error = '') AND depth > 0
        AND EXISTS (SELECT 1 FROM txs p WHERE p.hash = internal_txs.tx AND p.status = 1)`, 'block DESC, tx, idx'],
      ...listed.map((t) => ["'token' AS kind, tx, block, ts, sender, recipient, value, token", 'transfers', 'token = ?', 'block DESC, log_idx DESC', t]),
    ];
    const list = [];
    for (const [cols, table, which, order, token] of tables) for (const a of addrs) for (const [side, args] of [['sender = ?', [a]], [`recipient = ? AND ${others}`, [a, ...addrs]]]) {
      list.push({ args: token ? [...args, token] : args, rows: db.prepare(`SELECT ${cols} FROM ${table} WHERE ${side} AND ${which} ORDER BY ${order}`) });
    }
    parts = { of, list };
    return list;
  }
  function movements(addrs, listed) {
    const list = partsOf(addrs, listed);
    const open = list.map((p) => p.rows.iterate(...p.args));
    try {
      const heads = open.map((it) => it.next());
      const rows = [];
      while (rows.length < MOVES) {
        let best = -1;
        for (let i = 0; i < heads.length; i++) if (!heads[i].done && (best < 0 || heads[i].value.block > heads[best].value.block)) best = i;
        if (best < 0) break;
        rows.push(heads[best].value);
        heads[best] = open[best].next();
      }
      return rows;
    } finally {
      for (const it of open) it.return();
    }
  }

  async function apiTreasury(params) {
    const cfg = config();
    if (!cfg || !cfg.treasury.length) return { available: false, rows: [], total: 0 };
    const addrs = cfg.treasury.map((t) => t.address);
    const size = 25;
    // a whole page number, no deeper than the other lists
    const page = Math.floor(Math.max(1, Math.min(MOVES / size, Number(params.get('page')) || 1)));
    const listed = [...cfg.listed].sort();
    const all = kept.keep([...addrs, '', ...listed].join(), () => movements(addrs, listed)), total = all.length;
    const rows = all.slice((page - 1) * size, page * size);
    const tok = db.prepare('SELECT symbol, decimals FROM tokens WHERE address = ?');
    return {
      available: true, page, pageSize: size, total,
      rows: rows.map((r) => {
        const out = addrs.includes(r.sender);
        const inn = addrs.includes(r.recipient);
        const t = r.token ? tok.get(r.token) : null;
        return {
          kind: r.kind, tx: r.tx, block: r.block, timestamp: r.ts, from: r.sender, to: r.recipient, value: r.value, token: r.token,
          symbol: r.token ? (t && t.symbol) || null : network.symbol, decimals: r.token ? (t ? t.decimals : null) : 18,
          direction: out && inn ? 'internal' : out ? 'out' : 'in', fromLabel: nameOf(cfg, r.sender), toLabel: nameOf(cfg, r.recipient),
        };
      }),
    };
  }

  return { apiGovernance, apiTreasury, labelOf, start, scan, onRewind, config, heldListed };
}

module.exports = { createGovernance };
