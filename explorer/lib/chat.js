'use strict';
// OysBio Chat on the explorer server (contracts/src/OysBioChat.sol, web/src/lib/chat-crypto.js, docs/chat.md).
//
// This server never sees a key or a plain text. It reads the chat contract for the app (keys, messages to and from an
// address, sealed messages) and runs the relay for sealed messages: the browser hands it a locked message of the one fixed
// size, the relay puts it on the chain from its own account, several at a time, so the chain shows neither who wrote it nor
// to whom. The relay keeps the messages in memory only until they are on the chain; nginx writes no log line for /api/chat/.
//
//   GET  /api/chat                       contract, relay state, sizes
//   GET  /api/chat/key?addr=0x..&all=1   the published key of an address (all=1: also its earlier keys, newest first, at most 8)
//   GET  /api/chat/messages?addr=0x..&dir=in|out&before=<block>   messages to or from an address, newest first, whole blocks
//   GET  /api/chat/sealed?before=<block> sealed messages that a relay put on the chain, newest first, whole blocks
//   POST /api/chat/relay {data}          a sealed message for the relay -> { id }
//   POST /api/chat/relay-many {data: [..], pow}  up to 24 sealed messages at once (groups: keys and member lists) -> { id, n, skipped }
//   GET  /api/chat/relay?id=..           queued | sent | done (block, tx) | failed
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { encodeFunctionData, decodeFunctionResult, decodeEventLog, parseAbi, toEventSelector, keccak256, formatEther, parseEther } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { decryptKeystore } = require('./faucet.js');
const { remoteAccount } = require('./signer-client.js');
const { createTtlCache } = require('./ttlcache.js');

