'use strict';
// The OysBio bridge for the explorer API (Hyperlane warp routes): the routes and their backing (coins locked on the
// remote chain against tokens issued here), the bridge's own validators and relayer and their gas, the health of each
// direction (backing, relayer gas left for deliveries, transfers waiting too long), the smart-routing contract of each
// route, recent transfers in both directions with their delivery state, and one message or one account. Read-only. The remote chain is read from
// this server (the pages only talk to this API and to the visitor's wallet).
//
// Registry: chain/<network>/contracts.json "bridge" (only the testnet has one; the mainnet page stays status-only).
const { encodeFunctionData, decodeFunctionResult, toEventSelector, parseAbi, formatEther } = require('viem');
const { decodeLog } = require('./abi-safe.js');
// the bridge agents on this server, read from their own local metrics: lib/bridge-agents.js
const { agentList, agentFigures } = require('./bridge-agents.js');
const AGENTS = agentList(process.env.BRIDGE_AGENT_METRICS);

const lc = (a) => String(a || '').toLowerCase();
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RE_HASH = /^0x[0-9a-fA-F]{64}$/;
const TTL = 15000;
const CHUNK = { local: 2000, remote: 1000 };
const RESCAN = { local: 32, remote: 16 };
const MAX_REMOTE_CHUNKS = 40; // per refresh, so a long gap never blocks a request for long
// The public remote RPCs answer from several servers that can be a block apart: a range up to the head one of them gave can be
// refused by the next ("block range extends beyond current head block"). The remote side stops this many blocks short of the head
// it read; the next refresh covers them.
const REMOTE_LAG = 2;
const CALL_GAS = '0x30d40';
const b32 = (a) => '0x' + lc(a).replace(/^0x/, '').padStart(64, '0');
const from32 = (h) => '0x' + String(h).slice(-40).toLowerCase();

const ROUTER = parseAbi([
  'event SentTransferRemote(uint32 indexed destination, bytes32 indexed recipient, uint256 amountOrId)',
  'event ReceivedTransferRemote(uint32 indexed origin, bytes32 indexed recipient, uint256 amountOrId)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) view returns ((address token, uint256 amount)[])',
]);
// The native coin a transfer needs on top of the amount: the quotes in the native coin, minus the amount itself where the
// route's token is the native coin (a lock route quotes the amount as a native quote too).
// a Hyperlane collateral router (HypERC20Collateral) names the token it locks
const COLLATERAL = parseAbi(['function wrappedToken() view returns (address)']);
const nativeFee = (quotes, amount, nativeRoute) => {
  let sum = 0n;
  for (const q of quotes) if (/^0x0{40}$/i.test(q.token)) sum += q.amount;
  return nativeRoute ? sum - amount : sum;
};
const PROBE = 10n ** 15n;
// Route health. A delivery is one Mailbox.process (multisig ISM check, then the mint or release) paid by the relayer on the
// destination chain; DELIVERY_GAS is that with room. The gas price used is never below GAS_FLOOR, so a quiet test chain
// (Sepolia at a few wei) does not make a nearly empty relayer look healthy.
const DELIVERY_GAS = 400000n;
const GAS_FLOOR = 100000000n;
const LOW_DELIVERIES = 20;
const SLOW_SECONDS = 10 * 60;
const MAILBOX = parseAbi([
  'event DispatchId(bytes32 indexed messageId)',
  'event ProcessId(bytes32 indexed messageId)',
  'function delivered(bytes32) view returns (bool)',
]);
const T = {
  sent: toEventSelector('SentTransferRemote(uint32,bytes32,uint256)'),
  received: toEventSelector('ReceivedTransferRemote(uint32,bytes32,uint256)'),
  dispatchId: toEventSelector('DispatchId(bytes32)'),
  processId: toEventSelector('ProcessId(bytes32)'),
};

