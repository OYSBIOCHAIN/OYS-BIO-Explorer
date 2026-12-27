'use strict';
// OysBio Names on the explorer server (contracts/src/OysBioNames.sol, contracts/lib/names.mjs, docs/oysbio-names.md).
//
// Free, optional wallet names of 5 to 10 characters ("yourname"). This server reads the names contract for the explorer,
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
//   GET  /api/names/resolve?name=yourname    the address of a name (404 when not registered or expired)
//   GET  /api/names/nonce?owner=0x..        the signature counter of an address, for the next signed request
//   GET  /api/names/held?address=0x..       the names an address holds (registered or in grace), its primary name, prices
//   GET  /api/names/history?name=yourname    registrations, renewals, transfers, primary changes and releases of a name
//   GET  /api/names/kind?name=x&buyer=0x..  live: held, holder, Free/Bought, expiry, end of grace, and for the buyer the
//                                           date its free renewal opens and whether that comes too late (never cached)
//   POST /api/names/commit {owner, commitment, deadline?, sig?, workDay?, workNonce?}   -> { txHash, signed }
//   POST /api/names/relay {action, name, owner, deadline, powNonce, secret, sig}   register | renew | release -> { txHash }
//
// Security review of 23 Dec 2026 (SR-01..SR-16), on the relay side only (the contracts stay as deployed):
//   - reservations use at most NAMES_RELAY_COMMIT_DAILY of the daily budget (default half), so register, renew and
//     release always keep their share; where NAMES_RELAY_COMMIT_BITS is above 0 (Mainnet default 18) a reservation needs
//     the relay's own proof of work keccak256(commitment, owner, chainId, contract, utcDay, nonce) (contracts/lib/names.mjs
//     commitPowHash; the contract does not check it); the same commitment is relayed once in 72 hours (SR-10, 1213); a
//     connection that leaves 3 reservations unrevealed in a week gets one a day; an IPv6 connection counts per /56 here
//     (SR-01);
//   - a daily cap on the OYS the relay spends (receipts), a lower gas price cap on Mainnet (SR-03);
//   - a renewal of a name the owner received by transfer within the current period is not relayed (SR-04);
//   - every node and signer call of the send queue has a timeout, a job has a deadline, the queue a size (SR-05);
//   - the history comes from an index of the contract's logs in the explorer database (SR-02); per-network defaults with
//     a warning when one is used (SR-09); a connection whose relayed transactions revert gets half its allowance (SR-12).
//
// Round 3 of 24 Dec 2026 (OYS-1158, 1159, 1161, 1171, 1175, 1188), relay and read side only:
//   - GET /api/names/resolve also answers `lookalikes` (other held names that look almost the same: nn/m, uu/w, 9/g/q,
//     6/b, 2/z, 7/t, j/i, explorer/lib/names-lookalike.js) and `holder` (since when the current holder has the name, the
//     holder before, and `recent` when it changed hands in the last 90 days), so every send screen can warn (1158, 1159);
//   - one gasless registration per wallet (NAMES_RELAY_ONE_FREE, Mainnet default on): a wallet that registered, sent
//     away or released a name before registers again from the wallet itself (still free of the fee, it pays the gas);
//     GET /api/names/held says relayFree (1161, 1171, 1175 a);
//   - relayed registrations per connection per 7 days (NAMES_RELAY_REG_WEEK_PER_IP, Mainnet 3) and per day
//     (NAMES_RELAY_REG_DAILY, Mainnet 100); 0 switches either off (1161);
//   - GET /api/names/held reads past stale entries until 50 held names are found (1175 b);
//   - a relayed transaction that reverts counts at once (its receipt is read when the next request comes); a wallet with
//     2 reverted relayed transactions in 24 hours and a connection with 3 are paused for a day; only one relayed request
//     per name is on its way at a time (1188).
//
// Contract 1.6.0 (OYS-1172, OYS-1180, owner approval 24 Dec 2026): a free name renews free only for the address that
// registered it (registrant(key)); the relay checks that before any gas (409 for another holder, which keeps the name with
// makePermanent from the wallet itself: exactly the fee, once, never through the relay); GET /api/names/held gives each
// name its registrant and GET /api/names/kind gives the registrant, mintBlock and what a buyer has to do to keep a free name.
// The constructor copied the names of the earlier registry: each copy logs Registered (indexed here) and Seeded (not
// indexed: the Registered log of the same copy already carries the name) in the deploy block, so the index backfills from
// the block in contracts.json minus one.
//
// Round 4 of 24 Dec 2026 (OYS-1204, 1205, 1212, 1213), relay and read side only:
//   - a relayed transaction that reverts because what it asked for is already on the chain (somebody copied it from the
//     pool and sent it first, or the wallet did it itself) is no failure of the wallet or the connection: after a revert
//     the relay looks for the Committed (same commitment), Registered, Renewed or Released log (same name and owner)
//     between the block it sent in and the block of the revert; found: status 2, not counted as a revert (1204);
//   - GET /api/names/held keeps each address's answer 30 seconds (at most 5,000 addresses). An answer is used only while
//     no names log since the block it was read at names that address (one shared eth_getLogs of the new blocks for all
//     requests; a gap of more than 500 blocks or a failed read empties the cache); a request that has to be read anew
//     counts against 30 a minute per connection on top of the 240 of all name look-ups (1205);
//   - "had a name before" matches the exact topic positions in SQL, with no row limit before the match (1212);
//   - the same reservation is relayed once in 72 hours, the whole time its proof of work is accepted (1213).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { encodeFunctionData, decodeFunctionResult, decodeErrorResult, decodeEventLog, encodeEventTopics, parseAbi, keccak256, toHex, formatEther, parseEther, getAddress, recoverTypedDataAddress } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { decryptKeystore, ipKey } = require('./faucet.js');
const { remoteAccount } = require('./signer-client.js');
const { createTtlCache } = require('./ttlcache.js');
const { createGate } = require('./callguard.js');
const { nameOfKey, lookalikesOf } = require('./names-lookalike.js');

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
  // 1.6.0
  'function makePermanent(string name) payable',
  'function registrant(bytes32 key) view returns (address)',
  'function mintBlock(bytes32 key) view returns (uint64)',
  'error InvalidName()', 'error ReservedName()', 'error NameTaken()', 'error LookAlikeTaken()',
  'error WeakProofOfWork()', 'error NotHolder()', 'error NameExpired()', 'error NoName()', 'error BadSignature()',
  'error SignatureExpired()', 'error DeadlineTooFar()', 'error NoCommit()', 'error CommitTooNew()', 'error CommitExpired()',
  'error CommitPending()', 'error WrongPayment(uint256 price)', 'error NotFreeYet(uint64 from)', 'error FeeTransferFailed()',
  'error Permanent()', 'error RemintSameBlock()', 'error NotRegistrant()', 'error BadSeed()',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
  'event Registered(bytes32 indexed key, string name, address indexed owner, uint64 expiry, uint256 paid)',
  'event Renewed(bytes32 indexed key, string name, address indexed owner, uint64 expiry, uint256 paid)',
  'event Released(bytes32 indexed key, string name, address indexed owner)',
  'event Committed(bytes32 indexed commitment, address indexed sender)',
  'event Freed(bytes32 indexed key, string name, address indexed previousOwner)',
  'event PrimarySet(address indexed owner, bytes32 indexed key, string name)',
  'event NonceUsed(address indexed owner, uint256 nonce)',
  'event Seeded(bytes32 indexed key, string name, address indexed holder, uint64 expiry, bool primary)',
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
  Permanent: 'This name never expires (its fee was paid once); it needs no renewal.',
  NotRegistrant: 'Only the wallet that registered this name renews it free. A name received from someone else is kept by paying the fee once to make it permanent before it expires; otherwise it runs out on its expiry date.',
  RemintSameBlock: 'This name was given up in this same block. Wait a few seconds and try again.',
  BadSeed: 'The names contract refused one of the names copied from the earlier registry.',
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
  const COMMIT_BITS = Math.min(24, Math.floor(num('NAMES_RELAY_COMMIT_BITS', MAIN ? 18 : 0)));
  // an IPv6 connection counts per /56 for the relay (48 to 64)
  const V6_BITS = Math.max(48, Math.min(64, Math.floor(num('NAMES_RELAY_V6_PREFIX', 56))));
  const MIN_BALANCE = parseEther(String(num('NAMES_RELAY_MIN', 0.01)));
  // the gas price the relay pays at most (SR-03: 3 gwei on Mainnet, where the price is about 1 gwei)
  const MAX_GWEI = BigInt(Math.max(1, Math.floor(num('NAMES_RELAY_MAX_GWEI', MAIN ? 3 : 10))));
  // the OYS the relay spends at most in 24 hours (receipts: gasUsed x effectiveGasPrice; estimates until then; SR-03)
  const DAILY_OYS = parseEther(String(num('NAMES_RELAY_DAILY_OYS', MAIN ? 0.25 : 5)));
  // the send queue: at most this many jobs waiting (SR-05)
  const MAX_QUEUE = Math.max(1, Math.floor(num('NAMES_RELAY_MAX_QUEUE', 50)));
  // round 3 (OYS-1161/1171/1175): one gasless registration per wallet (1 on, 0 off; Testnet off for the released wallet
  // 0.10.12), relayed registrations per connection per 7 days and per day (0: no such limit)
  const ONE_FREE = num('NAMES_RELAY_ONE_FREE', MAIN ? 1 : 0) >= 1;
  const REG_WEEK_PER_IP = Math.floor(num('NAMES_RELAY_REG_WEEK_PER_IP', MAIN ? 3 : 0));
  const REG_DAILY = Math.floor(num('NAMES_RELAY_REG_DAILY', MAIN ? 100 : 0));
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
    // Round 4 (OYS-1204): status 2 = reverted, but what it asked for is on the chain (another transaction did it); the
    // name of a register, renew or release and the head block when it was sent, to look for that transaction
    const cols = new Set(db.prepare('PRAGMA table_info(names_relay)').all().map((r) => r.name));
    for (const [col, type] of [['cost', 'TEXT'], ['status', 'INTEGER'], ['ref', 'TEXT'], ['revealed', 'INTEGER'], ['checked', 'INTEGER'], ['name', 'TEXT'], ['block', 'INTEGER']]) {
      if (!cols.has(col)) db.exec(`ALTER TABLE names_relay ADD COLUMN ${col} ${type}`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS names_relay_ref ON names_relay(ref, at)');
    db.exec('CREATE INDEX IF NOT EXISTS names_relay_tx ON names_relay(tx)');
    Q = {
      byIp: db.prepare('SELECT COUNT(*) AS n, MIN(at) AS first FROM names_relay WHERE ip = ? AND at > ?'),
      day: db.prepare('SELECT COUNT(*) AS n FROM names_relay WHERE at > ?'),
      byOwner: db.prepare('SELECT COUNT(*) AS n FROM names_relay WHERE owner = ? AND at > ?'),
      add: db.prepare('INSERT INTO names_relay (ip, owner, action, at, tx) VALUES (?, ?, ?, ?, ?)'),
      meta: db.prepare('UPDATE names_relay SET cost = ?, ref = ?, name = ?, block = ? WHERE id = ?'),
      commits: db.prepare("SELECT COUNT(*) AS n FROM names_relay WHERE action = 'commit' AND at > ?"),
      ipCommits: db.prepare("SELECT COUNT(*) AS n FROM names_relay WHERE ip = ? AND action = 'commit' AND at > ?"),
      unrevealed: db.prepare("SELECT COUNT(*) AS n FROM names_relay WHERE ip = ? AND action = 'commit' AND revealed = 0 AND at > ?"),
      reverted: db.prepare('SELECT COUNT(*) AS n FROM names_relay WHERE ip = ? AND status = 0 AND at > ?'),
      byRef: db.prepare('SELECT COUNT(*) AS n FROM names_relay WHERE ref = ? AND at > ?'),
      costs: db.prepare('SELECT cost FROM names_relay WHERE at > ? AND cost IS NOT NULL'),
      open: db.prepare('SELECT id, tx, at, action, owner, ref, name, block FROM names_relay WHERE status IS NULL AND tx IS NOT NULL AND at < ? AND at > ? ORDER BY at LIMIT 50'),
      settle: db.prepare('UPDATE names_relay SET status = ?, cost = ? WHERE id = ? AND status IS NULL'),
      toCheck: db.prepare("SELECT id, ref FROM names_relay WHERE action = 'commit' AND status IN (1, 2) AND ref IS NOT NULL AND (revealed IS NULL OR revealed = 0) AND at < ? AND at > ? AND (checked IS NULL OR checked < ?) ORDER BY at LIMIT 50"),
      reveal: db.prepare('UPDATE names_relay SET revealed = ?, checked = ? WHERE id = ?'),
      // round 3 (OYS-1188, 1161, 1171)
      ownerReverted: db.prepare('SELECT COUNT(*) AS n FROM names_relay WHERE owner = ? AND status = 0 AND at > ?'),
      // round 4 (OYS-1204): the open record of a transaction, to settle it from its receipt; a registration done by a
      // copy of the relayed transaction (status 2) counts like one the relay put on the chain itself
      byTx: db.prepare('SELECT id, tx, at, action, owner, ref, name, block FROM names_relay WHERE tx = ? AND status IS NULL ORDER BY id DESC LIMIT 1'),
      ipRegs: db.prepare("SELECT COUNT(*) AS n FROM names_relay WHERE ip = ? AND action = 'register' AND (status IS NULL OR status IN (1, 2)) AND at > ?"),
      regs: db.prepare("SELECT COUNT(*) AS n FROM names_relay WHERE action = 'register' AND (status IS NULL OR status IN (1, 2)) AND at > ?"),
      ownerRegs: db.prepare("SELECT COUNT(*) AS n FROM names_relay WHERE owner = ? AND action = 'register' AND (status IS NULL OR status IN (1, 2))"),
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
  // B5 (hybrid accounts, transaction type 0x50, docs/hybrid-pq-accounts.md 8.11): registerFor/renewFor/releaseFor check the
  // wallet's signature with ecrecover, which gives nothing for an enrolled address, although the signature still recovers
  // off chain. The relay asks the node first (oys_pqAccount) and sends such a wallet to the direct path; a node without the
  // method (-32601), or one that does not answer, counts as "not enrolled" (the contract refuses on its own anyway).
  const HYBRID_TEXT = {
    register: 'This account is a hybrid account: register directly (gas applies). The free relay works with a wallet signature that the Names contract checks the classic way (ecrecover), which a hybrid account (hybrid signatures, ECDSA + ML-DSA-44) cannot give. On the Names page press "Register directly (pays gas)": no fee for the first name.',
    renew: 'This account is a hybrid account: renew directly (gas applies, no fee). The free relay cannot renew for a hybrid account (hybrid signatures, ECDSA + ML-DSA-44).',
    release: 'This account is a hybrid account: release the name directly (gas applies). The free relay cannot act for a hybrid account (hybrid signatures, ECDSA + ML-DSA-44).',
  };
  const hybridError = (action) => httpError(409, HYBRID_TEXT[action] || HYBRID_TEXT.register);
  async function isHybrid(owner) {
    try {
      const a = await rr('oys_pqAccount', [getAddress(owner), 'latest']);
      return !!(a && typeof a === 'object' && String(a.address || '').toLowerCase() === String(owner).toLowerCase() && a.active === true && a.enrolled === true);
    } catch {
      return false;
    }
  }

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
  // OYS-1172 (round 5): the name buy guard of this network (contracts.OysBioNameBuyGuard), only when it is bound to this
  // Names contract and to the market of the registry. The market pages buy a name through it: in the purchase itself the
  // guard compares the name's mintBlock with the one the buyer was shown (and that a name sold as permanent still is), so a
  // seller cannot release the listed name and register it again in its place before the purchase.
  function buyGuard(c) {
    const r = systemContracts();
    const g = r && r.contracts && r.contracts.OysBioNameBuyGuard;
    const m = r && r.market && r.market.address;
    if (!g || ![g.address, g.names, g.market, m].every((x) => RE_ADDR.test(x || ''))) return null;
    if (g.names.toLowerCase() !== c.toLowerCase() || g.market.toLowerCase() !== m.toLowerCase()) return null;
    return { address: g.address.toLowerCase(), market: g.market.toLowerCase(), version: g.version || null };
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
      renewals: atLeast(s.version, 1, 6)
        ? 'A free name lasts a period and renews free for the wallet that registered it: one free renewal per wallet per period, from the last eighth of it. A free name received from someone else does not renew free: its holder keeps it by paying the fee once to make it permanent before it expires, or it runs out. A bought name never expires: no yearly fee, no renewal.'
        : 'A free name lasts a period and renews free: one free renewal per wallet per period, from the last eighth of it. A bought name never expires: no yearly fee, no renewal.',
      paidNamesPermanent: atLeast(s.version, 1, 4),
      // 1.6.0: free renewals only for the registrant; makePermanent(name) with exactly the fee, from the holder itself
      renewByRegistrant: atLeast(s.version, 1, 6), makePermanent: atLeast(s.version, 1, 6),
      buyGuard: atLeast(s.version, 1, 6) ? buyGuard(c) : null,
      relay: relay ? {
        on: bal >= MIN_BALANCE, address: relay.address.toLowerCase(), balance: formatEther(bal), low: bal < MIN_BALANCE * 5n, perIpPerDay: PER_IP, perWalletPerDay: PER_OWNER, dailyTotal: DAILY, commitsPerDay: COMMIT_DAILY, unsignedCommitsPerDay: UNSIGNED_DAILY, commitSignature: 'Commit(bytes32 commitment,address owner,uint256 deadline)',
        // SR-01: the relay's proof of work on a reservation (bits 0: none); the body carries workDay and workNonce
        commitWork: { bits: COMMIT_BITS, hash: 'keccak256(abi.encodePacked(bytes32 commitment, address owner, uint256 chainId, address contract, uint256 utcDay, uint256 nonce))', utcDay: Math.floor(now() / DAY) }, serverTime: now(),
        maxGwei: Number(MAX_GWEI), dailyOys: formatEther(DAILY_OYS),
        // round 3: one gasless registration per wallet; relayed registrations per connection per week and per day (0: none)
        oneFreePerWallet: ONE_FREE, registrationsPerIpPerWeek: REG_WEEK_PER_IP, registrationsPerDay: REG_DAILY,
        revertPause: { perWallet: 2, perIp: 3, hours: 24 },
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
    // round 3 (OYS-1158, 1159): what a send screen should say next to the address; never in the way of the answer
    // itself (null when it cannot be read right now)
    const x = await resolveExtras(contract(), name, r.address).catch(() => null);
    return { ...r, lookalikes: x ? x.lookalikes : null, holder: x ? x.holder : null };
  }

  // the other held names that look almost the same as `name`, and since when its holder has it; cached a minute
  const extraCache = createTtlCache({ ttlMs: 60_000, max: 2_000, lru: true });
  const RECENT_SEC = 90 * DAY;
  async function resolveExtras(c, name, address) {
    if (!c) return null;
    const hit = extraCache.get(c + name);
    if (hit !== undefined && hit.address === address) return hit.v;
    await histGate.enter();
    let v;
    try {
      const latest = Number(BigInt(await rr('eth_blockNumber')));
      const [lookalikes, holder] = await Promise.all([
        lookalikesLive(c, name, latest).catch(() => null),
        holderSince(c, name, address, latest).catch(() => null),
      ]);
      v = { lookalikes, holder };
    } finally {
      histGate.leave();
    }
    extraCache.set(c + name, { address, v });
    return v;
  }
  // every name the contract has seen (the keys of the log index plus the newest blocks), cached a minute
  let keysCache = { c: '', at: 0, names: [] };
  async function knownNames(c, latest) {
    if (!L) return null;
    if (keysCache.c === c && Date.now() - keysCache.at < 60_000) return keysCache.names;
    const cur = await fill(c, latest);
    const keys = new Set(L.keys.all(c.toLowerCase()).map((r) => r.key));
    const from = Math.max(cur + 1, latest - HIST_STEP + 1);
    if (from <= latest) for (const l of (await getLogs(c, from, latest)) || []) { const k = logKey(l); if (k) keys.add(k); }
    const names = [...keys].map(nameOfKey).filter(Boolean);
    keysCache = { c, at: Date.now(), names };
    return names;
  }
  async function lookalikesLive(c, name, latest) {
    const names = await knownNames(c, latest);
    if (!names) return null;
    const out = [];
    for (const n of lookalikesOf(name, names).slice(0, 12)) {
      const [status, owner, expiry] = await call(c, 'statusOf', [n]);
      const st = STATUS[Number(status)] || 'invalid';
      if (st !== 'active' && st !== 'grace') continue;
      out.push({ name: n, address: owner.toLowerCase(), status: st, permanent: isPermanent(expiry) });
      if (out.length >= 5) break;
    }
    return out;
  }
  // since when `address` holds `name`: { block, since (time), how: registered | transfer, previous, recent }
  async function holderSince(c, name, address, latest) {
    const r = await logsOf(c, nameKey(name), latest);
    const events = decodeHistory(r.logs);
    const a = address.toLowerCase();
    const i = events.findIndex((e) => (e.event === 'Transfer' && e.to === a) || (e.event === 'Registered' && e.owner === a));
    if (i < 0) return null;
    const got = events[i];
    let previous = got.event === 'Transfer' ? got.from : null;
    if (!previous) {
      for (const e of events.slice(i + 1)) {
        const who = e.event === 'Transfer' ? e.to : e.owner;
        if (who && who !== a) { previous = who; break; }
      }
    }
    const b = await rr('eth_getBlockByNumber', [toHex(got.block), false]);
    const since = Number(BigInt(b.timestamp));
    return { block: got.block, since, how: got.event === 'Transfer' ? 'transfer' : 'registered', previous, recent: !!previous && since > now() - RECENT_SEC, truncated: !!r.truncated };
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

  // 1.6.0: the address that registered a name (lower case), null when there is none
  async function registrantOf(c, name) {
    const r = await call(c, 'registrant', [nameKey(name)]);
    return ZERO.test(r) ? null : r.toLowerCase();
  }

  // Round 4 (OYS-1205): the answer of GET /api/names/held per address, 30 seconds, at most 5,000 addresses. An answer read
  // at block B stays good while no log of the names contract after B names the address in a topic (Transfer, Registered,
  // Renewed, Released, Freed, PrimarySet, NonceUsed, Committed: everything that changes what /held says, except the
  // clock, which the 30 seconds cover). The new blocks are read once for all requests (one eth_getLogs, one at a time);
  // a gap of more than HELD_GAP blocks, a failed read or too many marked addresses empties the cache (floor: answers
  // read before that block are not used).
  const HELD_TTL = 30_000;
  const HELD_GAP = 500;
  const HELD_TOUCHED_MAX = 50_000;
  const heldCache = createTtlCache({ ttlMs: HELD_TTL, max: 5_000, lru: true });
  // address -> the last block in which a names log named it; kept 10 minutes (an answer is cached only when it was read
  // within a minute, so every log after its block is still here while the answer lives)
  const heldTouched = createTtlCache({ ttlMs: 10 * 60_000, max: HELD_TOUCHED_MAX + 1 });
  const ADDR_TOPIC = /^0x0{24}([0-9a-f]{40})$/;
  const held = { contract: null, scanned: 0, floor: 0, scanning: null };
  function heldReset(c, head) {
    heldCache.clear();
    heldTouched.clear();
    Object.assign(held, { contract: c, scanned: head, floor: head });
  }
  async function heldScan(c, head) {
    if (held.contract !== c || !held.scanned || head - held.scanned > HELD_GAP) return heldReset(c, head);
    if (head <= held.scanned) return;
    let logs;
    try {
      logs = await within(rpc('eth_getLogs', [{ address: c, fromBlock: toHex(held.scanned + 1), toBlock: toHex(head) }], { timeoutMs: RPC_MS }), RPC_MS + 1000, SLOW);
    } catch {
      return heldReset(c, head);
    }
    for (const l of Array.isArray(logs) ? logs : []) {
      const b = Number(BigInt(l.blockNumber));
      for (const t of (l.topics || []).slice(1)) {
        const m = ADDR_TOPIC.exec(String(t || '').toLowerCase());
        if (!m) continue;
        if (heldTouched.size >= HELD_TOUCHED_MAX) return heldReset(c, head);
        const k = c + '0x' + m[1];
        heldTouched.set(k, Math.max(b, heldTouched.get(k) || 0));
      }
    }
    held.scanned = head;
  }
  // whether every names log up to `head` is marked (then a cached answer can be checked)
  async function heldUpTo(c, head) {
    for (let i = 0; i < 3 && !(held.contract === c && held.scanned >= head); i++) {
      if (!held.scanning) held.scanning = heldScan(c, head).finally(() => { held.scanning = null; });
      await held.scanning;
    }
    return held.contract === c && held.scanned >= head;
  }

  // the names an address holds: at most 50 shown, with its primary name, what a further name costs and from when a free
  // name renews free (1.4.0: bought names are permanent and never renewed)
  async function apiHeld(params, req = null) {
    const c = need();
    const a = String(params.get('address') || '').trim();
    if (!RE_ADDR.test(a)) throw httpError(400, 'Give the address (0x and 40 hex characters).');
    const key = c + a.toLowerCase();
    // round 4 (OYS-1205): a cached answer when nothing has named this address since it was read
    let head = null;
    try {
      head = Number(BigInt(await within(rpc('eth_blockNumber', [], { timeoutMs: RPC_MS }), RPC_MS + 1000, SLOW)));
    } catch { head = null; }
    if (head !== null && Number.isSafeInteger(head) && await heldUpTo(c, head).catch(() => false)) {
      const hit = heldCache.get(key);
      if (hit && hit.block >= held.floor && !((heldTouched.get(key) || 0) > hit.block)) return hit.out;
    } else head = null;
    // read anew: about as many node calls as names, so it has its own, smaller limit
    if (req) rateLimit(req, 'names-held', 30, 60);
    const started = Date.now();
    const out = await heldRead(c, a);
    if (head !== null && Date.now() - started < 60_000) heldCache.set(key, { block: head, out });
    return out;
  }
  async function heldRead(c, a) {
    const s = await config(c);
    const o = getAddress(a);
    const [first, [primary], regFee, freeFrom] = await Promise.all([
      call(c, 'namesOf', [o, 0n, 50n]), call(c, 'heldBy', [o]), call(c, 'registrationFee', [o]), call(c, 'freeRenewalFrom', [o]),
    ]);
    // round 3 (OYS-1175 b): namesOf reads a window of token indices and leaves out stale ones (expired past grace, not yet
    // freed), so a window full of stale tokens looked empty: read further windows until 50 held names are found (at most
    // 20 windows, 1,000 token indices)
    const total = Number(first[2]);
    const names = [...first[0]];
    const expiries = [...first[1]];
    let next = 50;
    for (let w = 1; w < 20 && names.length < 50 && next < total; w++, next += 50) {
      const [n2, e2] = await call(c, 'namesOf', [o, BigInt(next), 50n]);
      names.push(...n2);
      expiries.push(...e2);
    }
    const t = now();
    const list = names.slice(0, 50).map((n, i) => ({ name: n, expiry: expiryJson(expiries[i]), permanent: isPermanent(expiries[i]), grace: !isPermanent(expiries[i]) && Number(expiries[i]) <= t, primary: n === primary }));
    // 1.6.0: who registered each free name (only that address renews it free); null with an older contract or when it
    // cannot be read right now
    if (atLeast(s.version, 1, 6)) {
      await Promise.all(list.map(async (x) => {
        x.registrant = x.permanent ? null : await registrantOf(c, x.name).catch(() => null);
        x.renewsFree = x.permanent ? false : x.registrant ? x.registrant === a.toLowerCase() : null;
      }));
    }
    list.sort((x, y) => Number(y.primary) - Number(x.primary));
    // whether the gasless relay registers a name for this wallet (round 3, one per wallet); null: cannot say right now
    let relayFree = !!relay;
    if (relay && ONE_FREE && regFee === 0n) relayFree = await hadName(c, o).then((h) => !h, () => null);
    return {
      address: a.toLowerCase(), total, primary: primary || '',
      names: list, more: next < total && names.length >= 50,
      registrationFee: formatEther(regFee), fee: formatEther(s.fee), freeRenewalFrom: Number(freeFrom), relayFree,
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
      // round 3: every name seen (look-alike warnings) and the logs that name an address in a topic (one gasless name)
      keys: db.prepare('SELECT DISTINCT key FROM names_log WHERE contract = ?'),
      // round 4 (OYS-1212): every row that mentions the address, never a limit before the match (an address in 500 other
      // logs, as receiver or renewer, hid the one that counts)
      byTopic: db.prepare('SELECT topics FROM names_log WHERE contract = ? AND topics LIKE ?'),
      byAddress: null,
    };
    // the exact topic positions in SQL: Registered and Released name the owner in topic 2, Transfer (from) and PrimarySet
    // in topic 1 (a SQLite without JSON functions falls back to byTopic, matched here row by row)
    try {
      L.byAddress = db.prepare(`SELECT 1 AS n FROM names_log WHERE contract = ? AND topics LIKE ? AND json_valid(topics) AND (
        (lower(json_extract(topics, '$[0]')) IN (?, ?) AND lower(json_extract(topics, '$[2]')) = ?)
        OR (lower(json_extract(topics, '$[0]')) IN (?, ?) AND lower(json_extract(topics, '$[1]')) = ?)) LIMIT 1`);
    } catch { L.byAddress = null; }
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

  // round 3 (OYS-1161, 1171, 1175 a): whether `owner` registered, sent away or released a name of this contract before,
  // or made one its primary name. Such a wallet registers again from the wallet itself (the contract still asks no fee
  // while it has no primary name; the wallet pays the gas), not through the gasless relay, so moving or releasing the
  // primary name never gives a wallet a second relayed name. The relay's own records count too; the index of the
  // contract's logs must be close to the head (else 503, never a guess).
  const T_REG = topicOf('Registered');
  const T_TRANSFER = topicOf('Transfer');
  const T_REL = topicOf('Released');
  const T_PRIMARY = topicOf('PrimarySet');
  const namesAddress = (topics, pad) => {
    const t = (topics || []).map((x) => String(x || '').toLowerCase());
    return (t[0] === T_REG && t[2] === pad) || (t[0] === T_TRANSFER && t[1] === pad) || (t[0] === T_REL && t[2] === pad) || (t[0] === T_PRIMARY && t[1] === pad);
  };
  async function hadName(c, owner) {
    const o = owner.toLowerCase();
    if (Q && Q.ownerRegs.get(o).n > 0) return true;
    if (!L) return false;
    const latest = Number(BigInt(await rr('eth_blockNumber')));
    let cur;
    try {
      cur = await fill(c, latest);
    } catch {
      const row = L.cursor.get(c.toLowerCase());
      cur = row ? Number(row.block) : Math.max(0, deployBlock() - 1);
    }
    if (latest - cur > HIST_STEP) throw httpError(503, 'The free name relay cannot check this wallet right now. Try again later.');
    const pad = '0x' + '0'.repeat(24) + o.slice(2);
    if (L.byAddress) {
      if (L.byAddress.get(c.toLowerCase(), `%${pad}%`, T_REG, T_REL, pad, T_TRANSFER, T_PRIMARY, pad)) return true;
    } else {
      for (const r of L.byTopic.all(c.toLowerCase(), `%${pad}%`)) {
        let t;
        try { t = JSON.parse(r.topics); } catch { continue; }
        if (namesAddress(t, pad)) return true;
      }
    }
    if (cur < latest) for (const l of (await getLogs(c, cur + 1, latest)) || []) if (namesAddress(l.topics, pad)) return true;
    return false;
  }
  const ONE_FREE_TEXT = 'This wallet had a name before, so the free relay does not register another one for it. Register it from the wallet itself: no fee while the wallet has no primary name, the wallet pays only the gas.';
  async function oneFreeCheck(c, owner) {
    if (!ONE_FREE) return;
    let had;
    try {
      had = await hadName(c, owner);
    } catch (e) {
      throw e && e.status === 503 ? e : httpError(503, 'The free name relay cannot check this wallet right now. Try again later.');
    }
    if (had) throw httpError(409, ONE_FREE_TEXT);
  }

  // the last relayed transaction of each wallet while it may still be pending: a second signed request of the same wallet
  // waits for it, so two requests signed with one nonce never both reach the chain (the second would fail there and the
  // relay would pay for it; internal security review 24 Dec 2026, NAMES-04)
  // Round 3 (OYS-1188): the same for each name (key 'name:<name>'): a second relayed register, renew or release of one
  // name waits until the first is mined, so the relay never pays for one that can only revert behind it. A receipt
  // found here settles the relay's record at once, so a revert counts against the next request straight away.
  const inFlight = new Map();
  const IN_FLIGHT_SEC = 180;
  async function stillPending(key) {
    const f = inFlight.get(key);
    if (!f) return false;
    if (f.at < now() - IN_FLIGHT_SEC) { inFlight.delete(key); return false; }
    // SR-05: within the send queue every node call has a time limit; no answer counts as still pending
    const rc = await rr('eth_getTransactionReceipt', [f.tx]).catch(() => null);
    if (rc) {
      inFlight.delete(key);
      const row = Q && Q.byTx.get(f.tx);
      if (row) await settleFrom(row, rc);
      return false;
    }
    return true;
  }

  // Round 4 (OYS-1204): the relay's transactions wait in the public pool (the explorer's node is an upstream of
  // rpc.oys.bio, which offers pending-transaction filters), so anybody can send a copy first: the copy does what the
  // wallet asked (the contract checks the wallet's signature, not who sends it) and the relay's own transaction reverts.
  // Such a revert is not the wallet's failure: after a revert the relay looks for the log of what was asked, from the
  // block it sent in (two before, at most 2,000 blocks) to the block of the revert: Committed with the same commitment
  // (anybody may store a commitment), Registered, Renewed or Released of the same name for the same owner. Found: status
  // 2 (not counted as a revert; a registration still counts as one). A node that cannot say leaves the record open (the
  // reconcile asks again; after an hour it counts as a revert, as before).
  const T_COMMITTED = topicOf('Committed');
  const T_RENEWED = topicOf('Renewed');
  const padAddr = (a) => '0x' + '0'.repeat(24) + String(a).toLowerCase().slice(2);
  const gasCost = (rc) => (BigInt(rc.gasUsed || 0) * BigInt(rc.effectiveGasPrice || 0)).toString();
  async function doneElsewhere(row, rc) {
    const c = contract();
    if (!c || !row) return false;
    let want;
    if (row.action === 'commit') {
      if (!/^0x[0-9a-f]{64}$/i.test(row.ref || '')) return false;
      want = [T_COMMITTED, row.ref.toLowerCase()];
    } else {
      const t = { register: T_REG, renew: T_RENEWED, release: T_REL }[row.action];
      if (!t || !RE_NAME.test(row.name || '') || !RE_ADDR.test(row.owner || '')) return false;
      want = [t, nameKey(row.name), padAddr(row.owner)];
    }
    let to = rc && rc.blockNumber ? Number(BigInt(rc.blockNumber)) : NaN;
    if (!Number.isSafeInteger(to)) to = Number(BigInt(await rr('eth_blockNumber')));
    const sent = Number(row.block);
    const from = Math.max(0, Number.isSafeInteger(sent) && sent > 0 ? Math.max(sent - 2, to - 2000) : to - 1200);
    if (from > to) return false;
    const logs = await rr('eth_getLogs', [{ address: c, fromBlock: toHex(from), toBlock: toHex(to), topics: want }]);
    const own = String((rc && rc.transactionHash) || row.tx || '').toLowerCase();
    return (Array.isArray(logs) ? logs : []).some((l) => l && !l.removed
      && (!l.address || String(l.address).toLowerCase() === c.toLowerCase())
      && want.every((w, i) => String((l.topics || [])[i] || '').toLowerCase() === w)
      && String(l.transactionHash || '').toLowerCase() !== own);
  }
  // the end of a relayed transaction from its receipt: 1 ok, 2 reverted but done by another transaction, 0 reverted;
  // undefined: cannot say right now
  async function outcome(row, rc) {
    if (rc.status === '0x1') return 1;
    try {
      return (await doneElsewhere(row, rc)) ? 2 : 0;
    } catch {
      return undefined;
    }
  }
  async function settleFrom(row, rc, giveUp = false) {
    let st = await outcome(row, rc);
    if (st === undefined) {
      if (!giveUp) return false;
      st = 0;
    }
    Q.settle.run(st, gasCost(rc), row.id);
    if (st === 2) log(`Names relay: ${row.action}${row.name ? ' ' + row.name : ''} (${row.tx}) reverted, but the chain already has what it asked for (another transaction did it first): not counted as a failure`);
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
  async function relayTx(req, owner, action, data, label, signed = true, ref = null, name = null) {
    const ip = ipHash(clientIp(req));
    const who = signed ? owner.toLowerCase() : '';
    const checkLimits = () => {
      const day = now() - DAY;
      // a connection whose relayed transactions reverted twice in a day gets half its allowance (SR-12), three times: none
      // for the rest of the day; a wallet with two reverted relayed transactions in a day is paused too (round 3, OYS-1188)
      const reverts = Q.reverted.get(ip, day).n;
      if (reverts >= 3) throw httpError(429, 'Requests from this connection failed on the chain 3 times in the last 24 hours, so the free name relay pauses it for a day. The wallet can still send its own transactions.');
      if (signed && Q.ownerReverted.get(who, day).n >= 2) throw httpError(429, 'Two requests of this wallet failed on the chain in the last 24 hours, so the free name relay pauses it for a day. The wallet can still send its own transactions.');
      const perIp = reverts >= 2 ? Math.max(1, Math.floor(PER_IP / 2)) : PER_IP;
      const r = Q.byIp.get(ip, day);
      if (r.n >= perIp) throw httpError(429, `This connection (IP address) used the free name relay ${perIp} times in the last 24 hours. Try again later.`);
      if (signed && Q.byOwner.get(who, day).n >= PER_OWNER) throw httpError(429, `This wallet used the free name relay ${PER_OWNER} times in the last 24 hours. Try again later.`);
      // round 3 (OYS-1161): relayed registrations per connection per 7 days and per day (the commitment is held to them too)
      if (action === 'register' || action === 'commit') {
        if (REG_WEEK_PER_IP && Q.ipRegs.get(ip, now() - 7 * DAY).n >= REG_WEEK_PER_IP) throw httpError(429, `This connection (IP address) registered ${REG_WEEK_PER_IP} names through the free relay in the last 7 days. Register from the wallet itself, or try again later.`);
        if (REG_DAILY && Q.regs.get(day).n >= REG_DAILY) throw httpError(503, 'The free name relay registered as many names as it does in a day. Register from the wallet itself, or try again tomorrow.');
      }
      if (!signed && Q.byOwner.get('', day).n >= UNSIGNED_DAILY) throw httpError(503, 'The free name relay takes no more unsigned reservations today. Sign the reservation with the wallet, or try again tomorrow.');
      if (Q.day.get(day).n >= DAILY) throw httpError(503, 'The free name relay reached its daily limit. Try again tomorrow.');
      if (action === 'commit') {
        // reservations never take the share of registrations, renewals and releases (SR-01)
        if (Q.commits.get(day).n >= COMMIT_DAILY) throw httpError(503, 'The free name relay takes no more reservations today; names already reserved can still be registered. Try again tomorrow.');
        if (Q.unrevealed.get(ip, now() - 7 * DAY).n >= 3 && Q.ipCommits.get(ip, day).n >= 1) throw httpError(429, 'This connection left several reservations unused this week, so it gets one reservation a day. Try again tomorrow.');
        // round 4 (OYS-1213): 72 hours, the whole time the reservation's proof of work is accepted (UTC day -1 .. +1)
        if (ref && Q.byRef.get(ref, now() - 3 * DAY).n > 0) throw httpError(409, 'This reservation was already sent in the last 3 days. Start again.');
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
        // the wallet's and the name's last relayed transactions first: a receipt found there settles the record, so a
        // revert counts in the limits checked right after (round 3, OYS-1188)
        if (signed && await stillPending(who)) throw httpError(429, 'The last request of this wallet is still on its way. Wait for it, then try again.');
        if (name && await stillPending(`name:${name}`)) throw httpError(429, 'A request for this name is still on its way. Wait a minute, then look at the name again.');
        checkLimits();
        let gas;
        try {
          // against the pending state: a request that only works before one still waiting in the pool is refused here
          gas = BigInt(await rr('eth_estimateGas', [{ from: relay.address, to: c, data }, 'pending']));
        } catch (e) {
          if (e && e.status === 503) throw e;
          const pe = plainError(e);
          // a BadSignature of an owner who enrolled meanwhile: say what to do instead of "try again"
          if (pe && pe.message === PLAIN.BadSignature && signed && await isHybrid(owner)) throw hybridError(action === 'commit' ? 'register' : action);
          throw pe || httpError(400, 'The chain refused this request. Check the name and try again.');
        }
        if (gas > MAX_GAS) throw httpError(400, 'This request needs more gas than the relay pays.');
        // round 4 (OYS-1204): the head when it is sent, where a copy that got in first would be looked for after a revert
        const [nonce, price, bal, sentAt] = await Promise.all([
          rr('eth_getTransactionCount', [relay.address, 'pending']),
          rr('eth_gasPrice'),
          rr('eth_getBalance', [relay.address, 'pending']),
          rr('eth_blockNumber').then((b) => Number(BigInt(b)), () => null),
        ]);
        const sentBlock = Number.isSafeInteger(sentAt) && sentAt > 0 ? sentAt : null;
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
          if (e && e.late) Q.meta.run(cost.toString(), ref, name, sentBlock, Q.add.run(ip, who, action, now(), null).lastInsertRowid);
          throw e;
        }
        const ins = Q.add.run(ip, who, action, now(), txHash);
        Q.meta.run(cost.toString(), ref, name, sentBlock, ins.lastInsertRowid);
        if (name) inFlight.set(`name:${name}`, { tx: txHash, at: now() });
        if (signed) {
          inFlight.set(who, { tx: txHash, at: now() });
          if (inFlight.size > 5000) for (const [k, v] of inFlight) if (v.at < now() - IN_FLIGHT_SEC) inFlight.delete(k);
        }
        ofCache.delete(c + o);
        heldCache.delete(c + o.toLowerCase());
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
      // a revert: done by another transaction (2) or not (0); when the node cannot say, asked again next time, and
      // after an hour counted as a revert (round 4, OYS-1204)
      if (rc) await settleFrom(r, rc, r.at < now() - 3600);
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
    // a hybrid account could never use the reservation through the relay: refused before the relay spends gas on it
    if (await isHybrid(owner)) throw hybridError('register');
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
    // round 3: a wallet that had a name before reserves and registers from the wallet itself (one gasless name per wallet)
    if (signed) await oneFreeCheck(c, owner);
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
    // 1.6.0: who registered it (only that address renews it free), the block of this registration (a market can tell a
    // re-registered name from the one it listed), and what keeping a free name costs anyone else (the fee, once)
    const v16 = atLeast(s.version, 1, 6);
    if (v16) {
      out.registrantOnly = true;
      const key = nameKey(name);
      const [reg, mb] = held ? await Promise.all([call(c, 'registrant', [key]), call(c, 'mintBlock', [key])]) : [null, 0n];
      out.registrant = reg && !ZERO.test(reg) ? reg.toLowerCase() : null;
      out.mintBlock = held ? Number(mb) : null;
      out.keepFee = out.kind === 'Free' ? formatEther(s.fee) : null;
      out.buyGuard = buyGuard(c);
    }
    if (buyerIn) {
      const from = Number(await call(c, 'freeRenewalFrom', [getAddress(buyerIn)]));
      const b = { address: buyerIn.toLowerCase(), freeRenewalFrom: from, renewOpensAt: Math.max(from, t) };
      if (out.kind === 'Free' && v16 && out.registrant !== b.address) {
        // 1.6.0: a buyer that did not register the name never renews it free: it pays the fee once (makePermanent) before
        // the expiry, or the name runs out on that date
        b.renewal = 'make-permanent';
        b.keepBy = out.expiry;
      } else if (out.kind === 'Free') {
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
    if (await isHybrid(owner)) throw hybridError(action);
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
      // 1.6.0: only the address that registered a free name renews it free; any other holder keeps it with makePermanent
      // from the wallet itself (the fee, once). Checked here so the relay spends nothing on a renewal that can only revert.
      if (action === 'renew' && round > 0n && atLeast(s.version, 1, 6)) {
        let reg;
        try {
          reg = await within(registrantOf(c, name), RPC_MS + 1000, SLOW);
        } catch (e) {
          throw e && e.status === 503 ? e : httpError(503, 'The free name relay cannot check this name right now. Try again later.');
        }
        if (reg !== owner.toLowerCase()) throw httpError(409, `Only the wallet that registered this name renews it free. Keep it by paying ${formatEther(s.fee)} ${network.symbol || 'OYS'} once to make it permanent before it expires (from the wallet itself, on the Names page); otherwise it runs out on its expiry date.`);
      } else if (action === 'renew' && round > 0n) {
        // SR-04 (contracts before 1.6.0): a name that came to this wallet by a transfer in its current period is not
        // renewed for free by the relay (otherwise names moved to a fresh address before each expiry would be kept for
        // ever at the relay's cost)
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
      await oneFreeCheck(c, owner);
    }
    const o = getAddress(owner);
    const data = action === 'register' ? encodeFunctionData({ abi: ABI, functionName: 'registerFor', args: [name, o, BigInt(deadline), powNonce, secret, sig] })
      : action === 'renew' ? encodeFunctionData({ abi: ABI, functionName: 'renewFor', args: [name, o, BigInt(deadline), powNonce, sig] })
        : encodeFunctionData({ abi: ABI, functionName: 'releaseFor', args: [name, o, BigInt(deadline), sig] });
    const txHash = await relayTx(req, owner, action, data, `${action} ${name}`, true, null, name);
    histCache.delete(c + name);
    extraCache.delete(c + name);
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
    if (p === '/held') return apiHeld(params, req);
    if (p === '/history') return apiHistory(params);
    if (p === '/kind') return apiKind(params);
    throw httpError(404, 'Unknown endpoint');
  }

  if (relay) {
    log(`Names relay on: ${relay.address}, ${PER_IP} per IP, ${PER_OWNER} per wallet, ${DAILY} in all per day (${COMMIT_DAILY} reservations, ${UNSIGNED_DAILY} unsigned), reservation work ${COMMIT_BITS} bits, at most ${MAX_GWEI} gwei and ${formatEther(DAILY_OYS)} OYS a day, IPv6 per /${V6_BITS}, one gasless name per wallet ${ONE_FREE ? 'on' : 'off'}, registrations ${REG_WEEK_PER_IP || 'any'} per IP a week and ${REG_DAILY || 'any'} a day`);
    // SR-09: a missing or misspelt env line is visible
    if (defaulted.length) log(`Names relay: WARNING, defaults in use for ${NETWORK}: ${defaulted.join(', ')}`);
  }
  // continuous audit 25 Dec 2026 (W-6): the relay's balance and the gas of the last 24 hours, for the alerts
  // (OysbioNamesRelayLow); the balance is read again in the background when it is older than a minute
  function metrics() {
    if (!relay) return { relay: false, balance: null, spent24h: null, dailyBudget: null };
    if (Date.now() - balCache.at > 60_000) balance().catch(() => {});
    let s = null;
    try { if (Q) s = Number(formatEther(spent(now() - DAY))); } catch { /* the next scrape */ }
    return { relay: true, balance: balCache.at ? Number(formatEther(balCache.v)) : null, spent24h: s, dailyBudget: Number(formatEther(DAILY_OYS)) };
  }
  // reconcile: run by itself at most every 30 s; returned for the tests
  return { get, apiRelay, apiCommit, apiInfo, resolve, looksLikeName, metrics, reconcile: () => (Q ? reconcile() : Promise.resolve()), address: relay ? relay.address : null };
}

module.exports = { createNames, looksLikeName, powOk, bitsFor, commitPowOk, prefixKey };
