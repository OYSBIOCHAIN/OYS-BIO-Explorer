'use strict';
// OysBio Intents for the explorer, after Intents and its 1Click API: quotes with a deposit address, the status of
// each quote, and the keeper that settles them. Two modes (registry "intents.mode"):
//   router: the deposit address swaps through the OysBio DeFi pools itself
//          (contracts/src/intents/OysBioRouterDeposits.sol); nobody holds an inventory.
//   solver: the OysBio solver fills each quote from its own balance in the OysBio Intents ledger
//          (contracts/src/intents/OysBioIntents.sol, deposit addresses of contracts/src/intents/OysBioIntentDeposits.sol).
//
// A deposit address is a contract made from the quote's terms. What reaches it, from a wallet, from the Sepolia bridge
// or from a private withdrawal of the privacy pool, can only be swapped at or above the quoted minimum and delivered as
// the terms say (paid out here, bridged to Sepolia, or shielded into the privacy pool), or sent back to the refund
// address after the deadline. This server holds the keeper (solver) key: it quotes, executes (in solver mode it also
// signs the solver's side of each swap) and refunds, and pays the gas. It cannot change where a deposit goes. Only this
// key may execute (the factory's `relayer`): an open caller could settle at exactly the quoted minimum and keep the
// difference to the market; a refund after the deadline is open to anyone. Quotes of an earlier factory (registry
// "intents.legacy") are only refunded after their deadline.
//
// Beyond the chain the OysBio bridge reaches (Base), a bridge transfer goes on through Across from a remote deposit
// address on Base (lib/intents-remote.js, registry "intents.remote"): to Ethereum, Robinhood Chain, Arbitrum.
//
// Registry: chain/<network>/contracts.json "intents".
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { encodeFunctionData, decodeFunctionResult, decodeEventLog, parseAbi, getAddress, formatUnits, keccak256, toEventSelector } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { decryptKeystore } = require('./faucet.js');
const R = require('./intents-remote.js');

const SWAP_CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'swap-core.js')).href;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RE_HASH = /^0x[0-9a-fA-F]{64}$/;
const RE_UINT = /^[0-9]{1,77}$/;
const ZERO = '0x0000000000000000000000000000000000000000';
const ZERO32 = '0x' + '0'.repeat(64);
const SNARK_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const ACTIONS = ['pay', 'bridge', 'shield'];
// FORWARDING: delivered to the remote deposit address on Base, not yet in Across; RELAYING: in Across, not yet filled
const OPEN = ['PENDING_DEPOSIT', 'KNOWN_DEPOSIT_TX', 'INCOMPLETE_DEPOSIT', 'PROCESSING', 'BRIDGING', 'FORWARDING', 'RELAYING'];
const TICK_MS = 4000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lc = (a) => String(a || '').toLowerCase();
const hexn = (n) => '0x' + BigInt(n).toString(16);

const STRUCTS = [
  'struct Amount { address token; uint256 amount; }',
  'struct Transfer { address to; address token; uint256 amount; }',
  'struct Withdrawal { address token; uint256 amount; address to; uint32 destination; bytes32 remoteRecipient; }',
  'struct Payload { address signer; uint256 nonce; uint256 deadline; Amount[] give; Amount[] take; Transfer[] transfers; Withdrawal[] withdrawals; bytes32 memo; }',
  'struct Signed { Payload payload; bytes signature; }',
  'struct DepositTerms { address tokenIn; uint256 minAmountIn; address tokenOut; uint256 minAmountOut; uint8 action; address to; uint32 destination; bytes32 remoteRecipient; uint256 precommitment; address refundTo; uint256 deadline; bytes32 quoteId; }',
];
const DEPOSITS = parseAbi([
  ...STRUCTS,
  'function addressOf(DepositTerms t) view returns (address)',
  'function execute(DepositTerms t, Signed solver) payable returns (address)',
  'function relayer() view returns (address)',
  'function refund(DepositTerms t) returns (address)',
]);
const VERIFIER = parseAbi([
  'function balanceOf(address account, address token) view returns (uint256)',
  'event Withdrawn(address indexed account, address indexed token, uint256 amount, address to, uint32 destination, bytes32 remoteRecipient, bytes32 messageId)',
]);
const ACCOUNT = parseAbi([
  'event Executed(bytes32 indexed termsHash, address indexed solver, uint256 amountIn, uint256 amountOut)',
  'event Shielded(bytes32 indexed termsHash, uint256 amount, uint256 commitment)',
  'event Refunded(bytes32 indexed termsHash, address indexed token, uint256 amount, address to)',
]);
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
// router mode (contracts/src/intents/OysBioRouterDeposits.sol)
const ROUTER_DEPOSITS = parseAbi([
  ...STRUCTS,
  'function execute(DepositTerms t, address[] path, uint256 minOut) payable returns (address)',
]);
const ROUTER_ACCOUNT = parseAbi(['event Executed(bytes32 indexed termsHash, address indexed caller, uint256 amountIn, uint256 amountOut, bytes32 messageId)']);
const WARP = parseAbi(['struct Quote { address token; uint256 amount; }', 'function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) view returns (Quote[])']);
const TYPES = {
  Payload: [
    { name: 'signer', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    { name: 'give', type: 'Amount[]' }, { name: 'take', type: 'Amount[]' }, { name: 'transfers', type: 'Transfer[]' },
    { name: 'withdrawals', type: 'Withdrawal[]' }, { name: 'memo', type: 'bytes32' },
  ],
  Amount: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }],
  Transfer: [{ name: 'to', type: 'address' }, { name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }],
  Withdrawal: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'to', type: 'address' }, { name: 'destination', type: 'uint32' }, { name: 'remoteRecipient', type: 'bytes32' }],
};
const T = {
  withdrawn: toEventSelector('Withdrawn(address,address,uint256,address,uint32,bytes32,bytes32)'),
  executed: toEventSelector('Executed(bytes32,address,uint256,uint256)'),
  routerExecuted: toEventSelector('Executed(bytes32,address,uint256,uint256,bytes32)'),
  shielded: toEventSelector('Shielded(bytes32,uint256,uint256)'),
};
const EMPTY_OFFER = { payload: { signer: ZERO, nonce: 0n, deadline: 0n, give: [], take: [], transfers: [], withdrawals: [], memo: ZERO32 }, signature: '0x' };

function loadKey(dir, log) {
  try {
    const file = fs.readdirSync(dir).find((f) => f.startsWith('UTC--'));
    if (!file) return null;
    return privateKeyToAccount(decryptKeystore(fs.readFileSync(path.join(dir, file), 'utf8'), fs.readFileSync(path.join(dir, 'password.txt'), 'utf8').trim()));
  } catch (e) {
    if (e.code !== 'ENOENT') log(`Intents: the solver key in ${dir} could not be opened (${e.message})`);
    return null;
  }
}