const ABI = parseAbi([
  'function keyBlock(address) view returns (uint64)',
  'function keyHash(address) view returns (bytes32)',
  'function lastIn(address) view returns (uint64)',
  'function lastOut(address) view returns (uint64)',
  'function lastSealed() view returns (uint64)',
  'function sealedCount() view returns (uint256)',
  'function postMany(bytes32[] tags, bytes[] data)',
  'event Key(address indexed owner, bytes key, uint64 previous)',
  'event Message(address indexed from, address indexed to, uint256 value, bytes data, uint64 prevIn, uint64 prevOut)',
  'event Sealed(bytes32 indexed tag, bytes data, uint64 previous)',
]);
const T_KEY = toEventSelector('Key(address,bytes,uint64)');
const T_MESSAGE = toEventSelector('Message(address,address,uint256,bytes,uint64,uint64)');
const T_SEALED = toEventSelector('Sealed(bytes32,bytes,uint64)');
// web/src/lib/chat-crypto.js: ENVELOPE and KEY_BYTES; a sealed message of another size would stand out, so the relay takes only this one
const ENVELOPE = 4398;
const KEY_BYTES = 1249;
const BATCH_LIMIT = 24;
const TX_DATA_MAX = 120000;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const hexn = (n) => '0x' + BigInt(n).toString(16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadKey(dir, log) {
  try {
    const file = fs.readdirSync(dir).find((f) => f.startsWith('UTC--'));
    if (!file) return null;
    return privateKeyToAccount(decryptKeystore(fs.readFileSync(path.join(dir, file), 'utf8'), fs.readFileSync(path.join(dir, 'password.txt'), 'utf8').trim()));
  } catch (e) {
    if (e.code !== 'ENOENT') log(`Chat: the relay key in ${dir} could not be opened (${e.message})`);
    return null;
  }
}

// leading zero bits of a digest
function zeroBits(d) {
  let n = 0;
  for (const b of d) {
    if (b === 0) { n += 8; continue; }
    n += Math.clz32(b) - 24;
    break;
  }
  return n;
}

function createChat({ NETWORK, network, ROOT, rpc, systemContracts, envFor, httpError, rateLimit, readJson, log, relayAccount = null, db = null, clientKey = () => '?' }) {
  const num = (name, d, min = 0) => {
    const raw = String(envFor(name, NETWORK) ?? '');
    const v = Number(raw);
    return raw !== '' && Number.isFinite(v) && v >= min ? v : d;
  };
  const BATCH_MS = num('CHAT_BATCH_MS', 6000, 500);
  const BATCH_MAX = Math.min(BATCH_LIMIT, num('CHAT_BATCH_MAX', BATCH_LIMIT, 1));
  const PER_IP_HOUR = num('CHAT_RELAY_PER_IP', 60, 1);
  // an IPv4 /24 or an IPv6 /48 counts once more as one network, so a few addresses of one network cannot use up the hourly limit
  // of everybody
  const PER_NET_HOUR = num('CHAT_RELAY_PER_NET', 200, 1);
  const PER_HOUR = num('CHAT_RELAY_PER_HOUR', 2000, 1);
  const QUEUE_MAX = num('CHAT_QUEUE_MAX', 400, 1);
  // the last quarter of the hourly limit is kept for networks that sent little this hour (fewer than a tenth of their own limit),
  // so a flood from several networks still leaves room for everybody else
  const RESERVE = Math.floor(PER_HOUR / 4);
  const QUIET_NET = Math.max(1, Math.floor(PER_NET_HOUR / 10));
  // Several sealed messages in one request (making a group, adding or removing members hands one message per member). Up to
  // MANY_MAX in a request and MANY_PER_IP requests an hour from one address. Every message counts against the hourly limit of the
  // relay like any other. A network has two counts, PER_NET_HOUR single messages and MANY_PER_NET messages sent in requests of
  // several, so big changes of members cannot stop the chat of everybody else on that network.
  // One proof of work covers the whole request: POW_BITS + ceil(log2(n)) bits for n messages, never less work per message than n
  // single ones. A page works at most MANY_POW_CAP bits, so when POW_BITS is high a request holds fewer messages, and above
  // MANY_POW_CAP none of several (MANY_MAX 0: pages send one by one).
  const MANY_PER_IP = num('CHAT_MANY_PER_IP', 20, 1);
  const MANY_PER_NET = num('CHAT_MANY_PER_NET', 400, 1);
  const MANY_POW_CAP = 24;
  // A small piece of work per relayed message: sha256(envelope hex + ":" + nonce) must start with POW_BITS zero bits (about
  // 65,000 tries, a second in a browser). A message without it is still accepted during the grace window for old pages, but only
  // while the hour is less than half used, so messages with work always find room. CHAT_POW_REQUIRED=1 ends the grace window.
  const POW_BITS = Math.min(28, num('CHAT_POW_BITS', 16, 0));
  const POW_REQUIRED = String(envFor('CHAT_POW_REQUIRED', NETWORK) || '') === '1';
  const MANY_MAX = POW_BITS === 0 ? BATCH_LIMIT : POW_BITS > MANY_POW_CAP ? 0 : Math.max(1, Math.min(BATCH_LIMIT, 2 ** (MANY_POW_CAP - POW_BITS)));
  const manyBits = (n) => (POW_BITS === 0 ? 0 : POW_BITS + Math.ceil(Math.log2(Math.max(1, n))));
  // gas on OysBio Chain costs about 1 gwei (the minimum tip of every node): 0.001 OYS pays for a batch of a million gas, so the
  // relay stops taking messages before it signs one it cannot pay for
  const MIN_BALANCE = parseEther(String(num('CHAT_RELAY_MIN', 0.001)));
  // above this price of gas the relay waits instead of paying
  const MAX_FEE = BigInt(Math.round(num('CHAT_RELAY_MAX_GWEI', 10, 0) * 1e9));
  // The most gas money the relay spends in any 24 hours (default 0.25 OYS on Mainnet, 5 on
  // Testnet; 0 turns it off). It is kept in the explorer's database, so a restart does not start it again (the hourly counts
  // above are in memory). Every batch is booked at the most it can cost when it is signed and corrected to its receipt once it is
  // mined; at the budget new messages are refused (503) and queued ones wait for room, like at a high gas price.
  const DAILY_OYS = parseEther(String(num('CHAT_RELAY_DAILY_OYS', network.testnet ? 5 : 0.25)));
  // Of that budget one network (an IPv4 /24, an IPv6 /48) gets a quarter in any 24 hours, and the last quarter is kept for networks
  // that sent little: under a twentieth of the budget, which still makes a group of 100 on Mainnet. Counted in messages of about
  // 108,000 gas at 1 gwei (about 2,300 a day on Mainnet), in memory: a restart starts these counts again, never the budget itself.
  const DAY_MESSAGES = Number(DAILY_OYS / (108_000n * 1_000_000_000n));
  const PER_NET_DAY = num('CHAT_RELAY_PER_NET_DAY', Math.max(200, Math.floor(DAY_MESSAGES / 4)), 1);
  const QUIET_DAY = Math.max(1, Math.floor(PER_NET_DAY / 5));
  // the tip offered is the minimum tip of the nodes (1 gwei), not the whole price of gas, and the fee offered never goes above
  // CHAT_RELAY_MAX_GWEI; a batch that needs more than CHAT_RELAY_MAX_GAS is sent in smaller batches
  const TIP = BigInt(Math.round(num('CHAT_RELAY_TIP_GWEI', 1, 0) * 1e9));
  const MAX_GAS = BigInt(Math.round(num('CHAT_RELAY_MAX_GAS', 4_000_000, 200_000)));
  const feeOf = (price) => {
    const tip = TIP < price ? TIP : price;
    const most = price * 2n + tip;
    // never above the cap, or above the price plus the tip when the price is at the cap
    const ceil = MAX_FEE > price + tip ? MAX_FEE : price + tip;
    return { tip, max: most < ceil ? most : ceil };
  };
  // how long a sent batch is watched for its block before the next round settles it (2 minutes)
  const MINED_POLLS = Math.max(1, Math.round(num('CHAT_MINED_SECONDS', 120, 2) / 2));
  // how often a batch that left the node without a block is signed again, with its own nonce (1 minute)
  const RESEND_MS = num('CHAT_RESEND_SECONDS', 60, 1) * 1000;
  const keyDir = envFor('CHAT_RELAY_KEY_DIR', NETWORK) || path.join(ROOT, 'keys', NETWORK, 'chat-relay');
  const relayOff = String(envFor('CHAT_RELAY', NETWORK) || '').toLowerCase() === 'off';
  // with SIGNER_SOCKET and CHAT_RELAY_SIGNER=on the relay key stays in oysbio-keysigner (role chat-relay) and is never
  // opened here; its own flag, so pointing the faucet at the signer changes nothing for this relay
  const viaSigner = /^(1|on|true)$/i.test(String(envFor('CHAT_RELAY_SIGNER', NETWORK) || ''));
  const remote = relayAccount || relayOff || !viaSigner ? undefined : remoteAccount({ envFor, NETWORK, role: 'chat-relay', chainId: network.chainId, log });
  const relay = relayAccount || (relayOff ? null : remote !== undefined ? remote : loadKey(keyDir, log));
  // the accounts whose sealed messages the API serves: this relay and other relays of this network. Anyone can post to the
  // contract for little gas; only what a relay put on the chain (through its limits) is served, so a flood from other accounts
  // cannot push real messages out of the pages the apps read
  const relayAddrs = new Set([relay ? relay.address : '', ...String(envFor('CHAT_RELAY_ADDRESSES', NETWORK) || '').split(',')]
    .map((a) => a.trim().toLowerCase()).filter((a) => RE_ADDR.test(a)));
  // say it once when no relay is known, so a server that serves every sender's sealed posts is seen in the log
  if (!relayAddrs.size) log(`chat: no relay address is known on ${NETWORK}; sealed posts of every sender are served (set CHAT_RELAY_ADDRESSES)`);

  const contract = () => {
    const r = systemContracts();
    const c = r && r.contracts && r.contracts.OysBioChat;
    return c && RE_ADDR.test(c.address) ? { address: c.address.toLowerCase(), block: Number(c.block) || 0, version: c.version || null } : null;
  };
  const need = () => {
    const c = contract();
    if (!c) throw httpError(404, 'OysBio Chat is not on this network yet.');
    return c;
  };
  const addrOf = (params) => {
    const a = String(params.get('addr') || '');
    if (!RE_ADDR.test(a)) throw httpError(400, 'Give an address (0x and 40 hex characters).');
    return a.toLowerCase();
  };
  async function read(c, fn, args = []) {
    const data = encodeFunctionData({ abi: ABI, functionName: fn, args });
    return decodeFunctionResult({ abi: ABI, functionName: fn, data: await rpc('eth_call', [{ to: c.address, data }, 'latest']) });
  }
  // The logs of one block for one topic list are kept LOG_CACHE_MS (default 30 s), so pages that read the same inbox again do not
  // make the node read the same blocks again; a reorg is seen at most that late.
  const LOG_CACHE_MS = num('CHAT_LOG_CACHE_SECONDS', 30, 0) * 1000;
  const logCache = createTtlCache({ ttlMs: LOG_CACHE_MS, max: num('CHAT_LOG_CACHE_MAX', 5000, 1) });
  async function logsAt(c, block, topics, budget) {
    const key = c.address + '|' + block + '|' + topics.map((t) => t || '').join(',');
    const hit = LOG_CACHE_MS > 0 ? logCache.get(key) : undefined;
    if (hit !== undefined) return hit;
    if (budget) {
      if (budget.left <= 0) return null; // the node budget of this request is used up: the caller stops and gives `next`
      budget.left--;
    }
    const logs = (await rpc('eth_getLogs', [{ address: c.address, fromBlock: hexn(block), toBlock: hexn(block), topics }])) || [];
    if (LOG_CACHE_MS > 0) logCache.set(key, logs);
    return logs;
  }
  // at most NODE_CALLS node reads (cache misses) per request for keys and messages; a list that needs more stops early and
  // returns `next`, which the page already follows
  const NODE_CALLS = num('CHAT_NODE_CALLS', 20, 1);
  const newBudget = () => ({ left: NODE_CALLS });
  const decode = (l) => decodeEventLog({ abi: ABI, data: l.data, topics: l.topics });

  // ---- keys ----
  async function apiKey(params) {
    const c = need();
    const addr = addrOf(params);
    const all = params.get('all') === '1';
    const [block, hash] = await Promise.all([read(c, 'keyBlock', [addr]), read(c, 'keyHash', [addr])]);
    const keys = [];
    const max = all ? 8 : 1;
    let b = Number(block);
    const budget = newBudget();
    // walk back through the keys: the last Key event of a block is the newest; the first one of a block names the block before
    while (b > 0 && keys.length < max) {
      const raw = await logsAt(c, b, [T_KEY, pad(addr)], budget);
      if (!raw) break;
      const logs = raw.filter((l) => Number(l.blockNumber) === b).sort((x, y) => Number(x.logIndex) - Number(y.logIndex)).map((l) => ({ l, e: decode(l) }));
      if (!logs.length) break;
      for (let i = logs.length - 1; i >= 0 && keys.length < max; i--) {
        const k = logs[i].e.args.key;
        keys.push({ key: k, block: b, tx: logs[i].l.transactionHash, hash: keccak256(k), size: (k.length - 2) / 2 });
      }
      const p = Number(logs[0].e.args.previous);
      b = p < b ? p : 0;
    }
    // the newest key must be the one the contract holds the hash of
    const list = keys.length && keys[0].hash === hash ? keys : [];
    return { address: addr, key: list[0] ? list[0].key : null, block: list[0] ? list[0].block : 0, keys: all ? list : undefined, valid: list[0] ? list[0].size === KEY_BYTES : false };
  }

  // ---- messages, walking back block by block (every event names the block of the one before it) ----
  const MAX_BLOCKS = 60;
  async function walk(c, start, topics, prevOf, limit) {
    const out = [];
    let b = Number(start);
    let blocks = 0;
    const budget = newBudget();
    while (b > 0 && out.length < limit && blocks < MAX_BLOCKS) {
      const raw = await logsAt(c, b, topics, budget);
      if (!raw) break; // node budget used up; `next` = b, the page asks again from here
      blocks++;
      const logs = raw.filter((l) => Number(l.blockNumber) === b);
      for (const l of logs.sort((x, y) => Number(y.logIndex) - Number(x.logIndex))) out.push({ l, e: decode(l) });
      // the oldest message of this block points out of it
      const pointers = out.slice(out.length - logs.length).map((x) => Number(prevOf(x.e.args))).filter((p) => p < b);
      b = logs.length && pointers.length ? Math.max(...pointers) : 0;
    }
    return { out, next: b };
  }
  async function apiMessages(params) {
    const c = need();
    const addr = addrOf(params);
    const dir = params.get('dir') === 'out' ? 'out' : 'in';
    const before = params.get('before');
    const start = before != null && before !== '' ? Number(before) : Number(await read(c, dir === 'in' ? 'lastIn' : 'lastOut', [addr]));
    if (!Number.isSafeInteger(start) || start < 0) throw httpError(400, 'before: a block number');
    const topics = dir === 'in' ? [T_MESSAGE, null, pad(addr)] : [T_MESSAGE, pad(addr)];
    const { out, next } = await walk(c, start, topics, (a) => (dir === 'in' ? a.prevIn : a.prevOut), 50);
    return {
      address: addr, dir, next,
      messages: out.map(({ l, e }) => ({
        from: e.args.from.toLowerCase(), to: e.args.to.toLowerCase(), value: e.args.value.toString(), data: e.args.data,
        block: Number(l.blockNumber), tx: l.transactionHash, log: Number(l.logIndex),
      })),
    };
  }
  // The sealed messages of one block with the account that sent each transaction (one call for the block).
  async function sealedAt(c, b) {
    const receipts = (await rpc('eth_getBlockReceipts', [hexn(b)])) || [];
    const out = [];
    for (const r of receipts) {
      for (const l of r.logs || []) {
        if (String(l.address).toLowerCase() !== c.address || l.topics[0] !== T_SEALED || Number(l.blockNumber) !== b) continue;
        out.push({ l, e: decode(l), from: String(r.from || '').toLowerCase() });
      }
    }
    return out.sort((x, y) => Number(y.l.logIndex) - Number(x.l.logIndex));
  }
  const envelopeOk = (data) => typeof data === 'string' && data.length === 2 + ENVELOPE * 2 && data.toLowerCase().startsWith('0x0102');
  // Sealed posts are kept in a table (scope, block, log) and read from it with an indexed, paged query, so a page never walks the
  // chain block by block. The table is filled from the chain in ranges (eth_getLogs over a block range, then the receipts of the
  // blocks that hold a post), only with envelopes of the one size that one of this network's relays sent. A copy that is lost is
  // simply read again.
  const REORG_BACK = 16; // blocks read again on every round, so a short reorg cannot leave a post that is gone
  const RANGE = 2000; // blocks in one eth_getLogs call
  const ROUND_BLOCKS = 300; // blocks with posts read in one round; the next request goes on
  let sdb = db;
  const sealedDb = () => {
    if (!sdb) {
      sdb = new (require('node:sqlite').DatabaseSync)(':memory:');
    }
    if (!sealedDb.ready) {
      sdb.exec(`CREATE TABLE IF NOT EXISTS chat_sealed (scope TEXT NOT NULL, block INTEGER NOT NULL, log INTEGER NOT NULL, tx TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY (scope, block, log)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS chat_sealed_state (scope TEXT PRIMARY KEY, done INTEGER NOT NULL);`);
      sealedDb.q = {
        state: sdb.prepare('SELECT done FROM chat_sealed_state WHERE scope = ?'),
        setState: sdb.prepare('INSERT INTO chat_sealed_state (scope, done) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET done = excluded.done'),
        cut: sdb.prepare('DELETE FROM chat_sealed WHERE scope = ? AND block >= ?'),
        add: sdb.prepare('INSERT OR REPLACE INTO chat_sealed (scope, block, log, tx, data) VALUES (?, ?, ?, ?, ?)'),
        page: sdb.prepare('SELECT block, log, tx, data FROM chat_sealed WHERE scope = ? AND block <= ? ORDER BY block DESC, log DESC LIMIT ?'),
        rest: sdb.prepare('SELECT block, log, tx, data FROM chat_sealed WHERE scope = ? AND block = ? AND log < ? ORDER BY log DESC'),
        older: sdb.prepare('SELECT MAX(block) AS b FROM chat_sealed WHERE scope = ? AND block < ?'),
      };
      sealedDb.ready = true;
    }
    return sealedDb.q;
  };
  const scopeOf = (c) => c.address + '|' + [...relayAddrs].sort().join(',');
  let ingesting = null;
  const lastRead = new Map();
  async function ingestOnce(c) {
    const q = sealedDb();
    const scope = scopeOf(c);
    const st = q.state.get(scope);
    const head = Number(BigInt(await rpc('eth_blockNumber', [])));
    // A reader who comes while the head has not moved does not make the server read the last blocks and their receipts again; a
    // re-read still happens at least once a minute.
    const seen = lastRead.get(scope);
    if (st && st.done >= head && seen && seen.head === head && Date.now() - seen.at < 60_000) return;
    let from = Math.max(st ? st.done + 1 - REORG_BACK : 0, c.block, 0);
    q.cut.run(scope, from);
    let budget = ROUND_BLOCKS;
    while (from <= head && budget > 0) {
      const to = Math.min(from + RANGE - 1, head);
      const logs = await rpc('eth_getLogs', [{ address: c.address, fromBlock: hexn(from), toBlock: hexn(to), topics: [T_SEALED] }]);
      const blocks = [...new Set((logs || []).map((l) => Number(l.blockNumber)))].sort((x, y) => x - y);
      let done = to;
      for (const b of blocks) {
        if (budget <= 0) { done = b - 1; break; }
        budget--;
        for (const x of await sealedAt(c, b)) {
          if (envelopeOk(x.e.args.data) && (!relayAddrs.size || relayAddrs.has(x.from))) q.add.run(scope, b, Number(x.l.logIndex), x.l.transactionHash, x.e.args.data);
        }
      }
      q.setState.run(scope, done);
      from = done + 1;
      if (done < to) break;
    }
    lastRead.set(scope, { head, at: Date.now() });
  }
  const ingest = (c) => (ingesting = ingesting || ingestOnce(c).finally(() => { ingesting = null; }));
  async function apiSealed(params) {
    const c = need();
    const before = params.get('before');
    const start = before != null && before !== '' ? Number(before) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(start) || start < 0) throw httpError(400, 'before: a block number');
    await ingest(c);
    const q = sealedDb();
    const scope = scopeOf(c);
    const LIMIT = 100;
    const rows = q.page.all(scope, start, LIMIT);
    // whole blocks: the rest of the last block is added
    if (rows.length === LIMIT) rows.push(...q.rest.all(scope, rows[rows.length - 1].block, rows[rows.length - 1].log));
    const next = rows.length >= LIMIT ? (q.older.get(scope, rows[rows.length - 1].block).b || 0) : 0;
    return { next, messages: rows.map((r) => ({ data: r.data, block: r.block, tx: r.tx, log: r.log })) };
  }

  // ---- the relay ----
  const queue = [];
  const jobs = new Map(); // id -> { state, at, tx?, block?, error? }
  let hour = { t: 0, n: 0 };
  let nets = { t: 0, n: new Map() };
  let manyNets = { t: 0, n: new Map() };
  // what the relay has put on the chain in the last 24 hours: the same envelope again is refused, so nobody posts a copy of a
  // message through the relay for free
  const posted = new Map(); // sha256 of the envelope -> time
  const POSTED_MS = 24 * 3600e3;
  // and what is on its way: taken from the queue into a batch, until that batch is on the chain or given up
  const flying = new Set();
  // a batch that was sent but not mined within 2 minutes, or sent without an answer: nothing else is sent before its fate is
  // known, so it never goes on the chain twice
  let waiting = null; // { txs, nonce, gas, batch }: every transaction signed for the batch, all with one nonce
  let priceySaid = 0;
  let balance = null;
  let balanceAt = 0;
  let timer = null;
  let busy = false;
  let splitTo = 0; // after a batch that was too large: the size to try next
  // bytes put on the chain through the relay and busy answers, for the metrics (oysbio_explorer_chat_*)
  const stats = { relayed: 0, batches: 0, failed: 0, bytes: 0, busy: 0, budget: 0 };
  const refuse = () => { stats.busy++; return httpError(429, 'The relay is busy. Try again in a few minutes.'); };

  // the gas the relay booked, one row per nonce of its account (a batch signed again keeps its nonce: booked once, at the higher
  // of its costs), in the explorer's database (in memory for a server without one)
  const DAY_MS = 24 * 3600e3;
  const spendQ = () => {
    if (!spendQ.q) {
      if (!sdb) sdb = new (require('node:sqlite').DatabaseSync)(':memory:');
      sdb.exec('CREATE TABLE IF NOT EXISTS chat_relay_spend (k TEXT PRIMARY KEY, at INTEGER NOT NULL, cost TEXT NOT NULL, final INTEGER NOT NULL DEFAULT 0)');
      spendQ.q = {
        since: sdb.prepare('SELECT cost FROM chat_relay_spend WHERE at >= ?'),
        get: sdb.prepare('SELECT cost, final FROM chat_relay_spend WHERE k = ?'),
        put: sdb.prepare('INSERT INTO chat_relay_spend (k, at, cost, final) VALUES (?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET cost = excluded.cost, final = excluded.final'),
        old: sdb.prepare('DELETE FROM chat_relay_spend WHERE at < ?'),
      };
    }
    return spendQ.q;
  };
  const spentDay = () => {
    let s = 0n;
    for (const r of spendQ().since.all(Date.now() - DAY_MS)) { try { s += BigInt(r.cost); } catch { /* not a number */ } }
    return s;
  };
  const overBudget = (extra = 0n) => DAILY_OYS > 0n && spentDay() + extra > DAILY_OYS;
  // final: the cost of the receipt, which replaces what was booked
  function book(nonce, cost, final = false) {
    try {
      const q = spendQ();
      const k = relay.address.toLowerCase() + ':' + Number(nonce);
      const row = q.get.get(k);
      if (row && row.final) return;
      if (!final && row && BigInt(row.cost) >= cost) return;
      q.put.run(k, Date.now(), cost.toString(), final ? 1 : 0);
    } catch (e) {
      log(`Chat relay: the gas budget could not be booked (${e.message})`);
    }
  }
  let budgetWait = false; // the next batch does not fit into the budget: what is taken now would wait for hours
  // messages taken per network in the last 24 hours, in whole hours: [{ t, n: Map(network -> messages) }]
  const netHours = [];
  const daySent = (net) => {
    const t = Math.floor(Date.now() / 3600e3);
    while (netHours.length && netHours[0].t <= t - 24) netHours.shift();
    return netHours.reduce((s, h) => s + (h.n.get(net) || 0), 0);
  };
  function dayAdd(net, n) {
    const t = Math.floor(Date.now() / 3600e3);
    const last = netHours[netHours.length - 1];
    if (!last || last.t !== t) netHours.push({ t, n: new Map() });
    const m = netHours[netHours.length - 1].n;
    m.set(net, Math.max(0, (m.get(net) || 0) + n));
  }
  const NET_USED = 'Your network used its share of the relay for today. Send it as a normal message, or try again later.';
  // refuses n new messages of a network when the budget, or its share of the budget, is used
  function checkDay(net, n) {
    if (DAILY_OYS === 0n) return;
    if (budgetWait || overBudget()) throw budgetUsed();
    const sent = daySent(net);
    if (sent + n > PER_NET_DAY || (sent >= QUIET_DAY && spentDay() * 4n >= DAILY_OYS * 3n)) { stats.budget++; throw httpError(503, NET_USED); }
  }
  const paid = (nonce, r) => { if (r && r.gasUsed != null && r.effectiveGasPrice != null) book(nonce, BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice), true); };
  const BUDGET_USED = 'The relay used its gas for today. Send it as a normal message, or try again later.';
  const budgetUsed = () => { stats.budget++; return httpError(503, BUDGET_USED); };

  async function relayBalance() {
    if (!relay) return null;
    if (Date.now() - balanceAt > 30000 || balance == null) {
      balance = BigInt(await rpc('eth_getBalance', [relay.address, 'latest']));
      balanceAt = Date.now();
    }
    return balance;
  }
  async function relayState() {
    if (!relay) return { on: false, reason: relayOff ? 'The relay is switched off on this server.' : 'The relay is not set up on this server.' };
    const bal = await relayBalance().catch(() => null);
    let used = false;
    try { used = budgetWait || overBudget(); } catch { /* no table: no budget used */ }
    const ready = bal != null && bal >= MIN_BALANCE && !!contract() && !used;
    return { on: true, ready, address: relay.address.toLowerCase(), balance: bal == null ? null : formatEther(bal), queue: queue.length, batchSeconds: BATCH_MS / 1000, powBits: POW_BITS, powRequired: POW_REQUIRED, many: { max: MANY_MAX, powBits: POW_BITS, powPerCount: 'log2' }, dailyOys: DAILY_OYS > 0n ? formatEther(DAILY_OYS) : null, reason: ready ? undefined : used ? BUDGET_USED : 'The relay has no gas right now. Send it as a normal message, or try again later.' };
  }

  async function apiRelay(req) {
    const c = need();
    if (!relay) throw httpError(503, 'The relay is not set up on this server.');
    rateLimit(req, 'chat-relay', PER_IP_HOUR, 3600);
    const body = await readJson(req);
    const data = String((body && body.data) || '');
    if (!/^0x[0-9a-fA-F]*$/.test(data) || !envelopeOk(data)) throw httpError(400, 'This is not a sealed OysBio Chat message.');
    const lower = data.toLowerCase();
    const h = crypto.createHash('sha256').update(lower).digest('hex');
    const nonce = body && body.pow != null ? String(body.pow) : '';
    // CHAT_POW_BITS=0 asks for no work: nothing to prove, so a page that sends none is not turned away by CHAT_POW_REQUIRED
    const worked = POW_BITS === 0 || (/^[0-9a-z]{1,16}$/.test(nonce) && zeroBits(crypto.createHash('sha256').update(lower + ':' + nonce).digest()) >= POW_BITS);
    if (nonce && !worked) throw httpError(400, 'The small proof of work for this message is not valid. Reload the page and send it again.');
    if (!worked && POW_REQUIRED) throw httpError(400, 'This page is out of date: reload it, then send the message again.');
    if (posted.has(h) || flying.has(h) || queue.some((m) => m.h === h)) throw httpError(409, 'This sealed message is on its way or on the chain already.');
    const net = netOf(clientKey(req));
    checkDay(net, 1);
    const t = Math.floor(Date.now() / 3600e3);
    if (hour.t !== t) hour = { t, n: 0 };
    if (nets.t !== t) nets = { t, n: new Map() };
    const sent = nets.n.get(net) || 0;
    if ((!worked && hour.n >= Math.floor(PER_HOUR / 2)) || hour.n >= PER_HOUR || queue.length >= QUEUE_MAX || sent >= PER_NET_HOUR || (hour.n >= PER_HOUR - RESERVE && sent >= QUIET_NET)) throw refuse();
    // count first, then wait for the balance: every request sees the ones before it
    hour.n++;
    nets.n.set(net, sent + 1);
    dayAdd(net, 1);
    const undo = () => { dayAdd(net, -1); if (hour.t === t) { hour.n--; nets.n.set(net, Math.max(0, (nets.n.get(net) || 1) - 1)); } };
    let bal;
    try { bal = await relayBalance(); } catch (e) { undo(); throw e; }
    if (bal < MIN_BALANCE) { undo(); throw httpError(503, 'The relay has no gas right now. Send it as a normal message, or try again later.'); }
    if (posted.has(h) || flying.has(h) || queue.some((m) => m.h === h)) { undo(); throw httpError(409, 'This sealed message is on its way or on the chain already.'); }
    if (queue.length >= QUEUE_MAX) { undo(); throw refuse(); }
    const id = crypto.randomBytes(16).toString('hex');
    queue.push({ id, data: lower, h });
    jobs.set(id, { state: 'queued', at: Date.now() });
    return { id, wait: Math.ceil(BATCH_MS / 1000) + 6 };
  }
  // Several sealed messages at once (groups). Messages that the relay carries or carried already are skipped, so a page may send
  // a request again after an answer that got lost. -> { id (null when nothing was new), wait, n, skipped }
  async function apiRelayMany(req) {
    need();
    if (!relay) throw httpError(503, 'The relay is not set up on this server.');
    if (!MANY_MAX) throw httpError(404, 'Send these messages one by one: the proof of work of this relay is too hard for several at once.');
    rateLimit(req, 'chat-relay-many', MANY_PER_IP, 3600);
    const body = await readJson(req, 256 * 1024);
    const list = body && Array.isArray(body.data) ? body.data : null;
    if (!list || !list.length || list.length > MANY_MAX) throw httpError(400, `Send 1 to ${MANY_MAX} sealed messages.`);
    if (list.some((d) => typeof d !== 'string' || !/^0x[0-9a-fA-F]*$/.test(d) || !envelopeOk(d))) throw httpError(400, 'This is not a sealed OysBio Chat message.');
    const lower = list.map((d) => d.toLowerCase());
    if (new Set(lower).size !== lower.length) throw httpError(400, 'The same sealed message is in this request twice.');
    const nonce = body.pow != null ? String(body.pow) : '';
    const bits = manyBits(lower.length);
    if (bits > 0 && !(/^[0-9a-z]{1,16}$/.test(nonce) && zeroBits(crypto.createHash('sha256').update(lower.join('') + ':' + nonce).digest()) >= bits)) {
      throw httpError(400, 'The small proof of work for these messages is not valid. Reload the page and send them again.');
    }
    const all = lower.map((data) => ({ data, h: crypto.createHash('sha256').update(data).digest('hex') }));
    const isNew = (m) => !posted.has(m.h) && !flying.has(m.h) && !queue.some((q) => q.h === m.h);
    let fresh = all.filter(isNew);
    if (!fresh.length) return { id: null, wait: 0, n: 0, skipped: all.length };
    const net = netOf(clientKey(req));
    const n = fresh.length;
    checkDay(net, n);
    const t = Math.floor(Date.now() / 3600e3);
    if (hour.t !== t) hour = { t, n: 0 };
    if (manyNets.t !== t) manyNets = { t, n: new Map() };
    const used = manyNets.n.get(net) || 0;
    // the last quarter of the hour is for networks that sent little (as for single messages)
    const quiet = used + (nets.t === t ? nets.n.get(net) || 0 : 0) < QUIET_NET;
    if (hour.n + n > PER_HOUR || queue.length + n > QUEUE_MAX || used + n > MANY_PER_NET || (hour.n + n > PER_HOUR - RESERVE && !quiet)) throw refuse();
    // count first, then wait for the balance (as in apiRelay)
    hour.n += n;
    manyNets.n.set(net, used + n);
    dayAdd(net, n);
    const undo = (k) => { dayAdd(net, -k); if (hour.t === t) { hour.n -= k; manyNets.n.set(net, Math.max(0, (manyNets.n.get(net) || k) - k)); } };
    let bal;
    try { bal = await relayBalance(); } catch (e) { undo(n); throw e; }
    if (bal < MIN_BALANCE) { undo(n); throw httpError(503, 'The relay has no gas right now. Try again later.'); }
    // what came in meanwhile is skipped and not counted
    fresh = fresh.filter(isNew);
    if (fresh.length < n) undo(n - fresh.length);
    if (!fresh.length) return { id: null, wait: 0, n: 0, skipped: all.length };
    if (queue.length + fresh.length > QUEUE_MAX) { undo(fresh.length); throw refuse(); }
    const id = crypto.randomBytes(16).toString('hex');
    for (const m of fresh) queue.push({ id, data: m.data, h: m.h });
    jobs.set(id, { state: 'queued', at: Date.now(), left: fresh.length });
    return { id, wait: Math.ceil(BATCH_MS / 1000) * Math.ceil(queue.length / BATCH_MAX) + 6, n: fresh.length, skipped: all.length - fresh.length };
  }
  function apiRelayStatus(params) {
    const id = String(params.get('id') || '');
    const j = /^[0-9a-f]{32}$/.test(id) ? jobs.get(id) : null;
    if (!j) throw httpError(404, 'Unknown or old relay request.');
    return { id, state: j.state, tx: j.tx, block: j.block, error: j.error };
  }

  // A batch is signed with a nonce, and its hash is known before it is sent. Every transaction ever signed for one batch has the
  // same nonce, so at most one of them can be mined and a batch never goes on the chain twice. same: { nonce, gas } of the
  // batch's first signing, for signing it again.
  async function signBatch(c, batch, same = null) {
    const data = encodeFunctionData({ abi: ABI, functionName: 'postMany', args: [batch.map(() => '0x' + crypto.randomBytes(32).toString('hex')), batch.map((m) => m.data)] });
    if ((data.length - 2) / 2 > TX_DATA_MAX) throw Object.assign(new Error(`relay batch of ${batch.length} is too large for a node`), { oversized: true });
    if (relay.remote) {
      // the signer signs and sends at once (same nonce again through pin); sent: nothing left to send here. A node error after
      // the signing comes back with the hash, so the batch's fate stays open as below; a signer refusal of its budget or rate
      // waits like a high gas price
      const price = BigInt(await rpc('eth_gasPrice'));
      if (price > MAX_FEE) throw Object.assign(new Error("gas costs more than the relay's limit now; it waits"), { pricey: true });
      // a batch signed again keeps its booked nonce; a new one waits while the day's gas is used
      if (!same && overBudget()) throw Object.assign(new Error("the relay used its gas budget of the last 24 hours; it waits"), { pricey: true, budget: true });
      const booked = (nonce, gas) => book(nonce, BigInt(gas) * feeOf(price).max);
      try {
        const out = await relay.sendFull({ to: c.address, data, pin: same ? { nonce: same.nonce, gas: same.gas } : null });
        booked(out.nonce, out.gas);
        return { sent: true, hash: out.hash, nonce: Number(out.nonce), gas: BigInt(out.gas) };
      } catch (e) {
        if (e.signer === 'rpc' && e.hash) { booked(e.nonce, e.gas); return { sent: true, sendError: e, hash: e.hash, nonce: Number(e.nonce), gas: BigInt(e.gas) }; }
        if (e.signerStatus === 429) e.pricey = true;
        throw e;
      }
    }
    const [nonce, price, gas] = await Promise.all([
      same ? same.nonce : rpc('eth_getTransactionCount', [relay.address, 'pending']).then((n) => Number(BigInt(n))),
      rpc('eth_gasPrice'),
      same ? same.gas : rpc('eth_estimateGas', [{ from: relay.address, to: c.address, data }]).then((g) => (BigInt(g) * 12n) / 10n + 20000n),
    ]);
    const fee = BigInt(price);
    if (fee > MAX_FEE) throw Object.assign(new Error(`gas costs ${fee} wei now, above the relay's limit; it waits`), { pricey: true });
    // too much gas for one batch: in smaller batches (a batch signed again keeps its gas)
    if (!same && gas > MAX_GAS) throw Object.assign(new Error(`relay batch of ${batch.length} needs ${gas} gas, above the relay's limit of ${MAX_GAS}`), { oversized: true });
    const { tip, max } = feeOf(fee);
    // booked at the most it can cost before it is signed; a batch signed again keeps its nonce and is not held back
    if (!same && overBudget(gas * max)) throw Object.assign(new Error('the relay used its gas budget of the last 24 hours; it waits'), { pricey: true, budget: true });
    const raw = await relay.signTransaction({
      type: 'eip1559', chainId: network.chainId, nonce, to: c.address, value: 0n, data, gas, maxFeePerGas: max, maxPriorityFeePerGas: tip,
    });
    book(nonce, gas * max);
    return { raw, hash: keccak256(raw), nonce, gas };
  }
  // the node's own "no" (it does not hold the transaction): anything else, a lost answer or "already known", leaves its fate open
  const REFUSED = /oversized|nonce too (low|high)|underpriced|base fee|insufficient funds|intrinsic gas|gas limit|invalid sender|txpool is full|fee cap/i;
  // -32002 and -32003 style answers are a timeout or a busy node, not a refusal
