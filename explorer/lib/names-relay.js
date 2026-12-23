'use strict';
// OysBio Names on the explorer server (contracts/src/OysBioNames.sol, contracts/lib/names.mjs, docs/oysbio-names.md).
//
// Free, optional wallet names of 5 to 10 characters ("arnod07"). This server reads the names contract for the explorer,
// the app and the wallet, and runs the gasless relay: the wallet signs an EIP-712 message (and, to register or renew, finds
// a proof of work: more for short names); the relay puts it on the chain from its own account and pays the gas. The relay
// never holds a user's key; the contract checks the signature and the proof of work itself, so the relay cannot register a
// name for anybody else. A registration is two steps (contract 1.2.0, internal security review 24 Dec 2026, NAMES-02):
// first a commitment that hides the name (POST /api/names/commit), then, at least two blocks later, the registration that
// reveals it, so nobody who sees the registration waiting can take the name first. Both count against the limits.
// Since contract 1.3.0 names are ERC-721 tokens: they can be transferred and sold. The first name of a wallet is free (and
// gasless through this relay); each further name costs the contract's fee (1,000 OYS) once, paid by the wallet itself with
// register, never through the relay. Contract 1.4.0: a bought name never expires (expiry type(uint64).max; this server
// answers permanent: true and expiry: null for it) and is never renewed; a free name renews free, one free renewal per
// wallet per period, whichever free name it is.
// Contract 1.5.0 (independent review IR-1..IR-5): a transfer never sets the receiver's primary name; registering is free
// while the wallet has no primary name; the Register signature binds the commitment secret; useNonce voids signatures not
// used yet. The commitment counts against a wallet only with that wallet's off-chain EIP-712 Commit signature
// (Commit(bytes32 commitment,address owner,uint256 deadline), same domain as the contract); without one it counts per
// connection only, within its own smaller daily budget (IR-3). GET /api/names/kind reads a name's kind and expiry live for
// the NFT market's buy page, with the buyer's free renewal date (IR-2).
//
//   GET  /api/names                         contract, settings (proof-of-work bits by name length), relay state and limits
//   GET  /api/names/of?addresses=0x..,0x..  name and expiry of up to 20 addresses (empty name: none; grace: true in grace;
//                                           permanent: true and expiry null for a bought name)
//   GET  /api/names/status?names=a,b        status of up to 12 names (available, active, grace, reserved, lookalike, invalid)
//   GET  /api/names/resolve?name=arnod07    the address of a name (404 when not registered or expired)
//   GET  /api/names/nonce?owner=0x..        the signature counter of an address, for the next signed request
//   GET  /api/names/held?address=0x..       the names an address holds (registered or in grace), its primary name, prices
//   GET  /api/names/history?name=arnod07    registrations, renewals, transfers, primary changes and releases of a name
//   GET  /api/names/kind?name=x&buyer=0x..  live: held, holder, Free/Bought, expiry, end of grace, and for the buyer the
//                                           date its free renewal opens and whether that comes too late (never cached)
//   POST /api/names/commit {owner, commitment, deadline?, sig?, workDay?, workNonce?}   -> { txHash, signed }
//   POST /api/names/relay {action, name, owner, deadline, powNonce, secret, sig}   register | renew | release -> { txHash }
//
// Security review of 23 Dec 2026 (SR-01..SR-16), on the relay side only (the contracts stay as deployed):
//   - reservations use at most NAMES_RELAY_COMMIT_DAILY of the daily budget (default half), so register, renew and
//     release always keep their share; where NAMES_RELAY_COMMIT_BITS is above 0 (Mainnet default 18) a reservation needs
//     the relay's own proof of work keccak256(commitment, owner, chainId, contract, utcDay, nonce) (contracts/lib/names.mjs
//     commitPowHash; the contract does not check it); the same commitment is relayed once a day (SR-10); a connection
//     that leaves 3 reservations unrevealed in a week gets one a day; an IPv6 connection counts per /56 here (SR-01);
//   - a daily cap on the OYS the relay spends (receipts), a lower gas price cap on Mainnet (SR-03);
//   - a renewal of a name the owner received by transfer within the current period is not relayed (SR-04);
//   - every node and signer call of the send queue has a timeout, a job has a deadline, the queue a size (SR-05);
//   - the history comes from an index of the contract's logs in the explorer database (SR-02); per-network defaults with
//     a warning when one is used (SR-09); a connection whose relayed transactions revert gets half its allowance (SR-12).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { encodeFunctionData, decodeFunctionResult, decodeErrorResult, decodeEventLog, encodeEventTopics, parseAbi, keccak256, toHex, formatEther, parseEther, getAddress, recoverTypedDataAddress } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { decryptKeystore, ipKey } = require('./faucet.js');
const { remoteAccount } = require('./signer-client.js');
const { createTtlCache } = require('./ttlcache.js');
const { createGate } = require('./callguard.js');

