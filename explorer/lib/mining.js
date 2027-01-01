'use strict';
// Mining (OysBioMining) for the explorer: what miners need (challenge, target, reward), pool figures,
// the network hash rate, recent solutions and the leaderboard, and a relayer that submits solutions
// so that a miner needs no gas money. The relayer only ever sends solutions whose reward goes to the
// miner's own address: the beneficiary, the relayer and its fee are part of the hash.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { encodeFunctionData, decodeFunctionResult, decodeErrorResult, decodeEventLog, encodePacked, keccak256, formatEther, parseEther, getAddress, parseAbi, toEventSelector } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { createGhai, parts } = require('./ghai.js');
const { decryptKeystore, ipKey } = require('./faucet.js');
const { remoteAccount } = require('./signer-client.js');
const { createMiningPoints } = require('./mining-points.js');
const { contractSaidNo, ifRefused } = require('./contract-answer.js');

const CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'mining-core.js')).href;
const GHAI = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'ghai-core.js')).href;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const TWO256 = 1n << 256n;
const DAY_BLOCKS_DEFAULT = 28800;
const CHUNK = 5000;
const hexn = (n) => '0x' + n.toString(16);
const numh = (h) => Number(BigInt(h));

// OysBioGasTopUp: the treasury's small pot that refills a relayer below its minimum; anyone may call topUp
const TOPUP_ABI = parseAbi(['function needs(address relayer) view returns (uint256)', 'function topUp(address relayer) returns (uint256)']);

const REVERTS = {
  StaleEpoch: [409, 'This solution belongs to an old challenge. Your miner has already moved on to the new one.'],
  AboveTarget: [400, 'The hash is not below the target (wrong address, relayer or fee, or the difficulty went up).'],
  AlreadySubmitted: [409, 'This solution was already paid.'],
  EpochFull: [409, 'This round has paid all of its rewards. Keep mining: a new round starts within a few minutes.'],
  PoolEmpty: [503, 'The mining pool is empty.'],
  MiningEnded: [410, 'Mining has ended: all rewards of the mining period have been handed out.'],
  EnforcedPause: [503, 'Mining is paused.'],
  PaymentFailed: [400, 'Your address refused the payment (a contract that cannot receive coins).'],
  FeeTooHigh: [400, 'The relay fee is above the maximum.'],
  FeeWithoutRecipient: [400, 'A relay fee needs a relayer address.'],
  ZeroAddress: [400, 'Enter your address.'],
  ChallengeUnavailable: [409, 'This challenge is no longer available. Your miner has already moved on.'],
  DailyLimit: [429, 'This address has reached the free mining limit for today. It starts again at 00:00 UTC; a booster removes the limit.'],
};

function loadKey(dir, log) {
  try {
    const file = fs.readdirSync(dir).find((f) => f.startsWith('UTC--'));
    if (!file) return null;
    return privateKeyToAccount(decryptKeystore(fs.readFileSync(path.join(dir, file), 'utf8'), fs.readFileSync(path.join(dir, 'password.txt'), 'utf8').trim()));
  } catch (e) {
    if (e.code !== 'ENOENT') log(`Mining: the relayer key in ${dir} could not be opened (${e.message})`);
    return null;
  }
}

