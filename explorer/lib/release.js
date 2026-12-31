'use strict';
// The release contract (OysBioRelease) for the page "Token release": the state of the gate, the queue and the reserve, and for
// one wallet its positions, what is released when, and every request with what became of it. Read-only: no key, no transaction.
// Which contract: RELEASE in web/src/lib/release-config.js, the one configuration entry (null: none on this network).
// Amounts are whole units as text. Everything of one answer is read at one block.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { encodeFunctionData, decodeFunctionResult, decodeEventLog, toEventSelector } = require('viem');
const { createGhai, parts } = require('./ghai.js');

const CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'release-core.js')).href;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const ERC20 = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'string' }] },
];
const CHUNK = 5000; // blocks in one eth_getLogs
const RESCAN = 64; // blocks read again each time, for a chain that went back
const TTL = 4000;
const QUEUE_TTL = 15000;
const QUEUE_MAX = 5000; // waiting requests looked at to tell somebody's place
const MAX_POSITIONS = 50;
const MAX_WAITING = 100;
const MAX_ASKED = 2000; // requests of one account looked at, the newest first
const MAX_DONE = 25;
const hexn = (n) => '0x' + Number(n).toString(16);
const lc = (a) => String(a).toLowerCase();
const add = (a, b) => (BigInt(a) + BigInt(b)).toString();