// solverKey: a private key given directly (tests only); otherwise the keystore in <key dir>/intents-solver
function createIntents({ NETWORK, network, ROOT, db, rpc, systemContracts, envFor, httpError, rateLimit, readJson, log, swap, bridge, solverKey = null, clientKey = null, depositWait = undefined, receiptWaitMs = 8000, maxPerTick = 200, tickBudgetMs = 20000, latePerTick = 10, allowSpotSolver = false }) {
  // quotes kept per client (an IPv4 address or an IPv6 /64) until their deadline: a few clients cannot fill the cap over all
  // clients and so stop private payments for everyone
  const openByClient = new Map();
  const openOf = (who, at) => (openByClient.get(who) || []).filter((t) => t > at);
  const keyBase = envFor('INTENTS_KEY_DIR', NETWORK) || envFor('PRIVACY_KEY_DIR', NETWORK) || path.join(ROOT, 'keys', NETWORK);
  // the key folder is looked at only where the registry lists Intents (or INTENTS_KEY_DIR names one); a registry that adds
  // Intents later needs one restart of the explorer to load the key. At start-up the server's registry reader is not ready yet
  // (it then gives null, or throws), so the registry file itself is read whenever the reader gives nothing.
  const listed = (() => {
    try { const reg = systemContracts(); if (reg) return !!reg.intents; } catch { /* start-up: the reader is not ready yet */ }
    try { return !!JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', NETWORK, 'contracts.json'), 'utf8').replace(/^\uFEFF/, '')).intents; } catch { return false; }
  })() || !!envFor('INTENTS_KEY_DIR', NETWORK);
  const solver = solverKey ? privateKeyToAccount(solverKey) : listed ? loadKey(path.join(keyBase, 'intents-solver'), log) : null;

  db.exec(`CREATE TABLE IF NOT EXISTS intents_quotes (
             id TEXT PRIMARY KEY, deposit TEXT UNIQUE NOT NULL, terms TEXT NOT NULL, created INTEGER NOT NULL, deadline INTEGER NOT NULL,
             token_in TEXT NOT NULL, token_out TEXT NOT NULL, amount_in TEXT NOT NULL, amount_out TEXT NOT NULL, min_out TEXT NOT NULL,
             action INTEGER NOT NULL, status TEXT NOT NULL, deposit_tx TEXT, deposit_chain TEXT, exec_tx TEXT, refund_tx TEXT,
             message_id TEXT, delivered_tx TEXT, received TEXT, reason TEXT, updated INTEGER NOT NULL);
           CREATE INDEX IF NOT EXISTS intents_quotes_status ON intents_quotes (status, deadline);`);
  // the leg beyond Base (a bridge transfer on through Across): the chain, the remote deposit address and its terms, the
  // transaction on Base that made the Across deposit
  const have = new Set(db.prepare('PRAGMA table_info(intents_quotes)').all().map((r) => r.name));
  // remote_info: the router of that leg (Across or Intents) and, for Intents, its deposit address and quote
  for (const [col, type] of [['remote_chain', 'INTEGER'], ['remote_deposit', 'TEXT'], ['remote_terms', 'TEXT'], ['remote_tx', 'TEXT'], ['remote_info', 'TEXT']]) {
    if (!have.has(col)) db.exec(`ALTER TABLE intents_quotes ADD COLUMN ${col} ${type}`);
  }
  const Q = {
    // no IP address or other request data is kept: a quote is linked to nobody but its deposit address
    ins: db.prepare(`INSERT INTO intents_quotes (id, deposit, terms, created, deadline, token_in, token_out, amount_in, amount_out, min_out, action, status, updated)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_DEPOSIT', ?)`),
    open: db.prepare(`SELECT * FROM intents_quotes WHERE status IN (${OPEN.map(() => '?').join(',')}) ORDER BY created`),
    byStatus: db.prepare('SELECT token_in, token_out, amount_out FROM intents_quotes WHERE status = ?'),
    pending: db.prepare("SELECT COUNT(*) AS n FROM intents_quotes WHERE status IN ('PENDING_DEPOSIT', 'KNOWN_DEPOSIT_TX')"),
    byDeposit: db.prepare('SELECT * FROM intents_quotes WHERE deposit = ?'),
    set: db.prepare('UPDATE intents_quotes SET status = ?, reason = ?, updated = ? WHERE id = ?'),
    exec: db.prepare('UPDATE intents_quotes SET status = ?, exec_tx = ?, message_id = ?, received = ?, reason = NULL, updated = ? WHERE id = ?'),
    refund: db.prepare("UPDATE intents_quotes SET status = 'REFUNDED', refund_tx = ?, reason = ?, updated = ? WHERE id = ?"),
    delivered: db.prepare("UPDATE intents_quotes SET status = 'SUCCESS', delivered_tx = ?, updated = ? WHERE id = ?"),
    // the first report of a deposit transaction stays: the hash is shown to whoever asks for the status
    depositTx: db.prepare("UPDATE intents_quotes SET deposit_tx = ?, deposit_chain = ?, status = CASE WHEN status = 'PENDING_DEPOSIT' THEN 'KNOWN_DEPOSIT_TX' ELSE status END, updated = ? WHERE id = ? AND deposit_tx IS NULL"),
    counts: db.prepare('SELECT status, COUNT(*) AS n FROM intents_quotes GROUP BY status'),
    // a quote whose deposit was reported stays much longer: its terms are what refund(terms) needs, and nothing else holds them
    prune: db.prepare("DELETE FROM intents_quotes WHERE status = 'EXPIRED' AND updated < CASE WHEN deposit_tx IS NULL THEN ? ELSE ? END"),
    // ended quotes in the order of their making, for the look at what arrived after the deadline
    ended: db.prepare("SELECT * FROM intents_quotes WHERE status = 'EXPIRED' AND rowid > ? ORDER BY rowid LIMIT ?"),
    // settled quotes of the last 30 days without a note: somebody may have paid the same address a second time
    settled: db.prepare("SELECT * FROM intents_quotes WHERE status = 'SUCCESS' AND reason IS NULL AND updated BETWEEN ? AND ? AND rowid > ? ORDER BY rowid LIMIT ?"),
    note: db.prepare('UPDATE intents_quotes SET reason = ? WHERE id = ?'),
    remote: db.prepare('UPDATE intents_quotes SET remote_chain = ?, remote_deposit = ?, remote_terms = ?, remote_info = ? WHERE id = ?'),
    relaying: db.prepare("UPDATE intents_quotes SET status = 'RELAYING', remote_tx = ?, received = ?, reason = NULL, updated = ? WHERE id = ?"),
    received: db.prepare('UPDATE intents_quotes SET received = ? WHERE id = ?'),
  };
  // Intents: a partner key lowers its fee (without one 1Click adds 0.25%); kept in explorer.env, never in the registry
  const ext = R.createRemote({ solver, bridge, log, nearKey: envFor('INTENTS_NEAR_KEY', NETWORK) || '', maxGwei: Number(envFor('INTENTS_REMOTE_MAX_GWEI', NETWORK)) || 5 });
  const infoOf = (q) => {
    try { return q.remote_info ? JSON.parse(q.remote_info) : { router: 'across' }; } catch { return { router: 'across' }; }
  };

  let core = null;
  const C = async () => core || (core = await import(SWAP_CORE));

  // ---- configuration ----
  // mode "solver": the OysBio solver fills each quote from its own inventory in the OysBio Intents ledger.
  // mode "router": no inventory: each deposit address swaps through the OysBio DeFi pools itself
  // (contracts/src/intents/OysBioRouterDeposits.sol) and this server only executes it and pays the gas.
  function config() {
    const reg = systemContracts();
    const c = reg && reg.intents;
    if (!c || c.status !== 'live' || !RE_ADDR.test(c.deposits || '') || !Array.isArray(c.tokens)) return null;
    const mode = c.mode === 'router' ? 'router' : 'solver';
    if (mode === 'solver' && !RE_ADDR.test(c.verifier || '')) return null;
    if (mode === 'router' && (!RE_ADDR.test(c.router || '') || !RE_ADDR.test(c.wrappedNative || ''))) return null;
    const tokens = c.tokens
      .filter((t) => t && (t.address === 'native' || RE_ADDR.test(t.address || '')) && Number.isInteger(t.decimals))
      .map((t) => ({
        address: lc(t.address), symbol: String(t.symbol || ''), decimals: t.decimals, bridged: !!t.bridged,
        // optional limits per quote, in the token's smallest unit: the smallest worth settling (where no pool prices the
        // token against the coin) and, during a beta, the largest taken
        minAmount: RE_UINT.test(String(t.minAmount || '')) ? BigInt(t.minAmount) : null,
        maxAmount: RE_UINT.test(String(t.maxAmount || '')) ? BigInt(t.maxAmount) : null,
      }));
    const b = c.bridge && RE_ADDR.test(c.bridge.route || '') && Number.isInteger(c.bridge.destination) ? { route: lc(c.bridge.route), destination: c.bridge.destination, name: String(c.bridge.name || 'Sepolia') } : null;
    const p = c.privacy && RE_ADDR.test(c.privacy.entrypoint || '') && RE_ADDR.test(c.privacy.pool || '') ? { entrypoint: lc(c.privacy.entrypoint), pool: lc(c.privacy.pool), minimumDeposit: BigInt(c.privacy.minimumDeposit || '0'), asset: c.privacy.asset && RE_ADDR.test(c.privacy.asset) ? lc(c.privacy.asset) : 'native' } : null;
    // earlier deposit factories (registry "legacy"): quotes they made are only refunded after their deadline
    const legacy = (Array.isArray(c.legacy) ? c.legacy : []).map((l) => lc(l && l.deposits)).filter((a) => RE_ADDR.test(a) && a !== lc(c.deposits));
    // beyond Base through Across: only where the bridge itself goes to that chain (Base) and this server reaches it
    const rm = b && bridge && typeof bridge.remoteRpc === 'function' ? R.remoteConfig(c.remote, network.chainId) : null;
    return {
      mode, verifier: mode === 'solver' ? lc(c.verifier) : null, router: mode === 'router' ? lc(c.router) : null, wrappedNative: mode === 'router' ? lc(c.wrappedNative) : null,
      deposits: lc(c.deposits), legacy, deployBlock: Number(c.deployBlock || 0), tokens, bridge: b, privacy: p,
      remote: rm && rm.domain === b.destination ? rm : null,
      // router mode: the price is the pools' price (no spread unless the registry sets one)
      // router mode: how far below the pools' price of this moment the swap may settle (never below the quote's minimum);
      // a swap placed around it can take no more than this, not the whole slippage of the quote
      executionSlippageBps: BigInt(Number.isInteger(c.executionSlippageBps) && c.executionSlippageBps >= 0 && c.executionSlippageBps <= 500 ? c.executionSlippageBps : 50),
      spreadBps: BigInt(Number.isInteger(c.spreadBps) ? c.spreadBps : mode === 'router' ? 0 : 50), ttl: Number.isInteger(c.quoteTtlSec) ? c.quoteTtlSec : 1800,
      solver: RE_ADDR.test(c.solver || '') ? lc(c.solver) : null,
      // the smallest trade worth a quote, in the native coin (the solver pays the gas of every settlement and refund)
      minValue: RE_UINT.test(String(c.minValue || '')) ? BigInt(c.minValue) : 50_000_000_000_000_000n,
      // quotes waiting for a deposit at one time, over all clients
      maxOpen: Number.isInteger(c.maxOpenQuotes) ? c.maxOpenQuotes : 5000,
      maxOpenPerClient: Number.isInteger(c.maxOpenQuotesPerClient) ? c.maxOpenQuotesPerClient : 20,
    };
  }
  // Solver mode prices each quote from the pools' spot reserves and pays at least the quote from the solver's own
  // inventory, so a pool moved for one block can be quoted and settled at the moved price. It stays off until it has a TWAP or
  // outside reference price, a cap on the deviation between quote and settlement, and a size limit against pool depth. Only the
  // tests (allowSpotSolver) run it; router mode is unaffected.
  const solverModeBlocked = () => {
    const c = config();
    return !!(c && c.mode === 'solver' && !allowSpotSolver);
  };
  const SOLVER_BLOCKED = 'OysBio Intents in solver mode is switched off on this server: it needs a TWAP or outside price and a deviation cap first. Use router mode.';
  const enabled = () => !!(config() && solver && config().solver === lc(solver.address) && !solverModeBlocked());
  const offReason = () => (!config() ? 'OysBio Intents is not open on this network.' : solverModeBlocked() ? SOLVER_BLOCKED : !solver ? 'No solver is set up on this server.' : 'The solver key on this server is not the registered solver.');
  const tokenAddr = (k) => (k === 'native' ? ZERO : getAddress(k));
  const keyOf = (a) => (lc(a) === ZERO ? 'native' : lc(a));
  const tokenOf = (c, k) => c.tokens.find((t) => t.address === k) || null;

  async function call(to, abi, functionName, args = []) {
    const out = await rpc('eth_call', [{ to, data: encodeFunctionData({ abi, functionName, args }) }, 'latest']);
    return decodeFunctionResult({ abi, functionName, data: out });
  }
  // A deposit is only worth quoting when this server may execute it: the factory answers to one relayer, fixed at its
  // deployment. Asked of the factory once; an answer that could not be read is asked again.
  const relayers = new Map();
  async function relayerOf(c) {
    if (!relayers.has(c.deposits)) relayers.set(c.deposits, lc(await call(c.deposits, DEPOSITS, 'relayer')));
    return relayers.get(c.deposits);
  }
  const ledger = (c, account, k) => call(c.verifier, VERIFIER, 'balanceOf', [getAddress(account), tokenAddr(k)]);
  const heldAt = async (at, k) => (k === 'native' ? BigInt(await rpc('eth_getBalance', [at, 'latest'])) : call(getAddress(k), ERC20, 'balanceOf', [getAddress(at)]));

  // ---- pricing: the OysBio DeFi pools (the router's own maths), less the solver's spread ----
  async function price(c, kIn, kOut, amountIn) {
    if (kIn === kOut) return { amountOut: amountIn, path: [kIn] };
    const info = await swap.apiInfo();
    if (!info || !info.enabled) return null;
    const S = await C();
    const side = (k) => (k === 'native' ? lc(info.woys) : k);
    const r = S.bestExactIn(info.pairs, side(kIn), side(kOut), amountIn);
    if (!r) return null;
    const out = (r.amounts[r.amounts.length - 1] * (10000n - c.spreadBps)) / 10000n;
    return { amountOut: out, path: r.path };
  }
  // What quotes about to settle have promised out of each token. Only quotes whose full deposit has arrived count: a
  // quote nobody has paid, or paid only a little of, reserves nothing, so quotes cannot be used to lock the inventory.
  function reserved(k) {
    let sum = 0n;
    for (const q of Q.byStatus.all('PROCESSING')) if (q.token_out === k && q.token_in !== q.token_out) sum += BigInt(q.amount_out);
    return sum;
  }
  // true when `to` takes a plain payment of the coin (an account without code, or a contract that accepts it)
  async function takesCoin(to) {
    try {
      await rpc('eth_call', [{ from: solver.address, to, value: '0x1' }, 'latest']);
      return true;
    } catch (e) {
      return !/revert|invalid opcode|out of gas|execution/i.test(String((e && e.message) || e));
    }
  }

  // ---- API ----
  async function apiInfo() {
    const c = config();
    if (!c) return { enabled: false, chainId: Number(network.chainId), testnet: !!network.testnet };
    const tokens = [];
    for (const t of c.tokens) {
      let inventory = null;
      if (solver && c.mode === 'solver') {
        try { inventory = (await ledger(c, solver.address, t.address)).toString(); } catch {}
      }
      tokens.push({ ...t, minAmount: t.minAmount == null ? null : t.minAmount.toString(), maxAmount: t.maxAmount == null ? null : t.maxAmount.toString(), inventory, inventoryFormatted: inventory == null ? null : formatUnits(BigInt(inventory), t.decimals) });
    }
    let gas = null;
    if (solver) {
      try { gas = formatUnits(BigInt(await rpc('eth_getBalance', [solver.address, 'latest'])), 18); } catch {}
    }
    const counts = Object.fromEntries(Q.counts.all().map((r) => [r.status, r.n]));
    return {
      enabled: enabled(), reason: enabled() ? null : offReason(), chainId: Number(network.chainId), testnet: !!network.testnet, symbol: network.symbol,
      mode: c.mode, verifier: c.verifier, deposits: c.deposits, router: c.router, wrappedNative: c.wrappedNative,
      solver: solver ? lc(solver.address) : null, solverGas: gas, tokens, actions: ACTIONS,
      bridge: c.bridge, privacy: c.privacy ? { entrypoint: c.privacy.entrypoint, pool: c.privacy.pool, minimumDeposit: c.privacy.minimumDeposit.toString(), asset: c.privacy.asset } : null,
      remote: c.remote ? {
        chainId: c.remote.chainId, name: c.remote.name, deposits: c.remote.deposits, spokePool: c.remote.spokePool, wrappedNative: c.remote.wrappedNative,
        warp: c.remote.warp, homeDomain: c.remote.homeDomain, maxFeeBps: c.remote.maxFeeBps, router: c.remote.near && c.remote.chains.length ? 'Across or Intents' : c.remote.near ? 'Intents' : 'Across',
        intents: c.remote.near ? { api: c.remote.near.api, originAsset: c.remote.near.originAsset, maxFeeBps: c.remote.near.maxFeeBps } : null,
        chains: c.remote.dests.map((d) => ({
          id: d.id, chainId: d.chainId, name: d.name, symbol: d.symbol, decimals: d.decimals, evm: d.evm, explorer: d.explorer, txUrl: d.txUrl,
          wrappedNative: d.across ? d.across.wrappedNative : null, intentsAsset: d.near ? d.near.asset : null, addressHint: d.near && !d.evm ? d.near.addressHint : null,
          routers: [...(d.across ? ['Across'] : []), ...(d.near ? ['Intents'] : [])],
        })),
      } : null,
      spreadBps: Number(c.spreadBps), quoteTtlSec: c.ttl, minValue: c.minValue.toString(), counts,
    };
  }

  async function apiQuote(req) {
    rateLimit(req, 'intents-quote', 30, 60);
    const c = config();
    if (!enabled()) throw httpError(503, offReason());
    const relayer = await relayerOf(c).catch(() => null);
    if (relayer !== lc(solver.address)) throw httpError(503, 'The deposit contract does not answer to this server, so no quote can be settled. Nothing was quoted.');
    const b = await readJson(req);
    const kIn = String(b.tokenIn || '').toLowerCase();
    const kOut = String(b.tokenOut || '').toLowerCase();
    const tIn = tokenOf(c, kIn);
    const tOut = tokenOf(c, kOut);
    if (!tIn || !tOut) throw httpError(400, 'Unknown token. See /api/intents for the tokens this route takes.');
    if (!RE_UINT.test(String(b.amountIn || ''))) throw httpError(400, 'amountIn must be a whole number of the smallest unit.');
    const amountIn = BigInt(b.amountIn);
    if (amountIn <= 0n || amountIn >= 1n << 127n) throw httpError(400, 'amountIn is out of range.');
    const action = ACTIONS.indexOf(String(b.action || ''));
    if (action < 0) throw httpError(400, `action must be one of ${ACTIONS.join(', ')}.`);
    // the same token in and out is a bridge transfer or a shield deposit without a swap (what a private withdrawal of a
    // token pool sends on, or what the bridge brings in); a payment of the same token is a plain transfer
    if (kIn === kOut && action === 0) throw httpError(400, 'tokenIn and tokenOut are the same token: there is nothing to swap. Send it directly.');
    if (tIn.maxAmount != null && amountIn > tIn.maxAmount) throw httpError(409, `During the beta one transfer takes at most ${formatUnits(tIn.maxAmount, tIn.decimals)} ${tIn.symbol}.`);
    if (!RE_ADDR.test(String(b.refundTo || '')) || lc(b.refundTo) === ZERO) throw httpError(400, 'refundTo must be an address on this chain.');
    const sl = b.slippageBps == null ? 100 : Number(b.slippageBps);
    if (!Number.isInteger(sl) || sl < 0 || sl > 500) throw httpError(400, 'slippageBps must be a whole number between 0 and 500.');
    const slippage = BigInt(sl);
    // a quote that is kept counts against a tighter limit than a price check, and against a cap over all clients
    if (!b.dry) {
      rateLimit(req, 'intents-quote-open', 12, 60);
      if (Q.pending.get().n >= c.maxOpen) throw httpError(503, 'Too many quotes are waiting for their deposit right now. Try again in a few minutes.');
      if (clientKey && openOf(clientKey(req), Math.floor(Date.now() / 1000)).length >= c.maxOpenPerClient) throw httpError(429, `You have ${c.maxOpenPerClient} quotes waiting for their deposit. Pay one, or wait until they expire.`);
    }
    let to = ZERO;
    let destination = 0;
    let remote = ZERO32;
    let pre = 0n;
    // a bridge transfer beyond Base: where it goes (registry "intents.remote": an EVM chain by its id, another chain by
    // its Intents name), on from Base through Across or Intents
    let far = null;
    const wantId = b.chainId == null ? null : String(b.chainId);
    if (wantId != null && wantId !== String(c.bridge ? c.bridge.destination : -1) && !(c.remote && wantId === String(c.remote.chainId))) {
      if (action !== 1) throw httpError(400, 'chainId is for bridge transfers only.');
      if (!c.remote) throw httpError(400, `Bridge transfers go to ${c.bridge ? c.bridge.name : 'one chain'} only.`);
      far = c.remote.dests.find((d) => d.id === wantId) || null;
      if (!far) throw httpError(400, `chainId must be one of ${[c.remote.chainId, ...c.remote.dests.map((d) => d.id)].join(', ')}.`);
    }
    if (action === 0) {
      if (!RE_ADDR.test(String(b.recipient || '')) || lc(b.recipient) === ZERO) throw httpError(400, 'recipient must be an address on this chain.');
      to = getAddress(b.recipient);
    } else if (action === 1) {
      if (!c.bridge) throw httpError(400, 'No bridge route is set up.');
      if (kOut !== c.bridge.route) throw httpError(400, `A bridge transfer delivers the bridged token (${c.bridge.route}).`);
      if (far && !far.evm) {
        // an address of that chain's own form (checked again by Intents); a refund on Base needs an address there
        if (typeof b.recipient !== 'string' || b.recipient.length > 128 || !far.near.addressRe.test(b.recipient)) throw httpError(400, `recipient must be an address on ${far.name}${far.near.addressHint ? ` (${far.near.addressHint})` : ''}.`);
        if (!RE_ADDR.test(String(b.remoteRefundTo || '')) || lc(b.remoteRefundTo) === ZERO) throw httpError(400, `remoteRefundTo must be an address on ${c.remote.name}: a transfer that cannot be completed goes back there.`);
      } else {
        if (!RE_ADDR.test(String(b.recipient || '')) || lc(b.recipient) === ZERO) throw httpError(400, `recipient must be an address on ${far ? far.name : c.bridge.name}.`);
        remote = '0x' + lc(b.recipient).slice(2).padStart(64, '0');
      }
      destination = c.bridge.destination;
      if (far && kIn !== kOut) throw httpError(400, `A transfer to ${far.name} sends the bridged token itself; there is no swap on the way.`);
    } else {
      if (!c.privacy) throw httpError(400, 'No privacy pool is set up.');
      if (kOut !== c.privacy.asset) throw httpError(400, `Shielding delivers ${c.privacy.asset === 'native' ? network.symbol : (tokenOf(c, c.privacy.asset) || { symbol: c.privacy.asset }).symbol} into the privacy pool.`);
      if (!RE_UINT.test(String(b.precommitment || ''))) throw httpError(400, 'precommitment must be a decimal number.');
      pre = BigInt(b.precommitment);
      if (pre <= 0n || pre >= SNARK_FIELD) throw httpError(400, 'precommitment is out of range.');
    }
    const priced = await price(c, kIn, kOut, amountIn);
    if (!priced || priced.amountOut <= 0n) throw httpError(409, 'No OysBio DeFi pool connects these tokens yet.');
    const amountOut = priced.amountOut;
    const minAmountOut = kIn === kOut ? amountOut : (amountOut * (10000n - slippage)) / 10000n;
    if (action === 2 && minAmountOut < c.privacy.minimumDeposit) throw httpError(409, `The privacy pool takes at least ${formatUnits(c.privacy.minimumDeposit, tOut.decimals)} ${tOut.symbol}; send more.`);
    // the solver pays the gas of every settlement and refund: a trade must be worth more than that
    if (tIn.minAmount != null) {
      if (amountIn < tIn.minAmount) throw httpError(409, `The smallest transfer is ${formatUnits(tIn.minAmount, tIn.decimals)} ${tIn.symbol}; send more.`);
    } else {
      const worth = kIn === 'native' ? amountIn : kOut === 'native' ? amountOut : ((await price(c, kIn, 'native', amountIn)) || { amountOut: 0n }).amountOut;
      if (worth < c.minValue) throw httpError(409, `The smallest trade is worth about ${formatUnits(c.minValue, 18)} ${network.symbol}; send more.`);
    }
    // the coin must be payable where it may have to go (a refund of the coin, or the payout itself): a contract that
    // refuses it would leave the deposit stuck. This holds for every quote, not only a deposit of the coin: a refund
    // also returns any coin sent to the deposit address, and refund() reverts as a whole when that payment fails, so
    // one wei sent there by anyone would otherwise block the refund of the token for good.
    if (!(await takesCoin(getAddress(b.refundTo)))) throw httpError(400, `refundTo cannot receive ${network.symbol}: a refund would be stuck there.`);
    if (action === 0 && kOut === 'native' && !(await takesCoin(to))) throw httpError(400, `recipient cannot receive ${network.symbol}.`);
    // on the other chain the bridge pays the recipient with a plain transfer: a contract there may refuse it, and a
    // transfer that cannot be delivered stays locked. Only plain accounts are taken (an unreachable chain does not block).
    if (action === 1 && !far && bridge && typeof bridge.remoteCode === 'function') {
      let code = null;
      try { code = await bridge.remoteCode(getAddress(b.recipient)); } catch {}
      if (typeof code === 'string' && code.length > 2) throw httpError(400, `recipient is a contract on ${c.bridge.name}. Bridge to a wallet address there.`);
    }
    // beyond Base: what reaches the remote deposit address there (all of the bridged amount: the route takes no fee on
    // the amount) goes on through the better of the two routers: Across (at no less than the quote's minimum, held by
    // the contracts) or Intents (to its deposit address on Base; its quote holds the minimum)
    let leg = null;
    const now0 = Math.floor(Date.now() / 1000);
    if (far) {
      const r = c.remote;
      // a refund on Base (if the router cannot take it before the deadline, or does not deliver) goes to the recipient's
      // own address there unless another is named (a chain without 0x addresses always names one): a plain account
      const backTo = RE_ADDR.test(String(b.remoteRefundTo || '')) && lc(b.remoteRefundTo) !== ZERO ? getAddress(b.remoteRefundTo) : getAddress(b.recipient);
      let codeBase = null;
      try { codeBase = await ext.rrpc('eth_getCode', [backTo, 'latest']); } catch {}
      if (typeof codeBase === 'string' && codeBase.length > 2) throw httpError(400, `${backTo} is a contract on ${r.name}; a refund there could be stuck. Use a wallet address.`);
      const recipient = far.evm ? getAddress(b.recipient) : String(b.recipient);
      if (far.evm) {
        const codeFar = await ext.codeOn(far, recipient);
        if (typeof codeFar === 'string' && codeFar.length > 2) throw httpError(400, `recipient is a contract on ${far.name}. Bridge to a wallet address there.`);
      }
      const remoteDeadline = now0 + c.ttl + r.extraSec;
      const base = { chainId: r.chainId, wrappedNative: r.wrappedNative };
      const settled = (p) => p.then((x) => x, (e) => ({ error: e }));
      const [a, nd] = await Promise.all([
        far.across ? settled(ext.quote(r, base, far.across, minAmountOut)) : null,
        far.near ? settled(ext.nearQuote(r, far.near, minAmountOut, { recipient, refundTo: backTo, deadline: remoteDeadline + R.NEAR_MARGIN, dry: true })) : null,
      ]);
      const acrossOk = !!(a && !a.error && !a.tooLow && minAmountOut >= a.minDeposit && (a.maxDeposit == null || minAmountOut <= a.maxDeposit) && a.feeBps <= r.maxFeeBps);
      const nearOk = !!(nd && !nd.error && nd.feeBps != null && nd.feeBps <= r.near.maxFeeBps);
      // the same coin on both (ETH on an EVM chain): the larger amount delivered wins
      const use = acrossOk && nearOk ? (nd.amountOut > a.outputAmount ? 'near' : 'across') : acrossOk ? 'across' : nearOk ? 'near' : null;
      if (!use) {
        if (a && !a.error && (a.tooLow || minAmountOut < a.minDeposit)) throw httpError(409, `Too small for the router to ${far.name}: send at least ${formatUnits(a.minDeposit > 0n ? a.minDeposit : minAmountOut, tOut.decimals)} ${tOut.symbol}.`);
        if (a && !a.error && a.maxDeposit != null && minAmountOut > a.maxDeposit) throw httpError(409, `The router to ${far.name} takes at most ${formatUnits(a.maxDeposit, tOut.decimals)} ${tOut.symbol} at once right now.`);
        const bps = [a && !a.error ? a.feeBps : null, nd && !nd.error ? nd.feeBps : null].filter((x) => x != null);
        if (bps.length) throw httpError(409, `The router to ${far.name} would take ${(Math.min(...bps) / 100).toFixed(2)}% of this amount; send more (its fee is mostly fixed).`);
        throw httpError(503, `No route to ${far.name} right now (${reasonOf((a && a.error) || (nd && nd.error))}). Try again in a minute.`);
      }
      if (use === 'across') {
        const terms = {
          action: R.ACROSS, minAmountIn: minAmountOut, destinationChainId: BigInt(far.chainId), recipient, outputToken: getAddress(far.across.wrappedNative),
          minAmountOut: (a.outputAmount * (10000n - slippage)) / 10000n, refundTo: backTo, deadline: BigInt(remoteDeadline), quoteId: null,
        };
        leg = { far, router: 'across', across: a, terms, recipient, backTo, info: { router: 'across', id: far.id } };
      } else {
        // a live Intents quote (a dry request keeps the estimate): its deposit address on Base is where the remote
        // deposit address pays, and it must stay open well past the remote deposit address's own deadline
        let nq = nd;
        if (!b.dry) {
          try {
            nq = await ext.nearQuote(r, far.near, minAmountOut, { recipient, refundTo: backTo, deadline: remoteDeadline + R.NEAR_MARGIN });
          } catch (e) {
            throw httpError(503, `No route to ${far.name} right now (${reasonOf(e)}). Try again in a minute.`);
          }
          if (nq.inactiveAt < remoteDeadline + 600) throw httpError(503, `The Intents quote to ${far.name} ends too soon. Try again in a minute.`);
        }
        const terms = {
          action: R.PAY, minAmountIn: minAmountOut, destinationChainId: 0n, recipient: nq.depositAddress ? getAddress(nq.depositAddress) : ZERO, outputToken: ZERO,
          minAmountOut: 0n, refundTo: backTo, deadline: BigInt(remoteDeadline), quoteId: null,
        };
        leg = {
          far, router: 'near', near: nq, terms, recipient, backTo,
          info: { router: 'near', id: far.id, near: { depositAddress: nq.depositAddress || null, correlationId: nq.correlationId, inactiveAt: nq.inactiveAt || null, amountOut: nq.amountOut.toString(), minAmountOut: nq.minAmountOut.toString() } },
        };
      }
    }
    if (kIn !== kOut && c.mode === 'solver') {
      const inv = await ledger(c, solver.address, kOut);
      const free = inv - reserved(kOut);
      if (free < amountOut) throw httpError(409, `The solver can deliver at most ${formatUnits(free > 0n ? free : 0n, tOut.decimals)} ${tOut.symbol} right now; try a smaller amount.`);
    }
    const now = now0;
    const deadline = now + c.ttl;
    const quoteId = '0x' + crypto.randomBytes(32).toString('hex');
    if (leg) {
      leg.terms.quoteId = quoteId;
      try {
        leg.deposit = await ext.addressOf(c.remote, leg.terms);
      } catch (e) {
        throw httpError(503, `${c.remote.name} cannot be reached right now (${reasonOf(e)}). Try again in a minute.`);
      }
      // the OysBio side bridges to the remote deposit address on Base, not to the recipient
      remote = '0x' + leg.deposit.slice(2).padStart(64, '0');
    }
    const terms = {
      tokenIn: tokenAddr(kIn), minAmountIn: amountIn, tokenOut: tokenAddr(kOut), minAmountOut, action, to, destination, remoteRecipient: remote,
      precommitment: pre, refundTo: getAddress(b.refundTo), deadline: BigInt(deadline), quoteId,
    };
    const depositAddress = lc(await call(c.deposits, DEPOSITS, 'addressOf', [terms]));
    const out = {
      quoteId, depositAddress, dry: !!b.dry, terms: stringify(terms), amountIn: amountIn.toString(), amountOut: amountOut.toString(), minAmountOut: minAmountOut.toString(),
      amountInFormatted: formatUnits(amountIn, tIn.decimals), amountOutFormatted: formatUnits(amountOut, tOut.decimals), minAmountOutFormatted: formatUnits(minAmountOut, tOut.decimals),
      tokenIn: kIn, tokenOut: kOut, action: ACTIONS[action], path: priced.path, spreadBps: Number(c.spreadBps), deadline,
      timeEstimate: action === 1 ? 90 : 15, status: 'PENDING_DEPOSIT', deposits: c.deposits, verifier: c.verifier,
    };
    if (leg) {
      const d = leg.far;
      const viaNear = leg.router === 'near';
      out.remote = {
        id: d.id, chainId: d.chainId, name: d.name, via: c.remote.name, router: viaNear ? 'Intents' : 'Across', deposits: c.remote.deposits, depositAddress: leg.deposit,
        terms: R.stringify(leg.terms), symbol: d.symbol, decimals: d.decimals, txUrl: d.txUrl,
        // what the recipient gets, in the far chain's own units
        amountOut: (viaNear ? leg.near.amountOut : leg.across.outputAmount).toString(),
        minAmountOut: (viaNear ? leg.near.minAmountOut : leg.terms.minAmountOut).toString(),
        fee: viaNear ? null : leg.across.fee.toString(), feeBps: viaNear ? leg.near.feeBps : leg.across.feeBps, fillTimeSec: viaNear ? leg.near.fillTimeSec : leg.across.fillTimeSec,
        ...(viaNear ? { intents: { api: c.remote.near.api, depositAddress: leg.near.depositAddress || null, asset: d.near.asset, recipient: leg.recipient, refundTo: leg.backTo } } : {}),
      };
      out.timeEstimate = 180 + (viaNear && leg.near.fillTimeSec ? leg.near.fillTimeSec : 0);
    }
    if (!b.dry) {
      Q.ins.run(quoteId, depositAddress, JSON.stringify(out.terms), now, deadline, kIn, kOut, amountIn.toString(), amountOut.toString(), minAmountOut.toString(), action, now);
      const who = clientKey ? clientKey(req) : null;
      if (who) openByClient.set(who, [...openOf(who, now), deadline]);
      if (openByClient.size > 50000) for (const [k, v] of openByClient) if (!v.some((t) => t > now)) openByClient.delete(k);
      if (leg) Q.remote.run(leg.far.id, leg.deposit, JSON.stringify(R.stringify(leg.terms)), JSON.stringify({ ...leg.info, symbol: leg.far.symbol, decimals: leg.far.decimals, txUrl: leg.far.txUrl }), quoteId);
    }
    return out;
  }

  function apiStatus(depositAddress) {
    if (!RE_ADDR.test(String(depositAddress || ''))) throw httpError(400, 'depositAddress must be 0x and 40 hex characters.');
    const q = Q.byDeposit.get(lc(depositAddress));
    if (!q) throw httpError(404, 'Deposit address not found.');
    return shape(q);
  }

  // A reported deposit transaction is stored only when its receipt shows it paid this deposit address on the network named: it
  // succeeded and it went to the address (the coin), or one of its logs names the address (a token Transfer, or the bridge's
  // transfer from the other chain). The first such report stays.
  const VERIFY_MAX = 50;
  let verifying = 0;
  const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
  async function depositPaid(chain, hash, dep, { waitMs = 45000, stepMs = 3000 } = {}) {
    const call = chain === 'remote' ? (bridge && typeof bridge.remoteRpc === 'function' ? bridge.remoteRpc : null) : rpc;
    if (!call) return false;
    const padded = '0x' + dep.slice(2).padStart(64, '0');
    for (const end = Date.now() + waitMs; ;) {
      const r = await call('eth_getTransactionReceipt', [hash]);
      if (r) {
        if (r.status !== '0x1') return false;
        if (lc(r.to || '') === dep) return true;
        // a Transfer must pay the deposit address (its "to"); an Approval or a Transfer FROM it says nothing
        return (r.logs || []).some((l) => {
          const t = (l.topics || []).map(lc);
          if (t[0] === APPROVAL_TOPIC) return false;
          if (t[0] === TRANSFER_TOPIC) return t[2] === padded;
          return t.slice(1).includes(padded) || (chain === 'remote' && lc(l.data || '').includes(dep.slice(2)));
        });
      }
      // not mined yet: wait for it while the node knows the transaction; an unknown hash is refused at once
      if (!(await call('eth_getTransactionByHash', [hash])) || Date.now() + stepMs > end) return false;
      await sleep(stepMs);
    }
  }
  async function apiDepositTx(req) {
    rateLimit(req, 'intents-deposit-tx', 60, 60);
    const b = await readJson(req);
    if (!RE_ADDR.test(String(b.depositAddress || '')) || !RE_HASH.test(String(b.txHash || ''))) throw httpError(400, 'depositAddress and txHash are required.');
    const chain = ['oysbio', 'remote'].includes(b.chain) ? b.chain : 'oysbio';
    const dep = lc(b.depositAddress);
    const q = Q.byDeposit.get(dep);
    if (!q) throw httpError(404, 'Deposit address not found.');
    if (!q.deposit_tx && OPEN.includes(q.status)) {
      if (verifying >= VERIFY_MAX) throw httpError(503, 'Too many deposit reports are being checked. Try again in a minute.');
      verifying++;
      let ok = false;
      try {
        ok = await depositPaid(chain, lc(b.txHash), dep, depositWait);
      } catch {
        ok = false;
      } finally {
        verifying--;
      }
      if (!ok) throw httpError(400, `This transaction did not pay the deposit address on ${chain === 'remote' ? 'the other network' : network.name || 'this network'}.`);
      Q.depositTx.run(lc(b.txHash), chain, Math.floor(Date.now() / 1000), q.id);
    }
    return shape(Q.byDeposit.get(dep));
  }

  function shape(q) {
    const terms = JSON.parse(q.terms);
    const STEP = { BRIDGING: 'bridging', FORWARDING: 'forwarding', RELAYING: 'relaying' };
    return {
      quoteId: q.id, depositAddress: q.deposit, status: STEP[q.status] ? 'PROCESSING' : q.status, step: STEP[q.status] || null,
      action: ACTIONS[q.action], tokenIn: q.token_in, tokenOut: q.token_out, amountIn: q.amount_in, amountOut: q.amount_out, minAmountOut: q.min_out,
      received: q.received, deadline: q.deadline, created: q.created, updated: q.updated, reason: q.reason || null, terms,
      txs: { deposit: q.deposit_tx || null, depositChain: q.deposit_chain || null, execute: q.exec_tx || null, refund: q.refund_tx || null, delivered: q.delivered_tx || null },
      messageId: q.message_id || null,
      // the leg beyond Base: the remote deposit address there and the transaction that put the ETH into Across
      remote: q.remote_deposit ? (() => {
        const i = infoOf(q);
        return {
          chainId: q.remote_chain, depositAddress: q.remote_deposit, terms: JSON.parse(q.remote_terms), tx: q.remote_tx || null,
          router: i.router === 'near' ? 'Intents' : 'Across', symbol: i.symbol || 'ETH', decimals: Number.isInteger(i.decimals) ? i.decimals : 18, txUrl: i.txUrl || null,
          intents: i.near ? { depositAddress: i.near.depositAddress } : null,
        };
      })() : null,
    };
  }

  // the solver: watch deposit addresses, execute, refund. Above this price of gas (gwei, INTENTS_MAX_GWEI) the solver signs
  // nothing and the quote is worked on again in a later tick; the fee it offers never goes above it
  const MAX_FEE = (() => { const v = Number(envFor('INTENTS_MAX_GWEI', NETWORK)); return BigInt(Math.round((Number.isFinite(v) && v >= 1 ? v : 50) * 1e9)); })();
  // `mark` gets the hash before the transaction leaves, so a lost answer or a restart never loses it
  async function sendTx(to, data, value = 0n, mark = null) {
    const [nonce, fee, gas] = await Promise.all([
      rpc('eth_getTransactionCount', [solver.address, 'pending']),
      rpc('eth_gasPrice'),
      rpc('eth_estimateGas', [{ from: solver.address, to, data, ...(value ? { value: hexn(value) } : {}) }]),
    ]);
    // every node takes a tip of 1 gwei and no less: the solver pays exactly that
    const tip = 1_000_000_000n;
    if (BigInt(fee) > MAX_FEE) throw new Error(`gas costs ${BigInt(fee)} wei now, above the solver's limit of ${MAX_FEE}; it waits`);
    const most = BigInt(fee) * 2n + tip;
    const ceil = MAX_FEE > BigInt(fee) + tip ? MAX_FEE : BigInt(fee) + tip;
    const raw = await solver.signTransaction({
      type: 'eip1559', chainId: network.chainId, nonce: Number(BigInt(nonce)), to, value, data,
      gas: (BigInt(gas) * 13n) / 10n + 50_000n, maxFeePerGas: most < ceil ? most : ceil, maxPriorityFeePerGas: tip,
    });
    const own = keccak256(raw);
    if (mark) mark(own);
    let hash = own;
    try {
      hash = (await rpc('eth_sendRawTransaction', [raw])) || own;
    } catch (e) {
      // the answer was lost, or the node has it already: a transaction the node knows was sent
      if (!(await rpc('eth_getTransactionByHash', [own]).catch(() => null))) throw e;
    }
    // a short wait only: a transaction not mined by then is followed in later ticks (awaiting below), so one slow transaction
    // does not hold up every other quote
    for (const end = Date.now() + receiptWaitMs; ;) {
      const r = await rpc('eth_getTransactionReceipt', [hash]);
      if (r) return { hash, ok: r.status === '0x1', logs: r.logs || [] };
      if (Date.now() >= end) break;
      await sleep(1000);
    }
    return { hash, ok: null, logs: [] };
  }
  // quote id -> { hash, at, done }: a sent transaction whose receipt is read in the next ticks; the quote is not worked
  // on meanwhile. Past AWAIT_MAX_MS the quote is worked on again. The hashes are kept in the database as well, so that after a
  // restart a quote whose transaction is not mined yet still waits for it (no second transaction that would only fail and cost
  // gas). An entry read back after a restart
  // has no follow-up of its own: once its transaction is mined, the quote is simply worked on again from the chain state.
  const AWAIT_MAX_MS = 10 * 60_000;
  db.exec('CREATE TABLE IF NOT EXISTS intents_awaiting (id TEXT PRIMARY KEY, hash TEXT NOT NULL, at INTEGER NOT NULL)');
  const QA = {
    put: db.prepare('INSERT OR REPLACE INTO intents_awaiting (id, hash, at) VALUES (?, ?, ?)'),
    del: db.prepare('DELETE FROM intents_awaiting WHERE id = ?'),
    all: db.prepare('SELECT id, hash, at FROM intents_awaiting'),
  };
  const awaiting = new Map();
  for (const r of QA.all.all()) {
    if (Date.now() - r.at < AWAIT_MAX_MS) awaiting.set(r.id, { hash: r.hash, at: r.at, done: null });
    else QA.del.run(r.id);
  }
  const unawait = (id) => { awaiting.delete(id); QA.del.run(id); };
  // Every transaction sent for a quote, written down before it leaves. When a deposit address is found empty, their receipts
  // say why: the deposit was executed or refunded, though this server did not see it happen (a restart, a lost answer).
  db.exec('CREATE TABLE IF NOT EXISTS intents_sent (id TEXT NOT NULL, hash TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (id, hash))');
  const QS = {
    put: db.prepare('INSERT OR IGNORE INTO intents_sent (id, hash, kind, at) VALUES (?, ?, ?, ?)'),
    of: db.prepare('SELECT hash, kind FROM intents_sent WHERE id = ? ORDER BY at DESC, rowid DESC LIMIT 20'),
    prune: db.prepare('DELETE FROM intents_sent WHERE at < ?'),
  };
  const marks = (q, kind) => (hash) => QS.put.run(q.id, hash, kind, Date.now());
  async function reconcile(c, q, terms, now) {
    for (const s of QS.of.all(q.id)) {
      if (s.kind.startsWith('remote')) continue;
      const rc = await rpc('eth_getTransactionReceipt', [s.hash]);
      if (!rc || rc.status !== '0x1') continue;
      const r = { hash: s.hash, ok: true, logs: rc.logs || [] };
      if (s.kind === 'refund') Q.refund.run(r.hash, 'Not settled before the deadline.', now, q.id);
      else if (c.mode === 'router') executedThroughRouter(q, terms, BigInt(q.amount_out), r, now);
      else executed(c, q, terms, { out: BigInt(q.amount_out) }, r, now);
      return true;
    }
    return false;
  }
  async function afterSend(q, r, now, status, reason, done) {
    if (r.ok !== null) return done(r, now);
    const at = Date.now();
    awaiting.set(q.id, { hash: r.hash, at, done });
    QA.put.run(q.id, r.hash, at);
    Q.set.run(status, `${reason} (${r.hash}).`, now, q.id);
  }
  // true while the quote waits for its transaction (or its outcome was just handled)
  async function followUp(q, now) {
    const a = awaiting.get(q.id);
    if (!a) return false;
    const rc = await rpc('eth_getTransactionReceipt', [a.hash]);
    if (!rc) {
      if (Date.now() - a.at < AWAIT_MAX_MS) return true;
      unawait(q.id);
      return false;
    }
    unawait(q.id);
    if (!a.done) return false; // read back after a restart: mined now, the quote is worked on from the chain state
    await a.done({ hash: a.hash, ok: rc.status === '0x1', logs: rc.logs || [] }, now);
    return true;
  }
  const reasonOf = (e) => String((e && (e.shortMessage || e.message)) || e).replace(/\s+/g, ' ').slice(0, 300);

  async function offerFor(c, q, terms, held) {
    if (terms.tokenIn.toLowerCase() === terms.tokenOut.toLowerCase()) return { offer: EMPTY_OFFER, out: held };
    const kIn = keyOf(terms.tokenIn);
    const kOut = keyOf(terms.tokenOut);
    const fresh = await price(c, kIn, kOut, held);
    // honour the quote: never below the minimum the user accepted, never more than the quote pro rata
    const quoted = (BigInt(q.amount_out) * held) / BigInt(q.amount_in);
    let out = fresh ? fresh.amountOut : 0n;
    if (out > quoted) out = quoted;
    const min = BigInt(q.min_out);
    if (out < min) out = min;
    const inv = await ledger(c, solver.address, kOut);
    if (inv < out) return { wait: `The solver is short of ${kOut === 'native' ? network.symbol : kOut}; waiting for inventory until the deadline.` };
    const payload = {
      signer: getAddress(solver.address), nonce: BigInt('0x' + crypto.randomBytes(32).toString('hex')), deadline: BigInt(terms.deadline),
      give: [{ token: getAddress(terms.tokenOut), amount: out }], take: [{ token: getAddress(terms.tokenIn), amount: held }], transfers: [], withdrawals: [], memo: terms.quoteId,
    };
    const signature = await solver.signTypedData({ domain: { name: 'OysBio Intents', version: '1', chainId: Number(network.chainId), verifyingContract: getAddress(c.verifier) }, types: TYPES, primaryType: 'Payload', message: payload });
    return { offer: { payload, signature }, out };
  }

  // The factory that made a quote's deposit address: the current one, or an earlier one of the registry's "legacy" list
  // (a quote made before a switch of contracts). Asked of the factories themselves, once per quote.
  const factories = new Map();
  async function factoryOf(c, q, terms) {
    if (factories.has(q.id)) return factories.get(q.id);
    for (const f of [c.deposits, ...c.legacy]) {
      if (lc(await call(f, DEPOSITS, 'addressOf', [terms])) === lc(q.deposit)) {
        if (factories.size > 5000) factories.clear();
        factories.set(q.id, f);
        return f;
      }
    }
    return null;
  }

  async function settle(c, q, now) {
    const terms = parse(q.terms);
    const kIn = keyOf(terms.tokenIn);
    if (q.remote_deposit && ['BRIDGING', 'FORWARDING', 'RELAYING'].includes(q.status)) return settleBeyond(c, q, now);
    if (await followUp(q, now)) return;
    if (q.status === 'BRIDGING') {
      const m = await bridge.apiMessage(q.message_id).catch(() => null);
      if (m && m.delivered) Q.delivered.run(m.deliveredTx || null, now, q.id);
      return;
    }
    const factory = await factoryOf(c, q, terms);
    if (!factory) {
      const why = 'This deposit address belongs to no OysBio Intents contract this server knows; nothing is sent from it.';
      if (q.reason !== why) Q.set.run(q.status, why, now, q.id);
      return;
    }
    const held = await heldAt(q.deposit, kIn);
    if (held === 0n && (await reconcile(c, q, terms, now))) return;
    if (now > q.deadline) {
      const other = kIn === keyOf(terms.tokenOut) ? 0n : await heldAt(q.deposit, keyOf(terms.tokenOut));
      const coin = kIn === 'native' ? 0n : BigInt(await rpc('eth_getBalance', [q.deposit, 'latest']));
      if (held + other + coin === 0n) {
        Q.set.run('EXPIRED', 'Nothing arrived before the deadline.', now, q.id);
        return;
      }
      // Less than 1% of the quoted amount, and nothing else, is not worth a refund transaction paid by the solver (it
      // would let anyone spend the solver's gas with dust). The amount is not lost: anyone may call refund(terms) on the
      // factory. Anything else that arrived (the other token of the quote, or the coin sent by mistake) is refunded.
      if (other === 0n && coin === 0n && held * 100n < BigInt(terms.minAmountIn)) {
        Q.set.run('EXPIRED', `Only ${held} of ${terms.minAmountIn} arrived: too little for an automatic refund. Call refund(terms) on ${factory} to send it to the refund address.`, now, q.id);
        return;
      }
      const tried = /^Refund /.test(q.reason || '');
      // a refund that cannot be sent (the refund address refuses the payment) is tried again every few minutes for a
      // day, then left to the owner of the refund address
      if (tried && now > q.deadline + 86400) {
        Q.set.run('FAILED', `The refund could not be sent. Call refund(terms) on ${factory} from an address that can receive it.`, now, q.id);
        return;
      }
      if (tried && now - q.updated < 300) return;
      let r;
      try {
        // refund(terms) is the same function on every deposit factory, earlier ones included
        r = await sendTx(factory, encodeFunctionData({ abi: DEPOSITS, functionName: 'refund', args: [terms] }), 0n, marks(q, 'refund'));
      } catch (e) {
        Q.set.run(q.status, `Refund refused: ${reasonOf(e)}`, now, q.id);
        return;
      }
      return afterSend(q, r, now, q.status, 'Refund sent, not confirmed yet', (r, now) => {
        if (r.ok) Q.refund.run(r.hash, held < BigInt(terms.minAmountIn) ? 'Less than the quoted amount arrived before the deadline.' : 'Not settled before the deadline.', now, q.id);
        else Q.set.run(q.status, `Refund not confirmed yet (${r.hash}).`, now, q.id);
      });
    }
    if (held === 0n) return;
    if (held < BigInt(terms.minAmountIn)) {
      if (q.status !== 'INCOMPLETE_DEPOSIT') Q.set.run('INCOMPLETE_DEPOSIT', `${held} of ${terms.minAmountIn} arrived; send the rest before the deadline or it all goes back to the refund address.`, now, q.id);
      return;
    }
    // a quote of an earlier factory is not settled with the current contracts: it goes back after its deadline
    if (factory !== c.deposits) {
      const why = 'This deposit address belongs to the earlier OysBio Intents contracts, which this server no longer settles; it goes back to the refund address after the deadline.';
      if (q.status !== 'PROCESSING' || q.reason !== why) Q.set.run('PROCESSING', why, now, q.id);
      return;
    }
    Q.set.run('PROCESSING', null, now, q.id);
    if (c.mode === 'router') return settleThroughRouter(c, q, terms, held, now);
    let o;
    try {
      o = await offerFor(c, q, terms, held);
    } catch (e) {
      Q.set.run('PROCESSING', `Pricing failed: ${reasonOf(e)}`, now, q.id);
      return;
    }
    if (o.wait) {
      Q.set.run('PROCESSING', o.wait, now, q.id);
      return;
    }
    const data = encodeFunctionData({ abi: DEPOSITS, functionName: 'execute', args: [terms, o.offer] });
    let r;
    try {
      r = await sendTx(c.deposits, data, 0n, marks(q, 'execute'));
    } catch (e) {
      Q.set.run('PROCESSING', `Execution refused: ${reasonOf(e)}`, now, q.id);
      return;
    }
    return afterSend(q, r, now, 'PROCESSING', 'Execution sent, not confirmed yet', (r, now) => executed(c, q, terms, o, r, now));
  }
  function executed(c, q, terms, o, r, now) {
    if (!r.ok) {
      Q.set.run('PROCESSING', r.ok === null ? `Execution sent, not confirmed yet (${r.hash}).` : `Execution reverted (${r.hash}); retrying until the deadline.`, now, q.id);
      return;
    }
    let messageId = null;
    let received = o.out;
    for (const l of r.logs) {
      try {
        if (lc(l.address) === c.verifier && l.topics[0] === T.withdrawn) messageId = decodeEventLog({ abi: VERIFIER, data: l.data, topics: l.topics }).args.messageId;
        if (lc(l.address) === lc(q.deposit) && l.topics[0] === T.executed) received = decodeEventLog({ abi: ACCOUNT, data: l.data, topics: l.topics }).args.amountOut;
      } catch {}
    }
    const bridged = terms.action === 1 && messageId && messageId !== ZERO32;
    Q.exec.run(bridged ? 'BRIDGING' : 'SUCCESS', r.hash, bridged ? messageId : null, received.toString(), now, q.id);
    log(`Intents: ${q.deposit} ${bridged ? 'bridged' : 'settled'} (${r.hash})`);
  }

  // Router mode: the deposit address swaps what it holds through the OysBio DeFi pools along the best path at this
  // moment and delivers it; the contract refuses anything below the limit sent here (close to that price, never below the
  // quote's minimum), so a moved pool only means waiting and, past the deadline, the refund. This server pays the gas and, for a bridge transfer, the route's fee.
  async function settleThroughRouter(c, q, terms, held, now) {
    const kIn = keyOf(terms.tokenIn);
    const kOut = keyOf(terms.tokenOut);
    let path = [];
    let expected = held;
    if (kIn !== kOut) {
      let r = null;
      try { r = await price({ ...c, spreadBps: 0n }, kIn, kOut, held); } catch (e) {
        Q.set.run('PROCESSING', `Pricing failed: ${reasonOf(e)}`, now, q.id);
        return;
      }
      if (!r || !r.path || r.path.length < 2) {
        Q.set.run('PROCESSING', 'No OysBio DeFi pool connects these tokens right now; waiting until the deadline.', now, q.id);
        return;
      }
      path = r.path.map((k) => getAddress(k === 'native' ? c.wrappedNative : k));
      expected = r.amountOut;
    }
    if (expected < BigInt(terms.minAmountOut)) {
      Q.set.run('PROCESSING', 'The pools give less than the quoted minimum right now; waiting for the price until the deadline.', now, q.id);
      return;
    }
    // the limit of this moment: close to the price just read, never below the terms
    const near = (expected * (10000n - c.executionSlippageBps)) / 10000n;
    const limit = near > BigInt(terms.minAmountOut) ? near : BigInt(terms.minAmountOut);
    let fee = 0n;
    if (terms.action === 1) {
      try {
        const quote = await call(getAddress(terms.tokenOut), WARP, 'quoteTransferRemote', [Number(terms.destination), terms.remoteRecipient, expected]);
        fee = BigInt(quote[0].amount);
      } catch (e) {
        Q.set.run('PROCESSING', `The bridge route cannot be quoted: ${reasonOf(e)}`, now, q.id);
        return;
      }
    }
    let r;
    try {
      r = await sendTx(c.deposits, encodeFunctionData({ abi: ROUTER_DEPOSITS, functionName: 'execute', args: [terms, path, limit] }), fee, marks(q, 'execute'));
    } catch (e) {
      Q.set.run('PROCESSING', `Execution refused: ${reasonOf(e)}`, now, q.id);
      return;
    }
    return afterSend(q, r, now, 'PROCESSING', 'Execution sent, not confirmed yet', (r, now) => executedThroughRouter(q, terms, expected, r, now));
  }
  function executedThroughRouter(q, terms, expected, r, now) {
    if (!r.ok) {
      Q.set.run('PROCESSING', r.ok === null ? `Execution sent, not confirmed yet (${r.hash}).` : `Execution reverted (${r.hash}); retrying until the deadline.`, now, q.id);
      return;
    }
    let messageId = null;
    let received = expected;
    for (const l of r.logs) {
      try {
        if (lc(l.address) === lc(q.deposit) && l.topics[0] === T.routerExecuted) {
          const a = decodeEventLog({ abi: ROUTER_ACCOUNT, data: l.data, topics: l.topics }).args;
          received = a.amountOut;
          messageId = a.messageId;
        }
      } catch {}
    }
    const bridged = terms.action === 1 && messageId && messageId !== ZERO32;
    Q.exec.run(bridged ? 'BRIDGING' : 'SUCCESS', r.hash, bridged ? messageId : null, received.toString(), now, q.id);
    log(`Intents: ${q.deposit} ${bridged ? 'bridged' : 'settled'} through the router (${r.hash})`);
  }

  // A bridge transfer beyond Base, after the OysBio side bridged it to the remote deposit address on Base: once the
  // bridge has delivered it there, the deposit address puts it into Across at a fresh quote no worse than the quote's
  // minimum (waiting while Across offers less), and the transfer is done when Across has filled it on the far chain.
  // Past the remote deadline, what is still on Base goes to the refund address there; a deposit Across does not fill
  // goes back there too (Across pays the depositor, the refund address).
  async function settleBeyond(c, q, now) {
    const r = c.remote;
    if (!r) {
      const why = 'The route beyond the bridge is switched off on this server; the transfer waits on Base at its deposit address.';
      if (q.reason !== why) Q.set.run(q.status, why, now, q.id);
      return;
    }
    const rt = R.parseTerms(q.remote_terms);
    const info = infoOf(q);
    const viaNear = info.router === 'near';
    if (q.status === 'BRIDGING') {
      const m = await bridge.apiMessage(q.message_id).catch(() => null);
      if (m && m.delivered) Q.set.run('FORWARDING', null, now, q.id);
      return;
    }
    if (q.status === 'RELAYING' && viaNear) {
      // Intents: its own word on its deposit address
      if (!r.near) return;
      let st;
      try {
        st = await ext.nearStatus(r, info.near.depositAddress);
      } catch {
        return;
      }
      if (st.status === 'SUCCESS') {
        if (st.amountOut) Q.received.run(st.amountOut, q.id);
        Q.delivered.run(st.outTx, now, q.id);
      } else if (st.status === 'REFUNDED') {
        Q.refund.run(null, `Intents could not complete it and paid it back to ${rt.refundTo} on ${r.name}${st.refundReason ? ` (${st.refundReason})` : ''}.`, now, q.id);
      } else if (st.status === 'FAILED') {
        Q.set.run('FAILED', `Intents reports the swap as failed${st.refundReason ? ` (${st.refundReason})` : ''}. Its deposit address is ${info.near.depositAddress}.`, now, q.id);
      } else if (st.status === 'INCOMPLETE_DEPOSIT') {
        const why = 'Intents saw less than its quote asked for; it pays it back to the refund address on Base.';
        if (q.reason !== why) Q.set.run('RELAYING', why, now, q.id);
      }
      return;
    }
    if (q.status === 'RELAYING') {
      let st;
      try {
        st = await ext.status(r, q.remote_tx);
      } catch {
        // Across may not list a deposit for a few seconds after it was made
        return;
      }
      if (st.status === 'filled') Q.delivered.run(st.fillTx, now, q.id);
      else if (st.status === 'expired' || st.status === 'refunded') {
        Q.refund.run(st.refundTx, `Across did not fill it in time; Across pays it back to ${rt.refundTo} on ${r.name}.`, now, q.id);
      }
      return;
    }
    // a transaction on the other network that was not mined yet: nothing more is sent until it is, or its time is over
    const a0 = awaiting.get(q.id);
    if (a0) {
      if (!(await ext.rrpc('eth_getTransactionReceipt', [a0.hash])) && Date.now() - a0.at < AWAIT_MAX_MS) return;
      unawait(q.id);
    }
    const follow = (hash) => { const at = Date.now(); awaiting.set(q.id, { hash, at, done: null }); QA.put.run(q.id, hash, at); };
    const payOn = async (rc) => {
      if (viaNear) await ext.nearSubmit(r, rc.hash, info.near.depositAddress);
      const ev = viaNear ? null : ext.executedOf(rc, q.remote_deposit);
      Q.relaying.run(rc.hash, ev ? ev.amountOut.toString() : null, now, q.id);
    };
    // FORWARDING. The remote deadline is measured on Base's own clock (its latest block), as the contract measures it.
    const held = await ext.held(r, q.remote_deposit);
    if (held === 0n) {
      // empty: was it passed on or refunded without this server seeing it (a restart, a lost answer)?
      for (const s of QS.of.all(q.id)) {
        if (!s.kind.startsWith('remote')) continue;
        const rc = await ext.rrpc('eth_getTransactionReceipt', [s.hash]);
        if (!rc || rc.status !== '0x1') continue;
        if (s.kind === 'remote-refund') Q.refund.run(s.hash, `It went to ${rt.refundTo} on ${r.name}.`, now, q.id);
        else await payOn({ hash: s.hash, logs: rc.logs || [] });
        return;
      }
    }
    const head = await ext.rrpc('eth_getBlockByNumber', ['latest', false]);
    const baseNow = Number(BigInt(head.timestamp));
    if (baseNow > Number(rt.deadline)) {
      if (held === 0n) {
        Q.set.run('FAILED', `Nothing reached the deposit address on ${r.name} before its deadline.`, now, q.id);
        return;
      }
      const tried = /^Refund /.test(q.reason || '');
      if (tried && now - q.updated < 300) return;
      let rc;
      try {
        rc = await ext.refund(r, rt, marks(q, 'remote-refund'));
      } catch (e) {
        Q.set.run('FORWARDING', `Refund on ${r.name} refused: ${reasonOf(e)}`, now, q.id);
        return;
      }
      if (rc.ok === null) follow(rc.hash);
      if (rc.ok) Q.refund.run(rc.hash, `The router could not take it before the deadline; it went to ${rt.refundTo} on ${r.name}.`, now, q.id);
      else Q.set.run('FORWARDING', `Refund on ${r.name} not confirmed yet (${rc.hash}).`, now, q.id);
      return;
    }
    if (held < rt.minAmountIn) {
      const why = held === 0n ? `Waiting for the bridge delivery on ${r.name}.` : `${held} of ${rt.minAmountIn} on ${r.name} so far.`;
      if (q.reason !== why) Q.set.run('FORWARDING', why, now, q.id);
      return;
    }
    if (viaNear) {
      // all of it to the Intents deposit address, while its quote is still open (else it waits for the refund)
      if (!r.near || !info.near || !info.near.depositAddress || lc(info.near.depositAddress) !== lc(rt.recipient)) {
        Q.set.run('FORWARDING', 'The Intents route is not set up on this server; the transfer goes back after the deadline.', now, q.id);
        return;
      }
      if (info.near.inactiveAt && baseNow > info.near.inactiveAt - 600) {
        const why = 'The Intents quote has ended; the transfer goes back to the refund address on Base after the deadline.';
        if (q.reason !== why) Q.set.run('FORWARDING', why, now, q.id);
        return;
      }
      let rc;
      try {
        rc = await ext.forwardPay(r, rt, marks(q, 'remote-execute'));
      } catch (e) {
        Q.set.run('FORWARDING', `Forwarding refused: ${reasonOf(e)}`, now, q.id);
        return;
      }
      if (rc.ok === null) follow(rc.hash);
      if (!rc.ok) {
        Q.set.run('FORWARDING', rc.ok === null ? `Forwarding sent, not confirmed yet (${rc.hash}).` : `Forwarding reverted (${rc.hash}); retrying until the deadline.`, now, q.id);
        return;
      }
      await ext.nearSubmit(r, rc.hash, info.near.depositAddress);
      Q.relaying.run(rc.hash, null, now, q.id);
      log(`Intents: ${q.deposit} passed on through Intents (${rc.hash})`);
      return;
    }
    const far = r.chains.find((x) => BigInt(x.chainId) === rt.destinationChainId);
    if (!far) {
      Q.set.run('FORWARDING', `Chain ${rt.destinationChainId} is no longer a destination here; the transfer goes back after the deadline.`, now, q.id);
      return;
    }
    let a;
    try {
      a = await ext.quote(r, { chainId: r.chainId, wrappedNative: r.wrappedNative }, far, held);
    } catch (e) {
      Q.set.run('FORWARDING', `The router cannot be quoted right now: ${reasonOf(e)}`, now, q.id);
      return;
    }
    if (a.tooLow || a.outputAmount < rt.minAmountOut) {
      Q.set.run('FORWARDING', 'The router offers less than the quoted minimum right now; waiting until the deadline.', now, q.id);
      return;
    }
    let rc;
    try {
      rc = await ext.forwardAcross(r, rt, a, marks(q, 'remote-execute'));
    } catch (e) {
      Q.set.run('FORWARDING', `Forwarding refused: ${reasonOf(e)}`, now, q.id);
      return;
    }
    if (rc.ok === null) follow(rc.hash);
    if (!rc.ok) {
      Q.set.run('FORWARDING', rc.ok === null ? `Forwarding sent, not confirmed yet (${rc.hash}).` : `Forwarding reverted (${rc.hash}); retrying until the deadline.`, now, q.id);
      return;
    }
    const ev = ext.executedOf(rc, q.remote_deposit);
    Q.relaying.run(rc.hash, (ev ? ev.amountOut : a.outputAmount).toString(), now, q.id);
    log(`Intents: ${q.deposit} passed on to ${far.name} through Across (${rc.hash})`);
  }

  // What the routers take on the way from Base to a far chain, for an estimate on the page before a quote: the better
  // of Across and Intents where both go there.
  async function apiRouteFee(params) {
    const c = config();
    if (!c || !c.remote) throw httpError(404, 'No route beyond the bridge here.');
    const r = c.remote;
    const far = r.dests.find((d) => d.id === String(params.get('chainId')));
    if (!far) throw httpError(400, `chainId must be one of ${r.dests.map((d) => d.id).join(', ')}.`);
    const amount = RE_UINT.test(String(params.get('amount') || '')) ? BigInt(params.get('amount')) : 0n;
    if (amount <= 0n || amount >= 1n << 127n) throw httpError(400, 'amount must be a whole number of wei.');
    const settled = (p) => p.then((x) => x, (e) => ({ error: e }));
    // an estimate only: a sample address of the far chain and a sample refund address (no deposit address is made)
    const PLAIN = '0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e';
    const sample = far.near ? (far.near.sample || (far.evm ? PLAIN : '')) : '';
    const [a, nd] = await Promise.all([
      far.across ? settled(ext.quote(r, { chainId: r.chainId, wrappedNative: r.wrappedNative }, far.across, amount, { cached: true })) : null,
      far.near && sample ? settled(ext.nearQuote(r, far.near, amount, { recipient: sample, refundTo: PLAIN, deadline: Math.floor(Date.now() / 1000) + 7200, dry: true, cached: true })) : null,
    ]);
    const aOk = !!(a && !a.error);
    const nOk = !!(nd && !nd.error && nd.feeBps != null);
    if (!aOk && !nOk) throw httpError(503, `No route to ${far.name} right now (${reasonOf((a && a.error) || (nd && nd.error) || 'no quote')}).`);
    const aGood = aOk && !a.tooLow && amount >= a.minDeposit && a.feeBps <= r.maxFeeBps;
    const nGood = nOk && nd.feeBps <= r.near.maxFeeBps;
    const useNear = nOk && (!aOk || (nGood && (!aGood || nd.amountOut > a.outputAmount)));
    const base = { id: far.id, chainId: far.chainId, name: far.name, symbol: far.symbol, decimals: far.decimals, amount: amount.toString() };
    if (useNear) {
      return { ...base, router: 'Intents', outputAmount: nd.amountOut.toString(), minOutputAmount: nd.minAmountOut.toString(), fee: null, feeBps: nd.feeBps, maxFeeBps: r.near.maxFeeBps, tooLow: !nGood, fillTimeSec: nd.fillTimeSec };
    }
    return {
      ...base, router: 'Across', outputAmount: a.outputAmount.toString(), fee: a.fee.toString(), feeBps: a.feeBps,
      maxFeeBps: r.maxFeeBps, tooLow: !aGood, minDeposit: a.minDeposit.toString(),
      maxDeposit: a.maxDeposit == null ? null : a.maxDeposit.toString(), fillTimeSec: a.fillTimeSec,
    };
  }

  // What reaches a deposit address after its quote has ended (a bridge delivery that took long, a late payment) goes back to
  // the refund address too: a few ended quotes are looked at in every tick, and one that holds something is opened again,
  // past its deadline, so that settle() refunds it. Dust is left alone, as there.
  let lateFrom = 0;
  async function lookAtEnded() {
    const rows = Q.ended.all(lateFrom, latePerTick);
    lateFrom = rows.length < latePerTick ? 0 : rowOf(rows.at(-1).id);
    for (const q of rows) {
      const terms = parse(q.terms);
      const [kIn, kOut] = [keyOf(terms.tokenIn), keyOf(terms.tokenOut)];
      const held = await heldAt(q.deposit, kIn);
      const other = kIn === kOut ? 0n : await heldAt(q.deposit, kOut);
      const coin = kIn === 'native' || kOut === 'native' ? 0n : await heldAt(q.deposit, 'native');
      if (held * 100n < BigInt(terms.minAmountIn) && other + coin === 0n) continue;
      Q.set.run('PROCESSING', 'It arrived after the deadline; it goes back to the refund address.', q.updated, q.id);
    }
  }
  // A second payment to the address of a settled quote can only go back: the address executes once. The quote stays settled, the
  // refund is written in its reason; once per quote, and not for dust, so nobody can spend the solver's gas with it.
  let paidFrom = 0;
  async function lookAtSettled(c, now) {
    const rows = Q.settled.all(now - 30 * 86400, now - 120, paidFrom, latePerTick);
    paidFrom = rows.length < latePerTick ? 0 : rowOf(rows.at(-1).id);
    for (const q of rows) {
      const terms = parse(q.terms);
      const held = await heldAt(q.deposit, keyOf(terms.tokenIn));
      if (held === 0n || held * 100n < BigInt(terms.minAmountIn)) continue;
      const factory = await factoryOf(c, q, terms);
      if (!factory) continue;
      const say = (r) => Q.note.run(r.ok ? `A second payment to this address went back to the refund address (${r.hash}).`
        : `A second payment arrived at this address. Call refund(terms) on ${factory} to send it to the refund address.`, q.id);
      let r = { ok: false };
      try { r = await sendTx(factory, encodeFunctionData({ abi: DEPOSITS, functionName: 'refund', args: [terms] })); } catch (e) { log(`Intents: ${q.deposit}: second payment not sent back: ${reasonOf(e)}`); }
      say(r.ok === null ? { ...r, ok: true } : r);
    }
  }
  const Q_ROW = db.prepare('SELECT rowid AS n FROM intents_quotes WHERE id = ?');
  const rowOf = (id) => Q_ROW.get(id).n;

  let busy = false;
  let turn = 0;
  let firstTurn = 0;
  let timer = null;
  let gauges = null;
  let lastTick = 0;
  let lastError = 0;
  const logged = new Map();
  // for the explorer metrics: null where OysBio Intents is not open
  function metrics() {
    if (!enabled()) return null;
    return { tickAge: lastTick ? Math.round((Date.now() - lastTick) / 1000) : null, solverGas: gauges ? gauges.solverGas : null, remoteGas: gauges ? gauges.remoteGas : null, open: gauges ? gauges.open : null, unsettled: gauges ? gauges.unsettled : null };
  }
  async function tick() {
    if (busy || !enabled()) return;
    busy = true;
    try {
      const c = config();
      const head = await rpc('eth_getBlockByNumber', ['latest', false]);
      const now = Number(BigInt(head.timestamp));
      // Funded, reported or expired quotes take three places of four, a turn of the quotes still waiting for a deposit the
      // fourth; at most maxPerTick quotes and tickBudgetMs per tick, and the next tick goes on where this one stopped. So quotes
      // that cannot be finished (part of a deposit, a refund address that refuses the payment) never keep the others waiting.
      // A refused refund is not looked at again before its five minutes are over.
      const all = Q.open.all(...OPEN).filter((q) => !(now > q.deadline && now - q.updated < 300 && /^Refund refused/.test(q.reason || '') && !awaiting.has(q.id)));
      const waiting = all.filter((q) => q.status === 'PENDING_DEPOSIT' && now <= q.deadline && !awaiting.has(q.id));
      const first = all.filter((q) => !(q.status === 'PENDING_DEPOSIT' && now <= q.deadline && !awaiting.has(q.id)));
      const round = (list, at) => { const from = list.length ? at % list.length : 0; return list.slice(from).concat(list.slice(0, from)); };
      const [a, b] = [round(first, firstTurn), round(waiting, turn)];
      const work = [];
      for (let i = 0, j = 0; work.length < maxPerTick && (i < a.length || j < b.length);) {
        for (let n = 0; n < 3 && i < a.length && work.length < maxPerTick; n++) work.push([a[i++], true]);
        if (j < b.length && work.length < maxPerTick) work.push([b[j++], false]);
      }
      const t0 = Date.now();
      for (const [q, isFirst] of work) {
        if (Date.now() - t0 > tickBudgetMs) break;
        if (isFirst) firstTurn++; else turn++;
        try {
          await settle(c, q, now);
        } catch (e) {
          // one line per quote every ten minutes: a quote that keeps failing must not fill the log
          if (now - (logged.get(q.id) || 0) >= 600) {
            logged.set(q.id, now);
            log(`Intents: ${q.deposit}: ${reasonOf(e)}`);
          }
        }
      }
      if (Date.now() - t0 <= tickBudgetMs) await lookAtEnded();
      if (Date.now() - t0 <= tickBudgetMs) await lookAtSettled(c, now);
      if (logged.size > 2000) logged.clear();
      Q.prune.run(now - 7 * 86400, now - 180 * 86400);
      QS.prune.run(Date.now() - 180 * 86400_000);
      lastTick = Date.now();
      if (!gauges || now - gauges.at >= 30) {
        let gas = null;
        try { gas = Number(formatUnits(BigInt(await rpc('eth_getBalance', [solver.address, 'latest'])), 18)); } catch {}
        const open = Q.open.all(...OPEN);
        // a quote whose deposit is complete but which still carries a reason is one the solver could not settle yet
        // the keeper's ETH on Base, for the gas of the Across deposits it makes there
        let remoteGas = null;
        if (c.remote) {
          try { remoteGas = Number(formatUnits(BigInt(await ext.rrpc('eth_getBalance', [solver.address, 'latest'])), 18)); } catch {}
        }
        gauges = { at: now, solverGas: gas, remoteGas, open: open.length, unsettled: open.filter((q) => ['PROCESSING', 'FORWARDING'].includes(q.status) && q.reason).length };
      }
    } catch (e) {
      // at most one line a minute while the node cannot be reached
      if (Date.now() - lastError >= 60000) {
        lastError = Date.now();
        log(`Intents: ${reasonOf(e)}`);
      }
    } finally {
      busy = false;
    }
  }
  function start() {
    if (timer) return;
    timer = setInterval(tick, TICK_MS);
    if (timer.unref) timer.unref();
    if (solverModeBlocked()) log(`Intents: refusing to start: ${SOLVER_BLOCKED}`);
    else if (enabled()) log(`Intents: solver ${solver.address} on`);
  }
  function stop() {
    clearInterval(timer);
    timer = null;
  }

  return { apiInfo, apiQuote, apiStatus, apiDepositTx, apiRouteFee, metrics, start, stop, tick, config, solver: solver ? solver.address : null, db };
}

function stringify(t) {
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]));
}
function parse(json) {
  const t = JSON.parse(json);
  for (const k of ['minAmountIn', 'minAmountOut', 'precommitment', 'deadline']) t[k] = BigInt(t[k]);
  t.action = Number(t.action);
  t.destination = Number(t.destination);
  return t;
}

module.exports = { createIntents, TYPES };
