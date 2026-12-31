'use strict';
// Private transactions (Privacy Pools) for the explorer: the public history of the pool, the
// association set ("which deposits may be withdrawn privately") and a relayer that submits
// withdrawals so that the receiving address needs no gas. Secrets never reach this server: proofs
// are made in the user's browser and this module only sees what ends up on the chain anyway.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { encodeFunctionData, decodeFunctionResult, decodeErrorResult, formatEther, getAddress, parseAbi } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { decryptKeystore, ipKey } = require('./faucet.js');
const { createNonceKeeper } = require('./nonce.js');
const { contractSaidNo } = require('./contract-answer.js');
const { remoteAccount } = require('./signer-client.js');

const CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'privacy-core.js')).href;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const ERC20_BALANCE = parseAbi(['function balanceOf(address) view returns (uint256)']);
const REORG_WINDOW = 64;
const CHUNK = 100000;
const EMPTY_MARKER = 1n;
const PUBLIC_SYNC_ERROR = 'The last refresh of the pool data failed; this answer may be a little behind. It retries on its own.';
const hexn = (n) => '0x' + n.toString(16);
const numh = (h) => Number(BigInt(h));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const REVERTS = {
  IncorrectASPRoot: [409, 'The list of approved deposits changed while the proof was being made. Make the withdrawal again.'],
  UnknownStateRoot: [409, 'The pool moved on while the proof was being made. Make the withdrawal again.'],
  NullifierAlreadySpent: [400, 'This private balance was already withdrawn.'],
  InvalidProof: [400, 'The proof is not valid.'],
  ContextMismatch: [400, 'The proof does not belong to this recipient, fee and relayer.'],
  RelayFeeGreaterThanMax: [400, 'The relay fee is above the maximum the pool allows.'],
  InvalidWithdrawalAmount: [400, 'The amount must be above zero.'],
  InvalidProcessooor: [400, 'The withdrawal is not addressed to the OysBio Entrypoint.'],
  PoolNotFound: [400, 'Unknown pool.'],
  InvalidTreeDepth: [400, 'The proof is not valid.'],
  NativeAssetTransferFailed: [400, 'The receiving address refused the payment.'],
  FailedToSendNativeAsset: [400, 'The receiving address refused the payment.'],
};

function loadKey(dir, log, what) {
  try {
    const file = fs.readdirSync(dir).find((f) => f.startsWith('UTC--'));
    if (!file) return null;
    return privateKeyToAccount(decryptKeystore(fs.readFileSync(path.join(dir, file), 'utf8'), fs.readFileSync(path.join(dir, 'password.txt'), 'utf8').trim()));
  } catch (e) {
    if (e.code !== 'ENOENT') log(`Privacy: the ${what} key in ${dir} could not be opened (${e.message})`);
    return null;
  }
}