function createRelease({ db, rpc, rpcBatch, network, httpError, log = () => {}, pins = null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS release_log (
             contract TEXT NOT NULL, block INTEGER NOT NULL, idx INTEGER NOT NULL, tx TEXT NOT NULL, ts INTEGER, name TEXT NOT NULL,
             request INTEGER NOT NULL, position INTEGER, amount TEXT, usd TEXT, delivered INTEGER, PRIMARY KEY (contract, tx, idx));
           CREATE INDEX IF NOT EXISTS release_log_position ON release_log (contract, position) WHERE name = 'ExitRequested';
           CREATE INDEX IF NOT EXISTS release_log_request ON release_log (contract, request);
           CREATE INDEX IF NOT EXISTS release_log_block ON release_log (contract, block);`);
  const Q = {
    get: db.prepare('SELECT v FROM meta WHERE k = ?'),
    set: db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
    del: db.prepare('DELETE FROM release_log WHERE contract = ? AND block >= ?'),
    ins: db.prepare('INSERT OR REPLACE INTO release_log VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    asked: db.prepare("SELECT * FROM release_log WHERE contract = ? AND position = ? AND name = 'ExitRequested' ORDER BY request DESC LIMIT 2000"),
    of: db.prepare("SELECT * FROM release_log WHERE contract = ? AND request = ? AND name <> 'ExitRequested' ORDER BY block, idx"),
  };
  let core = null;
  const K = async () => core || (core = await import(CORE));
  const G = createGhai({ rpc }); // a part of every reward for GHAI, from contract version 1.4.0 on
  const config = async () => (pins || (await K()).RELEASE)[Number(network.chainId)] || null;

  // calls: [[to, abi, function, args?]]; answers at one block. optional: a call that may fail gives null, every other failure throws
  async function many(block, calls, optional = new Set()) {
    const raw = await rpcBatch(calls.map(([to, abi, functionName, args = []]) => ['eth_call', [{ to, data: encodeFunctionData({ abi, functionName, args }) }, block]]), true);
    return raw.map((data, i) => {
      const [, abi, functionName] = calls[i];
      try {
        if (data == null || data === '0x') throw new Error('no answer');
        return decodeFunctionResult({ abi, functionName, data });
      } catch (e) {
        if (optional.has(i)) return null;
        throw new Error(`release: ${functionName} cannot be read (${e.message.split('\n')[0]})`);
      }
    });
  }
  async function latest() {
    const b = await rpc('eth_getBlockByNumber', ['latest', false]);
    return { number: Number(BigInt(b.number)), tag: b.number, ts: Number(BigInt(b.timestamp)) };
  }

  let cache = null;
  let computing = null;
  let fixed = null; // the addresses the contract was made with, and the dollar's name
  async function apiInfo() {
    const c = await config();
    if (!c) return { enabled: false };
    if (cache && Date.now() - cache.at < TTL) return cache.body;
    return computing || (computing = compute(c).finally(() => { computing = null; }));
  }
  async function compute(c) {
    const { RELEASE_ABI: A, RESERVE_ABI: R } = await K();
    const b = await latest();
    const F = (fn, ...args) => [c.address, A, fn, args];
    if (!fixed) {
      const [reserve, usd] = await many(b.tag, [F('reserve'), F('usd')]);
      if (lc(reserve) !== c.reserve) throw new Error('release: the contract names another reserve than the configuration');
      const [symbol] = await many(b.tag, [[usd, ERC20, 'symbol']], new Set([0]));
      fixed = { usd: lc(usd), usdSymbol: /^[A-Za-z0-9.]{1,12}$/.test(symbol || '') ? symbol : 'dollars' };
    }
    // capacity and the reserve's dollars may be unreadable: that is the broken dollar the contract itself looks for
    const [listingAt, day, today, paused, brokenSince, room, outside, sale, others, pool, loaded, capacity, dollars] = await many(b.tag, [
      F('listingAt'), F('day'), F('today'), F('paused'), F('brokenSince'), F('room'), F('outside'), F('waiting', 0n), F('waiting', 1n), F('rewardPool'), F('loaded'),
      [c.reserve, R, 'capacity'], [fixed.usd, ERC20, 'balanceOf', [c.reserve]],
    ], new Set([11, 12]));
    const body = {
      enabled: true, address: c.address, reserve: c.reserve, symbol: network.symbol, ...fixed, block: b.number, time: b.ts,
      listingAt: Number(listingAt) || null, day: Number(day), today: Number(today), loaded, paused,
      dollar: { readable: capacity != null, brokenSince: Number(brokenSince) || null },
      room: room.toString(), outside: outside.toString(), capacity: capacity == null ? null : capacity.toString(),
      waiting: { sale: sale.toString(), others: others.toString() }, rewardPool: pool.toString(),
      reserveDollars: dollars == null ? null : dollars.toString(),
    };
    // rate: the whole rate a year and its two parts, as the contract splits it
    if (await G.share(c.address, b.tag)) {
      const [apr] = await many(b.tag, [F('APR_BPS')]);
      body.ghai = await G.totals(c.address, { block: b.tag, text: String });
      body.rate = { aprBps: Number(apr), split: (await G.rates(c.address, [apr], b.tag)).get(Number(apr)) };
    }
    cache = { at: Date.now(), body };
    return body;
  }

  // ---- the history: every request and what became of it ----
  let scanning = null;
  let lastScan = 0;
  async function scan(c) {
    const { RELEASE_ABI: A } = await K();
    const events = A.filter((x) => x.type === 'event' && x.name !== 'AskChanged');
    const topics = events.map((e) => toEventSelector(e));
    const key = `release_log:${c.address}`;
    const head = Number(BigInt(await rpc('eth_blockNumber')));
    const done = Number((Q.get.get(key) || {}).v ?? c.fromBlock - 1);
    // written part by part, so a long first reading that is interrupted goes on where it was
    for (let a = Math.max(c.fromBlock, Math.min(done, head) - RESCAN + 1); a <= head; a += CHUNK) {
      const b = Math.min(head, a + CHUNK - 1);
      const logs = (await rpc('eth_getLogs', [{ address: c.address, fromBlock: hexn(a), toBlock: hexn(b), topics: [topics] }])) || [];
      const blocks = [...new Set(logs.map((l) => l.blockNumber))];
      const ts = new Map((await rpcBatch(blocks.map((n) => ['eth_getBlockByNumber', [n, false]]))).map((x, i) => [blocks[i], x ? Number(BigInt(x.timestamp)) : null]));
      db.exec('BEGIN');
      try {
        Q.del.run(c.address, a);
        for (const l of logs) {
          const { eventName, args } = decodeEventLog({ abi: events, data: l.data, topics: l.topics });
          Q.ins.run(c.address, Number(BigInt(l.blockNumber)), Number(BigInt(l.logIndex)), lc(l.transactionHash), ts.get(l.blockNumber), eventName, Number(args.request),
            args.position == null ? null : Number(args.position), args.amount.toString(), args.usdPaid == null ? null : args.usdPaid.toString(), args.delivered == null ? null : args.delivered ? 1 : 0);
        }
        Q.set.run(key, String(b));
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  }
  async function fresh(c) {
    if (Date.now() - lastScan < TTL) return;
    if (!scanning) scanning = scan(c).then(() => { lastScan = Date.now(); }).finally(() => { scanning = null; });
    await scanning;
  }

  // OYS in front of every waiting request, per queue; complete is false when the queue is longer than what is looked at
  let line = null;
  let lining = null;
  async function queue(c) {
    if (line && Date.now() - line.at < QUEUE_TTL) return line;
    return lining || (lining = readQueue(c).finally(() => { lining = null; }));
  }
  async function readQueue(c) {
    const { RELEASE_ABI: A } = await K();
    const { tag } = await latest();
    const F = (fn, ...args) => [c.address, A, fn, args];
    const [h0, h1, n0, n1, w0] = await many(tag, [F('head', 0n), F('head', 1n), F('queueLength', 0n), F('queueLength', 1n), F('waiting', 0n)]);
    const ahead = new Map();
    for (const [q, h, n] of [[0n, h0, n0], [1n, h1, n1]]) {
      const count = Number(n - h < BigInt(QUEUE_MAX) ? n - h : BigInt(QUEUE_MAX));
      if (!count) continue;
      const [ids] = await many(tag, [F('queueSlice', q, h, BigInt(count))]);
      const list = await many(tag, ids.map((id) => F('requestAt', id)));
      let sum = q === 0n ? 0n : w0; // everybody else comes after every sale grant that waits
      ids.forEach((id, i) => {
        if (list[i].amount > 0n) ahead.set(Number(id), sum.toString());
        sum += list[i].amount;
      });
    }
    line = { at: Date.now(), ahead };
    return line;
  }

  async function requestsOf(c, tag, ids) {
    const { RELEASE_ABI: A, requestState } = await K();
    await fresh(c);
    const every = ids.flatMap((id) => Q.asked.all(c.address, id)).sort((a, b) => b.request - a.request);
    const rows = every.slice(0, MAX_ASKED);
    if (!rows.length) return { requests: [], more: 0 };
    const now = await many(tag, rows.map((r) => [c.address, A, 'requestAt', [BigInt(r.request)]]));
    const all = rows.map((r, i) => ({ row: r, left: now[i].amount, ask: now[i].ask }));
    const open = all.filter((x) => x.left > 0n);
    const over = all.filter((x) => x.left === 0n);
    const shown = [...open.slice(0, MAX_WAITING), ...over.slice(0, MAX_DONE)];
    const place = open.length ? (await queue(c)).ahead : new Map();
    return {
      more: every.length - shown.length,
      requests: shown.map(({ row, left, ask }) => {
        const r = { id: row.request, position: row.position, at: row.ts, tx: row.tx, asked: row.amount, left: left.toString(), ask: ask.toString(), paid: '0', kept: '0', sold: '0', soldUsd: '0', cancelled: '0', last: null, ahead: left > 0n ? place.get(row.request) ?? null : null };
        for (const e of Q.of.all(c.address, row.request)) {
          if (e.name === 'Exited') { r.paid = add(r.paid, e.amount); if (!e.delivered) r.kept = add(r.kept, e.amount); }
          if (e.name === 'QueueBought') { r.sold = add(r.sold, e.amount); r.soldUsd = add(r.soldUsd, e.usd); }
          if (e.name === 'ExitCancelled') r.cancelled = add(r.cancelled, e.amount);
          r.last = { at: e.ts, tx: e.tx };
        }
        return { ...r, state: requestState(r) };
      }),
    };
  }

  async function apiAccount(address) {
    if (!RE_ADDR.test(address)) throw httpError(400, 'Bad address.');
    const c = await config();
    const account = lc(address);
    if (!c) return { enabled: false, account, positions: [], requests: [], more: 0 };
    const { RELEASE_ABI: A, KIND } = await K();
    const { tag, number, ts } = await latest();
    const F = (fn, ...args) => [c.address, A, fn, args];
    const [[ids, owed], balance] = await Promise.all([many(tag, [F('positionsOf', account), F('owed', account)]), rpc('eth_getBalance', [account, tag])]);
    const list = ids.slice(0, MAX_POSITIONS);
    const got = await many(tag, list.flatMap((id) => [F('position', id), F('releasedOf', id), F('pendingRewards', id), F('availableOf', id)]));
    // the rewards of each position in their parts: the owner's part is the same as rewards below
    const split = list.length && (await G.share(c.address, tag)) ? await many(tag, list.map((id) => F('allRewardsOf', id))) : null;
    const positions = list.map((id, i) => {
      const [p, released, pending, available] = got.slice(4 * i, 4 * i + 4);
      return {
        id: Number(id), kind: KIND[p.kind], initialBps: p.initialBps, parts: p.parts, startDay: p.startDay, granted: p.granted.toString(), balance: (p.balance + pending).toString(),
        queued: p.queued.toString(), rewards: (p.earned + pending).toString(), released: released.toString(), available: available.toString(),
        ...(split && { rewardParts: parts(split[i], String) }),
      };
    });
    const body = { enabled: true, account, block: number, time: ts, balance: BigInt(balance).toString(), owed: owed.toString(), positions, morePositions: ids.length - list.length };
    // without the history the positions still show, and the page says what is missing
    try {
      return { ...body, ...(await requestsOf(c, tag, list.map(Number))) };
    } catch (e) {
      log(`release history: ${e.message}`);
      return { ...body, requests: null, more: 0 };
    }
  }

  return { apiInfo, apiAccount };
}

module.exports = { createRelease };
