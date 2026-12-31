'use strict';

const TOPIC_APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
const TOPIC_APPROVAL_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
const RE_TOPIC_ADDRESS = /^0x0{24}[0-9a-f]{40}$/;
const RE_ADDRESS = /^0x[0-9a-f]{40}$/;

// Bounded against made-up events: any contract can emit Approval(owner, x) for any owner. One contract keeps at most PER_TOKEN
// spenders (its newest), tokens this explorer indexed (known) come first when the list is cut, and a cut list is never
// "complete".
const PER_TOKEN = 20;

async function scanApprovals({ rpc, owner, head, step = 250000, max = 500, known = () => false }) {
  const ownerTopic = '0x' + String(owner).toLowerCase().slice(2).padStart(64, '0');
  const pairs = new Map();
  const perToken = new Map();
  let scannedTo = -1;
  let read = 0;
  let cut = false;
  for (let from = 0; from <= head; from += step) {
    const to = Math.min(head, from + step - 1);
    const logs = await rpc('eth_getLogs', [{ fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), topics: [[TOPIC_APPROVAL, TOPIC_APPROVAL_ALL], ownerTopic] }]);
    read += Array.isArray(logs) ? logs.length : 0;
    for (const l of Array.isArray(logs) ? logs : []) {
      const t = (Array.isArray(l.topics) ? l.topics : []).map((x) => String(x).toLowerCase());
      const token = String(l.address || '').toLowerCase();
      if (t.length !== 3 || t[1] !== ownerTopic || !RE_TOPIC_ADDRESS.test(t[2]) || !RE_ADDRESS.test(token)) continue;
      const kind = t[0] === TOPIC_APPROVAL ? 'token' : t[0] === TOPIC_APPROVAL_ALL ? 'all' : null;
      if (!kind) continue;
      const spender = '0x' + t[2].slice(26);
      const block = parseInt(l.blockNumber, 16) || 0;
      const key = `${kind}:${token}:${spender}`;
      const cur = pairs.get(key);
      if (cur) { if (block > cur.lastBlock) cur.lastBlock = block; continue; }
      // once the list is full, later ranges are still read, but only for tokens this explorer indexed, so made-up events in an
      // early range cannot hide the real approvals given later
      if (pairs.size >= max && !known(token)) { cut = true; continue; }
      pairs.set(key, { kind, token, spender, lastBlock: block });
      const keys = perToken.get(token) || [];
      keys.push(key);
      perToken.set(token, keys);
      if (keys.length > PER_TOKEN) {
        keys.sort((a, b) => pairs.get(b).lastBlock - pairs.get(a).lastBlock);
        pairs.delete(keys.pop());
        cut = true;
      }
    }
    scannedTo = to;
    if (pairs.size >= 2 * max) break;
  }
  if (pairs.size > max) cut = true;
  const rank = (a) => (known(a.token) ? 0 : 1);
  const approvals = [...pairs.values()].sort((a, b) => rank(a) - rank(b) || b.lastBlock - a.lastBlock).slice(0, max);
  return { approvals, scannedTo, complete: scannedTo >= head && !cut, cut, read };
}

// One answer per address, shared by everyone who asks while it is read, and kept 30 s; fresh reads again at once. A contract can
// write any number of events that name an address, and reading them holds the thread that serves everybody: an answer made of more
// than HEAVY events, and a long read that failed, is kept twenty times as long as it took, for fresh too.
const HEAVY = 5000;
function createApprovalAnswers({ ttlMs = 30_000, max = 2000, now = Date.now } = {}) {
  const kept = new Map(); // owner -> { pending, at, hold, body, error }
  // read() -> { body, read }; before() may refuse (the rate limit) and runs only when something is read
  async function ask(owner, { fresh = false, before = () => {}, read }) {
    for (let e; (e = kept.get(owner));) {
      if (e.pending) {
        await e.pending;
        if (fresh) continue; // it may have begun before the revoke
      } else if (now() - e.at >= (fresh || e.error ? e.hold : Math.max(ttlMs, e.hold))) break;
      if (e.error) throw e.error;
      return e.body;
    }
    before();
    const e = { pending: null, at: 0, hold: 0, body: null, error: null };
    const t = now();
    e.pending = Promise.resolve().then(read).then((r) => { e.body = r.body; if (r.read > HEAVY) e.hold = 20 * (now() - t); },
      (x) => { e.error = x; if (now() - t > 1000) e.hold = 20 * (now() - t); }).then(() => { e.at = now(); e.pending = null; });
    kept.delete(owner);
    kept.set(owner, e);
    while (kept.size > max) kept.delete(kept.keys().next().value);
    await e.pending;
    if (e.error) throw e.error;
    return e.body;
  }
  return { ask };
}

module.exports = { createApprovalAnswers, scanApprovals, TOPIC_APPROVAL, TOPIC_APPROVAL_ALL };