function createBridge({ db, rpc, systemContracts, network, httpError, log }) {
  db.exec(`CREATE TABLE IF NOT EXISTS bridge_msgs (
             id TEXT PRIMARY KEY, route TEXT NOT NULL, direction TEXT NOT NULL, origin INTEGER NOT NULL, destination INTEGER NOT NULL,
             sender TEXT, recipient TEXT NOT NULL, amount TEXT NOT NULL, tx TEXT NOT NULL, block INTEGER NOT NULL, ts INTEGER,
             delivered_tx TEXT, delivered_block INTEGER, delivered_ts INTEGER);
           CREATE INDEX IF NOT EXISTS bridge_msgs_block ON bridge_msgs (ts DESC);
           CREATE INDEX IF NOT EXISTS bridge_msgs_people ON bridge_msgs (recipient, sender);
           CREATE TABLE IF NOT EXISTS bridge_done (id TEXT PRIMARY KEY, tx TEXT NOT NULL, block INTEGER NOT NULL, ts INTEGER);`);
  // A delivery (ProcessId on the destination) can be indexed before its dispatch (on the other chain), so deliveries
  // are kept on their own and joined to the transfers after every scan.
  const Q = {
    ins: db.prepare(`INSERT INTO bridge_msgs (id, route, direction, origin, destination, sender, recipient, amount, tx, block, ts)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`),
    done: db.prepare('INSERT INTO bridge_done (id, tx, block, ts) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING'),
    join: db.prepare(`UPDATE bridge_msgs SET delivered_tx = (SELECT tx FROM bridge_done d WHERE d.id = bridge_msgs.id),
                        delivered_block = (SELECT block FROM bridge_done d WHERE d.id = bridge_msgs.id),
                        delivered_ts = (SELECT ts FROM bridge_done d WHERE d.id = bridge_msgs.id)
                      WHERE delivered_tx IS NULL AND id IN (SELECT id FROM bridge_done)`),
    // what the index holds of a range that is read again, and how a row goes whose block a reorg took away
    sentIn: db.prepare('SELECT id, tx, block FROM bridge_msgs WHERE direction = ? AND block BETWEEN ? AND ?'),
    doneIn: db.prepare('SELECT d.id, d.tx, d.block FROM bridge_done d JOIN bridge_msgs m ON m.id = d.id WHERE m.direction = ? AND d.block BETWEEN ? AND ?'),
    dropSent: db.prepare('DELETE FROM bridge_msgs WHERE id = ?'),
    dropDone: db.prepare('DELETE FROM bridge_done WHERE id = ?'),
    undeliver: db.prepare('UPDATE bridge_msgs SET delivered_tx = NULL, delivered_block = NULL, delivered_ts = NULL WHERE id = ?'),
    recent: db.prepare('SELECT * FROM bridge_msgs ORDER BY ts DESC LIMIT ?'),
    mine: db.prepare('SELECT * FROM bridge_msgs WHERE recipient = ? OR sender = ? ORDER BY ts DESC LIMIT 50'),
    one: db.prepare('SELECT * FROM bridge_msgs WHERE id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n, SUM(delivered_tx IS NOT NULL) AS d FROM bridge_msgs'),
    pending: db.prepare('SELECT direction, COUNT(*) AS n, MIN(ts) AS oldest FROM bridge_msgs WHERE delivered_tx IS NULL GROUP BY direction'),
    clear: db.prepare('DELETE FROM bridge_msgs'),
    clearDone: db.prepare('DELETE FROM bridge_done'),
    meta: db.prepare('SELECT v FROM meta WHERE k = ?'),
    setMeta: db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
  };

  // ---- configuration (registry, re-read when the file changes) ----
  function config() {
    const reg = systemContracts();
    const c = reg && reg.bridge;
    if (!c || c.status !== 'live' || !c.local || !c.remote || !Array.isArray(c.routes) || !c.routes.length) return null;
    if (!RE_ADDR.test(c.local.mailbox || '') || !RE_ADDR.test(c.remote.mailbox || '') || !Number.isInteger(c.remote.chainId)) return null;
    const rpcs = (Array.isArray(c.remote.rpc) ? c.remote.rpc : [c.remote.rpc]).filter((u) => /^https:\/\/[^\s/]+/.test(String(u || '')));
    if (!rpcs.length) return null;
    const routes = c.routes.filter((r) => RE_ADDR.test(r.local || '') && RE_ADDR.test(r.remote || '')).map((r) => ({
      symbol: String(r.symbol || ''), remoteSymbol: String(r.remoteSymbol || ''), name: String(r.name || ''), decimals: Number(r.decimals || 18),
      kind: String(r.kind || ''), local: lc(r.local), remote: lc(r.remote),
      // the token a collateral route locks on the remote chain (else read from the router: wrappedToken())
      remoteToken: RE_ADDR.test(r.remoteToken || '') ? lc(r.remoteToken) : null,
      // smart routing: the contract that swaps any OysBio DeFi token into this route's token and bridges it in one transaction
      swapBridge: r.swapBridge && RE_ADDR.test(r.swapBridge.address || '') ? lc(r.swapBridge.address) : null,
    }));
    if (!routes.length) return null;
    const key = JSON.stringify([c.local.mailbox, c.remote.mailbox, routes.map((r) => [r.local, r.remote])]);
    return {
      key, name: String(c.name || 'OysBio Bridge'), localChainId: Number(network.chainId),
      local: { mailbox: lc(c.local.mailbox), deployBlock: Number(c.local.deployBlock || 0) },
      remote: {
        chainId: c.remote.chainId, name: String(c.remote.name || ''), symbol: String(c.remote.symbol || 'ETH'), explorer: String(c.remote.explorer || ''),
        mailbox: lc(c.remote.mailbox), deployBlock: Number(c.remote.deployBlock || 0), rpcs, walletRpc: String(c.remote.walletRpc || rpcs[0]),
      },
      routes, validators: c.validators || {}, relayer: RE_ADDR.test(c.relayer || '') ? lc(c.relayer) : null, note: String(c.note || ''),
    };
  }

  // the remote chain, read from this server. The remote RPCs are public endpoints run by others: each one is asked for its chain
  // ID before it is used (again every REMOTE_CHECK_MS and after any failure) and skipped when it serves another chain, and an
  // answer larger than REMOTE_MAX_BYTES is dropped instead of read into memory.
  const REMOTE_MAX_BYTES = 8 * 1024 * 1024;
  const REMOTE_CHECK_MS = 10 * 60 * 1000;
  const remoteChain = new Map(); // url -> time its chain ID was last found right
  async function readCapped(res, max) {
    const len = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : 0);
    if (Number.isFinite(len) && len > max) {
      try { if (res.body) await res.body.cancel(); } catch {}
      throw new Error('remote answer too large');
    }
    if (!res.body) return typeof res.json === 'function' ? res.json() : null;
    const chunks = [];
    let size = 0;
    // leaving the loop early (the throw) cancels the rest of the download
    for await (const c of res.body) {
      size += c.length;
      if (size > max) throw new Error('remote answer too large');
      chunks.push(c);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  async function post(url, method, params) {
    const r = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'oysbio-explorer' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000),
    });
    const j = await readCapped(r, REMOTE_MAX_BYTES);
    if (!j || typeof j !== 'object') throw new Error('not a JSON-RPC answer');
    if (j.error) throw new Error(j.error.message || 'rpc error');
    return j.result;
  }
  let remoteIdx = 0;
  async function remote(method, params = []) {
    const c = config();
    let last;
    for (let i = 0; i < c.remote.rpcs.length; i++) {
      const url = c.remote.rpcs[(remoteIdx + i) % c.remote.rpcs.length];
      try {
        if (!(Date.now() - (remoteChain.get(url) || 0) < REMOTE_CHECK_MS)) {
          const id = Number(BigInt(await post(url, 'eth_chainId', [])));
          if (id !== c.remote.chainId) throw new Error(`an RPC serves chain ${id}, not ${c.remote.chainId}`);
          remoteChain.set(url, Date.now());
        }
        const result = await post(url, method, params);
        remoteIdx = (remoteIdx + i) % c.remote.rpcs.length;
        return result;
      } catch (e) {
        remoteChain.delete(url);
        last = e;
      }
    }
    throw new Error(`remote chain not reachable: ${last ? last.message : ''}`);
  }
  const call = async (side, to, abi, functionName, args = []) => {
    const data = encodeFunctionData({ abi, functionName, args });
    const p = [{ to, data, gas: CALL_GAS }, 'latest'];
    const out = side === 'remote' ? await remote('eth_call', p) : await rpc('eth_call', p);
    return decodeFunctionResult({ abi, functionName, data: out });
  };
  const balance = async (side, address) => BigInt(side === 'remote' ? await remote('eth_getBalance', [address, 'latest']) : await rpc('eth_getBalance', [address, 'latest']));

  // ---- indexing both chains ----
  const tsCache = new Map();
  async function blockTs(side, n) {
    const k = `${side}:${n}`;
    if (tsCache.has(k)) return tsCache.get(k);
    const hex = '0x' + n.toString(16);
    const b = side === 'remote' ? await remote('eth_getBlockByNumber', [hex, false]) : await rpc('eth_getBlockByNumber', [hex, false]);
    const ts = b ? Number(b.timestamp) : null;
    if (tsCache.size > 2000) tsCache.clear();
    tsCache.set(k, ts);
    return ts;
  }
  async function scan(side, c, from, to) {
    const get = (address, topic0) => {
      const f = { fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), address, topics: [topic0] };
      return side === 'remote' ? remote('eth_getLogs', [f]) : rpc('eth_getLogs', [f]);
    };
    const routers = c.routes.map((r) => (side === 'remote' ? r.remote : r.local));
    const mailbox = side === 'remote' ? c.remote.mailbox : c.local.mailbox;
    const [sent, ids, processed] = await Promise.all([get(routers, T.sent), get(mailbox, T.dispatchId), get(mailbox, T.processId)]);
    // a transfer or a delivery that is not in its block any more is gone with that block: it may come again in another one
    const has = (list, r, idOf) => list.some((l) => lc(l.transactionHash) === r.tx && Number(l.blockNumber) === r.block && (!idOf || lc(l.topics[1]) === r.id));
    for (const r of Q.sentIn.all(side === 'remote' ? 'in' : 'out', from, to)) if (!has(sent, r)) { Q.dropSent.run(r.id); fresh = true; }
    for (const r of Q.doneIn.all(side === 'remote' ? 'out' : 'in', from, to)) if (!has(processed, r, true)) { Q.dropDone.run(r.id); Q.undeliver.run(r.id); fresh = true; }
    // a transfer is the SentTransferRemote of a router and the DispatchId that follows it in the same transaction
    for (const l of sent) {
      const route = c.routes.find((r) => (side === 'remote' ? r.remote : r.local) === lc(l.address));
      const ev = decodeLog({ abi: ROUTER, data: l.data, topics: l.topics });
      const d = ids.find((x) => x.transactionHash === l.transactionHash && Number(x.logIndex) > Number(l.logIndex));
      if (!route || !d) continue;
      const id = lc(d.topics[1]);
      const block = Number(l.blockNumber);
      let sender = null;
      try {
        const tx = side === 'remote' ? await remote('eth_getTransactionByHash', [l.transactionHash]) : await rpc('eth_getTransactionByHash', [l.transactionHash]);
        sender = tx ? lc(tx.from) : null;
      } catch {}
      const origin = side === 'remote' ? c.remote.chainId : c.localChainId;
      if (Q.ins.run(id, route.symbol, side === 'remote' ? 'in' : 'out', origin, Number(ev.args.destination), sender, from32(ev.args.recipient), ev.args.amountOrId.toString(), lc(l.transactionHash), block, await blockTs(side, block)).changes) fresh = true;
    }
    for (const p of processed) {
      const block = Number(p.blockNumber);
      if (Q.done.run(lc(p.topics[1]), lc(p.transactionHash), block, await blockTs(side, block)).changes) fresh = true;
    }
  }
  let scanning = null;
  // set when a scan records a new transfer or delivery: the cached page data is then rebuilt at the next request
  let fresh = false;
  async function refresh() {
    const c = config();
    if (!c) return;
    if (Q.meta.get('bridge_key')?.v !== c.key) {
      Q.clear.run();
      Q.clearDone.run();
      Q.setMeta.run('bridge_key', c.key);
      Q.setMeta.run('bridge_local', String(Math.max(0, c.local.deployBlock - 1)));
      Q.setMeta.run('bridge_remote', String(Math.max(0, c.remote.deployBlock - 1)));
    }
    for (const side of ['local', 'remote']) {
      try {
        const head = side === 'remote' ? Number(await remote('eth_blockNumber')) - REMOTE_LAG : Number(await rpc('eth_blockNumber'));
        let done = Number(Q.meta.get(`bridge_${side}`)?.v || 0);
        let from = Math.max(side === 'remote' ? c.remote.deployBlock : c.local.deployBlock, done - RESCAN[side] + 1);
        for (let n = 0; from <= head && n < (side === 'remote' ? MAX_REMOTE_CHUNKS : 1000); n++) {
          const to = Math.min(head, from + CHUNK[side] - 1);
          await scan(side, c, from, to);
          done = to;
          Q.setMeta.run(`bridge_${side}`, String(done));
          from = to + 1;
        }
      } catch (e) {
        log(`bridge: ${side} scan: ${e.message}`);
      }
    }
    Q.join.run();
    if (fresh) { fresh = false; cache.at = 0; }
  }
  const refreshOnce = () => (scanning ||= refresh().finally(() => { scanning = null; }));

  const shape = (r, c) => ({
    id: r.id, route: r.route, direction: r.direction, origin: r.origin, destination: r.destination, sender: r.sender, recipient: r.recipient,
    amount: formatEther(BigInt(r.amount)), amountWei: r.amount, tx: r.tx, block: r.block, ts: r.ts,
    delivered: !!r.delivered_tx, deliveredTx: r.delivered_tx || null, deliveredTs: r.delivered_ts || null,
    originExplorer: r.direction === 'in' ? c.remote.explorer : null,
    destinationExplorer: r.direction === 'out' ? c.remote.explorer : null,
  });

  let cache = { at: 0, body: null };
  let building = null;
  async function apiInfo() {
    const c = config();
    if (!c) return { enabled: false, chainId: Number(network.chainId), testnet: !!network.testnet };
    if (Date.now() - cache.at < TTL && cache.body) return cache.body;
    if (building) return building;
    building = (async () => {
      await refreshOnce();
      const routes = [];
      for (const r of c.routes) {
        let supply = null;
        let locked = null;
        try { supply = await call('local', r.local, ROUTER, 'totalSupply'); } catch {}
        // The backing of a native route (HypNative) is the coin the router holds, never used for other kinds. A collateral route
        // reads balanceOf(router) of the token it locks; a route of any other kind (or none) has a backing this server cannot
        // read, and it is paused (backed: false), never shown as fine.
        let unknownKind = false;
        if (r.kind === 'native') { try { locked = await balance('remote', r.remote); } catch {} }
        else if (r.kind === 'collateral') {
          try {
            const token = r.remoteToken || lc(await call('remote', r.remote, COLLATERAL, 'wrappedToken'));
            locked = await call('remote', token, ROUTER, 'balanceOf', [r.remote]);
          } catch {}
        } else unknownKind = true;
        // fee in the native coin of the sending chain, quoted by each router for a sample amount
        const fee = { in: null, out: null };
        const who = b32('0x000000000000000000000000000000000000dead');
        try { fee.out = nativeFee(await call('local', r.local, ROUTER, 'quoteTransferRemote', [c.remote.chainId, who, PROBE]), PROBE, false).toString(); } catch {}
        try { fee.in = nativeFee(await call('remote', r.remote, ROUTER, 'quoteTransferRemote', [c.localChainId, who, PROBE]), PROBE, r.kind === 'native').toString(); } catch {}
        routes.push({
          fee,
          ...r, supply: supply == null ? null : formatEther(supply), supplyWei: supply == null ? null : supply.toString(),
          locked: locked == null ? null : formatEther(locked), lockedWei: locked == null ? null : locked.toString(),
          // every token here must be covered by coins locked there (more locked than issued while transfers are in flight)
          backed: unknownKind ? false : supply == null || locked == null ? null : locked >= supply,
          backing: unknownKind ? 'unknown' : undefined,
        });
      }
      const gas = {};
      const gasWei = {};
      const price = {};
      if (c.relayer) {
        try { gasWei.local = await balance('local', c.relayer); gas.local = formatEther(gasWei.local); } catch {}
        try { gasWei.remote = await balance('remote', c.relayer); gas.remote = formatEther(gasWei.remote); } catch {}
      }
      try { price.local = BigInt(await rpc('eth_gasPrice')); } catch {}
      try { price.remote = BigInt(await remote('eth_gasPrice')); } catch {}
      const pending = Object.fromEntries(Q.pending.all().map((p) => [p.direction, p]));
      const backed = routes.every((r) => r.backed !== false);
      const unreadable = routes.some((r) => r.backed === false && r.backing === 'unknown');
      const unsure = routes.some((r) => r.backed == null); // the coins behind a route could not be read this time
      const now = Math.floor(Date.now() / 1000);
      // "in" arrives here (the relayer pays on this chain), "out" arrives on the remote chain
      const health = (dir) => {
        const side = dir === 'in' ? 'local' : 'remote';
        const where = dir === 'in' ? network.name : c.remote.name;
        const p = pending[dir] || { n: 0, oldest: null };
        const oldestPendingSec = p.n && p.oldest ? Math.max(0, now - p.oldest) : null;
        let left = null;
        if (gasWei[side] != null && price[side] != null) {
          const per = DELIVERY_GAS * (price[side] > GAS_FLOOR ? price[side] : GAS_FLOOR);
          left = Number(gasWei[side] / per > 9999n ? 9999n : gasWei[side] / per);
        }
        const h = { state: 'ok', deliveriesLeft: left, pending: p.n || 0, oldestPendingSec, note: '' };
        if (!backed) return { ...h, state: 'down', note: unreadable ? 'Paused: the backing of a route cannot be read by this server.' : 'Paused: the bridge reads more issued here than locked on the other chain.' };
        if (unsure) return { ...h, state: 'unknown', note: 'What is locked on the other chain cannot be read right now.' };
        if (!c.relayer) return { ...h, state: 'unknown', note: 'No relayer is listed for this bridge.' };
        if (left == null) return { ...h, state: 'unknown', note: `The relayer gas on ${where} cannot be read right now.` };
        if (left < 1) return { ...h, state: 'down', note: `Deliveries to ${where} are paused: the relayer is out of gas there. A transfer sent now waits until it is refilled; nothing is lost.` };
        if (oldestPendingSec != null && oldestPendingSec > SLOW_SECONDS) return { ...h, state: 'slow', note: `${p.n} transfer${p.n === 1 ? '' : 's'} to ${where} waiting longer than usual (oldest ${Math.round(oldestPendingSec / 60)} min). They are delivered as soon as the relayer catches up.` };
        if (left < LOW_DELIVERIES) return { ...h, state: 'low', note: `The relayer gas on ${where} is low: about ${left} deliveries left.` };
        return h;
      };
      const t = Q.count.get();
      const body = {
        enabled: true, name: c.name, chainId: c.localChainId, testnet: !!network.testnet, symbol: network.symbol, note: c.note,
        local: { chainId: c.localChainId, name: network.name, mailbox: c.local.mailbox },
        remote: { chainId: c.remote.chainId, name: c.remote.name, symbol: c.remote.symbol, explorer: c.remote.explorer, mailbox: c.remote.mailbox, walletRpc: c.remote.walletRpc },
        routes, validators: c.validators, relayer: c.relayer ? { address: c.relayer, gasLocal: gas.local ?? null, gasRemote: gas.remote ?? null } : null,
        totals: { transfers: t.n || 0, delivered: t.d || 0 },
        health: { in: health('in'), out: health('out') },
        recent: Q.recent.all(20).map((r) => shape(r, c)),
        updatedAt: Math.floor(Date.now() / 1000),
      };
      cache = { at: Date.now(), body };
      return body;
    })().finally(() => { building = null; });
    return building;
  }

  async function apiMessage(id) {
    const c = config();
    if (!c) return { enabled: false };
    if (!RE_HASH.test(String(id || ''))) throw httpError(400, 'Message id must be 0x and 64 hex characters.');
    id = lc(id);
    let row = Q.one.get(id);
    if (!row || !row.delivered_tx) {
      await refreshOnce();
      row = Q.one.get(id);
    }
    if (row && row.delivered_tx) return { found: true, ...shape(row, c) };
    // not indexed yet (or the scan is behind): ask both mailboxes directly
    let deliveredHere = null; // null: that chain did not answer
    let deliveredThere = null;
    try { deliveredHere = (await call('local', c.local.mailbox, MAILBOX, 'delivered', [id])) === true; } catch {}
    try { deliveredThere = (await call('remote', c.remote.mailbox, MAILBOX, 'delivered', [id])) === true; } catch {}
    const delivered = deliveredHere || deliveredThere ? true : deliveredHere == null || deliveredThere == null ? null : false;
    if (row) return { found: true, ...shape(row, c), delivered };
    return { found: false, id, delivered };
  }

  async function apiAccount(address) {
    const c = config();
    if (!c) return { enabled: false };
    if (!RE_ADDR.test(String(address || ''))) throw httpError(400, 'Address must be 0x and 40 hex characters.');
    const a = lc(address);
    const out = { enabled: true, address: a, local: {}, remote: {} };
    try { out.remote.native = formatEther(await balance('remote', a)); } catch { out.remote.native = null; }
    for (const r of c.routes) {
      try { out.local[r.symbol] = formatEther(await call('local', r.local, ROUTER, 'balanceOf', [a])); } catch { out.local[r.symbol] = null; }
    }
    out.transfers = Q.mine.all(a, a).map((r) => shape(r, c));
    return out;
  }

  // keep the index warm and the delivery state fresh
  let timer = null;
  // the page data (backing, relayer gas, health) is rebuilt at least once a minute, so the metrics below stay current
  // even when nobody opens the Bridge page
  const tick = () => {
    if (!config()) return;
    (Date.now() - cache.at > 60000 ? apiInfo() : refreshOnce()).catch(() => {});
    if (AGENTS.length) readAgents().catch(() => {});
  };
  // up, signing lag and relay lag of each agent named in BRIDGE_AGENT_METRICS (empty when none is named)
  let agents = [];
  async function readAgents() {
    agents = await Promise.all(AGENTS.map(async (a) => {
      try {
        const r = await fetch(a.url, { signal: AbortSignal.timeout(3000), redirect: 'error' });
        if (!r.ok) throw new Error('status ' + r.status);
        return { name: a.name, up: 1, ...agentFigures(await r.text()) };
      } catch {
        return { name: a.name, up: 0, signLag: null, relayLag: null };
      }
    }));
  }
  const STATE = { ok: 0, low: 1, slow: 2, unknown: 3, down: 4 };
  function metrics() {
    const b = cache.body;
    if (!config()) return null;
    if (!b) return agents.length ? { agents } : null;
    const num = (v) => (v == null ? null : Number(v));
    return {
      age: Math.round((Date.now() - cache.at) / 1000), in: STATE[b.health.in.state] ?? 3, out: STATE[b.health.out.state] ?? 3,
      backed: b.routes.some((r) => r.backed === false) ? 0 : b.routes.some((r) => r.backed == null) ? null : 1, gasLocal: b.relayer ? num(b.relayer.gasLocal) : null, gasRemote: b.relayer ? num(b.relayer.gasRemote) : null,
      pending: (b.health.in.pending || 0) + (b.health.out.pending || 0),
      agents,
    };
  }
  timer = setInterval(tick, 20000);
  if (timer.unref) timer.unref();
  setTimeout(tick, 3000).unref?.();

  // node:sqlite finalizes prepared statements when their database is garbage collected; the module keeps it alive itself
  // instead of relying on the caller.
  // the contract code at an address on the remote chain ('0x' for a plain account): a transfer to a contract that refuses
  // the coin could never be delivered
  const remoteCode = async (address) => (config() ? remote('eth_getCode', [address, 'latest']) : null);

  // JSON-RPC on the remote chain: OysBio Intents reads its deposit addresses there and sends their transactions
  const remoteRpc = (method, params = []) => (config() ? remote(method, params) : Promise.reject(new Error('no bridge is set up')));
  return { apiInfo, apiMessage, apiAccount, remoteCode, remoteRpc, metrics, refresh: refreshOnce, config, b32, db };
}

module.exports = { createBridge };
