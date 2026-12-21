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
//   GET  /api/chat/relay?id=..           queued | sent | done (block, tx) | failed
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { encodeFunctionData, decodeFunctionResult, decodeEventLog, parseAbi, toEventSelector, keccak256, formatEther, parseEther } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { decryptKeystore } = require('./faucet.js');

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
// a geth node takes no transaction above 128 KiB (txpool: txMaxSize); a batch stays well under it: 24 sealed messages are
// about 108,300 bytes of call data (final audit 21 Dec 2026, M1)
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

function createChat({ NETWORK, network, ROOT, rpc, systemContracts, envFor, httpError, rateLimit, readJson, log, relayAccount = null, clientKey = () => '?' }) {
  const num = (name, d, min = 0) => {
    const raw = String(envFor(name, NETWORK) ?? '');
    const v = Number(raw);
    return raw !== '' && Number.isFinite(v) && v >= min ? v : d;
  };
  const BATCH_MS = num('CHAT_BATCH_MS', 6000, 500);
  const BATCH_MAX = Math.min(BATCH_LIMIT, num('CHAT_BATCH_MAX', BATCH_LIMIT, 1));
  const PER_IP_HOUR = num('CHAT_RELAY_PER_IP', 60, 1);
  // an IPv4 /24 or an IPv6 /48 counts once more as one network, so a few addresses of one network cannot use up the hourly
  // limit of everybody (final audit 21 Dec 2026, L3)
  const PER_NET_HOUR = num('CHAT_RELAY_PER_NET', 200, 1);
  const PER_HOUR = num('CHAT_RELAY_PER_HOUR', 2000, 1);
  const QUEUE_MAX = num('CHAT_QUEUE_MAX', 400, 1);
  // the last quarter of the hourly limit is kept for networks that sent little this hour (fewer than a tenth of their own
  // limit), so a flood from several networks still leaves room for everybody else (internal review 21 Dec 2026)
  const RESERVE = Math.floor(PER_HOUR / 4);
  const QUIET_NET = Math.max(1, Math.floor(PER_NET_HOUR / 10));
  // gas on OysBio Chain costs a few wei: 0.0001 OYS pays for thousands of batches
  const MIN_BALANCE = parseEther(String(num('CHAT_RELAY_MIN', 0.0001)));
  // above this price of gas the relay waits instead of paying (a few wei is normal; internal review 21 Dec 2026)
  const MAX_FEE = BigInt(Math.round(num('CHAT_RELAY_MAX_GWEI', 10, 0) * 1e9));
  // how long a sent batch is watched for its block before the next round settles it (2 minutes)
  const MINED_POLLS = Math.max(1, Math.round(num('CHAT_MINED_SECONDS', 120, 2) / 2));
  const keyDir = envFor('CHAT_RELAY_KEY_DIR', NETWORK) || path.join(ROOT, 'keys', NETWORK, 'chat-relay');
  const relayOff = String(envFor('CHAT_RELAY', NETWORK) || '').toLowerCase() === 'off';
  const relay = relayAccount || (relayOff ? null : loadKey(keyDir, log));
  // the accounts whose sealed messages the API serves: this relay and earlier or other relays of this network. Anyone can
  // post to the contract for a few wei; only what a relay put on the chain (through its limits) is served, so a flood from
  // other accounts cannot push real messages out of the pages the apps read (final audit 21 Dec 2026, M3)
  const relayAddrs = new Set([relay ? relay.address : '', ...String(envFor('CHAT_RELAY_ADDRESSES', NETWORK) || '').split(',')]
    .map((a) => a.trim().toLowerCase()).filter((a) => RE_ADDR.test(a)));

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
  const logsAt = (c, block, topics) => rpc('eth_getLogs', [{ address: c.address, fromBlock: hexn(block), toBlock: hexn(block), topics }]);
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
    // walk back through the keys: the last Key event of a block is the newest; the first one of a block names the block before
    while (b > 0 && keys.length < max) {
      const logs = (await logsAt(c, b, [T_KEY, pad(addr)])).filter((l) => Number(l.blockNumber) === b).sort((x, y) => Number(x.logIndex) - Number(y.logIndex)).map((l) => ({ l, e: decode(l) }));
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
    while (b > 0 && out.length < limit && blocks < MAX_BLOCKS) {
      blocks++;
      const logs = (await logsAt(c, b, topics)).filter((l) => Number(l.blockNumber) === b);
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
  async function apiSealed(params) {
    const c = need();
    const before = params.get('before');
    const start = before != null && before !== '' ? Number(before) : Number(await read(c, 'lastSealed'));
    if (!Number.isSafeInteger(start) || start < 0) throw httpError(400, 'before: a block number');
    // walk back block by block through every sealed message (each names the block of the one before it), and serve only
    // envelopes of the one size that a relay of this network put on the chain
    const out = [];
    let b = start;
    let blocks = 0;
    while (b > 0 && out.length < 100 && blocks < MAX_BLOCKS) {
      blocks++;
      const logs = await sealedAt(c, b);
      for (const x of logs) if (envelopeOk(x.e.args.data) && (!relayAddrs.size || relayAddrs.has(x.from))) out.push(x);
      const pointers = logs.map((x) => Number(x.e.args.previous)).filter((p) => p < b);
      b = logs.length && pointers.length ? Math.max(...pointers) : 0;
    }
    return { next: b, messages: out.map(({ l, e }) => ({ data: e.args.data, block: Number(l.blockNumber), tx: l.transactionHash, log: Number(l.logIndex) })) };
  }

  // ---- the relay ----
  const queue = [];
  const jobs = new Map(); // id -> { state, at, tx?, block?, error? }
  let hour = { t: 0, n: 0 };
  let nets = { t: 0, n: new Map() };
  // what the relay has put on the chain in the last 24 hours: the same envelope again is refused, so nobody posts a copy of a
  // message through the relay for free (final audit 21 Dec 2026, M2; a copy sent from a wallet is shown at its first place)
  const posted = new Map(); // sha256 of the envelope -> time
  const POSTED_MS = 24 * 3600e3;
  // and what is on its way: taken from the queue into a batch, until that batch is on the chain or given up (internal review
  // 21 Dec 2026: a copy sent while its batch waited for a block was taken)
  const flying = new Set();
  // a batch that was sent but not mined within 2 minutes: nothing else is sent before its fate is known, so it never goes
  // on the chain twice (internal review 21 Dec 2026)
  let waiting = null; // { tx, nonce, batch }
  let priceySaid = 0;
  let balance = null;
  let balanceAt = 0;
  let timer = null;
  let busy = false;
  let splitTo = 0; // after a batch that was too large: the size to try next
  const stats = { relayed: 0, batches: 0, failed: 0 };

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
    const ready = bal != null && bal >= MIN_BALANCE && !!contract();
    return { on: true, ready, address: relay.address.toLowerCase(), balance: bal == null ? null : formatEther(bal), queue: queue.length, batchSeconds: BATCH_MS / 1000, reason: ready ? undefined : 'The relay has no gas right now. Send it as a normal message, or try again later.' };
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
    if (posted.has(h) || flying.has(h) || queue.some((m) => m.h === h)) throw httpError(409, 'This sealed message is on its way or on the chain already.');
    const t = Math.floor(Date.now() / 3600e3);
    if (hour.t !== t) hour = { t, n: 0 };
    if (nets.t !== t) nets = { t, n: new Map() };
    const net = netOf(clientKey(req));
    const sent = nets.n.get(net) || 0;
    if (hour.n >= PER_HOUR || queue.length >= QUEUE_MAX || sent >= PER_NET_HOUR || (hour.n >= PER_HOUR - RESERVE && sent >= QUIET_NET)) throw httpError(429, 'The relay is busy. Try again in a few minutes.');
    const bal = await relayBalance();
    if (bal < MIN_BALANCE) throw httpError(503, 'The relay has no gas right now. Send it as a normal message, or try again later.');
    hour.n++;
    nets.n.set(net, (nets.n.get(net) || 0) + 1);
    const id = crypto.randomBytes(16).toString('hex');
    queue.push({ id, data: lower, h });
    jobs.set(id, { state: 'queued', at: Date.now() });
    return { id, wait: Math.ceil(BATCH_MS / 1000) + 6 };
  }
  function apiRelayStatus(params) {
    const id = String(params.get('id') || '');
    const j = /^[0-9a-f]{32}$/.test(id) ? jobs.get(id) : null;
    if (!j) throw httpError(404, 'Unknown or old relay request.');
    return { id, state: j.state, tx: j.tx, block: j.block, error: j.error };
  }

  async function sendBatch(c, batch) {
    const data = encodeFunctionData({ abi: ABI, functionName: 'postMany', args: [batch.map(() => '0x' + crypto.randomBytes(32).toString('hex')), batch.map((m) => m.data)] });
    if ((data.length - 2) / 2 > TX_DATA_MAX) throw Object.assign(new Error(`relay batch of ${batch.length} is too large for a node`), { oversized: true });
    const [nonce, price, gas] = await Promise.all([
      rpc('eth_getTransactionCount', [relay.address, 'pending']),
      rpc('eth_gasPrice'),
      rpc('eth_estimateGas', [{ from: relay.address, to: c.address, data }]),
    ]);
    const fee = BigInt(price);
    if (fee > MAX_FEE) throw Object.assign(new Error(`gas costs ${fee} wei now, above the relay's limit; it waits`), { pricey: true });
    const raw = await relay.signTransaction({
      type: 'eip1559', chainId: network.chainId, nonce: Number(BigInt(nonce)), to: c.address, value: 0n, data,
      gas: (BigInt(gas) * 12n) / 10n + 20000n, maxFeePerGas: fee * 2n + 1n, maxPriorityFeePerGas: fee,
    });
    const tx = await rpc('eth_sendRawTransaction', [raw]);
    for (const m of batch) Object.assign(jobs.get(m.id) || {}, { state: 'sent', tx });
    for (let i = 0; i < MINED_POLLS; i++) {
      await sleep(2000);
      const r = await rpc('eth_getTransactionReceipt', [tx]).catch(() => null);
      if (r && r.blockNumber) {
        if (r.status !== '0x1') throw new Error(`relay batch reverted (${tx})`);
        return { tx, block: Number(BigInt(r.blockNumber)) };
      }
    }
    throw Object.assign(new Error(`relay batch not mined in ${MINED_POLLS * 2} s (${tx}); it waits for it`), { stuck: { tx, nonce: Number(BigInt(nonce)) } });
  }
  // a batch on the chain, or one to send once more (a batch that fails twice is given up: the app offers to send it again)
  function landed(batch, r) {
    splitTo = 0;
    for (const m of batch) { posted.set(m.h, Date.now()); flying.delete(m.h); }
    for (const m of batch) Object.assign(jobs.get(m.id) || {}, { state: 'done', tx: r.tx, block: r.block });
    stats.relayed += batch.length;
    stats.batches++;
    balanceAt = 0;
  }
  function again(batch) {
    for (const m of batch) {
      flying.delete(m.h);
      const j = jobs.get(m.id);
      if (j && !j.retried) {
        j.retried = true;
        j.state = 'queued';
        queue.unshift(m);
      } else if (j) {
        j.state = 'failed';
        j.error = 'The relay could not put this message on the chain. Send it again.';
        stats.failed++;
      }
    }
  }
  // the batch that was not mined in time: on the chain now, still with the node (wait), or gone from it (send once more, with
  // the same nonce if nothing else took it, so at most one of the two can be mined)
  async function settle() {
    const r = await rpc('eth_getTransactionReceipt', [waiting.tx]).catch(() => null);
    if (r && r.blockNumber) {
      const w = waiting;
      waiting = null;
      if (r.status === '0x1') landed(w.batch, { tx: w.tx, block: Number(BigInt(r.blockNumber)) });
      else { log(`Chat relay: relay batch reverted (${w.tx})`); again(w.batch); }
      return;
    }
    const t = await rpc('eth_getTransactionByHash', [waiting.tx]).catch(() => undefined);
    if (t !== null) return; // still with the node, or the node did not answer
    log(`Chat relay: batch ${waiting.tx} left the node without a block; sent once more`);
    const w = waiting;
    waiting = null;
    again(w.batch);
  }
  async function flush() {
    if (busy || !relay || (!queue.length && !waiting)) return;
    const c = contract();
    if (!c) return;
    busy = true;
    let batch = [];
    try {
      if (waiting) await settle();
      if (waiting || !queue.length) return;
      batch = queue.splice(0, Math.min(BATCH_MAX, splitTo || BATCH_MAX));
      for (const m of batch) flying.add(m.h);
      landed(batch, await sendBatch(c, batch));
    } catch (e) {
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
  }

  async function apiInfo() {
    const c = contract();
    const base = { network: network.name, chainId: Number(network.chainId) || null, envelope: ENVELOPE, keyBytes: KEY_BYTES };
    if (!c) return { ...base, available: false, reason: 'OysBio Chat is not on this network yet.' };
    const [lastSealed, sealedCount] = await Promise.all([read(c, 'lastSealed'), read(c, 'sealedCount')]);
    return { ...base, available: true, address: c.address, block: c.block, version: c.version, lastSealed: Number(lastSealed), sealedCount: Number(sealedCount), relay: await relayState() };
  }

  async function get(p, params) {
    if (p === '' || p === '/') return apiInfo();
    if (p === '/key') return apiKey(params);
    if (p === '/messages') return apiMessages(params);
    if (p === '/sealed') return apiSealed(params);
    if (p === '/relay') return apiRelayStatus(params);
    throw httpError(404, 'Unknown endpoint');
  }

  return {
    get, apiRelay, apiInfo,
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
    metrics: () => ({ relay: !!relay, queue: queue.length, ...stats }),
    _test: { flush, queue, jobs, state: () => ({ waiting: waiting && waiting.tx, flying: flying.size, posted: posted.size }) },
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
