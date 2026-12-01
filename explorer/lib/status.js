const RE_HEX = /^0x[0-9a-f]+$/i;
const num = (h) => (h == null ? null : Number.parseInt(h, 16));

async function commonAncestor(match, miss, same) {
  let lo = match;
  let hi = miss;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await same(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

function createStatus({ db, rpc, network, publicRpcUrls, consensus, registry, labels, getIndexed, meta, setMeta, log }) {
  db.exec(`CREATE TABLE IF NOT EXISTS reorg_log (
             id INTEGER PRIMARY KEY, at INTEGER NOT NULL, old_head INTEGER NOT NULL, old_hash TEXT,
             ancestor INTEGER NOT NULL, depth INTEGER NOT NULL, new_hash TEXT, safe_reverted INTEGER NOT NULL DEFAULT 0);
           CREATE TABLE IF NOT EXISTS rpc_checks (
             url TEXT NOT NULL, at INTEGER NOT NULL, ok INTEGER NOT NULL, ms INTEGER, head INTEGER, error TEXT);
           CREATE INDEX IF NOT EXISTS rpc_checks_url ON rpc_checks (url, at);`);
  if (!db.prepare('PRAGMA table_info(rpc_checks)').all().some((c) => c.name === 'lag')) db.exec('ALTER TABLE rpc_checks ADD COLUMN lag INTEGER');
  const Q = {
    addReorg: db.prepare('INSERT INTO reorg_log (at, old_head, old_hash, ancestor, depth, new_hash, safe_reverted) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    reorgs: db.prepare('SELECT at, old_head, old_hash, ancestor, depth, new_hash, safe_reverted FROM reorg_log ORDER BY at DESC, id DESC LIMIT 25'),
    reorgWindow: db.prepare('SELECT COUNT(*) AS n, MAX(depth) AS deepest, SUM(safe_reverted) AS safe FROM reorg_log WHERE at >= ?'),
    addCheck: db.prepare('INSERT INTO rpc_checks (url, at, ok, ms, head, error, lag) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    lastCheck: db.prepare('SELECT at, ok, ms, head, error, lag FROM rpc_checks WHERE url = ? ORDER BY at DESC LIMIT 1'),
    checkWindow: db.prepare('SELECT COUNT(*) AS n, SUM(ok) AS ok, MIN(at) AS first FROM rpc_checks WHERE url = ? AND at >= ?'),
    lastFailure: db.prepare('SELECT at, error FROM rpc_checks WHERE url = ? AND ok = 0 ORDER BY at DESC LIMIT 1'),
    prune: db.prepare('DELETE FROM rpc_checks WHERE at < ?'),
    block: db.prepare('SELECT number, ts FROM blocks WHERE number = ?'),
    firstIndexed: db.prepare('SELECT number, ts FROM blocks ORDER BY number LIMIT 1'),
    txsInBlocks: db.prepare('SELECT COUNT(*) AS n FROM txs WHERE block > ? AND block <= ?'),
    lastSealed: db.prepare('SELECT number, ts FROM blocks WHERE signer = ? ORDER BY number DESC LIMIT 1'),
  };
  const now = () => Math.floor(Date.now() / 1000);
  if (!meta('status_since')) setMeta('status_since', String(now()));

  function recordReorg({ oldHead, oldHash, ancestor, newHash, safeReverted }) {
    Q.addReorg.run(now(), oldHead, oldHash || null, ancestor, oldHead - ancestor, newHash || null, safeReverted ? 1 : 0);
  }

  const arrivals = [];
  function recordArrivals(blocks) {
    const t = Date.now();
    for (const b of blocks) {
      arrivals.push({ n: num(b.number), ms: Math.max(0, t - num(b.timestamp) * 1000) });
      if (arrivals.length > 100) arrivals.shift();
    }
  }

  const urls = [...new Set(publicRpcUrls)];
  async function probe(url) {
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const r = await fetch(url, {
        method: 'POST', signal: ctrl.signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }, { jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] }]),
      });
      const ms = Date.now() - started;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const arr = await r.json();
      const by = Object.fromEntries((Array.isArray(arr) ? arr : []).map((x) => [x.id, x]));
      if (!by[1] || !RE_HEX.test(String(by[1].result))) throw new Error((by[1] && by[1].error && by[1].error.message) || 'no eth_chainId answer');
      if (num(by[1].result) !== network.chainId) throw new Error(`wrong chain ID ${num(by[1].result)}`);
      if (!by[2] || !RE_HEX.test(String(by[2].result))) throw new Error((by[2] && by[2].error && by[2].error.message) || 'no eth_blockNumber answer');
      const theirs = num(by[2].result);
      const ours = await rpc('eth_blockNumber').then(num, () => null);
      Q.addCheck.run(url, now(), 1, ms, theirs, null, ours == null ? null : Math.max(0, ours - theirs));
    } catch (e) {
      Q.addCheck.run(url, now(), 0, null, null, e.name === 'AbortError' ? 'no answer within 5 s' : String(e.message).slice(0, 200), null);
    } finally {
      clearTimeout(timer);
    }
  }
  let probing = false;
  async function probeAll() {
    if (probing) return;
    probing = true;
    try {
      await Promise.all(urls.map(probe));
      Q.prune.run(now() - 30 * 86400);
    } catch (e) {
      log(`Status: RPC check failed: ${e.message}`);
    } finally {
      probing = false;
    }
  }
  function startProbes() {
    probeAll();
    setInterval(probeAll, 60000).unref();
  }

  function windowStats(head, blocks) {
    const from = Math.max(0, head - blocks);
    const a = Q.block.get(from);
    const b = Q.block.get(head);
    if (!a || !b || b.ts <= a.ts) return null;
    const span = b.ts - a.ts;
    const txs = Q.txsInBlocks.get(from, head).n;
    return { blocks: head - from, fromBlock: from, toBlock: head, seconds: span, avgBlockTime: span / (head - from), txs, tps: txs / span };
  }
  function timeStats(head, seconds) {
    const first = Q.firstIndexed.get();
    const last = Q.block.get(head);
    if (!first || !last) return null;
    const since = now() - seconds;
    let lo = first.number;
    let hi = head;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const b = Q.block.get(mid);
      if (b && b.ts >= since) hi = mid;
      else lo = mid + 1;
    }
    const a = Q.block.get(lo);
    if (!a || head - lo < 1 || last.ts <= a.ts) return null;
    const span = last.ts - a.ts;
    const txs = Q.txsInBlocks.get(lo, head).n;
    return { fromBlock: lo, toBlock: head, blocks: head - lo, seconds: span, avgBlockTime: span / (head - lo), txs, tps: txs / span };
  }
  const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);

  async function apiStatus() {
    const t = now();
    const t0 = Date.now();
    const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
    const nodeMs = Date.now() - t0;
    const head = num(latest.number);
    const [peers, safeTag] = await Promise.all([
      rpc('net_peerCount').then(num, () => null),
      rpc('eth_getBlockByNumber', ['safe', false]).catch(() => null),
    ]);
    const c = await consensus();
    const indexed = getIndexed();
    const names = Object.fromEntries((registry() || []).filter((r) => r.name).map((r) => [r.address, r.name]));
    const validators = (await rpc('clique_getSigners').catch(() => []))
      .map((a) => a.toLowerCase())
      .map((a) => {
        const last = Q.lastSealed.get(a);
        return {
          address: a, name: names[a] || labels[a] || null, active: (c.activeSigners || []).includes(a),
          lastBlock: last ? last.number : null, lastSealedAt: last ? last.ts : null,
        };
      });
    const safe = safeTag ? { number: num(safeTag.number), hash: safeTag.hash, timestamp: num(safeTag.timestamp), source: 'node' } : c.safeHead != null ? { number: c.safeHead, hash: null, timestamp: (Q.block.get(c.safeHead) || {}).ts || null, source: 'index' } : null;
    const sorted = arrivals.map((x) => x.ms).sort((x, y) => x - y);
    const rpcs = urls.map((url) => {
      const last = Q.lastCheck.get(url);
      const day = Q.checkWindow.get(url, t - 86400);
      const week = Q.checkWindow.get(url, t - 7 * 86400);
      const fail = Q.lastFailure.get(url);
      const lag = last && last.ok ? last.lag : null;
      return {
        url,
        state: !last ? 'unknown' : !last.ok ? 'down' : lag != null && lag > 20 ? 'lagging' : 'up',
        lastCheck: last ? last.at : null, latencyMs: last ? last.ms : null, head: last ? last.head : null, behind: lag, error: last && !last.ok ? last.error : null,
        day: { checks: day.n, ok: day.ok || 0, availability: day.n ? (day.ok || 0) / day.n : null, since: day.first },
        week: { checks: week.n, ok: week.ok || 0, availability: week.n ? (week.ok || 0) / week.n : null, since: week.first },
        lastFailure: fail ? { at: fail.at, error: fail.error } : null,
      };
    });
    const rw = (s) => {
      const r = Q.reorgWindow.get(t - s);
      return { count: r.n, deepest: r.deepest || 0, safeReverted: r.safe || 0 };
    };
    return {
      network: { name: network.name, chainId: network.chainId, symbol: network.symbol, blockPeriod: network.blockPeriodSeconds },
      generatedAt: t,
      measuredSince: Number(meta('status_since')) || null,
      head: { number: head, hash: latest.hash, timestamp: num(latest.timestamp), secondsAgo: t - num(latest.timestamp), indexed, indexLag: head - indexed },
      blockTime: { target: network.blockPeriodSeconds, last100: windowStats(Math.min(head, indexed), 100), last24h: timeStats(Math.min(head, indexed), 86400) },
      validators: {
        total: c.validators, active: c.active, requiredForNormal: c.required, safeQuorum: c.safeQuorum ?? null, mode: c.mode,
        list: validators,
      },
      peers: { count: peers, of: 'the node this explorer reads' },
      latency: {
        nodeRpcMs: nodeMs,
        blockArrival: sorted.length ? { blocks: sorted.length, medianMs: pct(sorted, 0.5), p90Ms: pct(sorted, 0.9), maxMs: sorted.at(-1) } : null,
        publicRpc: rpcs.map((x) => ({ url: x.url, ms: x.latencyMs, at: x.lastCheck })),
      },
      safe: safe && { ...safe, behindBlocks: head - safe.number, behindSeconds: safe.timestamp ? t - safe.timestamp : null, quorum: c.safeQuorum ?? null },
      reorgs: { last24h: rw(86400), last7d: rw(7 * 86400), all: rw(t), recent: Q.reorgs.all() },
      rpc: rpcs,
      notes: {
        tps: 'Transactions in indexed blocks divided by the time those blocks span.',
        blockArrival: 'Time this explorer first saw each new block minus the block timestamp; includes up to 0.8 s of indexer polling. Only blocks seen live since the explorer started.',
        reorgs: 'Reorganisations of this explorer\'s node below a block it had already indexed, recorded since the date above. Short forks at the tip that were replaced before the explorer indexed them are not seen.',
        rpc: 'This explorer calls eth_chainId and eth_blockNumber on each public RPC endpoint every 60 seconds (5 s timeout). Up = right chain ID and an answer; lagging = more than 20 blocks behind this explorer\'s node at the moment of the check.',
      },
    };
  }

  return { apiStatus, recordReorg, recordArrivals, startProbes };
}

module.exports = { createStatus, commonAncestor };