function createMining({ NETWORK, network, ROOT, rpc, systemContracts, envFor, httpError, rateLimit, readJson, clientIp, log, pointsDb = null, solved = () => {} }) {
  const mode = String(envFor('MINING', NETWORK) || '').toLowerCase();
  const enabled = mode !== 'off' && (network.testnet || mode === 'on');
  const offReason = () => (enabled ? 'Mining is not deployed on this network yet.' : network.testnet ? 'Mining is switched off on this server.' : 'Mining runs on the testnet only for now.');
  const num = (name, d, min = 0) => {
    const raw = envFor(name, NETWORK);
    const v = Number(raw);
    return raw != null && String(raw) !== '' && Number.isFinite(v) && v >= min ? v : d;
  };
  const FEE_BPS = Math.floor(num('MINING_RELAY_FEE_BPS', 200));
  const PER_IP = num('MINING_RELAY_PER_IP', 900, 1);
  const DAILY = num('MINING_RELAY_DAILY', 20000, 1);
  // above this price of gas (gwei) the relayer signs nothing, and the fee it offers never goes above it
  const MAX_FEE = BigInt(Math.round(num('MINING_RELAY_MAX_GWEI', 50, 1) * 1e9));
  // the most gas one submission may use: the contract pays the beneficiary with all the gas there is, so an address that is a contract
  // could burn any amount of it for one small relay fee
  const MAX_GAS = BigInt(Math.floor(num('MINING_RELAY_MAX_GAS', 700_000, 100_000)));
  // MINING_MIN_WORK: hashes for one solution below which this server hands out no work and sends nothing, also when the contract would take
  // an easier solution (its own easiest target is fixed at 65,536 hashes). Above it the difficulty of the contract decides as before.
  const MIN_WORK = BigInt(Math.floor(num('MINING_MIN_WORK', 0)));
  const HARD = MIN_WORK > 1n ? TWO256 / MIN_WORK - 1n : TWO256 - 1n;
  const harder = (t) => (t < HARD ? t : HARD);
  const keyBase = envFor('MINING_KEY_DIR', NETWORK) || path.join(ROOT, 'keys', NETWORK);
  // MINING_RELAY_<NETWORK>=off: this server runs no relayer and does not look for its key.
  const relayOff = String(envFor('MINING_RELAY', NETWORK) || '').toLowerCase() === 'off';
  // with SIGNER_SOCKET set the relayer key stays in oysbio-keysigner and is never opened here
  const relayer = (() => {
    if (!enabled || relayOff) return null;
    const remote = remoteAccount({ envFor, NETWORK, role: 'mining-relayer', chainId: network.chainId, log });
    return remote !== undefined ? remote : loadKey(path.join(keyBase, 'mining-relayer'), log);
  })();
  // Points for the solutions after the free ones of the day (lib/mining-points.js): only with a file for them, and only on the Testnet.
  const points = enabled && network.testnet && relayer && pointsDb ? createMiningPoints({
    db: pointsDb(), payer: loadKey(path.join(keyBase, 'mining-points'), log), rpc, chainId: network.chainId, httpError, log, maxFee: MAX_FEE,
    hasCode: async (a) => (await rpc('eth_getCode', [a, 'latest'])) !== '0x', value: num('MINING_POINT_VALUE', 0.01, 1e-6), min: num('MINING_POINT_MIN', 10, 1), perNet: num('MINING_POINT_NET', 100, 0), perDay: num('MINING_POINT_DAY', 10, 0), pot: num('MINING_POINT_POT', 1000, 0),
  }) : null;
  if (points) setInterval(() => points.settle().catch((e) => log(`Mining points: ${e.message}`)), 60_000).unref(); // payments not seen to the end
  const limited = new Map(); // address -> until when its solutions are points without asking: the contract said a moment ago that the free ones are used up. Only a minute: a new day, or a booster, must be seen
  const period = Number(network.blockPeriodSeconds || 3) || 3;
  const dayBlocks = Math.round(86400 / period) || DAY_BLOCKS_DEFAULT;

  let core = null;
  const K = async () => core || (core = await import(CORE));
  const K2 = () => import(GHAI);
  const G = createGhai({ rpc }); // a part of every reward for GHAI, from contract version 1.3.0 on
  const counters = { relayed: 0, refused: 0, failed: 0, topUps: 0, points: 0 };
  const day = { start: Date.now(), n: 0 };
  let st = null; // { key, logs: [], scannedTo, params, at }
  let infoCache = null;

  function config() {
    if (!enabled) return null;
    const reg = systemContracts();
    const m = reg && reg.mining;
    if (!m || !RE_ADDR.test(m.address || '') || !Number.isInteger(m.deployBlock)) return null;
    return { address: m.address.toLowerCase(), deployBlock: m.deployBlock, registry: m };
  }

  async function call(to, abi, functionName, args = []) {
    const data = encodeFunctionData({ abi, functionName, args });
    const result = await rpc('eth_call', [{ to, data }, 'latest']);
    return decodeFunctionResult({ abi, functionName, data: result });
  }

  async function params(c, abi) {
    const names = ['startBlock', 'epochBlocks', 'targetPerEpoch', 'maxPerEpoch', 'durationEpochs', 'endBlock', 'baseReward', 'maxRelayFeeBps', 'maxBoostBps', 'scheduledTotal'];
    const vals = await Promise.all(names.map((n) => call(c.address, abi, n)));
    // freeDailyCap exists from contract version 1.2.0 on; an older contract has no free limit.
    const cap = await call(c.address, abi, 'freeDailyCap').catch(ifRefused(0n));
    return { ...Object.fromEntries(names.map((n, i) => [n, vals[i]])), freeDailyCap: cap };
  }

  let syncing = null;
  async function sync() {
    const c = config();
    if (!c) return null;
    if (syncing) return syncing;
    syncing = (async () => {
      const { MINING_ABI } = await K();
      const key = `${c.address}|${c.deployBlock}`;
      const head = numh(await rpc('eth_blockNumber'));
      if (!st || st.key !== key) st = { key, logs: [], scannedTo: Math.max(c.deployBlock, head - dayBlocks) - 1, params: await params(c, MINING_ABI), share: await G.share(c.address), at: 0 };
      // Recheck the last blocks every time, so a reorg does not leave a solution that no longer exists.
      const from0 = Math.max(st.scannedTo - 64, Math.max(c.deployBlock, head - dayBlocks) - 1) + 1;
      st.logs = st.logs.filter((l) => l.block < from0 && l.block > head - dayBlocks);
      const topic = toEventSelector(MINING_ABI.find((x) => x.type === 'event' && x.name === 'Mined'));
      // With a GHAI pool the contract logs RewardSplit right before Mined, in the same transaction: the part of GHAI is read from it.
      const splitEvent = st.share && (await K2()).GHAI_ABI.find((x) => x.name === 'RewardSplit');
      const splitTopic = splitEvent && toEventSelector(splitEvent);
      for (let from = from0; from <= head; from += CHUNK) {
        const to = Math.min(head, from + CHUNK - 1);
        const logs = await rpc('eth_getLogs', [{ address: c.address, fromBlock: hexn(from), toBlock: hexn(to), topics: [splitTopic ? [topic, splitTopic] : topic] }]);
        let split = null;
        for (const l of logs) {
          if (splitTopic && l.topics[0] === splitTopic) {
            split = { tx: l.transactionHash, at: numh(l.logIndex), ...decodeEventLog({ abi: [splitEvent], data: l.data, topics: l.topics }).args };
            continue;
          }
          const ev = decodeEventLog({ abi: MINING_ABI, data: l.data, topics: l.topics });
          st.logs.push({
            block: numh(l.blockNumber), tx: l.transactionHash, logIndex: numh(l.logIndex), epoch: Number(ev.args.epoch), beneficiary: ev.args.beneficiary.toLowerCase(),
            feeRecipient: ev.args.feeRecipient.toLowerCase(), reward: ev.args.reward, fee: ev.args.fee, target: ev.args.target, boostBps: Number(ev.args.boostBps),
            ghai: split && split.tx === l.transactionHash && split.at === numh(l.logIndex) - 1 ? split.toGhai : 0n,
          });
        }
      }
      st.logs.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
      st.scannedTo = head;
      st.head = head;
      st.at = Date.now();
      return st;
    })().finally(() => {
      syncing = null;
    });
    return syncing;
  }

  // What the figures of the page say with a GHAI pool: one solution, the free limit and the whole day in their parts (as the contract
  // splits them), and its totals. {} for a contract without one, so every answer stays as it was.
  async function ghaiFigures(c, p, perDay) {
    const ghai = await G.totals(c.address);
    if (!ghai) return {};
    const [one, cap] = await Promise.all([G.split(c.address, p.baseReward), G.split(c.address, p.freeDailyCap || 0n)]);
    const day = (v) => perDay * Number(formatEther(v));
    return { ghai: { ...ghai, perSolution: parts(one), freeDaily: parts(cap), perDay: { reward: day(one[0]), toAccount: day(one[1]), toGhai: day(one[2]) } } };
  }

  async function blockTime(n) {
    const b = await rpc('eth_getBlockByNumber', [hexn(n), false]);
    return b ? numh(b.timestamp) : null;
  }

  let shopCache = null;
  async function shopInfo(c) {
    const b = c.registry.boosterShop;
    if (!b || !RE_ADDR.test(b.address || '')) return null;
    if (shopCache && Date.now() - shopCache.at < 30000) return shopCache.body;
    const { SHOP_ABI } = await K();
    try {
      const [tiers, paused, token] = await Promise.all([call(b.address, SHOP_ABI, 'tiers'), call(b.address, SHOP_ABI, 'paused'), call(b.address, SHOP_ABI, 'paymentToken')]);
      const dec = Number(b.paymentDecimals ?? 6);
      const body = {
        address: b.address.toLowerCase(), paused, paymentToken: token.toLowerCase(), paymentSymbol: b.paymentSymbol || 'USD', paymentDecimals: dec,
        tiers: tiers.map((t, id) => ({ id, price: Number(t.price) / 10 ** dec, priceRaw: t.price.toString(), boostBps: Number(t.boostBps), days: (Number(t.durationBlocks) * period) / 86400, active: t.active })),
      };
      shopCache = { at: Date.now(), body };
      return body;
    } catch (e) {
      log(`Mining: the booster shop could not be read (${e.message})`);
      return null;
    }
  }

  async function apiInfo() {
    const c = config();
    if (!c) return { enabled: false, reason: offReason() };
    if (infoCache && Date.now() - infoCache.at < 2500) return infoCache.body;
    const { MINING_ABI } = await K();
    const s = await sync();
    if (s.head < Number(s.params.startBlock)) {
      // Deployed but not started yet (mainnet starts at Network Launch): work() reverts NotStarted until then.
      const p = s.params;
      const [paused, balance] = await Promise.all([call(c.address, MINING_ABI, 'paused'), rpc('eth_getBalance', [c.address, 'latest'])]);
      const perDay = Number(p.targetPerEpoch) * (86400 / (Number(p.epochBlocks) * period));
      const startBlock = Number(p.startBlock);
      const body = {
        enabled: true, notStarted: true, address: c.address, deployBlock: c.deployBlock, paused, symbol: network.symbol, head: s.head,
        startBlock, startsInSeconds: (startBlock - s.head) * period, startEstimate: c.registry.startEstimate || null,
        params: {
          startBlock, epochBlocks: Number(p.epochBlocks), targetPerEpoch: Number(p.targetPerEpoch), durationEpochs: Number(p.durationEpochs), endBlock: Number(p.endBlock),
          durationDays: (Number(p.durationEpochs) * Number(p.epochBlocks) * period) / 86400, baseReward: formatEther(p.baseReward), scheduledTotal: formatEther(p.scheduledTotal),
          solutionsPerDay: perDay, rewardPerDay: perDay * Number(formatEther(p.baseReward)), freeDailyCap: formatEther(p.freeDailyCap || 0n),
        },
        pool: { balance: formatEther(BigInt(balance)) },
        ...(await ghaiFigures(c, p, perDay)),
      };
      infoCache = { at: Date.now(), body };
      return body;
    }
    const [w, paused, totalPaid, totalSolutions, balance, relayerBalance] = await Promise.all([
      call(c.address, MINING_ABI, 'work'),
      call(c.address, MINING_ABI, 'paused'),
      call(c.address, MINING_ABI, 'totalPaid'),
      call(c.address, MINING_ABI, 'totalSolutions'),
      // coins that wait for the GHAI pool are not part of the reward pool
      s.share ? call(c.address, MINING_ABI, 'rewardPool') : rpc('eth_getBalance', [c.address, 'latest']),
      relayer ? rpc('eth_getBalance', [relayer.address, 'latest']) : null,
    ]);
    if (relayer) topUpSoon(BigInt(relayerBalance));
    const [e, challenge, open, weight, reward, lastBlock] = w;
    const target = harder(open);
    const head = s.head;
    // Hash rate: the work behind the solutions of the last hour (or since the start) over that time.
    const hourBlocks = Math.round(3600 / period);
    const since = Math.max(head - hourBlocks, c.deployBlock);
    const recent = s.logs.filter((l) => l.block > since);
    let work = 0n;
    for (const l of recent) work += TWO256 / ((relayer && l.feeRecipient === relayer.address.toLowerCase() ? harder(l.target) : l.target) + 1n);
    const [t0, t1] = await Promise.all([blockTime(since), blockTime(head)]);
    const secs = t0 != null && t1 != null && t1 > t0 ? t1 - t0 : (head - since) * period;
    const hashrate = secs > 0 ? Number(work) / secs : 0;
    const miners = new Set(s.logs.map((l) => l.beneficiary));
    const p = s.params;
    const perDay = Number(p.targetPerEpoch) * (86400 / (Number(p.epochBlocks) * period));
    const body = {
      enabled: true, ...(points && { points: points.rules }), address: c.address, deployBlock: c.deployBlock, paused, ended: head >= Number(p.endBlock), symbol: network.symbol,
      relayer: relayer ? { address: relayer.address, feeBps: FEE_BPS, balance: formatEther(BigInt(relayerBalance)), refill: pot() ? pot().address.toLowerCase() : null } : null,
      work: { epoch: Number(e), challenge, target: hexn(target), solved: Number(weight) / 10000, reward: formatEther(reward), lastBlock: Number(lastBlock), head, hashesPerSolution: Number(TWO256 / (target + 1n)),
        // points: the work that is asked for whoever mines for points too. It stays the same when many people make the contract harder; what also meets the contract's target is paid
        ...(points && MIN_WORK > 1n && { point: { target: hexn(HARD), hashesPerSolution: Number(MIN_WORK) } }) },
      params: {
        startBlock: Number(p.startBlock), epochBlocks: Number(p.epochBlocks), epochSeconds: Number(p.epochBlocks) * period, targetPerEpoch: Number(p.targetPerEpoch),
        maxPerEpoch: Number(p.maxPerEpoch), maxBoostBps: Number(p.maxBoostBps), scheduledTotal: formatEther(p.scheduledTotal),
        durationEpochs: Number(p.durationEpochs), endBlock: Number(p.endBlock), durationDays: (Number(p.durationEpochs) * Number(p.epochBlocks) * period) / 86400,
        baseReward: formatEther(p.baseReward), maxRelayFeeBps: Number(p.maxRelayFeeBps), solutionsPerDay: perDay, rewardPerDay: perDay * Number(formatEther(p.baseReward)), freeDailyCap: formatEther(p.freeDailyCap || 0n),
      },
      pool: { balance: formatEther(BigInt(balance)), totalPaid: formatEther(totalPaid), totalSolutions: Number(totalSolutions), daysLeft: Number(formatEther(BigInt(balance))) / (perDay * Number(formatEther(p.baseReward))) },
      shop: await shopInfo(c),
      stats: {
        hashrate, windowSeconds: secs, solutionsLastHour: recent.length, solutions24h: s.logs.length, miners24h: miners.size,
        paid24h: formatEther(s.logs.reduce((a, l) => a + l.reward + l.fee + l.ghai, 0n)), // whole rewards
      },
      ...(await ghaiFigures(c, p, perDay)),
    };
    if (s.share) body.work.split = parts(await G.split(c.address, reward));
    infoCache = { at: Date.now(), body };
    return body;
  }

  async function apiRecent() {
    const c = config();
    if (!c) return { enabled: false, reason: offReason(), items: [], leaders: [] };
    const s = await sync();
    const items = s.logs.slice(-40).reverse().map((l) => ({
      block: l.block, tx: l.tx, epoch: l.epoch, beneficiary: l.beneficiary, reward: formatEther(l.reward), fee: formatEther(l.fee), relayed: !/^0x0{40}$/.test(l.feeRecipient), boostBps: l.boostBps,
      ...(s.share && { toGhai: formatEther(l.ghai) }),
    }));
    const by = new Map();
    for (const l of s.logs) {
      const x = by.get(l.beneficiary) || { address: l.beneficiary, solutions: 0, reward: 0n, last: 0 };
      x.solutions++;
      x.reward += l.reward;
      x.last = l.block;
      by.set(l.beneficiary, x);
    }
    const total = s.logs.length || 1;
    const leaders = [...by.values()].sort((a, b) => b.solutions - a.solutions || b.last - a.last).slice(0, 20)
      .map((x) => ({ address: x.address, solutions: x.solutions, share: x.solutions / total, reward: formatEther(x.reward), lastBlock: x.last }));
    return { enabled: true, items, leaders, windowBlocks: dayBlocks };
  }

  async function apiAccount(addr) {
    const c = config();
    if (!c) throw httpError(404, offReason());
    if (!RE_ADDR.test(addr || '')) throw httpError(400, 'Bad address');
    const { MINING_ABI } = await K();
    const a = getAddress(addr);
    const [mined, solutions, boost, head] = await Promise.all([call(c.address, MINING_ABI, 'minedBy', [a]), call(c.address, MINING_ABI, 'solutionsBy', [a]), call(c.address, MINING_ABI, 'boosts', [a]), rpc('eth_blockNumber')]);
    const [bps, until] = boost;
    const running = BigInt(head) < until && bps > 10000;
    const left = await call(c.address, MINING_ABI, 'freeLeftToday', [a]).catch(() => null);
    const s = await sync();
    const mine = s.logs.filter((l) => l.beneficiary === a.toLowerCase());
    // next: one solution of this address now, with its booster, in its parts; freeUsed: what it earned today against the free limit
    let mineGhai = {};
    if (s.share) {
      const limited = left != null && left !== 2n ** 256n - 1n;
      const [next, used] = await Promise.all([
        call(c.address, MINING_ABI, 'rewardFor', [a]).catch((e) => { if (/revert/i.test(e.message || '')) return null; throw e; }), // not started yet
        limited ? G.split(c.address, s.params.freeDailyCap - left) : null,
      ]);
      mineGhai = { next: next && parts(next), freeUsed: used && parts(used) };
    }
    return {
      address: a, mined: formatEther(mined), solutions: Number(solutions), solutions24h: mine.length,
      boost: running ? { bps: Number(bps), untilBlock: Number(until), secondsLeft: Math.round((Number(until) - numh(head)) * period) } : null,
      recent: mine.slice(-20).reverse().map((l) => ({ block: l.block, tx: l.tx, reward: formatEther(l.reward), ...(s.share && { toGhai: formatEther(l.ghai) }) })),
      freeLeftToday: left == null || left === 2n ** 256n - 1n ? null : formatEther(left),
      ...mineGhai,
      ...(points && { points: points.of(a) }),
    };
  }

  // One transaction at a time from the relayer key, with the nonce kept here so that solutions
  // found close together do not wait for each other's receipts.
  let txChain = Promise.resolve();
  let nextNonce = null;
  // When the chain's pending nonce stays below ours (a relayed transaction was dropped), every later transaction waits behind the
  // gap; after NONCE_GAP_MS we go back to the chain's pending nonce.
  const NONCE_GAP_MS = 30_000;
  let nonceGapSince = 0;
  function pickNonce(pending, now = Date.now()) {
    if (nextNonce == null || pending >= nextNonce) {
      nonceGapSince = 0;
      return Math.max(pending, nextNonce ?? 0);
    }
    if (!nonceGapSince) nonceGapSince = now;
    if (now - nonceGapSince > NONCE_GAP_MS) {
      log(`Mining: the relayer nonce went back from ${nextNonce} to the chain's pending ${pending} (a transaction was dropped).`);
      nextNonce = null;
      nonceGapSince = 0;
      return pending;
    }
    return nextNonce;
  }
  const serial = (fn) => {
    const p = txChain.then(fn, fn);
    txChain = p.catch(() => {});
    return p;
  };
  // The relayer refills itself: when its balance is below the minimum of the OysBioGasTopUp contract of the registry, it asks
  // that contract for the refill. The contract decides (list, day cap, cooldown); the check runs at most once a minute, and the
  // monitoring scrape reaches it every minute through metrics().
  let topUpAt = 0;
  let topUpRun = null;
  function pot() {
    const reg = systemContracts();
    const t = reg && reg.contracts && reg.contracts.OysBioGasTopUp;
    return t && RE_ADDR.test(t.address || '') && /^\d+$/.test(t.minBalance || '') ? t : null;
  }
  function topUpSoon(balance, now = Date.now()) {
    const t = pot();
    if (!t) return null;
    if (balance >= BigInt(t.minBalance) || topUpRun || now - topUpAt < 60_000) return topUpRun;
    topUpAt = now;
    topUpRun = topUp(t.address).catch((e) => { log(`Mining: the relayer refill failed: ${e.shortMessage || e.message}`); return null; }).finally(() => { topUpRun = null; });
    return topUpRun;
  }
  async function topUp(to) {
    const due = await call(to, TOPUP_ABI, 'needs', [relayer.address]);
    if (due === 0n) return null; // paused, not listed, too soon, the day cap is reached or the pot is empty
    const data = encodeFunctionData({ abi: TOPUP_ABI, functionName: 'topUp', args: [relayer.address] });
    return serial(async () => {
      let hash;
      if (relayer.remote) hash = await relayer.send({ to, data });
      else {
        const [pending, gasPrice, gas] = await Promise.all([
          rpc('eth_getTransactionCount', [relayer.address, 'pending']), rpc('eth_gasPrice'), rpc('eth_estimateGas', [{ from: relayer.address, to, data }]),
        ]);
        const tip = 1_000_000_000n;
        const fee = BigInt(gasPrice) * 2n + tip;
        if (BigInt(gasPrice) > MAX_FEE) throw new Error('gas costs more than the relayer pays right now');
        const n = pickNonce(numh(pending));
        try {
          hash = await rpc('eth_sendRawTransaction', [await relayer.signTransaction({
            type: 'eip1559', chainId: network.chainId, nonce: n, to, value: 0n, data, gas: (BigInt(gas) * 13n) / 10n,
            maxFeePerGas: fee < MAX_FEE ? fee : MAX_FEE, maxPriorityFeePerGas: tip < MAX_FEE ? tip : MAX_FEE,
          })]);
        } catch (e) {
          nextNonce = null;
          throw e;
        }
        nextNonce = n + 1;
      }
      counters.topUps++;
      infoCache = null;
      log(`Mining: asked for a relayer refill of ${formatEther(due)} ${network.symbol} (${hash}).`);
      return hash;
    });
  }
  const recentDigests = new Map();
  const ipHits = new Map();
  // Free mining limit (mining 1.2.0): solutions of an address without a booster that were sent and are not
  // mined yet still count, so solutions found back to back are not sent past the limit (and fail on chain).
  const freeInflight = new Map();
  async function freeRoom(c, abi, who, reward) {
    const still = [];
    for (const x of freeInflight.get(who) || []) {
      const r = await rpc('eth_getTransactionReceipt', [x.hash]).catch(() => null);
      if (!r && Date.now() - x.at < 600e3) still.push(x);
    }
    if (still.length) freeInflight.set(who, still);
    else freeInflight.delete(who);
    const left = await call(c.address, abi, 'freeLeftToday', [who]).catch(() => null);
    if (left == null || left === 2n ** 256n - 1n) return true;
    return left >= still.reduce((t, x) => t + x.amount, 0n) + reward;
  }

  function revertOf(abi, e) {
    for (let x = e; x; x = x.cause) {
      const d = typeof x.data === 'string' ? x.data : null;
      if (d && /^0x[0-9a-fA-F]{8,}$/.test(d)) {
        try {
          return decodeErrorResult({ abi, data: d }).errorName;
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  async function apiSubmit(req) {
    rateLimit(req, 'mining-submit', 240, 60);
    const c = config();
    if (!c) throw httpError(404, offReason());
    if (!relayer) throw httpError(503, 'No relayer is set up on this server. Submit the solution from your own address instead.');
    const body = await readJson(req);
    const { MINING_ABI } = await K();
    const beneficiary = String(body.beneficiary || '');
    if (!RE_ADDR.test(beneficiary) || /^0x0{40}$/.test(beneficiary)) throw httpError(400, 'Enter the address that receives the reward.');
    let epoch;
    let nonce;
    try {
      // at most 78 digits before BigInt
      const ok = (v) => (typeof v === 'number' && Number.isSafeInteger(v)) || (typeof v === 'string' && /^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(v));
      if (!ok(body.epoch) || !ok(body.nonce)) throw new Error('bad');
      epoch = BigInt(body.epoch);
      nonce = BigInt(body.nonce);
    } catch {
      throw httpError(400, 'Bad epoch or nonce.');
    }
    if (nonce < 0n || nonce >= TWO256 || epoch < 0n) throw httpError(400, 'Bad epoch or nonce.');
    if (Number(body.feeBps) !== FEE_BPS || String(body.feeRecipient || '').toLowerCase() !== relayer.address.toLowerCase()) {
      throw httpError(400, `Mine with this relayer's address (${relayer.address}) and fee (${FEE_BPS} basis points); they are part of the hash.`);
    }
    const info = await apiInfo();
    if (!info.work) throw httpError(409, 'Mining has not started yet.');
    const cur = BigInt(info.work.epoch);
    if (epoch !== cur && epoch + 1n !== cur) throw httpError(409, REVERTS.StaleEpoch[1]);
    const challenge = epoch === cur ? info.work.challenge : (await call(c.address, MINING_ABI, 'challengeOf', [epoch]));
    const digest = keccak256(encodePacked(['bytes32', 'address', 'address', 'uint16', 'uint256'], [challenge, getAddress(beneficiary), relayer.address, FEE_BPS, nonce]));
    const forPoints = !!points && body.points === true, fixed = forPoints && MIN_WORK > 1n, below = BigInt(digest) > BigInt(info.work.target); // below: too easy for the contract
    if (below && !(fixed && BigInt(digest) <= HARD)) throw httpError(400, REVERTS.AboveTarget[1]);
    const hashes = fixed ? Number(MIN_WORK) : Number(info.work.hashesPerSolution);
    if (recentDigests.has(digest)) throw httpError(409, REVERTS.AlreadySubmitted[1]);
    // the day of mining for the airdrop counts from here: no limit of the relayer or of the contract can take it away
    try { solved(beneficiary.toLowerCase()); } catch (e) { log(`Mining: the day of an address was not written for the airdrop: ${e.message}`); }
    if (Math.floor(day.start / 86400e3) !== Math.floor(Date.now() / 86400e3)) Object.assign(day, { start: Date.now(), n: 0 });
    // after the free solutions of the day (or the relayer's own limit) every further one is a mining point, when the miner asks for it;
    // the relayer sends nothing for it, so its limits do not apply. Older miners stop instead.
    const who = beneficiary.toLowerCase();
    const pointOnly = forPoints && (below || (limited.get(who) || 0) > Date.now() || day.n >= DAILY);
    if (!pointOnly && day.n >= DAILY) throw httpError(503, 'The relayer reached its daily limit. Submit from your own address, or try again tomorrow.');
    const ip = ipKey(clientIp(req));
    const hour = Math.floor(Date.now() / 3600e3);
    const h = ipHits.get(ip);
    if (!pointOnly && h && h.hour === hour && h.n >= PER_IP) throw httpError(429, `This connection already sent ${PER_IP} solutions this hour. Try again later.`);
    // Reserve the digest, the connection's hour count and the day count before the first await, so the same solution sent many
    // times in parallel is sent once and parallel requests cannot pass the limits; a refusal gives them back.
    recentDigests.set(digest, Date.now());
    if (recentDigests.size > 2000) for (const [k, t] of recentDigests) if (Date.now() - t > 3600e3) recentDigests.delete(k);
    const hit = h && h.hour === hour ? h : { hour, n: 0 };
    hit.n++;
    ipHits.set(ip, hit);
    if (ipHits.size > 5000) for (const [k, v] of ipHits) if (v.hour !== hour) ipHits.delete(k);
    day.n++;
    const dayStart = day.start;
    let sent = false;
    const release = () => {
      if (sent) return;
      recentDigests.delete(digest);
      if (hit.n > 0) hit.n--;
      if (day.start === dayStart && day.n > 0) day.n--;
    };
    const asPoint = () => {
      if (day.start === dayStart && day.n > 0) day.n--; // the relayer sends nothing
      if (hit.n > 0) hit.n--;
      const p = points.add(who, digest, hashes);
      counters.points++;
      return { ok: true, point: true, digest, points: p };
    };
    if (pointOnly) return asPoint();
    try {
      const done = await relay();
      if (points) try { points.paid(who, hashes, digest); } catch (e) { log(`Mining points: not on the board: ${e.message}`); } // it is paid all the same
      return done;
    } catch (e) {
      if (forPoints && (e.message === REVERTS.DailyLimit[1] || e.message === REVERTS.EpochFull[1])) { // also when the round has paid all it can
        if (limited.size > 20000) limited.clear();
        if (e.message === REVERTS.DailyLimit[1]) limited.set(who, Date.now() + 60e3);
        recentDigests.set(digest, Date.now());
        return asPoint();
      }
      release();
      throw e;
    }
    async function relay() {
    const data = encodeFunctionData({ abi: MINING_ABI, functionName: 'submit', args: [epoch, getAddress(beneficiary), relayer.address, FEE_BPS, nonce] });
    const boostBps = Number(await call(c.address, MINING_ABI, 'boostOf', [getAddress(beneficiary)]));
    // with a GHAI pool: what this solution pays, asked before it is sent
    const pays = (await G.share(c.address)) ? await call(c.address, MINING_ABI, 'rewardFor', [getAddress(beneficiary)]) : null;
    const refuse = (e) => {
      const name = revertOf(MINING_ABI, e);
      // the node did not answer: the solution may still be good, the page and the miner send it again
      if (!name && !contractSaidNo(e)) return httpError(503, 'The network could not be read just now. Try again in a minute.');
      counters.refused++;
      const known = name && REVERTS[name];
      return known ? httpError(known[0], known[1]) : httpError(400, name ? `The mining contract refused the solution (${name}).` : 'The mining contract refused the solution.');
    };
    let gas;
    try {
      gas = BigInt(await rpc('eth_estimateGas', [{ from: relayer.address, to: c.address, data }]));
    } catch (e) {
      throw refuse(e);
    }
    gas = (gas * 13n) / 10n; // the same margin as the key signer
    if (gas > MAX_GAS) {
      counters.refused++;
      throw httpError(400, 'Paying your address uses more gas than the relayer pays for. Mine to a normal wallet address, or submit from your own address.');
    }
    return serial(async () => {
      const [pendingNonce, gasPrice, bal] = await Promise.all([
        rpc('eth_getTransactionCount', [relayer.address, 'pending']),
        rpc('eth_gasPrice'),
        rpc('eth_getBalance', [relayer.address, 'pending']),
      ]);
      if (BigInt(bal) < 10n ** 16n) {
        recentDigests.delete(digest);
        throw httpError(503, 'The relayer is out of gas money. Submit from your own address or try again later.');
      }
      if (BigInt(gasPrice) > MAX_FEE) throw httpError(503, 'Gas costs more than the relayer pays right now. Submit from your own address, or try again later.');
      const who = getAddress(beneficiary);
      const rewardWei = parseEther(String(info.work.reward));
      if (boostBps === 10000 && !(await freeRoom(c, MINING_ABI, who, rewardWei))) {
        recentDigests.delete(digest);
        counters.refused++;
        throw httpError(REVERTS.DailyLimit[0], REVERTS.DailyLimit[1]);
      }
      const n = pickNonce(numh(pendingNonce));
      const tip = 1_000_000_000n;
      const most = BigInt(gasPrice) * 2n + tip;
      const ceil = MAX_FEE > BigInt(gasPrice) + tip ? MAX_FEE : BigInt(gasPrice) + tip;
      let hash;
      try {
        if (relayer.remote) {
          // the signer keeps its own nonce, gas and fee (and checks the fee goes to this relayer)
          hash = await relayer.send({ to: c.address, data });
        } else {
          const raw = await relayer.signTransaction({
            type: 'eip1559', chainId: network.chainId, nonce: n, to: c.address, value: 0n, data,
            gas, maxFeePerGas: most < ceil ? most : ceil, maxPriorityFeePerGas: tip,
          });
          hash = await rpc('eth_sendRawTransaction', [raw]);
        }
      } catch (e) {
        recentDigests.delete(digest);
        nextNonce = null;
        if (revertOf(MINING_ABI, e)) throw refuse(e);
        counters.failed++;
        log(`Mining: sending a solution failed: ${e.message}`);
        throw httpError(502, 'The relayer could not send the transaction. Try again.');
      }
      nextNonce = n + 1;
      sent = true;
      if (boostBps === 10000) freeInflight.set(who, [...(freeInflight.get(who) || []), { hash, amount: rewardWei, at: Date.now() }]);
      if (freeInflight.size > 5000) freeInflight.clear();
      counters.relayed++;
      infoCache = null;
      // reward: what the relay fee is taken from. With a GHAI pool that is the miner's part (the command-line miner counts with it), the
      // whole reward is in split, and arrives is what reaches the address
      if (pays) return { ok: true, txHash: hash, digest, reward: formatEther(pays[1]), boostBps, feeBps: FEE_BPS, split: parts(pays), arrives: formatEther(pays[1] - (pays[1] * BigInt(FEE_BPS)) / 10000n) };
      return { ok: true, txHash: hash, digest, reward: String((Number(info.work.reward) * boostBps) / 10000), boostBps, feeBps: FEE_BPS };
    });
    }
  }

  // GET /mining/board?period=today|all&address=0x…
  function apiBoard(period, address) {
    if (!config() || !points) throw httpError(404, 'There is no leaderboard on this server.');
    return points.board(period === 'today' ? 'today' : 'all', address);
  }
  // POST /mining/convert { address }: mining points into test coins, paid to that address
  async function apiConvert(req) {
    rateLimit(req, 'mining-convert', 20, 60);
    if (!config() || !points) throw httpError(404, 'There are no mining points on this server.');
    const body = await readJson(req);
    return points.convert(body.address, ipKey(clientIp(req)));
  }

  function metrics() {
    // /metrics refreshes the overview in the background (at most once a minute), so OysbioMiningRelayerLow has data even when
    // nobody opens the mining page; this scrape still reports the last reading
    if (config() && (!infoCache || Date.now() - infoCache.at > 60000)) apiInfo().catch((e) => log(`Mining: refresh for metrics failed: ${e.message}`));
    if (!st || !infoCache) return null;
    const b = infoCache.body;
    // Not started yet (mainnet before Network Launch): no work, stats or relayer to report.
    if (b.notStarted || !b.stats) return null;
    return {
      hashrate: b.stats.hashrate, solutions24h: b.stats.solutions24h, miners24h: b.stats.miners24h,
      poolBalance: Number(b.pool.balance), relayerBalance: b.relayer ? Number(b.relayer.balance) : null,
      paused: b.paused ? 1 : 0, syncAge: Math.round((Date.now() - st.at) / 1000), ...counters,
    };
  }

  return { enabled, apiInfo, apiRecent, apiAccount, apiSubmit, apiConvert, apiBoard, metrics, relayer: relayer ? relayer.address : null, _topUpSoon: topUpSoon, _nonce: { pick: pickNonce, set: (v) => { nextNonce = v; }, get: () => nextNonce } };
}

module.exports = { createMining };