const ABI = parseAbi([
  'function commit(bytes32 commitment)',
  'function registerFor(string name, address owner, uint256 deadline, uint256 powNonce, bytes32 secret, bytes sig) returns (uint64)',
  'function renewFor(string name, address owner, uint256 deadline, uint256 powNonce, bytes sig) returns (uint64)',
  'function expiryOf(string name) view returns (uint64)',
  'function releaseFor(string name, address owner, uint256 deadline, bytes sig)',
  'function namesOf(address owner, uint256 start, uint256 max) view returns (string[] names, uint64[] expiries, uint256 total)',
  'function registrationFee(address owner) view returns (uint256)',
  'function freeRenewalFrom(address owner) view returns (uint64)',
  'function isPermanent(string name) view returns (bool)',
  'function fee() view returns (uint256)',
  'function feeVault() view returns (address)',
  'function VERSION() view returns (string)',
  'function heldBy(address addr) view returns (string name, uint64 expiry)',
  'function addressOf(string name) view returns (address)',
  'function statusOf(string name) view returns (uint8 status, address owner, uint64 expiry, string conflict)',
  'function nonces(address) view returns (uint256)',
  'function useNonce()',
  'function difficulty() view returns (uint8)',
  'function period() view returns (uint64)',
  'function grace() view returns (uint64)',
  'function commits(bytes32 commitment) view returns (uint64 block, uint64 time)',
  'error InvalidName()', 'error ReservedName()', 'error NameTaken()', 'error LookAlikeTaken()',
  'error WeakProofOfWork()', 'error NotHolder()', 'error NameExpired()', 'error NoName()', 'error BadSignature()',
  'error SignatureExpired()', 'error DeadlineTooFar()', 'error NoCommit()', 'error CommitTooNew()', 'error CommitExpired()',
  'error CommitPending()', 'error WrongPayment(uint256 price)', 'error NotFreeYet(uint64 from)', 'error FeeTransferFailed()',
  'error Permanent()',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
  'event Registered(bytes32 indexed key, string name, address indexed owner, uint64 expiry, uint256 paid)',
  'event Renewed(bytes32 indexed key, string name, address indexed owner, uint64 expiry, uint256 paid)',
  'event Released(bytes32 indexed key, string name, address indexed owner)',
  'event Freed(bytes32 indexed key, string name, address indexed previousOwner)',
  'event PrimarySet(address indexed owner, bytes32 indexed key, string name)',
  'event NonceUsed(address indexed owner, uint256 nonce)',
]);
// the off-chain request of a wallet to have its commitment stored by the relay (contracts/lib/names.mjs, kind 'commit')
const COMMIT_TYPES = { Commit: [{ name: 'commitment', type: 'bytes32' }, { name: 'owner', type: 'address' }, { name: 'deadline', type: 'uint256' }] };
const STATUS = ['invalid', 'reserved', 'available', 'active', 'grace', 'lookalike'];
const PLAIN = {
  InvalidName: 'A name has 5 to 10 characters: a-z and 0-9 only.',
  ReservedName: 'This name is reserved. Pick another one.',
  NameTaken: 'This name is taken. Pick another one.',
  LookAlikeTaken: 'A name that looks the same is taken. Pick another one.',
  WrongPayment: 'This wallet already has a primary name. A further name is bought from the wallet itself; the free relay only takes a first name.',
  NotFreeYet: 'The free renewal of this name is not open yet.',
  FeeTransferFailed: 'The fee could not be paid to the fee vault. Try again later.',
  Permanent: 'This name was bought and never expires; it needs no renewal.',
  WeakProofOfWork: 'The proof of work for this name is not valid. Try again.',
  NotHolder: 'This wallet does not hold that name.',
  NameExpired: 'This name has expired. Register it again.',
  NoName: 'This wallet has no name.',
  BadSignature: 'The signature does not match this wallet. Try again.',
  SignatureExpired: 'The signed request is too old. Try again.',
  DeadlineTooFar: 'The signed request would stay valid for longer than a day. Try again.',
  NoCommit: 'This name was not reserved first. Start again.',
  CommitTooNew: 'The reservation of this name is still too new. Wait a few seconds and try again.',
  CommitExpired: 'The reservation of this name is older than a day. Start again.',
  CommitPending: 'This reservation is already waiting on the chain.',
};
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RE_NAME = /^(?=.{5,10}$)(?!0x)[a-z0-9]+$/; // a-z and 0-9 only (no hyphen since contract 1.3.0)
const DAY = 86400;
const MAX_GAS = 400000n;
// whether a contract VERSION string ("1.5.0") is at least major.minor
const atLeast = (v, maj, min) => {
  const m = /^(\d+)\.(\d+)\./.exec(String(v || ''));
  return !!m && (Number(m[1]) > maj || (Number(m[1]) === maj && Number(m[2]) >= min));
};
const ZERO = /^0x0{40}$/;
// the expiry of a bought name (contract 1.4.0): type(uint64).max, it never expires; anything from 2^63 counts
const PERMANENT_FROM = 2n ** 63n;
const isPermanent = (expiry) => BigInt(expiry) >= PERMANENT_FROM;
// an expiry for JSON: null for a bought name (2^64-1 is not a safe number and not a date), else seconds
const expiryJson = (expiry) => (isPermanent(expiry) ? null : Number(expiry));
// the name as a token id / event key: its characters left-aligned in 32 bytes
const nameKey = (name) => '0x' + Buffer.from(name, 'utf8').toString('hex').padEnd(64, '0');
// proof-of-work bits over the contract's base difficulty by name length (OysBioNames.difficultyOf, NAMES-03)
const EXTRA = { 5: 6, 6: 4, 7: 2 };
const bitsFor = (name, base) => Number(base) + (EXTRA[name.length] || 0);

const looksLikeName = (s) => RE_NAME.test(String(s || '').trim().toLowerCase());

function loadKey(dir, log) {
  try {
    const file = fs.readdirSync(dir).find((f) => f.startsWith('UTC--'));
    if (!file) return null;
    return privateKeyToAccount(decryptKeystore(fs.readFileSync(path.join(dir, file), 'utf8'), fs.readFileSync(path.join(dir, 'password.txt'), 'utf8').trim()));
  } catch (e) {
    if (e.code !== 'ENOENT') log(`Names: the relay key in ${dir} could not be opened (${e.message})`);
    return null;
  }
}

// the proof of work of contracts/lib/names.mjs: keccak256(name, owner, chainId, contract, round, powNonce) with `bits`
// leading zero bits (round 0 to register, the current expiry to renew)
function powOk(name, owner, chainId, contract, powNonce, bits, round = 0n) {
  const hex = (x) => BigInt(x).toString(16).padStart(64, '0');
  const pre = toHex(Buffer.from(name, 'utf8')) + owner.toLowerCase().slice(2) + hex(chainId) + contract.toLowerCase().slice(2) + hex(round) + hex(powNonce);
  return BigInt(keccak256(pre)) >> BigInt(256 - bits) === 0n;
}

// the relay's own proof of work on a reservation (SR-01; contracts/lib/names.mjs commitPowHash): keccak256(abi.encodePacked(
// commitment, owner, chainId, contract, day, nonce)) with `bits` leading zero bits; day is the UTC day number
function commitPowOk(commitment, owner, chainId, contract, day, nonce, bits) {
  if (!bits) return true;
  const hex = (x) => BigInt(x).toString(16).padStart(64, '0');
  const pre = '0x' + commitment.toLowerCase().slice(2) + owner.toLowerCase().slice(2) + hex(chainId) + contract.toLowerCase().slice(2) + hex(day) + hex(nonce);
  return BigInt(keccak256(pre)) >> BigInt(256 - bits) === 0n;
}

// the connection key of the relay: IPv4 as is, IPv6 cut to its first `bits` bits (48 to 64; SR-01: a /64 is too cheap to
// get many of, a tunnel broker gives a /48)
function prefixKey(ip, bits) {
  const k = ipKey(ip);
  if (!k.endsWith('::/64') || bits >= 64) return k;
  let left = bits;
  const g = k.slice(0, -5).split(':').map((x) => {
    const v = parseInt(x || '0', 16);
    const keep = Math.max(0, Math.min(16, left));
    left -= 16;
    return keep === 16 ? v : keep === 0 ? 0 : v & ((0xffff << (16 - keep)) & 0xffff);
  });
  return g.map((v) => v.toString(16)).join(':') + `::/${bits}`;
}