const refused = (e) => !/already known|timed? ?out|timeout/i.test(String(e && e.message)) && e.code !== -32002 && (typeof e.code === 'number' || REFUSED.test(String(e && e.message)));
  async function sendBatch(c, batch) {
    const s = await signBatch(c, batch);
    const open = (why) => Object.assign(new Error(`relay batch ${s.hash} ${why}; it waits for it`), { stuck: { txs: [s.hash], nonce: s.nonce, gas: s.gas } });
    try {
      if (s.sendError) throw s.sendError;
      if (!s.sent) await rpc('eth_sendRawTransaction', [s.raw]);
    } catch (e) {
      if (/oversized/i.test(String(e.message))) throw Object.assign(e, { oversized: true });
      if (refused(e)) throw e;
      for (const m of batch) Object.assign(jobs.get(m.id) || {}, { state: 'sent', tx: s.hash });
      throw open(`was sent without an answer (${e.message})`);
    }
    for (const m of batch) Object.assign(jobs.get(m.id) || {}, { state: 'sent', tx: s.hash });
    for (let i = 0; i < MINED_POLLS; i++) {
      await sleep(2000);
      const r = await rpc('eth_getTransactionReceipt', [s.hash]).catch(() => null);
      if (r && r.blockNumber) {
        paid(s.nonce, r); // what it cost, in place of the most it could cost
        if (r.status !== '0x1') throw new Error(`relay batch reverted (${s.hash})`);
        return { tx: s.hash, block: Number(BigInt(r.blockNumber)) };
      }
    }
    throw open(`was not mined in ${MINED_POLLS * 2} s`);
  }
  // a batch on the chain, or one to send once more (a batch that fails twice is given up: the app offers to send it again)
  function landed(batch, r) {
    splitTo = 0;
    for (const m of batch) { posted.set(m.h, Date.now()); flying.delete(m.h); }
    for (const m of batch) {
      const j = jobs.get(m.id);
      if (!j || j.state === 'failed') continue;
      // a job of several messages (relay-many) is done when its last one is on the chain
      j.left = (j.left || 1) - 1;
      Object.assign(j, j.left > 0 ? { state: 'sent', tx: r.tx } : { state: 'done', tx: r.tx, block: r.block });
    }
    stats.relayed += batch.length;
    for (const m of batch) stats.bytes += (m.data.length - 2) / 2;
    stats.batches++;
    balanceAt = 0;
  }
  function again(batch) {
    for (const m of batch) {
      flying.delete(m.h);
      const j = jobs.get(m.id);
      // once more per message (a job of several messages may have more than one in a batch); a job with a message given up stays
      // failed
      if (j && !m.retried && j.state !== 'failed') {
        m.retried = true;
        j.state = 'queued';
        queue.unshift(m);
      } else if (j && j.state !== 'failed') {
        j.state = 'failed';
        j.error = 'The relay could not put this message on the chain. Send it again.';
        stats.failed++;
      }
    }
  }
  // The batch whose fate is open (not mined in time, or sent without an answer). Its nonce is read first, then its receipts, so a
  // block seen by the first question is seen by the second.
  //   - one of its transactions is on the chain: done (or reverted: in line once more, as nothing of it landed);
  //   - its nonce was used and none of them is on the chain: only a receipt that is late, or another transaction from the relay's
  //     account (which the relay never sends), can explain it. It waits: sending the batch with another nonce could put it on the
  //     chain twice. The log says so every 10 minutes;
  //   - still with the node: it waits;
  //   - gone from the node without a block: signed again with the same nonce, at most once a minute.
  async function settle(c) {
    const w = waiting;
    let used;
    try { used = BigInt(await rpc('eth_getTransactionCount', [relay.address, 'latest'])) > BigInt(w.nonce); } catch { return; }
    for (const tx of w.txs) {
      let r;
      try { r = await rpc('eth_getTransactionReceipt', [tx]); } catch { return; } // the node did not answer: the next round
      if (r && r.blockNumber) {
        waiting = null;
        paid(w.nonce, r);
        if (r.status === '0x1') landed(w.batch, { tx, block: Number(BigInt(r.blockNumber)) });
        else { log(`Chat relay: relay batch reverted (${tx})`); again(w.batch); }
        return;
      }
    }
    if (used) {
      if (Date.now() - (w.saidAt || 0) > 600e3) { w.saidAt = Date.now(); log(`Chat relay: nonce ${w.nonce} of the relay is used, but no receipt of batch ${w.txs.join(', ')} is seen; it waits`); }
      return;
    }
    for (const tx of w.txs) {
      let t;
      try { t = await rpc('eth_getTransactionByHash', [tx]); } catch { return; }
      if (t !== null) return; // still with the node
    }
    if (Date.now() - (w.resentAt || 0) < RESEND_MS) return;
    w.resentAt = Date.now();
    let s;
    try { s = await signBatch(c, w.batch, w); } catch (e) { log(`Chat relay: ${e.message}`); return; }
    w.txs.push(s.hash);
    for (const m of w.batch) Object.assign(jobs.get(m.id) || {}, { state: 'sent', tx: s.hash });
    log(`Chat relay: batch ${w.txs[0]} left the node without a block; signed again with nonce ${w.nonce} (${s.hash})`);
    if (s.sendError) log(`Chat relay: ${s.sendError.message}`);
    else if (!s.sent) await rpc('eth_sendRawTransaction', [s.raw]).catch((e) => log(`Chat relay: ${e.message}`));
  }
  async function flush() {
    if (busy || !relay || (!queue.length && !waiting)) return;
    const c = contract();
    if (!c) return;
    busy = true;
    let batch = [];
    try {
      if (waiting) await settle(c);
      if (waiting || !queue.length) return;
      batch = queue.splice(0, Math.min(BATCH_MAX, splitTo || BATCH_MAX));
      for (const m of batch) flying.add(m.h);
      landed(batch, await sendBatch(c, batch));
      budgetWait = false;
    } catch (e) {
      budgetWait = !!e.budget;
      // the price of gas is above the limit: back in the queue, nothing counted as failed
      if (e.pricey) {
        for (const m of batch) flying.delete(m.h);
        queue.unshift(...batch);
        if (Date.now() - priceySaid > 600e3) { priceySaid = Date.now(); log(`Chat relay: ${e.message}`); }
        return;
      }
      // sent, not mined yet: it is settled before anything else goes
      if (e.stuck) {
        waiting = { ...e.stuck, batch };
        log(`Chat relay: ${e.message}`);
        return;
      }
      // too large for a node: in two halves, without counting it as a failure
      if ((e.oversized || /oversized/i.test(String(e.message))) && batch.length > 1) {
        for (const m of batch) flying.delete(m.h);
        queue.unshift(...batch);
        log(`Chat relay: ${e.message}; sent in smaller batches`);
        splitTo = Math.max(1, Math.floor(batch.length / 2));
        return;
      }
      // once more in the next round; a batch that fails twice is given up (the app offers to send it again)
      again(batch);
      log(`Chat relay: ${e.message}`);
    } finally {
      busy = false;
    }
  }
  function forget() {
    const old = Date.now() - 30 * 60e3;
    for (const [id, j] of jobs) if (j.at < old && j.state !== 'queued' && j.state !== 'sent') jobs.delete(id);
    const dayAgo = Date.now() - POSTED_MS;
    for (const [h, at] of posted) if (at < dayAgo) posted.delete(h);
    if (relay) { try { spendQ().old.run(Date.now() - 2 * DAY_MS); } catch { /* the next round */ } }
  }

  async function apiInfo() {
    const c = contract();
    const base = { network: network.name, chainId: Number(network.chainId) || null, envelope: ENVELOPE, keyBytes: KEY_BYTES };
    if (!c) return { ...base, available: false, reason: 'OysBio Chat is not on this network yet.' };
    const [lastSealed, sealedCount] = await Promise.all([read(c, 'lastSealed'), read(c, 'sealedCount')]);
    return { ...base, available: true, address: c.address, block: c.block, version: c.version, lastSealed: Number(lastSealed), sealedCount: Number(sealedCount), relay: await relayState() };
  }

  // reads that walk the chain also have a per-client limit in the app (nginx limit_req stays the first one)
  const READ_PER_MIN = num('CHAT_READ_PER_MIN', 120, 1);
  async function get(p, params, req = null) {
    if (req && (p === '/key' || p === '/messages')) rateLimit(req, 'chat-read', READ_PER_MIN, 60);
    if (p === '' || p === '/') return apiInfo();
    if (p === '/key') return apiKey(params);
    if (p === '/messages') return apiMessages(params);
    if (p === '/sealed') return apiSealed(params);
    if (p === '/relay') return apiRelayStatus(params);
    throw httpError(404, 'Unknown endpoint');
  }

  return {
    get, apiRelay, apiRelayMany, apiInfo,
    start() {
      if (relay) log(`Chat relay on: ${relay.address}, batches every ${BATCH_MS / 1000} s, at most ${BATCH_MAX} a batch`);
      timer = setInterval(() => {
        forget();
        flush().catch((e) => log(`Chat relay: ${e.message}`));
      }, BATCH_MS);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    // the relay's balance and the gas of the last 24 hours, for the alerts (OysbioChatRelayLow, OysbioChatRelayBudget)
    metrics: () => {
      if (relay && Date.now() - balanceAt > 60000) relayBalance().catch(() => {});
      let spent = null;
      try { if (relay) spent = Number(formatEther(spentDay())); } catch { /* no table */ }
      return { relay: !!relay, queue: queue.length, ...stats, balance: relay && balance != null ? Number(formatEther(balance)) : null, spent24h: spent, dailyBudget: relay && DAILY_OYS > 0n ? Number(formatEther(DAILY_OYS)) : null };
    },
    _test: { flush, queue, jobs, state: () => ({ waiting: waiting && waiting.txs[0], signed: waiting ? waiting.txs.length : 0, nonce: waiting ? waiting.nonce : null, flying: flying.size, posted: posted.size }) },
  };
}

// the network of a client key (lib/faucet.js ipKey): an IPv4 /24 or an IPv6 /48
function netOf(key) {
  const k = String(key || '?');
  const v4 = k.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  if (v4) return v4[1] + '.0/24';
  const v6 = k.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4}):([0-9a-f]{1,4}):[0-9a-f]{1,4}::\/64$/);
  if (v6) return `${v6[1]}:${v6[2]}:${v6[3]}::/48`;
  return k;
}

module.exports = { createChat, ENVELOPE, KEY_BYTES, BATCH_LIMIT, TX_DATA_MAX, netOf };