function createPrivacy({ NETWORK, network, ROOT, DATA_DIR, rpc, systemContracts, envFor, httpError, rateLimit, readJson, clientIp, log }) {
  const mode = String(envFor('PRIVACY', NETWORK) || '').toLowerCase();
  const enabled = mode !== 'off' && (network.testnet || mode === 'on');
  const offReason = () => (enabled ? 'Private transactions are not deployed on this network yet.' : network.testnet ? 'Private transactions are switched off on this server.' : 'Private transactions are available on the testnet only.');
  const num = (name, d, min = 0) => {
    const v = Number(envFor(name, NETWORK));
    return Number.isFinite(v) && v >= min && String(envFor(name, NETWORK) ?? '') !== '' ? v : d;
  };
  const DELAY = num('PRIVACY_APPROVAL_DELAY', 600);
  const FEE_BPS = BigInt(Math.floor(num('PRIVACY_RELAY_FEE_BPS', 50)));
  // the relay fee asked is never above the highest relay fee the pool allows (maxRelayFeeBPS). When the pool allows 0, the
  // relayer asks nothing, whatever PRIVACY_RELAY_FEE_BPS still says, and pays the gas itself (the per-IP, daily and
  // minimum-amount limits stay)
  const feeNow = (ch) => (ch && ch.maxRelayFeeBPS != null && BigInt(ch.maxRelayFeeBPS) < FEE_BPS ? BigInt(ch.maxRelayFeeBPS) : FEE_BPS);
  // Who receives the relay fee: the vault, or the relayer itself when no vault is set. The relayer pays the gas either way.
  const FEE_TO = (() => {
    const v = String(envFor('PRIVACY_FEE_RECIPIENT', NETWORK) || '').trim();
    return /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : null;
  })();
  const feeRecipient = () => FEE_TO || (relayer ? relayer.address.toLowerCase() : null);
  const PER_IP = num('PRIVACY_RELAY_PER_IP', 12, 1);
  const DAILY = num('PRIVACY_RELAY_DAILY', 500, 1);
  const ROOT_INTERVAL = num('PRIVACY_ROOT_INTERVAL', 120);
  // the priority fee of the relayer's and postman's transactions (gwei), and the least the relayer must hold (in the coin) to
  // take a withdrawal. The tip never goes below 1 gwei, the minimum of every node
  const TIP = BigInt(Math.max(1e9, Math.round(num('PRIVACY_TIP_GWEI', 1) * 1e9)));
  const RELAYER_MIN = BigInt(Math.round(num('PRIVACY_RELAYER_MIN', 0.01) * 1e9)) * 10n ** 9n;
  // The least a relayed withdrawal may take out (in the coin, default 1): below it the fee does not pay for the proof check the
  // relayer pays gas for; the fee must also cover the gas at the price of the moment
  const RELAY_MIN_AMOUNT = BigInt(Math.round(num('PRIVACY_RELAY_MIN', 1) * 1e9)) * 10n ** 9n;
  const SYNC_MS = num('PRIVACY_SYNC_MS', 4000, 500);
  const CHECK_MS = num('PRIVACY_CHECK_MS', 20000, 500);
  // above this price of gas (gwei) the relayer and the postman sign nothing, and the fee they offer never goes above it
  const MAX_FEE = BigInt(Math.round(num('PRIVACY_MAX_GWEI', 50, 1) * 1e9));
  // the most gas one relayed withdrawal may be sent with: the number of the signer (maxGasPerTx of privacy-relayer in
  // signer/signer.example.json), so the relay without a signer has the same limit. The receiver can be a contract that burns gas
  const RELAY_MAX_GAS = 2_000_000n;
  const PRICEY = 'Gas costs more than the relayer pays right now. Try again later, or withdraw from your own address.';
  const keyBase = envFor('PRIVACY_KEY_DIR', NETWORK) || path.join(ROOT, 'keys', NETWORK);
  // with SIGNER_SOCKET set both keys stay in oysbio-keysigner and are never opened here
  const keyOf = (role, what) => {
    if (!enabled) return null;
    const remote = remoteAccount({ envFor, NETWORK, role, chainId: network.chainId, log });
    return remote !== undefined ? remote : loadKey(path.join(keyBase, role), log, what);
  };
  const relayer = keyOf('privacy-relayer', 'relayer');
  const postman = keyOf('privacy-postman', 'postman');
  const aspDir = path.join(DATA_DIR, 'privacy');

  let core = null;
  const C = async () => core || (core = await import(CORE));

  let state = null;
  const fresh = (c) => ({
    key: `${c.entrypoint}|${c.pool}|${c.deployBlock}`, logs: [], scannedTo: c.deployBlock - 1, epoch: crypto.randomBytes(4).toString('hex'), view: null, at: 0,
    times: new Map(), scope: null, asp: null, flags: new Map(), flagsAt: 0, checkedSeq: -1, chain: null, chainAt: 0, lastRootTx: 0, error: null,
  });
  const counters = { relayed: 0, refused: 0, failed: 0, roots: 0 };
  // the relayer's day count is kept in a file beside the association sets, so a restart does not start it again
  const dayFile = path.join(aspDir, 'relay-day.json');
  const day = (() => {
    try {
      const d = JSON.parse(fs.readFileSync(dayFile, 'utf8'));
      if (Number.isFinite(d.start) && d.start <= Date.now() && Number.isInteger(d.n) && d.n >= 0) return { start: d.start, n: d.n };
    } catch { /* none yet, or unreadable: a new day */ }
    return { start: Date.now(), n: 0 };
  })();
  const saveDay = () => {
    try {
      fs.mkdirSync(aspDir, { recursive: true });
      fs.writeFileSync(dayFile + '.tmp', JSON.stringify(day));
      fs.renameSync(dayFile + '.tmp', dayFile);
    } catch (e) {
      log(`Privacy: the day count could not be saved (${e.message})`);
    }
  };

  function config() {
    if (!enabled) return null;
    const reg = systemContracts();
    const p = reg && reg.privacy;
    if (!p || !RE_ADDR.test(p.entrypoint || '') || !RE_ADDR.test(p.pool || '') || !Number.isInteger(p.deployBlock)) return null;
    // the pool's asset: the native coin, or a token (on the mainnet: ETH bridged from Base, a PrivacyPoolComplex)
    const asset = RE_ADDR.test(p.asset || '') ? p.asset.toLowerCase() : 'native';
    return {
      entrypoint: p.entrypoint.toLowerCase(), pool: p.pool.toLowerCase(), screen: RE_ADDR.test(p.screen || '') ? p.screen.toLowerCase() : null, deployBlock: p.deployBlock, registry: p,
      asset, assetSymbol: asset === 'native' ? network.symbol : String(p.assetSymbol || 'TOKEN'), assetDecimals: asset === 'native' ? 18 : Number.isInteger(p.assetDecimals) ? p.assetDecimals : 18,
    };
  }

  async function call(to, abi, functionName, args = [], from) {
    const data = encodeFunctionData({ abi, functionName, args });
    const result = await rpc('eth_call', [{ to, data, ...(from ? { from } : {}) }, 'latest']);
    return decodeFunctionResult({ abi, functionName, data: result });
  }

  async function blockTime(st, n) {
    if (!st.times.has(n)) {
      const b = await rpc('eth_getBlockByNumber', [hexn(n), false]);
      if (!b) throw new Error(`block ${n} not found`);
      st.times.set(n, numh(b.timestamp));
    }
    return st.times.get(n);
  }

  let syncing = null;
  async function syncOnce() {
    const c = config();
    if (!c) {
      state = null;
      return null;
    }
    const K = await C();
    if (!state || state.key !== `${c.entrypoint}|${c.pool}|${c.deployBlock}`) state = fresh(c);
    const st = state;
    const head = numh(await rpc('eth_blockNumber'));
    if (head < st.scannedTo - REORG_WINDOW) {
      state = fresh(c);
      return syncOnce();
    }
    const from = Math.max(c.deployBlock, st.scannedTo - REORG_WINDOW + 1);
    const got = [];
    for (let a = from; a <= head; a += CHUNK) {
      const b = Math.min(head, a + CHUNK - 1);
      got.push(...(await rpc('eth_getLogs', [{ address: [c.pool, c.entrypoint], fromBlock: hexn(a), toBlock: hexn(b) }])));
    }
    const sig = (list) => list.map((l) => `${l.blockHash}:${l.logIndex}`).join(',');
    const oldTail = st.logs.filter((l) => numh(l.blockNumber) >= from);
    const sameRange = got.filter((l) => numh(l.blockNumber) <= st.scannedTo);
    if (sig(oldTail) !== sig(sameRange)) {
      st.epoch = crypto.randomBytes(4).toString('hex');
      st.times.clear();
      log('Privacy: the pool history changed (reorg); clients reload');
    }
    st.logs = st.logs.filter((l) => numh(l.blockNumber) < from).concat(got);
    st.scannedTo = head;
    const view = K.decodeLogs({ poolLogs: st.logs.filter((l) => l.address.toLowerCase() === c.pool), entrypointLogs: st.logs.filter((l) => l.address.toLowerCase() === c.entrypoint) });
    for (const d of view.deposits) d.time = await blockTime(st, d.block);
    view.seq = view.deposits.length + view.withdrawals.length + view.ragequits.length + view.roots.length;
    st.view = view;
    st.at = Date.now();
    st.error = null;
    if (st.scope == null) st.scope = await call(c.pool, K.POOL_ABI, 'SCOPE');
    loadAsp(st, c, K);
    return st;
  }
  function sync(maxAgeMs = 2000) {
    if (state && state.view && Date.now() - state.at < maxAgeMs) return Promise.resolve(state);
    if (!syncing) {
      syncing = syncOnce().catch((e) => {
        if (state) state.error = e.message;
        throw e;
      }).finally(() => {
        syncing = null;
      });
    }
    return syncing;
  }

  const aspFile = (root) => path.join(aspDir, `asp-${root.toLowerCase()}.json`);
  function loadAsp(st, c, K) {
    const last = st.view.roots[st.view.roots.length - 1];
    if (!last) {
      st.asp = null;
      return;
    }
    if (st.asp && st.asp.root === last.root && st.asp.cid === last.cid) {
      st.asp.index = st.view.roots.length - 1;
      return;
    }
    st.asp = { root: last.root, cid: last.cid, index: st.view.roots.length - 1, updatedAt: last.timestamp, block: last.block, tx: last.tx, body: null, labels: null, set: null };
    try {
      const body = fs.readFileSync(aspFile(last.root), 'utf8');
      const parsed = K.parseAssociationSet(body);
      if (K.cidOf(new TextEncoder().encode(body)) !== last.cid) throw new Error('content identifier differs from the chain');
      st.asp.body = body;
      st.asp.labels = parsed.labels;
      st.asp.set = new Set(parsed.labels);
      st.asp.empty = !!(parsed.policy && parsed.policy.empty);
    } catch (e) {
      if (e.code !== 'ENOENT') log(`Privacy: the list for root ${last.root.slice(0, 12)} could not be read (${e.message})`);
    }
  }

  async function flagsFor(st, c, K, deposits) {
    const flags = new Map();
    if (!c.screen) return flags;
    for (let i = 0; i < deposits.length; i += 300) {
      const part = deposits.slice(i, i + 300);
      const out = await call(c.screen, K.SCREEN_ABI, 'flagged', [part.map((d) => BigInt(d.label)), part.map((d) => getAddress(d.depositor))]);
      part.forEach((d, k) => flags.set(d.label, !!out[k]));
    }
    return flags;
  }

  let txChain = Promise.resolve();
  const serial = (fn) => {
    const p = txChain.then(fn, fn);
    txChain = p.catch(() => {});
    return p;
  };
  // Sends and returns at once; the receipt is waited for outside the serial queue, so one slow transaction does not hold up the
  // others. `check(gas, gasPrice)` may refuse before signing.
  // The nonce is kept here per account; the chain's `pending` count is only taken when it is ahead, so quick sends in a row get
  // different nonces even when RPC_URL is a gateway with several nodes behind it.
  const nonces = createNonceKeeper({ log: (m) => log(`Privacy: ${m}`) });
  const gasLimit = (estimate) => (estimate * 13n) / 10n; // the same margin as the signer
  async function sendRaw(account, { to, data }, check) {
    if (account.remote) {
      // the signer picks gas, fee and nonce itself; the fee check still runs here first, on the same figures
      if (check) {
        const [fee, gas] = await Promise.all([rpc('eth_gasPrice'), rpc('eth_estimateGas', [{ from: account.address, to, data }])]);
        if (BigInt(fee) > MAX_FEE) throw httpError(503, PRICEY);
        check(BigInt(gas), BigInt(fee));
      }
      return account.send({ to, data });
    }
    const [pending, fee, gas] = await Promise.all([
      rpc('eth_getTransactionCount', [account.address, 'pending']),
      rpc('eth_gasPrice'),
      rpc('eth_estimateGas', [{ from: account.address, to, data }]),
    ]);
    const tip = TIP > 0n ? TIP : 1n;
    if (BigInt(fee) > MAX_FEE) throw httpError(503, PRICEY);
    const most = BigInt(fee) * 2n + tip;
    const ceil = MAX_FEE > BigInt(fee) + tip ? MAX_FEE : BigInt(fee) + tip;
    if (check) check(BigInt(gas), BigInt(fee));
    const nonce = nonces.pick(account.address, numh(pending));
    const raw = await account.signTransaction({
      type: 'eip1559', chainId: network.chainId, nonce, to, value: 0n, data,
      gas: gasLimit(BigInt(gas)), maxFeePerGas: most < ceil ? most : ceil, maxPriorityFeePerGas: tip,
    });
    let hash;
    try {
      hash = await rpc('eth_sendRawTransaction', [raw]);
    } catch (e) {
      nonces.reset(account.address);
      throw e;
    }
    nonces.sent(account.address, nonce);
    return hash;
  }
  async function waitReceipt(hash) {
    for (let i = 0; i < 60; i++) {
      const r = await rpc('eth_getTransactionReceipt', [hash]);
      if (r) return { hash, ok: r.status === '0x1', block: numh(r.blockNumber), gasUsed: numh(r.gasUsed) };
      await sleep(1000);
    }
    return { hash, ok: null };
  }

  // The association set: every deposit older than the waiting period, minus the deposits the
  // screen contract flags. Posted when it differs from the root on the chain; a removal is posted
  // at once, an addition at most every ROOT_INTERVAL seconds.
  async function postmanStep() {
    if (!postman) return;
    const st = await sync(1500);
    if (!st) return;
    const c = config();
    const K = await C();
    const view = st.view;
    if (!view.deposits.length) return;
    if (st.checkedSeq === view.seq && Date.now() - st.flagsAt < CHECK_MS) return;
    const head = await rpc('eth_getBlockByNumber', ['latest', false]);
    const now = numh(head.timestamp);
    const flags = await flagsFor(st, c, K, view.deposits);
    st.flags = flags;
    st.flagsAt = Date.now();
    st.checkedSeq = view.seq;
    const labels = view.deposits.filter((d) => d.time + DELAY <= now && !flags.get(d.label)).map((d) => d.label);
    const wanted = labels.length ? labels : ['0x' + EMPTY_MARKER.toString(16).padStart(64, '0')];
    const current = st.asp;
    if (!current && !labels.length) return;
    const wantedSet = new Set(wanted);
    const same = current && current.set && current.set.size === wantedSet.size && wanted.every((l, i) => current.labels[i] === l);
    if (same && current.body) return;
    const tree = new K.LeanTree(wanted.map(BigInt));
    const root = '0x' + tree.root.toString(16).padStart(64, '0');
    const removes = current && current.set ? [...current.set].some((l) => !wantedSet.has(l)) : !!current;
    if (current && current.body && !removes && Date.now() / 1000 - current.updatedAt < ROOT_INTERVAL) return;
    if (Date.now() - st.lastRootTx < 15000) return;
    const set = K.associationSet({
      chainId: network.chainId, pool: c.pool, scope: st.scope, cutoffBlock: numh(head.number), createdAt: new Date(now * 1000).toISOString(), labels: wanted,
      policy: { waitSeconds: DELAY, screen: c.screen, rule: 'every deposit older than the waiting period, except deposits flagged in the screen contract', ...(labels.length ? {} : { empty: true }) },
    });
    fs.mkdirSync(aspDir, { recursive: true });
    fs.writeFileSync(aspFile(root) + '.tmp', set.body);
    fs.renameSync(aspFile(root) + '.tmp', aspFile(root));
    st.lastRootTx = Date.now();
    const sent = await serial(() => sendRaw(postman, { to: c.entrypoint, data: encodeFunctionData({ abi: K.ENTRYPOINT_ABI, functionName: 'updateRoot', args: [tree.root, set.cid] }) }));
    const r = await waitReceipt(sent);
    if (r.ok === false) throw new Error(`updateRoot was reverted (${r.hash})`);
    counters.roots++;
    log(`Privacy: approved deposit list updated: ${labels.length} deposits, root ${root.slice(0, 12)} (${r.hash})`);
    st.at = 0;
  }

  let timer = null;
  let stopped = false;
  async function loop() {
    if (stopped) return;
    try {
      const st = await sync(0);
      if (st) await postmanStep();
      // keep the pool, relayer and postman balances fresh for /metrics even when nobody opens /api/privacy, so the
      // OysbioPrivacyRelayerLow rule has data to read
      if (st) { const c = config(); if (c) await chainInfo(st, c, await C()).catch((e) => log(`Privacy: balance read failed: ${e.message}`)); }
    } catch (e) {
      if (state) state.error = e.message;
      log(`Privacy: ${e.message}`);
    }
    if (!stopped) timer = setTimeout(loop, state ? SYNC_MS : 15000);
  }
  function start() {
    if (!enabled) return;
    log(`Privacy: ${relayer ? `relayer ${relayer.address}` : 'no relayer'}, ${postman ? `postman ${postman.address}, waits ${DELAY} s` : 'no postman'}`);
    loop();
  }
  function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
  }

  async function chainInfo(st, c, K) {
    if (st.chain && Date.now() - st.chainAt < 3000) return st.chain;
    const [cfg, dead, balance, relayBal, postBal] = await Promise.all([
      call(c.entrypoint, K.ENTRYPOINT_ABI, 'assetConfig', [c.asset === 'native' ? K.NATIVE_ASSET : getAddress(c.asset)]),
      call(c.pool, K.POOL_ABI, 'dead'),
      c.asset === 'native' ? rpc('eth_getBalance', [c.pool, 'latest']) : call(getAddress(c.asset), ERC20_BALANCE, 'balanceOf', [getAddress(c.pool)]),
      relayer ? rpc('eth_getBalance', [relayer.address, 'latest']) : null,
      postman ? rpc('eth_getBalance', [postman.address, 'latest']) : null,
    ]);
    st.chain = {
      registered: cfg[0].toLowerCase() === c.pool, minimumDeposit: cfg[1], vettingFeeBPS: cfg[2], maxRelayFeeBPS: cfg[3], dead,
      balance: BigInt(balance), relayerBalance: relayBal == null ? null : BigInt(relayBal), postmanBalance: postBal == null ? null : BigInt(postBal),
    };
    st.chainAt = Date.now();
    return st.chain;
  }

  const flaggedCount = (st) => [...st.flags.values()].filter(Boolean).length;
  const revOf = (st) => `${st.epoch}:${st.view.seq}:${flaggedCount(st)}:${st.asp ? st.asp.root.slice(2, 12) : '-'}`;
  const statusOf = (st, d) => {
    if (st.asp && st.asp.set && st.asp.set.has(d.label)) return 'approved';
    if (st.flags.get(d.label)) return 'flagged';
    return 'waiting';
  };

  async function apiInfo() {
    const c = config();
    if (!c) return { available: false, reason: offReason(), testnet: !!network.testnet };
    const st = await sync();
    const K = await C();
    const ch = await chainInfo(st, c, K);
    const v = st.view;
    const waiting = v.deposits.filter((d) => statusOf(st, d) === 'waiting').length;
    return {
      available: true, network: network.name, symbol: network.symbol, chainId: network.chainId, testnet: !!network.testnet,
      entrypoint: c.entrypoint, pool: c.pool, screen: c.screen, scope: '0x' + st.scope.toString(16).padStart(64, '0'), asset: c.asset, assetSymbol: c.assetSymbol, assetDecimals: c.assetDecimals,
      minimumDeposit: ch.minimumDeposit.toString(), vettingFeeBPS: Number(ch.vettingFeeBPS), maxRelayFeeBPS: Number(ch.maxRelayFeeBPS), dead: ch.dead || v.dead, registered: ch.registered,
      balance: ch.balance.toString(),
      state: { root: v.stateRoot || null, size: v.leaves.length, depth: v.leaves.length ? Math.ceil(Math.log2(v.leaves.length)) : 0 },
      counts: { deposits: v.deposits.length, withdrawals: v.withdrawals.length, returns: v.ragequits.length, waiting, flagged: flaggedCount(st) },
      seq: v.seq, epoch: st.epoch, rev: revOf(st), head: st.scannedTo,
      approval: {
        managed: !!postman, waitSeconds: DELAY, root: st.asp ? st.asp.root : null, index: st.asp ? st.asp.index : null, cid: st.asp ? st.asp.cid : null,
        updatedAt: st.asp ? st.asp.updatedAt : null, size: st.asp && st.asp.labels ? (st.asp.empty ? 0 : st.asp.labels.length) : null, listAvailable: !!(st.asp && st.asp.body),
      },
      relayer: relayer
        ? { available: ch.relayerBalance >= RELAYER_MIN && day.n < DAILY, address: relayer.address.toLowerCase(), feeRecipient: feeRecipient(), feeToVault: !!FEE_TO, feeBPS: Number(feeNow(ch)), minAmount: formatEther(RELAY_MIN_AMOUNT), balance: formatEther(ch.relayerBalance), low: ch.relayerBalance < RELAYER_MIN * 100n }
        : { available: false },
      roles: { owner: c.registry.owner || null, postman: c.registry.postman || null, screenAdmin: c.registry.screenAdmin || null, screenGuardian: c.registry.screenGuardian || null },
      review: c.registry.review || null, source: c.registry.source || null,
      // the raw text (file paths, node answers) stays in the server log; the public answer only says that the last refresh failed
      error: st.error ? PUBLIC_SYNC_ERROR : null,
    };
  }

  async function apiEvents() {
    const c = config();
    if (!c) throw httpError(404, offReason());
    const st = await sync();
    const v = st.view;
    return {
      epoch: st.epoch, seq: v.seq, rev: revOf(st), head: st.scannedTo, waitSeconds: DELAY,
      deposits: v.deposits.map((d) => ({ ...d, status: statusOf(st, d) })),
      withdrawals: v.withdrawals, returns: v.ragequits, leaves: v.leaves,
    };
  }

  async function apiSet() {
    const c = config();
    if (!c) throw httpError(404, offReason());
    const st = await sync();
    if (!st.asp) return { available: false, reason: 'No deposit has been approved yet.' };
    if (!st.asp.body) return { available: false, root: st.asp.root, cid: st.asp.cid, reason: 'This server does not hold the list for the root on the chain.' };
    return { available: true, root: st.asp.root, cid: st.asp.cid, index: st.asp.index, updatedAt: st.asp.updatedAt, tx: st.asp.tx, block: st.asp.block, empty: !!st.asp.empty, body: st.asp.body };
  }

  function revertOf(K, e) {
    const data = e && typeof e.data === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(e.data) ? e.data : null;
    if (!data) return null;
    for (const abi of [K.ENTRYPOINT_ABI, K.POOL_ABI]) {
      try {
        return decodeErrorResult({ abi, data }).errorName;
      } catch {
      }
    }
    return null;
  }

  const ipHits = new Map();
  // nullifiers of withdrawals being relayed now: the same proof sent many times in parallel is sent once (M4b)
  const inflight = new Set();
  async function apiRelay(req) {
    rateLimit(req, 'privacy-relay', 60, 3600);
    const c = config();
    if (!c) throw httpError(404, offReason());
    if (!relayer) throw httpError(503, 'No relayer is set up on this server. Withdraw from your own address instead.');
    const body = await readJson(req);
    const K = await C();
    const st = await sync();
    const w = body.withdrawal || {};
    if (!RE_ADDR.test(w.processooor || '') || w.processooor.toLowerCase() !== c.entrypoint) throw httpError(400, 'The withdrawal must be addressed to the OysBio Entrypoint.');
    if (typeof w.data !== 'string' || !/^0x[0-9a-fA-F]{192}$/.test(w.data)) throw httpError(400, 'Bad relay data.');
    let scope;
    let proof;
    let relay;
    // a decimal field element at most: BigInt of a long string costs time before any check
    if (!/^\d{1,78}$/.test(String(body.scope))) throw httpError(400, 'Bad request: scope must be a decimal number.');
    try {
      scope = BigInt(body.scope);
      proof = K.proofFromJson(body.proof, K.WITHDRAW_SIGNALS.length);
      relay = K.decodeRelayData(w.data);
    } catch (e) {
      throw httpError(400, `Bad request: ${e.message}`);
    }
    if (scope !== st.scope) throw httpError(400, 'This proof is for another pool.');
    if (relay.feeRecipient.toLowerCase() !== feeRecipient()) throw httpError(400, `The fee recipient must be ${FEE_TO ? 'the OysBio vault' : 'this relayer'} (${feeRecipient()}).`);
    const want = feeNow(await chainInfo(st, c, K).catch(() => null));
    if (relay.relayFeeBPS < want) throw httpError(400, `The relay fee is ${Number(want) / 100}% (${want} basis points).`);
    if (/^0x0{40}$/.test(relay.recipient)) throw httpError(400, 'Enter a receiving address.');
    if (proof.pubSignals[2] === 0n) throw httpError(400, 'The amount must be above zero.');
    if (proof.pubSignals[2] < RELAY_MIN_AMOUNT) throw httpError(400, `The relayer takes withdrawals of at least ${formatEther(RELAY_MIN_AMOUNT)} ${network.symbol || 'OYS'}. Withdraw this amount from your own address instead.`);
    if (!st.asp || BigInt(st.asp.root) !== proof.pubSignals[5]) throw httpError(409, REVERTS.IncorrectASPRoot[1]);
    if (Date.now() - day.start > 86400e3) { Object.assign(day, { start: Date.now(), n: 0 }); saveDay(); }
    if (day.n >= DAILY) throw httpError(503, 'The relayer reached its daily limit. Try again tomorrow, or withdraw from your own address.');
    const ip = ipKey(clientIp(req));
    const hour = Math.floor(Date.now() / 3600e3);
    const h = ipHits.get(ip);
    if (h && h.hour === hour && h.n >= PER_IP) throw httpError(429, `This connection already used the relayer ${PER_IP} times this hour. Try again later.`);
    // Reserve the nullifier, the connection's hour count and the day count before the first await; a refusal before the send
    // gives them back
    const nullifier = String(proof.pubSignals[1]);
    if (inflight.has(nullifier)) throw httpError(409, 'This withdrawal is being passed on already. Wait for it to finish.');
    inflight.add(nullifier);
    const hit = h && h.hour === hour ? h : { hour, n: 0 };
    hit.n++;
    ipHits.set(ip, hit);
    if (ipHits.size > 5000) for (const [k, v] of ipHits) if (v.hour !== hour) ipHits.delete(k);
    day.n++;
    saveDay();
    const dayStart = day.start;
    let sent = false;
    try {
      return await relayOne();
    } catch (e) {
      if (!sent) {
        if (hit.n > 0) hit.n--;
        if (day.start === dayStart && day.n > 0) { day.n--; saveDay(); }
      }
      throw e;
    } finally {
      inflight.delete(nullifier);
    }
    async function relayOne() {
    const data = encodeFunctionData({ abi: K.ENTRYPOINT_ABI, functionName: 'relay', args: [{ processooor: getAddress(w.processooor), data: w.data }, proof, scope] });
    const refuse = (e) => {
      const name = revertOf(K, e);
      if (!name && !contractSaidNo(e)) return httpError(503, 'The network could not be read just now, so nothing was sent. Try again in a minute.');
      counters.refused++;
      const known = name && REVERTS[name];
      if (known) return httpError(known[0], known[1]);
      return httpError(400, name ? `The pool refused the withdrawal (${name}).` : 'The pool refused the withdrawal.');
    };
    try {
      await rpc('eth_call', [{ from: relayer.address, to: c.entrypoint, data }, 'latest']);
    } catch (e) {
      throw refuse(e);
    }
    const fee = (proof.pubSignals[2] * BigInt(relay.relayFeeBPS)) / 10000n;
    const coverGas = (gas, gasPrice) => {
      if (gasLimit(gas) > RELAY_MAX_GAS) throw httpError(400, 'Paying this receiving address takes more gas than the relayer spends on one withdrawal. Use another receiving address, or withdraw from your own address.');
      if (want > 0n && fee < gas * gasPrice) throw httpError(400, `The fee on this amount (${formatEther(fee)}) does not cover the gas of the withdrawal (${formatEther(gas * gasPrice)}). Withdraw more, or from your own address.`);
    };
    const hash = await serial(async () => {
      const bal = BigInt(await rpc('eth_getBalance', [relayer.address, 'pending']));
      if (bal < RELAYER_MIN) throw httpError(503, 'The relayer is out of gas money. The OysBio team has been notified; withdraw from your own address or try again later.');
      try {
        const out = await sendRaw(relayer, { to: c.entrypoint, data }, coverGas);
        sent = true;
        return out;
      } catch (e) {
        if (e && e.status) throw e;
        if (revertOf(K, e)) throw refuse(e);
        counters.failed++;
        log(`Privacy: sending the relay failed: ${e.message}`);
        throw httpError(502, 'The relayer could not send the transaction. Try again.');
      }
    });
    {
      const r = await waitReceipt(hash);
      if (r.ok === false) {
        counters.failed++;
        throw httpError(409, 'The withdrawal was sent but the pool refused it, most likely because the pool changed in the meantime. Make the withdrawal again.');
      }
      counters.relayed++;
      if (state) state.at = 0;
      log(`Privacy: withdrawal passed on (${r.hash})`);
      return { ok: true, txHash: r.hash, block: r.block ?? null, pending: r.ok === null, feeBPS: Number(relay.relayFeeBPS) };
    }
    }
  }

  function metrics() {
    const st = state;
    if (!st || !st.view) return null;
    const v = st.view;
    return {
      deposits: v.deposits.length, withdrawals: v.withdrawals.length, returns: v.ragequits.length,
      waiting: v.deposits.filter((d) => statusOf(st, d) === 'waiting').length,
      rootAge: st.asp ? Math.max(0, Math.round(Date.now() / 1000 - st.asp.updatedAt)) : null,
      listAvailable: st.asp ? (st.asp.body ? 1 : 0) : null,
      poolBalance: st.chain ? Number(formatEther(st.chain.balance)) : null,
      relayerBalance: st.chain && st.chain.relayerBalance != null ? Number(formatEther(st.chain.relayerBalance)) : null,
      postmanBalance: st.chain && st.chain.postmanBalance != null ? Number(formatEther(st.chain.postmanBalance)) : null,
      syncAge: Math.round((Date.now() - st.at) / 1000), error: st.error ? 1 : 0, ...counters,
    };
  }

  return { enabled, apiInfo, apiEvents, apiSet, apiRelay, metrics, start, stop, relayer: relayer ? relayer.address : null, postman: postman ? postman.address : null };
}

module.exports = { createPrivacy };