function createNames({ NETWORK, network, ROOT, DATA_DIR, db, rpc, systemContracts, envFor, httpError, rateLimit, readJson, clientIp, log, relayAccount }) {
  // unset or empty: the default; 0 is a value (NAMES_RELAY_UNSIGNED_DAILY=0 refuses all unsigned reservations, NR-2).
  // The defaults differ per network (SR-09): a Mainnet server with a missing or misspelt env line keeps the strict values,
  // and every setting that falls back to its default is named in the log at start.
  const MAIN = !network.testnet;
  const defaulted = [];
  const num = (name, d) => {
    const raw = envFor(name, NETWORK);
    if (raw == null || String(raw).trim() === '') { defaulted.push(`${name}=${d}`); return d; }
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0) return v;
    defaulted.push(`${name}=${d} (not a number: ${String(raw).slice(0, 20)})`);
    return d;
  };
  // a registration is two relayed transactions (commitment and registration)
  const PER_IP = num('NAMES_RELAY_PER_IP', 10);
  // one wallet: commitment, registration, renew and release within a day stay possible, with one retry; more is refused (NAMES-04)
  const PER_OWNER = num('NAMES_RELAY_PER_OWNER', 6);
  const DAILY = num('NAMES_RELAY_DAILY', MAIN ? 300 : 2000);
  // reservations take at most this share of DAILY, so registrations, renewals and releases always keep theirs (SR-01)
  const COMMIT_DAILY = num('NAMES_RELAY_COMMIT_DAILY', Math.floor(DAILY / 2));
  // commitments sent without the owner's Commit signature: counted per connection and within this budget only (IR-3);
  // none on Mainnet unless set (SR-13: the Names page signs; the wallet 0.10.12 sends unsigned ones on Testnet only)
  const UNSIGNED_DAILY = num('NAMES_RELAY_UNSIGNED_DAILY', MAIN ? 0 : 300);
  // the relay's own proof of work on a reservation (SR-01), 0 = none: Testnet stays without one for the released wallet 0.10.12
  const COMMIT_BITS = Math.min(32, Math.floor(num('NAMES_RELAY_COMMIT_BITS', MAIN ? 18 : 0)));
  // an IPv6 connection counts per /56 for the relay (48 to 64)
  const V6_BITS = Math.max(48, Math.min(64, Math.floor(num('NAMES_RELAY_V6_PREFIX', 56))));
  const MIN_BALANCE = parseEther(String(num('NAMES_RELAY_MIN', 0.01)));
  // the gas price the relay pays at most (SR-03: 3 gwei on Mainnet, where the price is about 1 gwei)
  const MAX_GWEI = BigInt(Math.max(1, Math.floor(num('NAMES_RELAY_MAX_GWEI', MAIN ? 3 : 10))));
  // the OYS the relay spends at most in 24 hours (receipts: gasUsed x effectiveGasPrice; estimates until then; SR-03)
  const DAILY_OYS = parseEther(String(num('NAMES_RELAY_DAILY_OYS', MAIN ? 0.25 : 5)));
  // the send queue: at most this many jobs waiting (SR-05)
  const MAX_QUEUE = Math.max(1, Math.floor(num('NAMES_RELAY_MAX_QUEUE', 50)));
  // each node call of the relay (NAMES_RELAY_RPC_MS, 200 to 10,000; only tests lower it), the signer or
  // eth_sendRawTransaction twice that, and a job that waited six times that in the queue is refused before it sends anything
  const RPC_MS = Math.max(200, Math.min(10_000, Number(envFor('NAMES_RELAY_RPC_MS', NETWORK)) || 10_000));
  const SEND_MS = 2 * RPC_MS;
  const JOB_MS = 6 * RPC_MS;
  const relayOff = String(envFor('NAMES_RELAY', NETWORK) || '').toLowerCase() === 'off';
  // with SIGNER_SOCKET and NAMES_RELAY_SIGNER=on the relay key stays in oysbio-keysigner (role names-relay) and is never
  // opened here; its own flag, so pointing the faucet at the signer changes nothing for this relay
  const viaSigner = /^(1|on|true)$/i.test(String(envFor('NAMES_RELAY_SIGNER', NETWORK) || ''));
  const remote = relayOff || relayAccount || !viaSigner ? undefined : remoteAccount({ envFor, NETWORK, role: 'names-relay', chainId: network.chainId, log });
  const relay = relayOff ? null : relayAccount || (remote !== undefined ? remote : loadKey(envFor('NAMES_RELAY_KEY_DIR', NETWORK) || path.join(ROOT, 'keys', NETWORK, 'names-relay'), log));

  let ipHash = (ip) => prefixKey(ip, V6_BITS);
  let Q = null;
  if (relay && db) {
    const saltFile = path.join(DATA_DIR, 'names-salt');
    if (!fs.existsSync(saltFile)) fs.writeFileSync(saltFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    const salt = fs.readFileSync(saltFile, 'utf8').trim();
    ipHash = (ip) => crypto.createHash('sha256').update(salt + '|' + prefixKey(ip, V6_BITS)).digest('hex');
    db.exec(`CREATE TABLE IF NOT EXISTS names_relay (id INTEGER PRIMARY KEY, ip TEXT NOT NULL, owner TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL, tx TEXT);
             CREATE INDEX IF NOT EXISTS names_relay_ip ON names_relay(ip, at);
             CREATE INDEX IF NOT EXISTS names_relay_at ON names_relay(at);
             CREATE INDEX IF NOT EXISTS names_relay_owner ON names_relay(owner, at);`);
    // SR-01/03/10/12: what each relayed transaction cost (wei, the estimate until its receipt), how it ended (1 ok, 0
    // reverted, -1 never mined), the commitment of a reservation, and whether that was revealed (1) or left (0)
    const cols = new Set(db.prepare('PRAGMA table_info(names_relay)').all().map((r) => r.name));
    for (const [col, type] of [['cost', 'TEXT'], ['status', 'INTEGER'], ['ref', 'TEXT'], ['revealed', 'INTEGER'], ['checked', 'INTEGER']]) {
      if (!cols.has(col)) db.exec(`ALTER TABLE names_relay ADD COLUMN ${col} ${type}`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS names_relay_ref ON names_relay(ref, at)');
    Q = {
      byIp: db.prepare('SELECT COUNT(*) AS n, MIN(at) AS first FROM names_relay WHERE ip = ? AND at > ?'),
      day: db.prepare('SELECT COUNT(*) AS n FROM names_relay WHERE at > ?'),
      byOwner: db.prepare('SELECT COUNT(*) AS n FROM names_relay WHERE owner = ? AND at > ?'),
      add: db.prepare('INSERT INTO names_relay (ip, owner, action, at, tx) VALUES (?, ?, ?, ?, ?)'),
      meta: db.prepare('UPDATE names_relay SET cost = ?, ref = ? WHERE id = ?'),
      commits: db.prepare("SELECT COUNT(*) AS n FROM names_relay WHERE action = 'commit' AND at > ?"),
      ipCommits: db.prepare("SELECT COUNT(*) AS n FROM names_relay WHERE ip = ? AND action = 'commit' AND at > ?"),
      unrevealed: db.prepare("SELECT COUNT(*) AS n FROM names_relay WHERE ip = ? AND action = 'commit' AND revealed = 0 AND at > ?"),
      reverted: db.prepare('SELECT COUNT(*) AS n FROM names_relay WHERE ip = ? AND status = 0 AND at > ?'),
      byRef: db.prepare('SELECT COUNT(*) AS n FROM names_relay WHERE ref = ? AND at > ?'),
      costs: db.prepare('SELECT cost FROM names_relay WHERE at > ? AND cost IS NOT NULL'),
      open: db.prepare('SELECT id, tx, at FROM names_relay WHERE status IS NULL AND tx IS NOT NULL AND at < ? AND at > ? ORDER BY at LIMIT 50'),
      settle: db.prepare('UPDATE names_relay SET status = ?, cost = ? WHERE id = ?'),
      toCheck: db.prepare("SELECT id, ref FROM names_relay WHERE action = 'commit' AND status = 1 AND ref IS NOT NULL AND (revealed IS NULL OR revealed = 0) AND at < ? AND at > ? AND (checked IS NULL OR checked < ?) ORDER BY at LIMIT 50"),
      reveal: db.prepare('UPDATE names_relay SET revealed = ?, checked = ? WHERE id = ?'),
    };
  }
  const now = () => Math.floor(Date.now() / 1000);
  // a promise that gives up after ms (SR-05): the queue never waits on a stalled node or signer
  const within = (p, ms, message, extra) => {
    let t;
    const late = new Promise((_, reject) => {
      t = setTimeout(() => reject(Object.assign(httpError(503, message), extra || {})), ms);
      if (t.unref) t.unref();
    });
    return Promise.race([p, late]).finally(() => clearTimeout(t));
  };
  const SLOW = 'The node is slow right now; the free name relay waits. Try again later.';
  const rr = (method, params = []) => within(rpc(method, params, { timeoutMs: RPC_MS }), RPC_MS + 1000, SLOW);

  function contract() {
    const r = systemContracts();
    const c = r && r.contracts && r.contracts.OysBioNames;
    return c && RE_ADDR.test(c.address || '') ? getAddress(c.address) : null;
  }
  const need = () => {
    const c = contract();
    if (!c) throw httpError(404, 'OysBio Names is not on this network yet.');
    return c;
  };
  async function call(to, functionName, args = []) {
    const data = encodeFunctionData({ abi: ABI, functionName, args });
    const out = await rpc('eth_call', [{ to, data }, 'latest'], { timeoutMs: 15_000 });
    return decodeFunctionResult({ abi: ABI, functionName, data: out });
  }

  let settings = null; // { contract, difficulty, period, grace, fee, feeVault, version }
  async function config(c) {
    if (settings && settings.contract === c) return settings;
    const [difficulty, period, grace] = await Promise.all([call(c, 'difficulty'), call(c, 'period'), call(c, 'grace')]);
    // 1.3.0: a fee for further names and paid renewals (an older contract has none)
    const [fee, feeVault, version] = await Promise.all([call(c, 'fee').catch(() => 0n), call(c, 'feeVault').catch(() => null), call(c, 'VERSION').catch(() => '')]);
    settings = { contract: c, difficulty: Number(difficulty), period: Number(period), grace: Number(grace), fee, feeVault: feeVault ? feeVault.toLowerCase() : null, version };
    return settings;
  }
  function deployBlock() {
    const r = systemContracts();
    const b = Number(r && r.contracts && r.contracts.OysBioNames && r.contracts.OysBioNames.block);
    return Number.isInteger(b) && b > 0 ? b : 0;
  }

  // the most recently asked addresses first (an asked entry moves to the back), at most 20,000 (NAMES-08)
  const ofCache = createTtlCache({ ttlMs: 60_000, max: 20_000, lru: true });
  async function nameOf(c, addr) {
    const key = c + addr;
    const hit = ofCache.get(key);
    if (hit !== undefined) return hit;
    const [name, expiry] = await call(c, 'heldBy', [addr]);
    // a bought name never expires (1.4.0)
    if (name && isPermanent(expiry)) return ofCache.set(key, { name, expiry: null, grace: false, permanent: true });
    const exp = Number(expiry);
    // a name in its grace period still shows (its holder can renew it), an expired one after the grace does not
    const v = name && exp + (settings ? settings.grace : 0) > now() ? { name, expiry: exp, grace: exp <= now(), permanent: false } : { name: '', expiry: 0 };
    return ofCache.set(key, v);
  }

  async function apiInfo() {
    const c = contract();
    if (!c) return { available: false, reason: 'OysBio Names is not on this network yet.' };
    const s = await config(c);
    let bal = null;
    if (relay) bal = await balance();
    reconcileSoon();
    return {
      available: true, network: network.name, chainId: network.chainId, contract: c.toLowerCase(),
      difficulty: s.difficulty, difficultyByLength: Object.fromEntries([5, 6, 7, 8, 9, 10].map((n) => [n, bitsFor('x'.repeat(n), s.difficulty)])),
      commit: { minBlocks: 2, maxAgeHours: 24 }, maxDeadlineHours: 24, periodDays: s.period / DAY, graceDays: s.grace / DAY, minLength: 5, maxLength: 10,
      version: s.version, standard: s.fee > 0n ? 'ERC-721' : null, fee: formatEther(s.fee), feeVault: s.feeVault,
      freeNames: atLeast(s.version, 1, 5)
        ? 'A name is free while the wallet has no primary name (names it received do not count until it makes one primary); with a primary name each further name costs the fee once, paid from the wallet itself, and never expires.'
        : 'The first name of a wallet is free; each further name costs the fee once, paid from the wallet itself, and never expires.',
      // 1.5.0: the price depends on the primary name only, a transfer never sets the receiver's primary name, and the
      // Register signature covers the commitment secret (clients add it from this version on)
      priceByPrimary: atLeast(s.version, 1, 5), registerSignsSecret: atLeast(s.version, 1, 5),
      renewals: 'A free name lasts a period and renews free: one free renewal per wallet per period, from the last eighth of it. A bought name never expires: no yearly fee, no renewal.',
      paidNamesPermanent: atLeast(s.version, 1, 4),
      relay: relay ? {
        on: bal >= MIN_BALANCE, address: relay.address.toLowerCase(), balance: formatEther(bal), low: bal < MIN_BALANCE * 5n, perIpPerDay: PER_IP, perWalletPerDay: PER_OWNER, dailyTotal: DAILY, commitsPerDay: COMMIT_DAILY, unsignedCommitsPerDay: UNSIGNED_DAILY, commitSignature: 'Commit(bytes32 commitment,address owner,uint256 deadline)',
        // SR-01: the relay's proof of work on a reservation (bits 0: none); the body carries workDay and workNonce
        commitWork: { bits: COMMIT_BITS, hash: 'keccak256(abi.encodePacked(bytes32 commitment, address owner, uint256 chainId, address contract, uint256 utcDay, uint256 nonce))', utcDay: Math.floor(now() / DAY) },
        maxGwei: Number(MAX_GWEI), dailyOys: formatEther(DAILY_OYS),
      } : { on: false },
    };
  }
  // the relay balance, read at most every 15 seconds (SR-08: GET /api/names is not limited per client)
  let balCache = { at: 0, v: 0n };
  async function balance() {
    if (Date.now() - balCache.at < 15_000) return balCache.v;
    const v = BigInt(await rpc('eth_getBalance', [relay.address, 'latest'], { timeoutMs: RPC_MS }));
    balCache = { at: Date.now(), v };
    return v;
  }

  async function apiOf(params) {
    const c = need();
    await config(c);
    const list = [...new Set(String(params.get('addresses') || params.get('address') || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))];
    // at most 20 a request: each one not in the cache is a call to the node (NAMES-08)
    if (!list.length || list.length > 20 || list.some((a) => !RE_ADDR.test(a))) throw httpError(400, 'Give 1 to 20 addresses (0x and 40 hex characters), separated by commas.');
    const out = {};
    await Promise.all(list.map(async (a) => { out[a] = await nameOf(c, getAddress(a)); }));
    return { names: out };
  }

  async function apiStatus(params) {
    const c = need();
    const list = [...new Set(String(params.get('names') || params.get('name') || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))];
    if (!list.length || list.length > 12 || list.some((n) => n.length > 32)) throw httpError(400, 'Give 1 to 12 names, separated by commas.');
    const out = {};
    await Promise.all(list.map(async (n) => {
      const [status, owner, expiry, conflict] = await call(c, 'statusOf', [n]);
      out[n] = { status: STATUS[Number(status)] || 'invalid', owner: /^0x0{40}$/.test(owner) ? null : owner.toLowerCase(), expiry: expiryJson(expiry), permanent: isPermanent(expiry), conflict: conflict || null };
    }));
    return { names: out };
  }

  // -> { name, address } or null (not a valid name, not registered or expired); used by the search box too
  async function resolve(text) {
    const c = contract();
    const name = String(text || '').trim().toLowerCase();
    if (!c || !RE_NAME.test(name)) return null;
    const a = await call(c, 'addressOf', [name]);
    return /^0x0{40}$/.test(a) ? null : { name, address: a.toLowerCase() };
  }
  async function apiResolve(params) {
    need();
    const name = String(params.get('name') || '').trim().toLowerCase();
    if (!RE_NAME.test(name)) throw httpError(400, 'A name has 5 to 10 characters: a-z and 0-9 only.');
    const r = await resolve(name);
    if (!r) throw httpError(404, `The name ${name} is not registered or has expired.`);
    return r;
  }

  function plainError(e) {
    const data = e && (e.data || (e.cause && e.cause.data));
    if (typeof data === 'string' && /^0x[0-9a-f]{8}/i.test(data)) {
      try {
        const d = decodeErrorResult({ abi: ABI, data });
        if (d.errorName === 'NotFreeYet') {
          const from = Number(d.args[0]);
          return httpError(400, `The free renewal of this name opens on ${new Date(from * 1000).toISOString().slice(0, 10)}.`);
        }
        if (PLAIN[d.errorName]) return httpError(400, PLAIN[d.errorName]);
      } catch { /* not one of ours */ }
    }
    return null;
  }

  // the names an address holds: at most 50 shown, with its primary name, what a further name costs and from when a free
  // name renews free (1.4.0: bought names are permanent and never renewed)
  async function apiHeld(params) {
    const c = need();
    const s = await config(c);
    const a = String(params.get('address') || '').trim();
    if (!RE_ADDR.test(a)) throw httpError(400, 'Give the address (0x and 40 hex characters).');
    const o = getAddress(a);
    const [[names, expiries, total], [primary], regFee, freeFrom] = await Promise.all([
      call(c, 'namesOf', [o, 0n, 50n]), call(c, 'heldBy', [o]), call(c, 'registrationFee', [o]), call(c, 'freeRenewalFrom', [o]),
    ]);
    const t = now();
    return {
      address: a.toLowerCase(), total: Number(total), primary: primary || '',
      names: names.map((n, i) => ({ name: n, expiry: expiryJson(expiries[i]), permanent: isPermanent(expiries[i]), grace: !isPermanent(expiries[i]) && Number(expiries[i]) <= t, primary: n === primary })),
      registrationFee: formatEther(regFee), fee: formatEther(s.fee), freeRenewalFrom: Number(freeFrom),
    };
  }

  // the story of a name from the contract's logs, cached a minute. SR-02 (security review 23 Dec 2026): the logs are
  // indexed once in the explorer database (one cursor for all names; one eth_getLogs per 50,000 blocks, up to 12 blocks
  // behind the head, at most 40 steps per run) and the newest blocks are read live, so a request costs one small
  // eth_getLogs however long the chain gets. /history has its own limit (20 a minute per client) and at most 2 run at once.
  // truncated: true says blocks are missing (the index is still catching up, or more than 200 events). Without a
  // database the logs are read as before (at most 2,000,000 blocks back; truncated: true when the deploy block is older).
  const histCache = createTtlCache({ ttlMs: 60_000, max: 2_000, lru: true });
  const HIST_STEP = 50_000;
  const HIST_MAX_STEPS = 40;
  const CONFIRM = 12;
  const histGate = createGate(2, 50, 15_000, 'The name history is busy. Try again in a few seconds.');
  const topicOf = (ev) => encodeEventTopics({ abi: ABI, eventName: ev })[0].toLowerCase();
  // the topic that carries the name key, per event
  const KEYED = { Registered: 1, Renewed: 1, Released: 1, Freed: 1, Transfer: 3, PrimarySet: 2 };
  const TOPIC_EVENT = Object.fromEntries(Object.keys(KEYED).map((ev) => [topicOf(ev), ev]));
  const TOPICS = [Object.keys(TOPIC_EVENT)];
  const logKey = (l) => {
    const ev = l && l.topics && TOPIC_EVENT[String(l.topics[0] || '').toLowerCase()];
    const k = ev ? l.topics[KEYED[ev]] : null;
    return k ? String(k).toLowerCase() : null;
  };
  let L = null;
  if (db) {
    db.exec(`CREATE TABLE IF NOT EXISTS names_log (contract TEXT NOT NULL, block INTEGER NOT NULL, idx INTEGER NOT NULL, key TEXT NOT NULL, tx TEXT, topics TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (contract, block, idx));
             CREATE INDEX IF NOT EXISTS names_log_key ON names_log(contract, key, block);
             CREATE TABLE IF NOT EXISTS names_log_cursor (contract TEXT PRIMARY KEY, block INTEGER NOT NULL);`);
    L = {
      cursor: db.prepare('SELECT block FROM names_log_cursor WHERE contract = ?'),
      setCursor: db.prepare('INSERT INTO names_log_cursor (contract, block) VALUES (?, ?) ON CONFLICT(contract) DO UPDATE SET block = excluded.block'),
      add: db.prepare('INSERT OR IGNORE INTO names_log (contract, block, idx, key, tx, topics, data) VALUES (?, ?, ?, ?, ?, ?, ?)'),
      byKey: db.prepare('SELECT block, idx, tx, topics, data FROM names_log WHERE contract = ? AND key = ? ORDER BY block DESC, idx DESC LIMIT 1000'),
    };
  }
  const getLogs = (c, from, to) => rpc('eth_getLogs', [{ address: c, fromBlock: toHex(from), toBlock: toHex(to), topics: TOPICS }], { timeoutMs: 30_000 });
  // brings the index up to `latest` - CONFIRM (one run at a time); -> the last indexed block
  let filling = null;
  function fill(c, latest) {
    if (!filling) filling = fillRun(c, latest).finally(() => { filling = null; });
    return filling;
  }
  async function fillRun(c, latest) {
    const ck = c.toLowerCase();
    const row = L.cursor.get(ck);
    let cur = row ? Number(row.block) : Math.max(0, deployBlock() - 1);
    const safe = latest - CONFIRM;
    for (let i = 0; i < HIST_MAX_STEPS && cur < safe; i++) {
      const to = Math.min(safe, cur + HIST_STEP);
      const logs = (await getLogs(c, cur + 1, to)) || [];
      for (const l of logs) {
        const k = logKey(l);
        if (k) L.add.run(ck, Number(BigInt(l.blockNumber)), Number(BigInt(l.logIndex)), k, l.transactionHash || null, JSON.stringify(l.topics), l.data || '0x');
      }
      L.setCursor.run(ck, to);
      cur = to;
    }
    return cur;
  }
  // the logs of one name: { logs, from, indexed, truncated }
  async function logsOf(c, key, latest) {
    if (L) {
      // a node error while the index catches up keeps what is indexed; the answer then says truncated
      let cur;
      try {
        cur = await fill(c, latest);
      } catch {
        const row = L.cursor.get(c.toLowerCase());
        cur = row ? Number(row.block) : Math.max(0, deployBlock() - 1);
      }
      const stored = L.byKey.all(c.toLowerCase(), key).map((r) => ({ blockNumber: r.block, logIndex: r.idx, transactionHash: r.tx, topics: JSON.parse(r.topics), data: r.data }));
      // the blocks after the index, read live (when the index is far behind: the newest 50,000 only, and truncated)
      const from = Math.max(cur + 1, latest - HIST_STEP + 1);
      const tail = from <= latest ? ((await getLogs(c, from, latest)) || []).filter((l) => logKey(l) === key) : [];
      return { logs: [...stored, ...tail], from: deployBlock(), indexed: true, truncated: from > cur + 1 };
    }
    const from = Math.max(deployBlock(), latest - HIST_STEP * HIST_MAX_STEPS);
    const t = (ev) => encodeEventTopics({ abi: ABI, eventName: ev })[0];
    const queries = [
      [[t('Registered'), t('Renewed'), t('Released'), t('Freed')], key],
      [t('Transfer'), null, null, key],
      [t('PrimarySet'), null, key],
    ];
    const logs = [];
    for (let b = from; b <= latest; b += HIST_STEP) {
      const to = Math.min(latest, b + HIST_STEP - 1);
      const parts = await Promise.all(queries.map((topics) => rpc('eth_getLogs', [{ address: c, fromBlock: toHex(b), toBlock: toHex(to), topics }], { timeoutMs: 30_000 })));
      for (const p of parts) logs.push(...(p || []));
    }
    return { logs, from, indexed: false, truncated: from > deployBlock() };
  }
  // logs -> events, newest first
  function decodeHistory(logs) {
    const events = [];
    for (const l of logs) {
      let d;
      try { d = decodeEventLog({ abi: ABI, data: l.data, topics: l.topics }); } catch { continue; }
      const a = d.args;
      const e = { event: d.eventName, block: Number(BigInt(l.blockNumber)), logIndex: Number(BigInt(l.logIndex)), tx: l.transactionHash };
      if (d.eventName === 'Transfer') {
        // a mint and a burn come with Registered / Released / Freed: only real transfers are listed
        if (ZERO.test(a.from) || ZERO.test(a.to)) continue;
        Object.assign(e, { from: a.from.toLowerCase(), to: a.to.toLowerCase() });
      } else if (d.eventName === 'Registered' || d.eventName === 'Renewed') {
        Object.assign(e, { owner: a.owner.toLowerCase(), expiry: expiryJson(a.expiry), permanent: isPermanent(a.expiry), paid: formatEther(a.paid) });
      } else if (d.eventName === 'PrimarySet') {
        Object.assign(e, { owner: a.owner.toLowerCase() });
      } else if (d.eventName === 'Released' || d.eventName === 'Freed') {
        Object.assign(e, { owner: (a.owner || a.previousOwner).toLowerCase() });
      } else continue;
      events.push(e);
    }
    events.sort((x, y) => y.block - x.block || y.logIndex - x.logIndex);
    return events;
  }
  async function apiHistory(params) {
    const c = need();
    const name = String(params.get('name') || '').trim().toLowerCase();
    if (!RE_NAME.test(name)) throw httpError(400, PLAIN.InvalidName);
    const hit = histCache.get(c + name);
    if (hit !== undefined) return hit;
    await histGate.enter();
    try {
      const latest = Number(BigInt(await rpc('eth_blockNumber', [], { timeoutMs: RPC_MS })));
      const r = await logsOf(c, nameKey(name), latest);
      const events = decodeHistory(r.logs);
      return histCache.set(c + name, { name, fromBlock: r.from, toBlock: latest, events: events.slice(0, 200), indexed: r.indexed, truncated: r.truncated || events.length > 200 });
    } catch (e) {
      throw e && e.status ? e : httpError(503, 'The name history cannot be read right now. Try again in a minute.');
    } finally {
      histGate.leave();
    }
  }
  // SR-04: whether `owner` received `name` by a transfer within the name's current period (expiry - period .. now); the
  // relay does not renew such a name for free (the owner can renew it itself and pay its own gas)
  async function receivedThisPeriod(c, name, owner, expiry, period) {
    const latest = Number(BigInt(await rr('eth_blockNumber')));
    const r = await logsOf(c, nameKey(name), latest);
    const last = decodeHistory(r.logs).find((e) => e.event === 'Transfer' && e.to === owner.toLowerCase());
    if (!last) return false;
    const b = await rr('eth_getBlockByNumber', [toHex(last.block), false]);
    return Number(BigInt(b.timestamp)) > Number(expiry) - Number(period);
  }

  // the last relayed transaction of each wallet while it may still be pending: a second signed request of the same wallet
  // waits for it, so two requests signed with one nonce never both reach the chain (the second would fail there and the
  // relay would pay for it; internal security review 24 Dec 2026, NAMES-04)
  const inFlight = new Map();
  const IN_FLIGHT_SEC = 180;
  async function stillPending(owner) {
    const f = inFlight.get(owner);
    if (!f) return false;
    if (f.at < now() - IN_FLIGHT_SEC) { inFlight.delete(owner); return false; }
    // SR-05: within the send queue every node call has a time limit; no answer counts as still pending
    const rc = await rr('eth_getTransactionReceipt', [f.tx]).catch(() => null);
    if (rc) { inFlight.delete(owner); return false; }
    return true;
  }

  let chain = Promise.resolve();
  const serial = (fn) => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  };

  // the limits and the sending of one relayed transaction, for the commitment and for the signed actions alike. With
  // signed false (a commitment without the owner's Commit signature, IR-3) the owner is not counted, not locked and not
  // stored (owner ''), so nobody can use up another wallet's limit with commitments it never asked for: such requests
  // count per connection and against UNSIGNED_DAILY (and DAILY) only. `ref` is the commitment of a reservation (SR-10).
  let queued = 0;
  const BUSY = 'The free name relay is busy. Try again in a minute.';
  const LATE = 'The free name relay did not hear back in time. Look at the name in a minute before you try again.';
  const spent = (since) => {
    let s = 0n;
    for (const r of Q.costs.all(since)) { try { s += BigInt(r.cost); } catch { /* not a number */ } }
    return s;
  };
  async function relayTx(req, owner, action, data, label, signed = true, ref = null) {
    const ip = ipHash(clientIp(req));
    const who = signed ? owner.toLowerCase() : '';
    const checkLimits = () => {
      const day = now() - DAY;
      // a connection whose relayed transactions reverted twice in a day gets half its allowance (SR-12)
      const perIp = Q.reverted.get(ip, day).n >= 2 ? Math.max(1, Math.floor(PER_IP / 2)) : PER_IP;
      const r = Q.byIp.get(ip, day);
      if (r.n >= perIp) throw httpError(429, `This connection (IP address) used the free name relay ${perIp} times in the last 24 hours. Try again later.`);
      if (signed && Q.byOwner.get(who, day).n >= PER_OWNER) throw httpError(429, `This wallet used the free name relay ${PER_OWNER} times in the last 24 hours. Try again later.`);
      if (!signed && Q.byOwner.get('', day).n >= UNSIGNED_DAILY) throw httpError(503, 'The free name relay takes no more unsigned reservations today. Sign the reservation with the wallet, or try again tomorrow.');
      if (Q.day.get(day).n >= DAILY) throw httpError(503, 'The free name relay reached its daily limit. Try again tomorrow.');
      if (action === 'commit') {
        // reservations never take the share of registrations, renewals and releases (SR-01)
        if (Q.commits.get(day).n >= COMMIT_DAILY) throw httpError(503, 'The free name relay takes no more reservations today; names already reserved can still be registered. Try again tomorrow.');
        if (Q.unrevealed.get(ip, now() - 7 * DAY).n >= 3 && Q.ipCommits.get(ip, day).n >= 1) throw httpError(429, 'This connection left several reservations unused this week, so it gets one reservation a day. Try again tomorrow.');
        if (ref && Q.byRef.get(ref, day).n > 0) throw httpError(409, 'This reservation was already sent in the last 24 hours. Start again.');
      }
      if (spent(day) >= DAILY_OYS) throw httpError(503, 'The free name relay used its gas budget for today. Try again tomorrow.');
    };
    checkLimits();
    const c = need();
    const o = getAddress(owner);
    if (queued >= MAX_QUEUE) throw httpError(503, BUSY);
    queued++;
    const until = Date.now() + JOB_MS;
    reconcileSoon();
    return serial(async () => {
      try {
        if (Date.now() > until) throw httpError(503, BUSY);
        checkLimits();
        if (signed && await stillPending(who)) throw httpError(429, 'The last request of this wallet is still on its way. Wait for it, then try again.');
        let gas;
        try {
          // against the pending state: a request that only works before one still waiting in the pool is refused here
          gas = BigInt(await rr('eth_estimateGas', [{ from: relay.address, to: c, data }, 'pending']));
        } catch (e) {
          if (e && e.status === 503) throw e;
          throw plainError(e) || httpError(400, 'The chain refused this request. Check the name and try again.');
        }
        if (gas > MAX_GAS) throw httpError(400, 'This request needs more gas than the relay pays.');
        const [nonce, price, bal] = await Promise.all([
          rr('eth_getTransactionCount', [relay.address, 'pending']),
          rr('eth_gasPrice'),
          rr('eth_getBalance', [relay.address, 'pending']),
        ]);
        const tip = 1_000_000_000n;
        const cap = MAX_GWEI * 1_000_000_000n;
        // SR-03: the price itself above the cap waits; the fee offered is twice the price and the tip, never above the cap
        if (BigInt(price) > cap) throw httpError(503, 'Gas is expensive right now; the free name relay waits. Try again later.');
        const maxFee = BigInt(price) * 2n + tip < cap ? BigInt(price) * 2n + tip : cap;
        if (BigInt(bal) < MIN_BALANCE) throw httpError(503, 'The free name relay has no gas right now. Try again later.');
        const gasLimit = (gas * 12n) / 10n;
        const cost = gasLimit * maxFee; // the most it can cost; the receipt replaces it (reconcile)
        if (spent(now() - DAY) + cost > DAILY_OYS) throw httpError(503, 'The free name relay used its gas budget for today. Try again tomorrow.');
        if (Date.now() > until) throw httpError(503, BUSY);
        let txHash;
        try {
          // the signer picks gas, fee and nonce itself (within its own caps); its refusal is a busy relay here
          txHash = relay.remote ? await within(relay.send({ to: c, data }).catch((e) => { throw e.signer && e.signer !== 'rpc' ? httpError(503, BUSY) : e; }), SEND_MS, LATE, { late: true })
            : await within(rpc('eth_sendRawTransaction', [await relay.signTransaction({
              type: 'eip1559', chainId: network.chainId, nonce: Number(BigInt(nonce)), to: c, value: 0n, data,
              gas: gasLimit, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip,
            })], { timeoutMs: SEND_MS }), SEND_MS + 1000, LATE, { late: true });
        } catch (e) {
          // no answer in time: it may still reach the chain, so it counts (without a hash)
          if (e && e.late) Q.meta.run(cost.toString(), ref, Q.add.run(ip, who, action, now(), null).lastInsertRowid);
          throw e;
        }
        const ins = Q.add.run(ip, who, action, now(), txHash);
        Q.meta.run(cost.toString(), ref, ins.lastInsertRowid);
        if (signed) {
          inFlight.set(who, { tx: txHash, at: now() });
          if (inFlight.size > 5000) for (const [k, v] of inFlight) if (v.at < now() - IN_FLIGHT_SEC) inFlight.delete(k);
        }
        ofCache.delete(c + o);
        log(`Names relay: ${label}${signed ? '' : ' (unsigned)'} for ${owner.toLowerCase()} (${txHash})`);
        return txHash;
      } finally {
        queued--;
      }
    });
  }

  // in the background, at most every 30 seconds: the real cost and the end of each relayed transaction (receipt), and
  // whether reservations older than an hour were revealed (the contract deletes a commitment when it is revealed). A node
  // that does not answer is asked again next time.
  let lastReconcile = 0;
  let reconciling = null;
  function reconcileSoon() {
    if (!Q || reconciling || Date.now() - lastReconcile < 30_000) return;
    lastReconcile = Date.now();
    reconciling = reconcile().catch(() => {}).finally(() => { reconciling = null; });
  }
  async function reconcile() {
    for (const r of Q.open.all(now() - 15, now() - 2 * DAY)) {
      const rc = await rr('eth_getTransactionReceipt', [r.tx]).catch(() => undefined);
      if (rc === undefined) return;
      if (rc) Q.settle.run(rc.status === '0x1' ? 1 : 0, (BigInt(rc.gasUsed || 0) * BigInt(rc.effectiveGasPrice || 0)).toString(), r.id);
      else if (r.at < now() - 3600) Q.settle.run(-1, '0', r.id); // never mined: it cost nothing
    }
    const c = contract();
    if (!c) return;
    for (const r of Q.toCheck.all(now() - 3600, now() - 26 * 3600, now() - 1800)) {
      const [block] = await call(c, 'commits', [r.ref]);
      Q.reveal.run(BigInt(block) === 0n ? 1 : 0, now(), r.id);
    }
  }

  // whether `sig` is the owner's EIP-712 Commit signature over this commitment with a deadline in the next 24 hours
  async function commitSigned(c, owner, commitment, deadlineIn, sigIn) {
    const sig = String(sigIn || '');
    const deadline = Number(deadlineIn);
    if (!/^0x[0-9a-fA-F]{130}$/.test(sig) || !Number.isInteger(deadline) || deadline <= now() || deadline > now() + DAY) return false;
    try {
      const signer = await recoverTypedDataAddress({
        domain: { name: 'OysBio Names', version: '1', chainId: Number(network.chainId), verifyingContract: c },
        types: COMMIT_TYPES, primaryType: 'Commit',
        message: { commitment, owner: getAddress(owner), deadline: BigInt(deadline) },
        signature: sig,
      });
      return signer.toLowerCase() === owner.toLowerCase();
    } catch {
      return false;
    }
  }

  // step one of a registration: the commitment (it hides the name; the wallet keeps the secret). It counts against the
  // wallet only with the wallet's Commit signature (deadline, sig); without one, or with one that does not match, it
  // counts per connection only (IR-3)
  async function apiCommit(req) {
    const c = need();
    if (!relay || !Q) throw httpError(503, 'The free name relay is not set up on this server.');
    rateLimit(req, 'names-relay', 20, 3600);
    const body = await readJson(req);
    const owner = String(body.owner || '').trim();
    if (!RE_ADDR.test(owner)) throw httpError(400, 'Give the wallet address (0x and 40 hex characters).');
    const commitment = String(body.commitment || '').trim().toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(commitment)) throw httpError(400, 'Give the commitment (0x and 64 hex characters).');
    // SR-01: the relay's own proof of work on the reservation, for this UTC day (yesterday and tomorrow too, for clocks)
    if (COMMIT_BITS) {
      const day = Number(body.workDay);
      const today = Math.floor(now() / DAY);
      const wn = String(body.workNonce ?? '');
      if (!Number.isInteger(day) || day < today - 1 || day > today + 1 || !/^\d{1,78}$/.test(wn) || BigInt(wn) >= 2n ** 256n
        || !commitPowOk(commitment, owner, network.chainId, c, day, BigInt(wn), COMMIT_BITS)) {
        throw httpError(400, `This reservation needs the relay's proof of work (${COMMIT_BITS} bits, relay.commitWork in GET /api/names). Update the page or the wallet and try again.`);
      }
    }
    const signed = await commitSigned(c, owner, commitment, body.deadline, body.sig);
    const data = encodeFunctionData({ abi: ABI, functionName: 'commit', args: [commitment] });
    const txHash = await relayTx(req, owner, 'commit', data, 'commit', signed, commitment);
    return { ok: true, action: 'commit', owner: owner.toLowerCase(), signed, txHash };
  }

  // the kind and expiry of a name and what they mean for a buyer, read live (no cache): the NFT market's buy page shows
  // them before a sale and reads them again right before it sends the purchase (IR-2)
  async function apiKind(params) {
    const c = need();
    const s = await config(c);
    const name = String(params.get('name') || '').trim().toLowerCase();
    if (!RE_NAME.test(name)) throw httpError(400, PLAIN.InvalidName);
    const buyerIn = String(params.get('buyer') || '').trim();
    if (buyerIn && !RE_ADDR.test(buyerIn)) throw httpError(400, 'Give the buyer address (0x and 40 hex characters).');
    const [status, owner, expiry] = await call(c, 'statusOf', [name]);
    const st = STATUS[Number(status)] || 'invalid';
    const held = st === 'active' || st === 'grace';
    const t = now();
    const out = {
      name, contract: c.toLowerCase(), tokenId: BigInt(nameKey(name)).toString(), status: st, held,
      owner: held ? owner.toLowerCase() : null,
      kind: held ? (isPermanent(expiry) ? 'Bought' : 'Free') : null,
      permanent: held && isPermanent(expiry),
      expiry: held ? expiryJson(expiry) : null,
      graceEnds: held && !isPermanent(expiry) ? Number(expiry) + s.grace : null,
      at: t,
    };
    if (buyerIn) {
      const from = Number(await call(c, 'freeRenewalFrom', [getAddress(buyerIn)]));
      const b = { address: buyerIn.toLowerCase(), freeRenewalFrom: from, renewOpensAt: Math.max(from, t) };
      if (out.kind === 'Free') {
        // in time: before the name stops resolving; late: only in grace (it does not resolve meanwhile); lost: after grace
        b.renewal = b.renewOpensAt < out.expiry ? 'in-time' : b.renewOpensAt < out.graceEnds ? 'late' : 'lost';
      } else b.renewal = out.kind === 'Bought' ? 'never-needed' : null;
      out.buyer = b;
    }
    return out;
  }

  async function apiRelay(req) {
    const c = need();
    if (!relay || !Q) throw httpError(503, 'The free name relay is not set up on this server.');
    rateLimit(req, 'names-relay', 20, 3600);
    const body = await readJson(req);
    const action = String(body.action || '');
    if (!['register', 'renew', 'release'].includes(action)) throw httpError(400, 'Action must be register, renew or release.');
    const owner = String(body.owner || '').trim();
    if (!RE_ADDR.test(owner)) throw httpError(400, 'Give the wallet address (0x and 40 hex characters).');
    const name = String(body.name || '').trim().toLowerCase();
    if (!RE_NAME.test(name)) throw httpError(400, PLAIN.InvalidName);
    const deadline = Number(body.deadline);
    if (!Number.isInteger(deadline) || deadline <= now() || deadline > now() + DAY) throw httpError(400, 'The signed request must expire within 24 hours.');
    const sig = String(body.sig || '');
    if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw httpError(400, 'Give the 65-byte signature.');
    let powNonce = 0n;
    let secret = null;
    if (action !== 'release') {
      if (!/^\d{1,78}$/.test(String(body.powNonce ?? ''))) throw httpError(400, 'Give the proof-of-work number.');
      powNonce = BigInt(body.powNonce);
      // SR-07: a number of 2^256 or more is no uint256 (it would end as a 500 when encoded)
      if (powNonce >= 2n ** 256n) throw httpError(400, 'The proof-of-work number is too large.');
      const s = await config(c);
      // a renewal's work is bound to the current expiry; a name that is not held fails in the simulation below
      const round = action === 'renew' ? await call(c, 'expiryOf', [name]) : 0n;
      // a bought name never expires: nothing to renew (1.4.0), refused before any gas is spent
      if (action === 'renew' && isPermanent(round)) throw httpError(400, PLAIN.Permanent);
      if ((action === 'register' || round > 0n) && !powOk(name, owner, network.chainId, c, powNonce, bitsFor(name, s.difficulty), round)) throw httpError(400, PLAIN.WeakProofOfWork);
      // SR-04: a name that came to this wallet by a transfer in its current period is not renewed for free by the relay
      // (otherwise names moved to a fresh address before each expiry would be kept for ever at the relay's cost)
      if (action === 'renew' && round > 0n) {
        let recent;
        try {
          recent = await receivedThisPeriod(c, name, owner, round, s.period);
        } catch (e) {
          throw e && e.status === 503 ? e : httpError(503, 'The free name relay cannot check this name right now. Try again later.');
        }
        if (recent) throw httpError(409, 'This name came to this wallet by a transfer in its current period, so the free relay does not renew it. Renew it from the wallet itself (the wallet pays the gas).');
      }
    }
    if (action === 'register') {
      secret = String(body.secret || '');
      if (!/^0x[0-9a-fA-F]{64}$/.test(secret)) throw httpError(400, 'Give the secret of the reservation (0x and 64 hex characters).');
    }
    const o = getAddress(owner);
    const data = action === 'register' ? encodeFunctionData({ abi: ABI, functionName: 'registerFor', args: [name, o, BigInt(deadline), powNonce, secret, sig] })
      : action === 'renew' ? encodeFunctionData({ abi: ABI, functionName: 'renewFor', args: [name, o, BigInt(deadline), powNonce, sig] })
        : encodeFunctionData({ abi: ABI, functionName: 'releaseFor', args: [name, o, BigInt(deadline), sig] });
    const txHash = await relayTx(req, owner, action, data, `${action} ${name}`);
    histCache.delete(c + name);
    return { ok: true, action, name, owner: owner.toLowerCase(), txHash };
  }

  async function apiNonce(params) {
    const c = need();
    const owner = String(params.get('owner') || '').trim();
    if (!RE_ADDR.test(owner)) throw httpError(400, 'Give the wallet address (0x and 40 hex characters).');
    return { owner: owner.toLowerCase(), nonce: String(await call(c, 'nonces', [getAddress(owner)])) };
  }

  async function get(p, params, req = null) {
    if (req && p !== '' && p !== '/') rateLimit(req, 'names-read', 240, 60);
    // SR-02: the history has its own, smaller limit
    if (req && p === '/history') rateLimit(req, 'names-history', 20, 60);
    if (p === '' || p === '/') return apiInfo();
    if (p === '/of') return apiOf(params);
    if (p === '/status') return apiStatus(params);
    if (p === '/resolve') return apiResolve(params);
    if (p === '/nonce') return apiNonce(params);
    if (p === '/held') return apiHeld(params);
    if (p === '/history') return apiHistory(params);
    if (p === '/kind') return apiKind(params);
    throw httpError(404, 'Unknown endpoint');
  }

  if (relay) {
    log(`Names relay on: ${relay.address}, ${PER_IP} per IP, ${PER_OWNER} per wallet, ${DAILY} in all per day (${COMMIT_DAILY} reservations, ${UNSIGNED_DAILY} unsigned), reservation work ${COMMIT_BITS} bits, at most ${MAX_GWEI} gwei and ${formatEther(DAILY_OYS)} OYS a day, IPv6 per /${V6_BITS}`);
    // SR-09: a missing or misspelt env line is visible
    if (defaulted.length) log(`Names relay: WARNING, defaults in use for ${NETWORK}: ${defaulted.join(', ')}`);
  }
  // reconcile: run by itself at most every 30 s; returned for the tests
  return { get, apiRelay, apiCommit, apiInfo, resolve, looksLikeName, reconcile: () => (Q ? reconcile() : Promise.resolve()), address: relay ? relay.address : null };
}

module.exports = { createNames, looksLikeName, powOk, bitsFor, commitPowOk, prefixKey };
