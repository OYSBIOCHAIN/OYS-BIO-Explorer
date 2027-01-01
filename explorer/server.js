'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { createVerifier, toPlain } = require('./lib/verify.js');
const { createAuth } = require('./lib/auth.js');
const seo = require('./lib/seo.js');
const { createValidatorStats } = require('./lib/validators.js');
const { createMultisig } = require('./lib/multisig.js');
const { createFaucet, ipKey, netKey } = require('./lib/faucet.js');
const { createVpnNets } = require('./lib/vpn-nets.js');
const { createLiveSlots } = require('./lib/live-slots.js');
const { createByteBudget, createRateLimiter } = require('./lib/ratelimit.js');
const { crossOriginFor, ownHostFor, parseFaucetOrigin, walletPostFor, fromWalletFor } = require('./lib/cross-origin.js');
const { byteRange } = require('./lib/byte-range.js');
const { createStatus, commonAncestor } = require('./lib/status.js');
const { createGovernance } = require('./lib/governance.js');
const { createSupply } = require('./lib/supply.js');
const { openIndexDb, restoreUserData, startBackups, isCorruption, clearChainData } = require('./lib/dbsafety.js');
const { decodeAbiString, decodeDecimals } = require('./lib/tokenmeta.js');
const { createApprovalAnswers, scanApprovals } = require('./lib/approvals.js');
const { createPrivacy } = require('./lib/privacy.js');
const { createChat } = require('./lib/chat.js');
const { createNames } = require('./lib/names-relay.js');
const { addressQueries, NOT_CHILD } = require('./lib/addr-pages.js');
const { createIntents } = require('./lib/intents.js');
const { createPrivateTx } = require('./lib/private-tx.js');
const { createShielded } = require('./lib/shielded.js');
const { createXchain } = require('./lib/xchain.js');
const { createPrices } = require('./lib/prices.js');
const { createPortfolio } = require('./lib/portfolio.js');
const { createChainStats } = require('./lib/chainstats.js');
const { createAirdrop } = require('./lib/airdrop.js');
const { createMailHas, createTasks } = require('./lib/tasks.js');
const { createTurnstile } = require('./lib/turnstile.js');
const { createEns } = require('./lib/ens.js');
const { createTtlCache, createCostCache } = require('./lib/ttlcache.js');
const { createSourcifyApi } = require('./lib/sourcify-api.js');
const { createNftMedia } = require('./lib/nftmedia.js');
const { createMining } = require('./lib/mining.js');
const { createStudio } = require('./lib/studio.js');
const { createTokenLogos } = require('./lib/tokenlogo.js');
const OWN_LOGOS = require('./lib/own-logos.js');
const { createStaking } = require('./lib/staking.js');
const { feeVaultOf, paysVault, burnedWei } = require('./lib/feevault.js');
const { listedTokens } = require('./lib/addresses.js');
const { createEarn } = require('./lib/earn.js');
const { createRelease } = require('./lib/release.js');
const { createSwap } = require('./lib/swap.js');
const { createMarket } = require('./lib/market.js');
const { createHeavy } = require('./lib/heavy.js');
const { num, big, topicAddr, word, tokenTransfers, flattenCalls } = require('./lib/decode.js');
const { createTraces } = require('./lib/traces.js');
const { rpcOrigins } = require('./lib/csp-origins.js');
const { createBridge } = require('./lib/bridge.js');
const { createCallGuard } = require('./lib/callguard.js');
const { createPQAccountProxy, pqTxDetails } = require('./lib/pqaccount.js');
const { createVaultCalls } = require('./lib/vault-calls.js');
const { decodeCall, decodeLog: decodeAbiLog } = require('./lib/abi-safe.js');
const { txLogs } = require('./lib/tx-logs.js');
const { toFunctionSelector, toEventSelector } = require('viem');
const { formatAbiItem } = require('viem/utils');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  console.error('The explorer needs Node.js 22.13 or newer (node:sqlite module).');
  process.exit(1);
}

const ROOT = path.resolve(__dirname, '..');

function argValue(names) {
  for (let i = 0; i < process.argv.length; i++) {
    const a = process.argv[i];
    for (const n of names) {
      if (a === n) return process.argv[i + 1] || '';
      if (a.startsWith(n + '=')) return a.slice(n.length + 1);
    }
  }
  return '';
}
const readNetwork = (key) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', key, 'network.json'), 'utf8').replace(/^\uFEFF/, ''));
const NETWORKS = (() => {
  const raw = argValue(['--networks', '--network']) || process.env.NETWORKS || process.env.NETWORK || '';
  let keys = [...new Set(raw.split(/[\s,]+/).filter(Boolean))];
  for (const k of keys) {
    if (!/^[a-z0-9-]+$/.test(k) || !fs.existsSync(path.join(ROOT, 'chain', k, 'network.json'))) {
      console.error(`Unknown network: ${k} (chain/${k}/network.json does not exist)`);
      process.exit(1);
    }
  }
  if (!keys.length) {
    keys = fs.readdirSync(path.join(ROOT, 'chain'), { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[a-z0-9-]+$/.test(d.name) && fs.existsSync(path.join(ROOT, 'chain', d.name, 'network.json')))
      .map((d) => ({ key: d.name, testnet: !!readNetwork(d.name).testnet }))
      .sort((a, b) => a.testnet - b.testnet || a.key.localeCompare(b.key))
      .map((n) => n.key);
  }
  if (!keys.length) {
    console.error('No network in chain/ yet. Run the setup first.');
    process.exit(1);
  }
  return keys;
})();
const SINGLE = NETWORKS.length === 1;
const envFor = (name, key) =>
  process.env[`${name}_${key.toUpperCase().replace(/-/g, '_')}`] || (SINGLE ? process.env[name] : '') || '';
const PORT = Number(process.env.PORT || (readNetwork(NETWORKS[0]).ports || {}).explorer || 4000);
const HOST = process.env.HOST || '127.0.0.1';
const BATCH = 50;
const PAGE = 25;
const HELD_MAX = 500; // tokens of one address that are read
// how long the validator statistics of a window are kept before they are worked out again (in the background)
const PERFORMANCE_TTL = { '24h': 30_000, '7d': 5 * 60_000, '30d': 15 * 60_000 };
const SCHEMA = '5';
const ZERO = '0x0000000000000000000000000000000000000000';
const PUBLIC_DIR = path.join(__dirname, 'web', 'dist');
const EXPLORER_URL = process.env.EXPLORER_URL || '';
// App host (APP_URL, e.g. https://app.oys.bio): the same process serves the wallet apps there. Explorer
// pages of the apps move to the app host, and the app host sends every other page back to the explorer.
// APP_URL may carry a path when the app host is on another server and serves this network under a prefix
// (testnet explorer: APP_URL=https://app.oys.bio/testnet). The app host then calls this explorer's API
// from the browser, so POSTs from that origin are accepted (CORS) besides same-site ones.
const APP_URL = String(process.env.APP_URL || '').replace(/\/+$/, '');
if (APP_URL && (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[a-z0-9-]+)?$/i.test(APP_URL) || !EXPLORER_URL)) {
  console.error('APP_URL is not valid or EXPLORER_URL is empty (for example APP_URL=https://app.oys.bio or https://app.oys.bio/testnet, EXPLORER_URL=https://explorer.oys.bio)');
  process.exit(2);
}
const APP_HOST = APP_URL ? new URL(APP_URL).host.toLowerCase() : '';
const APP_ORIGIN = APP_URL ? new URL(APP_URL).origin : '';
const EXPLORER_BASE = EXPLORER_URL.replace(/\/+$/, '');
// Tools served on the app host. Verify contract, network status and governance stay on the explorer.
const APP_PAGE = /^\/(airdrop|trade|swap|bridge|market|liquidity|multisig|multisend|mining|earn|release|staking|faucet|privacy|private|shielded|chat|supply|create|docs|team|portfolio|revoke|names|pay)(\/|$)/;
// Remote networks whose tools this app host also serves, under /<key>/ (APP_REMOTE=testnet). Their pages
// call the remote explorer's API directly, so the CSP allows it.
const APP_REMOTE = new Set(String(process.env.APP_REMOTE || '').split(',').map((x) => x.trim()).filter(Boolean));
const APP_REMOTE_URL = new Map(
  String(process.env.REMOTE_NETWORKS || '').split(',').map((x) => x.trim()).filter(Boolean)
    .map((it) => [it.slice(0, it.indexOf('=')).trim(), it.slice(it.indexOf('=') + 1).trim().replace(/\/+$/, '')])
    .filter(([k, u]) => APP_URL && APP_REMOTE.has(k) && /^https?:\/\/[^\s/]+$/.test(u)),
);
// NFT market host (NFT_URL, e.g. https://nft.oys.bio): the same process serves the NFT market there (collections, items,
// accounts, activity), and the market page of the explorer and of the app host moves to it. NFT_URL may carry a path for a
// network whose NFT pages another server's NFT host serves (testnet explorer: NFT_URL=https://nft.oys.bio/testnet). On the NFT
// host the remote networks of APP_REMOTE are served under /<key>/ too.
const NFT_URL = String(process.env.NFT_URL || '').replace(/\/+$/, '');
if (NFT_URL && (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[a-z0-9-]+)?$/i.test(NFT_URL) || !EXPLORER_URL)) {
  console.error('NFT_URL is not valid or EXPLORER_URL is empty (for example NFT_URL=https://nft.oys.bio or https://nft.oys.bio/testnet)');
  process.exit(2);
}
const NFT_HOST = NFT_URL ? new URL(NFT_URL).host.toLowerCase() : '';
const NFT_ORIGIN = NFT_URL ? new URL(NFT_URL).origin : '';
// pages of the NFT market site (the home page "/" is the market's own on the NFT host)
const NFT_PAGE = /^\/(collections|activity|collection\/0x[0-9a-fA-F]{40}|item\/0x[0-9a-fA-F]{40}\/\d{1,78}|account(\/0x[0-9a-fA-F]{40})?)\/?$/;
// The exchange on its own host (DEX_URL, e.g. https://dex.oys.bio): Trade, Swap, Bridge and Liquidity move there from the app
// host, the same way as the NFT market (a path for a network served by another server's DEX host:
// DEX_URL=https://dex.oys.bio/testnet on the testnet explorer, which then accepts POSTs from that origin too).
const DEX_URL = String(process.env.DEX_URL || '').replace(/\/+$/, '');
if (DEX_URL && (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[a-z0-9-]+)?$/i.test(DEX_URL) || !EXPLORER_URL)) {
  console.error('DEX_URL is not valid or EXPLORER_URL is empty (for example DEX_URL=https://dex.oys.bio or https://dex.oys.bio/testnet)');
  process.exit(2);
}
const DEX_HOST = DEX_URL ? new URL(DEX_URL).host.toLowerCase() : '';
const DEX_ORIGIN = DEX_URL ? new URL(DEX_URL).origin : '';
const DEX_PAGE = /^\/(trade|swap|bridge|liquidity)\/?$/;
// The airdrop on its own host (AIRDROP_URL, e.g. https://airdrop.oys.bio, the same on both explorers): one site for both networks, its
// tasks and their API are on the Testnet. /airdrop and /airdrop/join of every other host move there.
const AIRDROP_URL = String(process.env.AIRDROP_URL || '').replace(/\/+$/, '');
if (AIRDROP_URL && (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(AIRDROP_URL) || !APP_URL)) {
  console.error('AIRDROP_URL is not valid or APP_URL is empty (for example AIRDROP_URL=https://airdrop.oys.bio)');
  process.exit(2);
}
const AIRDROP_HOST = AIRDROP_URL ? new URL(AIRDROP_URL).host.toLowerCase() : '';
const AIRDROP_PAGE = /^\/(tasks|mining|leaderboard|points|rules|join)?\/?$/;
// origins of the tool sites whose pages call this explorer's API from the browser (POST with CORS): the app host and
// the DEX host for every POST but sign-in, the testnet faucet site (FAUCET_ORIGIN, e.g. https://faucet.oys.bio) for
// POST /api/faucet only (lib/cross-origin.js).
let FAUCET_ORIGIN = '';
try {
  FAUCET_ORIGIN = parseFaucetOrigin(process.env.FAUCET_ORIGIN);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const crossAppPost = crossOriginFor({ origins: [APP_ORIGIN, DEX_ORIGIN], faucetOrigin: FAUCET_ORIGIN, airdropOrigin: AIRDROP_URL });
// version 2 of the private transactions has its page on the app host only
const appHostPost = crossOriginFor({ origins: [APP_ORIGIN] });
const ownHostPost = ownHostFor([DEX_ORIGIN, NFT_ORIGIN]);
// OysBio Wallet in the Chrome Web Store: its own private page hands orders to /api/shielded and nothing else (wallet/src/private/). What it sends
// carries no cookie and stands for itself: an order has its proof, a registration and a withdrawal the signature of their account.
const WALLET_ORIGIN = process.env.WALLET_ORIGIN || 'chrome-extension://ehlhmoebnkcbjifpooeaalihnacjoodc';
// and, since wallet 0.10.0, its Chat hands locked messages to the chat relay (lib/cross-origin.js)
const walletPost = walletPostFor(WALLET_ORIGIN);
// only a real extension origin counts, so a wrong WALLET_ORIGIN (null, a web site) opens nothing
const fromWallet = fromWalletFor(WALLET_ORIGIN);
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const MAX_BODY = 10 * 1024 * 1024;
// quotes, deposit reports and relayed withdrawals are a few kilobytes at most
const SMALL_BODY = 64 * 1024;
// /call carries at most 32 KB of call data (64 KB of hex); only contract verification needs MAX_BODY
const CALL_BODY = 256 * 1024;
// /api/call: node time per client a minute and calls at once; see lib/callguard.js. Each network has its own guard
// (createNetwork), so a flood on one network does not slow the other; a node call that hangs gives up after CALL_TIMEOUT_MS so it
// cannot hold the slots.
const CALL_GUARD_OPTS = {
  msPerMinute: Number(process.env.CALL_MS_PER_MIN) || 15000,
  perClient: Number(process.env.CALL_PER_CLIENT) || 4,
  total: Number(process.env.CALL_TOTAL) || 16,
};
const CALL_TIMEOUT_MS = Number(process.env.CALL_TIMEOUT_MS) || 10000;

const TOPIC = {
  Transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  TransferSingle: '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62',
  TransferBatch: '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
  Approval: '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925',
  ApprovalForAll: '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31',
  OwnershipTransferred: '0x8be0079c531659141344cd1fd0a4f28419497f9722a3daafe3b4186f6b6457e0',
  Deposit: '0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c',
  Withdrawal: '0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65',
  EtherReleased: '0xda9d4e5f101b8b9b1c5b76d0c5a9f7923571acfc02376aa076b75a8c080c956b',
  ERC20Released: '0xc0e523490dd523c33b1878c9eb14ff46991e3f5b2cd33710918618f2a39cba1b',
  // written by the node itself at the address of the private vault (testnet, node 1.4.0)
  VaultPayment: '0x3f17b23f01fde5a76f0208c966c28706d378dac230c0e46e6db93a7303f2660d',
  VaultBatch: '0x100a3740d4b7f615f1bfa459c13b9a2dd2b4b9925a2be9d5112dba7ea8c5b1ea',
  VaultPause: '0x23fbef630e4fca02d166ba112b450eb9ebba4d8130c135c92acd2ebc00780916',
};
const RE_HASH = /^0x[0-9a-fA-F]{64}$/;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RE_NUM = /^\d+$/;

const logLine = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n) => '0x' + n.toString(16);
// gas for a read of somebody's token (a normal one uses well under 50,000)
const READ_GAS = '0x7a120';
const httpError = (status, message) => Object.assign(new Error(message), { status });
// what the public sees instead of internal error text: errors we raise on purpose (with a status) keep their own words; anything
// else is logged on the server and answered with this
const PUBLIC_INDEXER_ERROR = 'The indexer is waiting for its node.';
const PUBLIC_INTERNAL_ERROR = 'Internal error. Try again in a minute.';
const publicError = (e) => (e && e.status ? e.message : PUBLIC_INTERNAL_ERROR);
// the backup state in /api/health without the raw error text: a failed copy names server paths ("EACCES: permission denied,
// rename '/var/lib/...'"); the full text stays in the server log and the internal metrics
const PUBLIC_BACKUP_ERROR = 'The last copy failed; the server log has the reason.';
const publicBackupStatus = (b) => ({ ...b, error: b.error ? PUBLIC_BACKUP_ERROR : null, snapshotError: b.snapshotError ? PUBLIC_BACKUP_ERROR : null });
// a contract call that reverted is the caller's answer, not a server fault: 400 with the revert text of the node, cut to
// printable characters and 200 of them; every other unexpected error stays "Internal error"
const revertError = (e) => {
  const m = e && !e.status && /execution reverted(?::\s*(.*))?$/s.exec(String(e.message || ''));
  if (!m) return null;
  const why = String(m[1] || '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 200);
  return httpError(400, why ? 'The contract call reverted: ' + why : 'The contract call reverted.');
};
// 400 pages of 25 = the 10,000 rows the CSV gives; deeper pages only cost the database A whole number: SQLite refuses a LIMIT or
// OFFSET such as 12.5 ("datatype mismatch").
const clampPage = (p) => Math.floor(Math.max(1, Math.min(400, Number(p) || 1)));

const verifier = createVerifier({ dataDir: path.join(__dirname, 'data'), log: logLine });

const clientIp = (req) =>
  (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';

// live connections are also limited per network (an IPv6 /48) and shared fairly when all are held (lib/live-slots.js)
const liveSlots = createLiveSlots({
  max: Number(process.env.LIVE_MAX) || 2000,
  perIp: Number(process.env.LIVE_PER_IP) || 20,
  perNet: Number(process.env.LIVE_PER_NET) || 100,
});
const rankKey = (v) => (v > 0n ? v.toString().padStart(80, '0') : null);

// limits count an IPv6 /64 as one client, as the faucet, mining and privacy limits do. The counter map has a hard size
// (RATE_KEYS, default 50000) with least-recently-used eviction (lib/ratelimit.js)
const limiter = createRateLimiter({ httpError, maxKeys: Number(process.env.RATE_KEYS) || 50000 });
function rateLimit(req, bucket, max, windowSec) {
  limiter.hit(bucket + '|' + ipKey(clientIp(req)), max, windowSec);
}
// sources of verified contracts are kept for good and copied with every backup, and signing in is free
const storedSources = createByteBudget({ httpError, maxBytes: 24 * 1024 * 1024, message: 'The contracts verified from this connection today hold more than 24 MB of source code. Try again tomorrow (UTC).' });
// only windows that are over are dropped: an hourly limit is never reset in the middle of its hour
setInterval(() => limiter.sweep(), 600e3).unref();

// max: the largest body an endpoint takes (10 MB for contract verification; endpoints with small bodies pass less)
function readJson(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let over = false;
    const chunks = [];
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size > max) {
        // The rest of the upload is read and dropped rather than cut off, so the caller gets this answer instead of a
        // broken connection. The proxy in front caps a request body, so what is dropped is bounded.
        over = true;
        chunks.length = 0;
        reject(httpError(413, max >= MAX_BODY ? 'Request body is larger than 10 MB.' : `Request body is larger than ${Math.round(max / 1024)} KB.`));
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!v || typeof v !== 'object' || Array.isArray(v)) return reject(httpError(400, 'Send a JSON object.'));
        resolve(v);
      } catch {
        reject(httpError(400, 'Body is not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function createNetwork(NETWORK, prefix) {
  const CHAIN_DIR = path.join(ROOT, 'chain', NETWORK);
  const network = readNetwork(NETWORK);
  const NET_PORTS = network.ports || {};
  const RPC_URL = envFor('RPC_URL', NETWORK) || `http://127.0.0.1:${NET_PORTS.http || 8545}`;
  const PUBLIC_RPC_URL = envFor('PUBLIC_RPC_URL', NETWORK) || RPC_URL;
  const PUBLIC_RPC_URLS = String(envFor('PUBLIC_RPC_URLS', NETWORK) || PUBLIC_RPC_URL).split(',').map((s) => s.trim()).filter(Boolean);
  const IPC_PATH =
    envFor('IPC_PATH', NETWORK) ||
    (process.platform === 'win32' ? `\\\\.\\pipe\\oysbio-${NETWORK}-rpc.ipc` : path.join(ROOT, 'nodes', NETWORK, 'rpc', 'oysbio.ipc'));
  const DATA_DIR = path.join(__dirname, 'data', NETWORK);
  const log = (...a) => logLine(`[${NETWORK}]`, ...a);
  let ready = false;
  const notReady = () => httpError(503, `The explorer is still waiting for the ${network.name} RPC node.`);

  const labels = {};
  for (const a of network.allocations || []) {
    if (a.address) labels[a.address.toLowerCase()] = a.label;
    if (a.safe && a.safe.toLowerCase() !== String(a.address || '').toLowerCase()) labels[a.safe.toLowerCase()] = `${a.label} (Safe)`;
    if (a.vesting && a.vesting.address) labels[a.vesting.address.toLowerCase()] = `${a.label} (vesting)`;
    if (a.claim && a.claim.address) labels[a.claim.address.toLowerCase()] = `${a.label} (claim)`;
    if (a.timelock && a.timelock.address) labels[a.timelock.address.toLowerCase()] = `${a.label} (timelock)`;
  }
  let clique = { period: network.blockPeriodSeconds, fallbackDelay: 0 };
  let genesisSupplyWei = 0n;
  let genesisContracts = 0;
  try {
    const g = JSON.parse(fs.readFileSync(path.join(CHAIN_DIR, 'genesis.json'), 'utf8').replace(/^﻿/, ''));
    clique = { ...clique, ...g.config.clique };
    for (const acc of Object.values(g.alloc || {})) {
      if (acc && acc.balance) genesisSupplyWei += BigInt(acc.balance);
      if (acc && acc.code && acc.code.length > 2) genesisContracts++;
    }
  } catch {
  }
  const TOTAL_SUPPLY_WEI = genesisSupplyWei > 0n ? genesisSupplyWei : BigInt(network.totalSupply) * 10n ** 18n;
  const TOTAL_SUPPLY = Number(TOTAL_SUPPLY_WEI / 10n ** 18n);
  const FEE_VAULT = feeVaultOf(network); // null on a network without the fee vault rule
  if (FEE_VAULT) labels[FEE_VAULT.address] = 'Fee vault';
  const SERVICE = network.privateVault ? network.privateVault.address.toLowerCase() : ''; // a service contract whose operations the pages of the explorer do not list
  // the address of the first service for private balances(testnet), out of use
  if (network.testnet) labels['0x390c872728abc558e618526c79caf02b518faf5c'] = 'Private balance, retired (OysBio)';

  const callGuard = createCallGuard(CALL_GUARD_OPTS);
  // hybrid accounts: the badge on the address page reads oys_pqAccount through the explorer (no RPC origin in connect-src)
  const pqAccounts = createPQAccountProxy({ rpc, httpError });
  let rpcId = 0;
  async function rpc(method, params = [], { timeoutMs = 0 } = {}) {
    const res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    const j = await res.json();
    if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { code: j.error.code, data: j.error.data });
    return j.result;
  }

  async function rpcBatch(calls, tolerant = false) {
    if (!calls.length) return [];
    const out = new Array(calls.length).fill(null);
    const run = async (idx, size) => {
      for (let start = 0; start < idx.length; start += size) {
        const part = idx.slice(start, start + size);
        const body = part.map((k) => ({ jsonrpc: '2.0', id: k, method: calls[k][0], params: calls[k][1] }));
        const res = await fetch(RPC_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(part.length === 1 ? body[0] : body),
        });
        let arr = await res.json();
        if (part.length === 1 && arr && !Array.isArray(arr)) arr = [arr];
        if (!Array.isArray(arr)) throw new Error((arr && arr.error && arr.error.message) || 'RPC batch failed');
        const retry = [];
        for (const r of arr) {
          if (r.error) {
            if (part.length > 1 && /too large/i.test(r.error.message || '')) {
              retry.push(r.id);
              continue;
            }
            if (!tolerant) throw new Error(`${calls[r.id][0]}: ${r.error.message}`);
            continue;
          }
          out[r.id] = r.result;
        }
        if (retry.length) await run(retry, Math.max(1, Math.floor(part.length / 2)));
      }
    };
    await run(calls.map((_, i) => i), 500);
    return out;
  }

  // the calls inside transactions (lib/traces.js)
  let tracing = false;
  const traces = createTraces({ path: IPC_PATH, meta: (k) => meta(k), setMeta: (k, v) => setMeta(k, v), log });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const { db, recovery: dbRecovery } = openIndexDb({ DatabaseSync, dir: DATA_DIR, log });
  db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);');
  {
    const row = db.prepare("SELECT v FROM meta WHERE k = 'schema'").get();
    if (!row || row.v !== SCHEMA) {
      db.exec(`DROP TABLE IF EXISTS txs; DROP TABLE IF EXISTS transfers; DROP TABLE IF EXISTS tokens;
               DROP TABLE IF EXISTS internal_txs; DROP TABLE IF EXISTS blocks; DROP TABLE IF EXISTS token_balances;
               DROP TABLE IF EXISTS accounts; DROP TABLE IF EXISTS signer_sets; DELETE FROM meta;`);
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS txs (
      hash TEXT PRIMARY KEY, block INTEGER, idx INTEGER, ts INTEGER,
      sender TEXT, recipient TEXT, value TEXT, status INTEGER,
      contract TEXT, gas_used TEXT, fee TEXT, burned TEXT, method TEXT
    );
    CREATE INDEX IF NOT EXISTS txs_sender    ON txs (sender, block DESC);
    CREATE INDEX IF NOT EXISTS txs_recipient ON txs (recipient, block DESC);
    CREATE INDEX IF NOT EXISTS txs_contract  ON txs (contract);
    CREATE INDEX IF NOT EXISTS txs_order     ON txs (block DESC, idx DESC);
    -- the address page and the CSV read each of these three in page order and merge them (internal review of 22 December 2026, EB5)
    CREATE INDEX IF NOT EXISTS txs_sender_page    ON txs (sender, block DESC, idx DESC);
    CREATE INDEX IF NOT EXISTS txs_recipient_page ON txs (recipient, block DESC, idx DESC);
    CREATE INDEX IF NOT EXISTS txs_contract_page  ON txs (contract, block DESC, idx DESC);
    CREATE INDEX IF NOT EXISTS txs_ts        ON txs (ts);
    CREATE TABLE IF NOT EXISTS transfers (
      tx TEXT, log_idx INTEGER, block INTEGER, ts INTEGER, token TEXT,
      sender TEXT, recipient TEXT, value TEXT, token_id TEXT,
      PRIMARY KEY (tx, log_idx)
    );
    CREATE INDEX IF NOT EXISTS transfers_token     ON transfers (token, block DESC);
    CREATE INDEX IF NOT EXISTS transfers_sender    ON transfers (sender, block DESC);
    CREATE INDEX IF NOT EXISTS transfers_recipient ON transfers (recipient, block DESC);
    CREATE INDEX IF NOT EXISTS transfers_sender_page    ON transfers (sender, block DESC, log_idx DESC);
    CREATE INDEX IF NOT EXISTS transfers_recipient_page ON transfers (recipient, block DESC, log_idx DESC);
    CREATE INDEX IF NOT EXISTS transfers_sender_token    ON transfers (sender, token, block DESC, log_idx DESC);
    CREATE INDEX IF NOT EXISTS transfers_recipient_token ON transfers (recipient, token, block DESC, log_idx DESC);
    CREATE TABLE IF NOT EXISTS tokens (
      address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER
    );
    CREATE TABLE IF NOT EXISTS internal_txs (
      tx TEXT, idx INTEGER, block INTEGER, ts INTEGER, type TEXT, depth INTEGER,
      sender TEXT, recipient TEXT, value TEXT, error TEXT,
      PRIMARY KEY (tx, idx)
    );
    CREATE INDEX IF NOT EXISTS internal_sender    ON internal_txs (sender, block DESC);
    CREATE INDEX IF NOT EXISTS internal_recipient ON internal_txs (recipient, block DESC);
    CREATE INDEX IF NOT EXISTS internal_sender_page    ON internal_txs (sender, block DESC, tx, idx);
    CREATE INDEX IF NOT EXISTS internal_recipient_page ON internal_txs (recipient, block DESC, tx, idx);
    CREATE TABLE IF NOT EXISTS blocks (
      number INTEGER PRIMARY KEY, hash TEXT, ts INTEGER, signer TEXT, inturn INTEGER,
      vote_addr TEXT, vote_auth INTEGER
    );
    CREATE INDEX IF NOT EXISTS blocks_signer ON blocks (signer, number DESC);
    CREATE INDEX IF NOT EXISTS blocks_votes  ON blocks (number DESC) WHERE vote_addr IS NOT NULL;
    -- Balances kept up to date while indexing, so holder lists and the rich list are one ranked
    -- index read instead of a sum over every transfer or a balance call per account (OYS-19).
    -- rank_key = the balance as an 80-digit zero-padded string (NULL when 0 or less, and for 0x0).
    CREATE TABLE IF NOT EXISTS token_balances (
      token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder)
    );
    CREATE INDEX IF NOT EXISTS token_balances_rank   ON token_balances (token, rank_key DESC) WHERE rank_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS token_balances_holder ON token_balances (holder) WHERE rank_key IS NOT NULL;
    CREATE TABLE IF NOT EXISTS accounts (
      addr TEXT PRIMARY KEY, txs INTEGER NOT NULL DEFAULT 0, wei TEXT, rank_key TEXT,
      dirty INTEGER NOT NULL DEFAULT 1, checked INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS accounts_rank    ON accounts (rank_key DESC) WHERE rank_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS accounts_dirty   ON accounts (addr) WHERE dirty = 1;
    CREATE INDEX IF NOT EXISTS accounts_checked ON accounts (checked);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS contracts (
      address TEXT PRIMARY KEY, name TEXT, file TEXT, compiler TEXT, optimizer INTEGER, runs INTEGER,
      evm_version TEXT, via_ir INTEGER, match TEXT, abi TEXT, sources TEXT, settings TEXT,
      constructor_args TEXT, constructor_decoded TEXT, license TEXT, verified_by TEXT, verified_at INTEGER
    );
  `);

  const Q = {
    ...addressQueries(db),
    meta: db.prepare('SELECT v FROM meta WHERE k = ?'),
    contract: db.prepare('SELECT * FROM contracts WHERE address = ?'),
    sourceSize: db.prepare('SELECT length(sources) AS n FROM contracts WHERE address = ?'),
    contractBrief: db.prepare('SELECT name, match, verified_at FROM contracts WHERE address = ?'),
    saveContract: db.prepare(`INSERT OR REPLACE INTO contracts
      (address, name, file, compiler, optimizer, runs, evm_version, via_ir, match, abi, sources, settings,
       constructor_args, constructor_decoded, license, verified_by, verified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    verifiedList: db.prepare('SELECT address, name, compiler, match, license, verified_by, verified_at FROM contracts WHERE address NOT IN (SELECT value FROM json_each(?)) ORDER BY verified_at DESC LIMIT ? OFFSET ?'),
    verifiedCount: db.prepare('SELECT COUNT(*) AS n FROM contracts WHERE address NOT IN (SELECT value FROM json_each(?))'),
    setMeta: db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
    insTx: db.prepare(`INSERT OR REPLACE INTO txs
      (hash, block, idx, ts, sender, recipient, value, status, contract, gas_used, fee, burned, method)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    insTransfer: db.prepare(`INSERT OR REPLACE INTO transfers
      (tx, log_idx, block, ts, token, sender, recipient, value, token_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    insToken: db.prepare(`INSERT OR IGNORE INTO tokens (address, name, symbol, decimals, kind, first_block)
      VALUES (?, ?, ?, ?, ?, ?)`),
    insInternal: db.prepare(`INSERT OR REPLACE INTO internal_txs
      (tx, idx, block, ts, type, depth, sender, recipient, value, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    insBlock: db.prepare(`INSERT OR REPLACE INTO blocks (number, hash, ts, signer, inturn, vote_addr, vote_auth)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    blockHash: db.prepare('SELECT hash FROM blocks WHERE number = ?'),
    recentBlocks: db.prepare('SELECT number, ts, signer FROM blocks WHERE number <= ? ORDER BY number DESC LIMIT ?'),
    signerLast: db.prepare('SELECT number, ts FROM blocks WHERE signer = ? ORDER BY number DESC LIMIT 1'),
    signerTotal: db.prepare('SELECT COUNT(*) AS n FROM blocks WHERE signer = ?'),
    signerSince: db.prepare('SELECT COUNT(*) AS n FROM blocks WHERE signer = ? AND number > ?'),
    recentVotes: db.prepare(`SELECT number, ts, signer, vote_addr, vote_auth FROM blocks
      WHERE vote_addr IS NOT NULL ORDER BY number DESC LIMIT ?`),
    hasToken: db.prepare('SELECT 1 AS x FROM tokens WHERE address = ?'),
    token: db.prepare('SELECT * FROM tokens WHERE address = ?'),
    tokenBySymbol: db.prepare('SELECT address FROM tokens WHERE (lower(symbol) = lower(?) OR lower(name) = lower(?)) AND address NOT IN (SELECT value FROM json_each(?)) LIMIT 2'),
    tokenCount: db.prepare('SELECT COUNT(*) AS n FROM tokens'),
    tokenTransfers: db.prepare('SELECT * FROM transfers WHERE token = ? ORDER BY block DESC, log_idx DESC LIMIT ? OFFSET ?'),
    tokenTransferCount: db.prepare('SELECT COUNT(*) AS n FROM transfers WHERE token = ?'),
    hasTx: db.prepare('SELECT 1 AS x FROM txs WHERE hash = ?'),
    hasTransfer: db.prepare('SELECT 1 AS x FROM transfers WHERE tx = ? AND log_idx = ?'),
    transfersAfter: db.prepare('SELECT token, sender, recipient, value FROM transfers WHERE block > ?'),
    txsAfter: db.prepare('SELECT sender, recipient, contract FROM txs WHERE block > ?'),
    internalsAfter: db.prepare('SELECT sender, recipient FROM internal_txs WHERE block > ?'),
    signersAfter: db.prepare('SELECT DISTINCT signer FROM blocks WHERE number > ? AND signer IS NOT NULL'),
    tbGet: db.prepare('SELECT bal FROM token_balances WHERE token = ? AND holder = ?'),
    tbSet: db.prepare('INSERT OR REPLACE INTO token_balances (token, holder, bal, rank_key) VALUES (?, ?, ?, ?)'),
    tbPage: db.prepare(`SELECT holder, bal FROM token_balances WHERE token = ? AND rank_key IS NOT NULL
      ORDER BY rank_key DESC LIMIT ? OFFSET ?`),
    tbCount: db.prepare('SELECT COUNT(*) AS n FROM token_balances WHERE token = ? AND rank_key IS NOT NULL'),
    tbAll: db.prepare('SELECT bal FROM token_balances WHERE token = ? AND rank_key IS NOT NULL'),
    // read through heldTokens()
    tbHolder: db.prepare(`SELECT token, bal FROM token_balances WHERE holder = ? AND rank_key IS NOT NULL ORDER BY rowid LIMIT ${HELD_MAX}`),
    accTouch: db.prepare(`INSERT INTO accounts (addr, txs, dirty) VALUES (?, ?, 1)
      ON CONFLICT(addr) DO UPDATE SET txs = max(0, txs + excluded.txs), dirty = 1`),
    accDirty: db.prepare('SELECT addr FROM accounts WHERE dirty = 1 LIMIT ?'),
    accStale: db.prepare('SELECT addr FROM accounts ORDER BY checked ASC LIMIT ?'),
    accSet: db.prepare('UPDATE accounts SET wei = ?, rank_key = ?, dirty = 0, checked = ? WHERE addr = ?'),
    accPage: db.prepare('SELECT addr, txs, wei FROM accounts WHERE rank_key IS NOT NULL ORDER BY rank_key DESC LIMIT ? OFFSET ?'),
    accRanked: db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE rank_key IS NOT NULL'),
    accCount: db.prepare('SELECT COUNT(*) AS n FROM accounts'),
    addrTransferCount: db.prepare('SELECT COUNT(*) AS n FROM transfers WHERE sender = ? OR recipient = ?'),
    txInternals: db.prepare('SELECT * FROM internal_txs WHERE tx = ? ORDER BY idx'),
    addrInternalCount: db.prepare('SELECT COUNT(*) AS n FROM internal_txs WHERE sender = ? OR recipient = ?'),
    internalCount: db.prepare('SELECT COUNT(*) AS n FROM internal_txs'),
    latestTxs: db.prepare('SELECT * FROM txs ORDER BY block DESC, idx DESC LIMIT ? OFFSET ?'),
    countTxs: db.prepare('SELECT COUNT(*) AS n FROM txs'),
    burned: db.prepare('SELECT SUM(CAST(burned AS REAL)) AS b FROM txs'),
    addrCount: db.prepare('SELECT COUNT(*) AS n FROM txs WHERE sender = ? OR recipient = ? OR contract = ?'),
    addrSpan: db.prepare(`SELECT MIN(ts) AS first, MAX(ts) AS last FROM txs WHERE sender = ? OR recipient = ? OR contract = ?`),
    // the same without the operations of one service contract
    plainCount: db.prepare('SELECT COUNT(*) AS n FROM txs WHERE (sender = ? OR recipient = ? OR contract = ?) AND recipient IS NOT ? AND contract IS NOT ?'),
    plainSpan: db.prepare('SELECT MIN(ts) AS first, MAX(ts) AS last FROM txs WHERE (sender = ? OR recipient = ? OR contract = ?) AND recipient IS NOT ? AND contract IS NOT ?'),
    plainInternalCount: db.prepare('SELECT COUNT(*) AS n FROM internal_txs WHERE (sender = ? OR recipient = ?) AND sender IS NOT ? AND recipient IS NOT ? AND ' + NOT_CHILD),
    creator: db.prepare('SELECT hash, sender FROM txs WHERE contract = ? LIMIT 1'),
    internalCreator: db.prepare("SELECT tx, sender FROM internal_txs WHERE recipient = ? AND type LIKE 'CREATE%' LIMIT 1"),
    daily: db.prepare('SELECT ts / 86400 AS d, COUNT(*) AS n FROM txs WHERE ts >= ? GROUP BY d'),
  };
  const meta = (k) => {
    const r = Q.meta.get(k);
    return r ? r.v : null;
  };
  const setMeta = (k, v) => Q.setMeta.run(k, String(v));
  setMeta('schema', SCHEMA);

  const vstats = createValidatorStats({ db, rpc, rpcBatch, hex, clique, log });
  const heavy = createHeavy({ file: path.join(DATA_DIR, 'index.db'), log });
  const vaultCalls = createVaultCalls({ db, httpError, indexed: () => indexed });
  // bodies sized to what each API needs: a Safe transaction carries at most 64 KB of call data
  const msig = createMultisig({ db, rpc, rpcBatch, systemContracts: () => systemContracts(), network, httpError, rateLimit, readJson: (r) => readJson(r, 512 * 1024), log });
  const studio = createStudio({ db, Q, rpc, rateLimit, readJson: (r) => readJson(r, SMALL_BODY), httpError, log });
  const logos = createTokenLogos({ rpc, own: OWN_LOGOS });
  const faucet = createFaucet({ NETWORK, network, ROOT, DATA_DIR, db, rpc, systemContracts: () => systemContracts(), envFor, httpError, rateLimit, readJson: (r) => readJson(r, SMALL_BODY), clientIp, log, logos });
  // the names contract's metadata (Kind, Expiry) is read live, never from the six-hour cache
  const namesLive = (token) => {
    const r = systemContracts();
    const n = r && r.contracts && r.contracts.OysBioNames;
    return !!(n && typeof n.address === 'string' && n.address.toLowerCase() === token);
  };
  const nftMedia = createNftMedia({ rpc, gateway: envFor('NFT_IPFS_GATEWAY', NETWORK) || 'https://ipfs.io', log, live: namesLive });
  const privacy = createPrivacy({ NETWORK, network, ROOT, DATA_DIR, rpc, systemContracts: () => systemContracts(), envFor, httpError, rateLimit, readJson: (r) => readJson(r, SMALL_BODY), clientIp, log });
  // OysBio Chat (lib/chat.js): reads the chat contract for the app and relays sealed messages; it never sees a key or a text
  // OysBio Names (lib/names-relay.js): free, optional wallet names (5-10 characters) and their gasless relay
  const names = createNames({ NETWORK, network, ROOT, DATA_DIR, db, rpc, systemContracts: () => systemContracts(), envFor, httpError, rateLimit, readJson: (r, max = 4 * 1024) => readJson(r, max), clientIp, log });
  const chat = createChat({ NETWORK, network, ROOT, rpc, db, systemContracts: () => systemContracts(), envFor, httpError, rateLimit, readJson: (r, max = 16 * 1024) => readJson(r, max), log, clientKey: (req) => ipKey(clientIp(req)) });
  const staking = createStaking({ NETWORK, network, rpc, systemContracts: () => systemContracts(), envFor, httpError, getSigners: () => getSigners(), log });
  const earn = createEarn({ NETWORK, network, rpc, systemContracts: () => systemContracts(), envFor, httpError });
  // the release contract: what a grant releases when, and its requests (which contract: web/src/lib/release-config.js)
  const release = createRelease({ db, rpc, rpcBatch, network, httpError, log });
  const swap = createSwap({ db, rpc, rpcBatch, systemContracts: () => systemContracts(), network, logos, httpError, log });
  const market = createMarket({ db, rpc, rpcBatch, systemContracts: () => systemContracts(), network, httpError, log, nftMedia, heavy });
  // an NFT's picture (or the collection's, id "collection") as bytes and type, or null when there is none
  async function picture(token, id) {
    const m = id === 'collection' ? await nftMedia.contractMeta(token) : await nftMedia.media(token, id);
    const d = m && m.image ? /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/is.exec(m.image) : null;
    return d ? { type: d[1].toLowerCase(), body: Buffer.from(d[2], 'base64') } : null;
  }
  const bridge = createBridge({ db, rpc, systemContracts: () => systemContracts(), network, httpError, log });
  const intents = createIntents({ NETWORK, network, ROOT, db, rpc, systemContracts: () => systemContracts(), envFor, httpError, rateLimit, readJson: (r) => readJson(r, SMALL_BODY), log, swap, bridge, clientKey: (r) => ipKey(clientIp(r)) });
  // private transactions signed by the validators (testnet, private-tx/): sealed boxes, passed through only
  const privateTx = createPrivateTx({ NETWORK, network, envFor, httpError, rateLimit, readJson, clientKey: (r) => ipKey(clientIp(r)), log });
  // version 2 of them (testnet, shielded/service/): public data, orders with their proof and sealed messages, passed through only
  const shieldedTx = createShielded({ NETWORK, network, envFor, httpError, rateLimit, readJson, clientIp, log });
  async function shielded(req, p, params) {
    if (req.method === 'GET' || req.method === 'HEAD') return shieldedTx.get(req, p, params);
    if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
    if (appHostPost(req, '/shielded' + p) || fromWallet(req)) { if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw httpError(415, 'Send JSON.'); } else auth.checkSameSite(req);
    return shieldedTx.post(req, p);
  }
  // the private bridge between other chains (Intents 1Click): quotes and their state, no funds held here
  const xchain = createXchain({ NETWORK, network, systemContracts: () => systemContracts(), envFor, httpError, rateLimit, readJson: (r) => readJson(r, SMALL_BODY), log });
  // The tokens of an address: at most HELD_MAX, the first it received. Anybody can send it that many worthless ones, so the listed
  // tokens it holds are always among them, and cut says that there may be more.
  function heldTokens(a) {
    const rows = Q.tbHolder.all(a);
    if (rows.length < HELD_MAX) return { rows, cut: false };
    const have = new Set(rows.map((r) => r.token));
    const more = listedTokens(systemContracts()).filter((t) => !have.has(t)).map((t) => ({ token: t, bal: (Q.tbGet.get(t, a) || {}).bal })).filter((r) => r.bal && BigInt(r.bal) > 0n);
    return { rows: [...more, ...rows], cut: true };
  }
  // market prices (CoinGecko, cached) for OysBio Wallet and the Portfolio page; OYS from this network's own pools on Mainnet only
  // (Testnet coins have no value), and what one address holds across chains for the Portfolio page OYS_REFERENCE_USD_<NETWORK>:
  // the OYS reference price shown while no pool prices OYS
  const prices = createPrices({ log, oysUsd: async () => (network.testnet ? null : ((await swap.apiInfo()) || {}).oysUsd), oysReferenceUsd: network.testnet ? null : envFor('OYS_REFERENCE_USD', NETWORK) || null });
  const portfolio = createPortfolio({
    network: { ...network, name: network.name || 'OysBio Chain' }, prices, httpError, rateLimit, log,
    clientKey: (req) => ipKey(clientIp(req)), // each client's share of the fresh reads (an IPv6 /64 is one client)
    own: async (a) => {
      const [balance] = await rpcBatch([['eth_getBalance', [a, 'latest']]]);
      const sc = systemContracts() || {};
      const woys = String((sc.swap && sc.swap.woys) || '').toLowerCase();
      const held = heldTokens(a);
      const holdings = held.rows.map((r) => {
        const m = Q.token.get(r.token) || {};
        return { token: r.token, name: m.name, symbol: m.symbol, decimals: m.decimals, kind: m.kind, balance: r.bal, wrapped: !!woys && r.token === woys };
      });
      return { balance: balance ? BigInt(balance).toString() : '0', holdings, partial: held.cut };
    },
  });
  // the Stats page: the network now, totals, a row per day and top lists, from this explorer's index
  // ENS names of addresses (read on Ethereum) and ENS names in the search
  const ens = createEns({ log });
  const chainstats = createChainStats({ db, rpc, labelFor: (a) => labelFor(a, null), network, signers: async () => (await getSigners()) || [], genesisContracts, heavy });
  // the season airdrop runs only on a network with chain/<network>/airdrop-season.json: { season: { name, from, to }, skip: [addresses] }.
  // Every address in the network file and in the address book is ours and never takes part.
  const airdropPlan = (() => { try { return JSON.parse(fs.readFileSync(path.join(CHAIN_DIR, 'airdrop-season.json'), 'utf8')); } catch { return {}; } })();
  const airdropOurs = () => ['network.json', 'contracts.json'].flatMap((f) => { try { return fs.readFileSync(path.join(CHAIN_DIR, f), 'utf8').match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) || []; } catch { return []; } });
  const airdrop = createAirdrop({ db, heavy, httpError, season: airdropPlan.season || null, skip: [...new Set([...(airdropPlan.skip || []), ...Object.keys(labels), ...(airdropPlan.season ? airdropOurs() : [])].map((a) => a.toLowerCase()))], registry: () => systemContracts() || {} });
  // which addresses joined from one network is kept as a mark made with this salt, never the network itself
  const tasksSalt = () => {
    const file = path.join(DATA_DIR, 'tasks-salt');
    if (!fs.existsSync(file)) fs.writeFileSync(file, require('node:crypto').randomBytes(32).toString('hex'), { mode: 0o600 });
    return fs.readFileSync(file, 'utf8').trim();
  };
  // the key that our Discord bot shows when it reports the role Early: a file with 64 hex figures, named by TASKS_EARLY_KEY_FILE. Without it that door does not exist
  const keyIn = (f, what) => { if (!f) return null; try { return fs.readFileSync(f, 'utf8').trim() || null; } catch (e) { log(`tasks: the key for ${what} cannot be read (${e.code || 'error'})`); return null; } };
  const tasksEarlyKey = () => keyIn(process.env.TASKS_EARLY_KEY_FILE, 'the role Early');
  // and the key with which we ask our mail server who has a mailbox (TASKS_MAIL_KEY_FILE). Without it that task gives no points
  const tasksMail = () => createMailHas({ url: process.env.TASKS_MAIL_URL || 'https://email.oys.bio/api/airdrop/has', key: keyIn(process.env.TASKS_MAIL_KEY_FILE, 'the mail task') });
  // a contract? An ordinary wallet that handed its work to a contract (EIP-7702) has the mark 0xef0100 and that address as its code
  const hasCode = async (a) => { const code = String((await rpc('eth_getCode', [a, 'latest'])) || '0x'); return code !== '0x' && !/^0xef0100[0-9a-f]{40}$/i.test(code); };
  // the tasks of the airdrop run only on a network with chain/<network>/airdrop-tasks.json (the Testnet), in a database of their own.
  // Without TURNSTILE_SITE_KEY and TURNSTILE_SECRET nobody can join.
  const tasksPlan = (() => { try { return JSON.parse(fs.readFileSync(path.join(CHAIN_DIR, 'airdrop-tasks.json'), 'utf8')); } catch { return null; } })();
  // The people who joined cannot be read from the chain again: a copy is made every hour (backup/tasks.db). When the file is broken, or
  // anything else goes wrong here, only the tasks are off; the file is left as it is, and the explorer goes on.
  let tasks, tasksDb = null;
  // VPN_LIST=on: nobody joins or does the monthly human check through a VPN or a rented server (lib/vpn-nets.js). The list is read once a day; no visitor's address leaves this server
  const vpn = tasksPlan && process.env.VPN_LIST === 'on' ? createVpnNets({ file: path.join(DATA_DIR, 'vpn-nets.txt'), log }) : null;
  if (vpn) { vpn.refresh(); setInterval(() => vpn.refresh(), 600_000).unref(); }
  try {
    tasks = createTasks({ index: db, config: tasksPlan, registry: () => systemContracts() || {}, ours: tasksPlan ? [...new Set([...Object.keys(labels), ...airdropOurs()])] : [],
      open: () => {
        // a missing file with a copy beside it is a mistake of somebody, not a new beginning: an empty file would replace the copies within two hours
        if (!fs.existsSync(path.join(DATA_DIR, 'tasks.db')) && fs.existsSync(path.join(DATA_DIR, 'backup', 'tasks.db'))) throw new Error('tasks.db is missing but there is a copy of it');
        tasksDb = new DatabaseSync(path.join(DATA_DIR, 'tasks.db')); tasksDb.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;'); return tasksDb; },
      salt: tasksPlan ? tasksSalt() : undefined, earlyKey: tasksPlan ? tasksEarlyKey() : null, mailHas: tasksPlan ? tasksMail() : null, vpn, copyTo: path.join(DATA_DIR, 'backup', 'tasks.db'), hasCode,
      check: createTurnstile({ siteKey: process.env.TURNSTILE_SITE_KEY, secret: process.env.TURNSTILE_SECRET, action: 'airdrop-join', hosts: [AIRDROP_URL || APP_ORIGIN].filter(Boolean).map((u) => new URL(u).hostname) }),
      httpError, rateLimit, readJson: (r) => readJson(r, 4096), clientIp, netKey, log });
  } catch (e) {
    try { if (tasksDb) tasksDb.close(); } catch { /* it never opened */ }
    log(`!!! THE AIRDROP TASKS ARE OFF: ${e.message}. Nobody can join and no points are counted until this is repaired. People: ${path.join(DATA_DIR, 'tasks.db')}, last good copy: ${path.join(DATA_DIR, 'backup', 'tasks.db')}`);
    const off = async () => { throw httpError(503, 'The points of the airdrop do not answer right now. Try again later.'); };
    tasks = { apiBoard: off, apiInfo: off, apiAccount: off, apiJoin: off, apiCheck: off, apiEarly: off, apiAward: off, stop() {}, metrics: () => ({ block: 0, error: true }) };
  }
  const mining = createMining({ NETWORK, network, ROOT, rpc, systemContracts: () => systemContracts(), envFor, httpError, rateLimit, readJson: (r) => readJson(r, SMALL_BODY), clientIp, log, solved: (a) => { if (tasks.solved) tasks.solved(a); },
    pointsDb: () => { const d = new DatabaseSync(path.join(DATA_DIR, 'mining-points.db')); d.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;'); return d; } });
  const status = createStatus({ db, rpc, network, publicRpcUrls: PUBLIC_RPC_URLS, consensus: () => consensus(), registry: () => registry(), labels, getIndexed: () => indexed, meta, setMeta, log });
  const govern = createGovernance({ db, rpc, systemContracts: () => systemContracts(), network, labels, log, pqAccount: msig.pqAccount });
  if (FEE_VAULT) {
    // Rows indexed from the fee vault block on by an explorer that did not know the rule yet: nothing was burned there.
    const fixed = db.prepare("UPDATE txs SET burned = '0' WHERE block >= ? AND burned IS NOT NULL AND burned <> '0'").run(FEE_VAULT.block).changes;
    log(`fee vault from block ${FEE_VAULT.block} to ${FEE_VAULT.address}${fixed ? `; burned set to 0 on ${fixed} transactions indexed earlier` : ''}`);
  }
  const supply = createSupply({ rpcBatch, network, totalSupplyWei: TOTAL_SUPPLY_WEI, burnedWei: () => totals().burned });
  if (dbRecovery) {
    try {
      dbRecovery.restored = restoreUserData(db, dbRecovery.backup, log);
    } catch (e) {
      dbRecovery.restoreError = e.message;
      log(`WARNING: user data could not be restored: ${e.message}`);
    }
    setMeta('db_recovered_at', dbRecovery.at);
    setMeta('db_recovered_reason', dbRecovery.reason + (dbRecovery.backup ? '' : ' (no good backup: user data lost)') + (dbRecovery.snapshot ? '; index restored from snapshot' : '; index rebuilt from block 0'));
  }
  const backups = startBackups({ db, dir: DATA_DIR, log, canSnapshot: () => lastHeadSeen != null && indexed >= lastHeadSeen - 5 });
  // Sourcify's verification API (v2) for Foundry and Hardhat, on this explorer's verifier (lib/sourcify-api.js)
  const sourcify = createSourcifyApi({
    chainId: network.chainId, rpc, verify: (a, w, t) => verifier.verify(a, w, t), refusal: (w) => verifier.refusal(w), reserve: (w) => verifier.reserve(w), callerKey: (r) => ipKey(clientIp(r)), getContract: (a) => Q.contract.get(a), readJson: (r) => readJson(r), rateLimit, log,
    getCreatorTx: (a) => { const c = Q.creator.get(a); if (c) return c.hash; const i = Q.internalCreator.get(a); return i ? i.tx : null; },
    save: (r, who) => {
      const sources = JSON.stringify(r.sources);
      storedSources.take(who.caller, Buffer.byteLength(sources));
      Q.saveContract.run(r.address, r.name, r.file, r.compiler, r.optimizer ? 1 : 0, r.runs, r.evmVersion, r.viaIR ? 1 : 0,
        r.match, JSON.stringify(r.abi), sources, JSON.stringify(r.settings),
        r.constructorArgs, r.constructorDecoded ? JSON.stringify(r.constructorDecoded) : null, r.license, 'sourcify-api', Math.floor(Date.now() / 1000));
      abiCache.delete(r.address);
      backups.touch();
    },
  });

  const REGISTRY_FILE = path.join(CHAIN_DIR, 'validators.json');
  let registryCache = { mtime: -1, list: [] };
  function registry() {
    let mtime = 0;
    try {
      mtime = fs.statSync(REGISTRY_FILE).mtimeMs;
    } catch {
      return [];
    }
    if (mtime !== registryCache.mtime) {
      try {
        const j = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8').replace(/^﻿/, ''));
        const list = (j.validators || []).filter((v) => /^0x[0-9a-fA-F]{40}$/.test(v.address || '')).map((v) => ({
          address: v.address.toLowerCase(), name: String(v.name || '').slice(0, 60), operator: String(v.operator || '').slice(0, 80),
          location: String(v.location || '').slice(0, 60), status: String(v.status || '').slice(0, 20),
          added: v.added || null, removed: v.removed || null, reason: String(v.reason || '').slice(0, 200),
          addedBlock: Number.isInteger(v.addedBlock) ? v.addedBlock : null, removedBlock: Number.isInteger(v.removedBlock) ? v.removedBlock : null,
          replacedBy: /^0x[0-9a-fA-F]{40}$/.test(v.replacedBy || '') ? v.replacedBy.toLowerCase() : null,
        }));
        registryCache = { mtime, list };
      } catch (e) {
        log(`validators.json could not be read: ${e.message}`);
        registryCache = { mtime, list: [] };
      }
    }
    return registryCache.list;
  }
  const regEntry = (a) => registry().find((v) => v.address === a) || null;

  const liveClients = new Set();
  // a reader that stops reading is dropped once 1 MB waits for it, instead of the process holding its backlog without a limit;
  // the browser reconnects on its own
  const LIVE_BACKLOG = Number(process.env.LIVE_BACKLOG) || 1024 * 1024;
  function liveWrite(res, msg) {
    if (res.writableLength > LIVE_BACKLOG) {
      liveClients.delete(res);
      res.destroy();
      return;
    }
    res.write(msg);
  }
  function broadcast(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of liveClients) liveWrite(res, msg);
  }
  setInterval(() => {
    for (const res of liveClients) liveWrite(res, ': ping\n\n');
  }, 20000);

  async function fetchTokenMeta(addr) {
    const call = (data) => ['eth_call', [{ to: addr, data, gas: READ_GAS }, 'latest']];
    const [name, symbol, decimals] = await rpcBatch(
      [call('0x06fdde03'), call('0x95d89b41'), call('0x313ce567')],
      true
    );
    return {
      name: name && name !== '0x' ? decodeAbiString(name, 64) : null,
      symbol: symbol && symbol !== '0x' ? decodeAbiString(symbol, 16) : null,
      decimals: decodeDecimals(decimals),
    };
  }
  function decodeLog(l) {
    const t = l.topics || [];
    const A = (x) => ({ type: 'address', value: x });
    const U = (x) => ({ type: 'uint256', value: x == null ? null : big(x).toString() });
    switch (t[0]) {
      case TOPIC.Transfer:
        if (t.length === 4) return { name: 'Transfer', args: { from: A(topicAddr(t[1])), to: A(topicAddr(t[2])), tokenId: U(t[3]) } };
        if (t.length === 3) return { name: 'Transfer', args: { from: A(topicAddr(t[1])), to: A(topicAddr(t[2])), value: U(word(l.data, 0)) } };
        break;
      case TOPIC.Approval:
        if (t.length === 3) return { name: 'Approval', args: { owner: A(topicAddr(t[1])), spender: A(topicAddr(t[2])), value: U(word(l.data, 0)) } };
        if (t.length === 4) return { name: 'Approval', args: { owner: A(topicAddr(t[1])), approved: A(topicAddr(t[2])), tokenId: U(t[3]) } };
        break;
      case TOPIC.ApprovalForAll:
        if (t.length === 3) return { name: 'ApprovalForAll', args: { owner: A(topicAddr(t[1])), operator: A(topicAddr(t[2])), approved: { type: 'bool', value: big(word(l.data, 0)) !== 0n } } };
        break;
      case TOPIC.OwnershipTransferred:
        if (t.length === 3) return { name: 'OwnershipTransferred', args: { previousOwner: A(topicAddr(t[1])), newOwner: A(topicAddr(t[2])) } };
        break;
      case TOPIC.Deposit:
        if (t.length === 2) return { name: 'Deposit', args: { account: A(topicAddr(t[1])), amount: U(word(l.data, 0)) } };
        break;
      case TOPIC.Withdrawal:
        if (t.length === 2) return { name: 'Withdrawal', args: { account: A(topicAddr(t[1])), amount: U(word(l.data, 0)) } };
        break;
      case TOPIC.EtherReleased:
        return { name: 'EtherReleased', args: { amount: U(word(l.data, 0)) } };
      case TOPIC.ERC20Released:
        if (t.length === 2) return { name: 'ERC20Released', args: { token: A(topicAddr(t[1])), amount: U(word(l.data, 0)) } };
        break;
      case TOPIC.VaultPayment:
        if (t.length === 3) return { name: 'VaultPayment', args: { to: A(topicAddr(t[1])), batch: U(t[2]), amount: U(word(l.data, 0)) } };
        break;
      case TOPIC.VaultBatch:
        if (t.length === 2) return { name: 'VaultBatch', args: { batch: U(t[1]), digest: { type: 'bytes32', value: word(l.data, 0) }, book: { type: 'bytes32', value: word(l.data, 1) }, total: U(word(l.data, 2)) } };
        break;
      case TOPIC.VaultPause:
        // one attestor pauses until a block; attestor 0: all of them ended the pause in this block
        if (t.length === 3) return { name: 'VaultPause', args: { counter: U(t[1]), attestor: A(topicAddr(t[2])), until: U(word(l.data, 0)) } };
        break;
    }
    return null;
  }

  let indexed = Number(meta('last_block') ?? -1);
  let lastHeadSeen = null;
  let indexerError = null;
  // public answers say only that the indexer waits; the node's own error text (paths, sqlite, fetch) stays in the log
  const publicIndexerError = () => (indexerError ? PUBLIC_INDEXER_ERROR : null);

  async function checkGenesis() {
    const id = num(await rpc('eth_chainId', []));
    if (id !== network.chainId) {
      throw new Error(`RPC ${RPC_URL} serves chain ID ${id}, not ${network.chainId} (${NETWORK}). The index was not touched.`);
    }
    const g = await rpc('eth_getBlockByNumber', ['0x0', false]);
    const known = meta('genesis');
    if (known && known !== g.hash) {
      log('The genesis changed (chain reset). The old index was removed.');
      clearChainData(db);
      vstats.onReset();
      heavy.forget();
      abiCache.clear();
      setMeta('schema', SCHEMA);
      indexed = -1;
    }
    setMeta('genesis', g.hash);
  }

  async function rewindIfReorg() {
    if (indexed < 0) return;
    const b = await rpc('eth_getBlockByNumber', [hex(indexed), false]);
    if (b && b.hash === meta('last_hash')) return;
    const syncing = await rpc('eth_syncing').catch(() => false);
    if (syncing || !b) {
      const head = num(await rpc('eth_blockNumber'));
      if (syncing || head < indexed) {
        throw new Error(`RPC node is still syncing (node at #${head}${syncing && syncing.highestBlock ? ` of #${num(syncing.highestBlock)}` : ''}, explorer index at #${indexed}); waiting for it`);
      }
    }
    let back = indexed;
    let miss = indexed;
    for (let step = 1; back >= 0; step = Math.min(step * 2, 4096)) {
      miss = back;
      back = Math.max(-1, back - step);
      if (back < 0) break;
      const row = Q.blockHash.get(back);
      const nb = await rpc('eth_getBlockByNumber', [hex(back), false]);
      if (row && nb && row.hash === nb.hash) break;
    }
    const ancestor = await commonAncestor(back, miss, async (n) => {
      const row = Q.blockHash.get(n);
      const nb = await rpc('eth_getBlockByNumber', [hex(n), false]);
      return !!(row && nb && row.hash === nb.hash);
    });
    const oldHash = meta('last_hash');
    let safeReverted = false;
    log(`Reorg detected at block ${indexed}. The index goes back to block ${back} (the last common block).`);
    if (lastSafeHead != null && lastSafeHead > back) {
      const row = Q.blockHash.get(lastSafeHead);
      const nb = await rpc('eth_getBlockByNumber', [hex(lastSafeHead), false]);
      if (row && (!nb || nb.hash !== row.hash)) {
        safeReorgs++;
        safeReverted = true;
        log(`CRITICAL WARNING: a reorg reverted the safe block ${lastSafeHead} (${row.hash}). Follow the emergency runbook.`);
        broadcast('safe-reorg', { safeHead: lastSafeHead, hash: row.hash });
      }
    }
    try {
      const first = ancestor + 1 <= indexed ? await rpc('eth_getBlockByNumber', [hex(ancestor + 1), false]) : null;
      status.recordReorg({ oldHead: indexed, oldHash, ancestor, newHash: first ? first.hash : null, safeReverted });
    } catch (e) {
      log(`Status: reorg not recorded: ${e.message}`);
    }
    db.exec('BEGIN');
    try {
      const dropped = Q.transfersAfter.all(back);
      applyFlows(dropped, -1n);
      const undo = new Map();
      const touch = (a, n) => {
        if (a && a !== ZERO) undo.set(a, (undo.get(a) || 0) + n);
      };
      for (const r of Q.txsAfter.all(back)) [r.sender, r.recipient, r.contract].forEach((a) => touch(a, -1));
      for (const r of Q.internalsAfter.all(back)) [r.sender, r.recipient].forEach((a) => touch(a, 0));
      for (const r of Q.signersAfter.all(back)) touch(r.signer, 0);
      for (const r of dropped) touch(r.recipient, 0);
      for (const [a, n] of undo) Q.accTouch.run(a, n);
      for (const t of ['txs', 'transfers', 'internal_txs']) db.prepare(`DELETE FROM ${t} WHERE block > ?`).run(back);
      db.prepare('DELETE FROM blocks WHERE number > ?').run(back);
      db.prepare('DELETE FROM tokens WHERE first_block > ?').run(back);
      // The pointer moves in the same transaction as the rows, to the hash this index keeps for that block: a failed node read
      // must not leave it on the old tip.
      const kept = back >= 0 ? Q.blockHash.get(back) : null;
      setMeta('last_block', back);
      setMeta('last_hash', kept ? kept.hash : '');
      db.exec('COMMIT');
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // SQLite may already have rolled the transaction back (for example on a full disk)
      }
      throw e;
    }
    indexed = back;
    vstats.onRewind(back);
    govern.onRewind(back);
    heavy.forget();
    broadcast('reorg', { from: back + 1 });
  }

  async function indexOnce() {
    await rewindIfReorg();
    const head = num(await rpc('eth_blockNumber'));
    lastHeadSeen = head;
    const catchingUp = head - indexed > BATCH * 4;
    while (indexed < head) {
      const from = indexed + 1;
      const to = Math.min(head, from + BATCH - 1);
      const nums = [];
      for (let n = from; n <= to; n++) nums.push(n);
      const blocks = await rpcBatch(nums.map((n) => ['eth_getBlockByNumber', [hex(n), true]]));
      if (blocks.some((b) => !b)) break;
      let prev = indexed >= 0 ? meta('last_hash') : null;
      let broken = false;
      for (const b of blocks) {
        if (prev && b.parentHash !== prev) broken = true;
        prev = b.hash;
      }
      if (broken) {
        log(`The chain changed while blocks ${from}-${to} were read; reading them again.`);
        break;
      }
      const sealers = await rpcBatch(blocks.map((b) => ['clique_getSigner', [b.hash]]), true);
      const withTx = blocks.filter((b) => b.transactions.length);
      const receiptsList = await rpcBatch(withTx.map((b) => ['eth_getBlockReceipts', [b.hash]]));

      const newTokens = new Map();
      const traced = new Map();
      for (let i = 0; i < withTx.length; i++) {
        const b = withTx[i];
        for (const r of receiptsList[i] || []) {
          for (const l of r.logs) {
            const tt = tokenTransfers(l);
            if (!tt.length) continue;
            const t = l.address.toLowerCase();
            if (!newTokens.has(t) && !Q.hasToken.get(t)) {
              newTokens.set(t, { kind: tt[0].kind, block: num(b.number) });
            }
          }
        }
        if (tracing) {
          for (const tx of b.transactions) {
            if (!tx.input || tx.input === '0x') continue;
            const trace = await traces.forIndex(tx.hash);
            if (trace) traced.set(tx.hash, flattenCalls(trace));
          }
        }
      }
      for (const [addr, info] of newTokens) Object.assign(info, await fetchTokenMeta(addr));

      const liveTxs = new Map();
      let txCount = 0;
      const flows = [];
      const touched = new Map();
      const touch = (a, n) => {
        if (a && a !== ZERO) touched.set(a, (touched.get(a) || 0) + n);
      };
      db.exec('BEGIN');
      try {
        withTx.forEach((b, i) => {
          const recs = receiptsList[i] || [];
          const baseFee = big(b.baseFeePerGas);
          const ts = num(b.timestamp);
          const list = [];
          for (const tx of b.transactions) {
            const r = recs.find((x) => x.transactionHash === tx.hash);
            const gasUsed = r ? big(r.gasUsed) : 0n;
            const price = r ? big(r.effectiveGasPrice) : big(tx.gasPrice);
            const row = {
              hash: tx.hash, block: num(b.number), index: num(tx.transactionIndex), timestamp: ts,
              from: tx.from.toLowerCase(), to: tx.to ? tx.to.toLowerCase() : null,
              value: big(tx.value).toString(), status: r ? num(r.status) : null,
              contract: r && r.contractAddress ? r.contractAddress.toLowerCase() : null,
              gasUsed: gasUsed.toString(), fee: (gasUsed * price).toString(),
              method: tx.input && tx.input.length >= 10 ? tx.input.slice(0, 10) : null,
            };
            const fresh = !Q.hasTx.get(row.hash);
            Q.insTx.run(row.hash, row.block, row.index, ts, row.from, row.to, row.value, row.status,
              row.contract, row.gasUsed, row.fee, burnedWei(FEE_VAULT, row.block, gasUsed, baseFee).toString(), row.method);
            [row.from, row.to, row.contract].forEach((a) => touch(a, fresh ? 1 : 0));
            list.push(row);
            txCount++;
            for (const l of (r && r.logs) || []) {
              for (const tr of tokenTransfers(l)) {
              const flow = { token: tr.token, sender: tr.sender, recipient: tr.recipient, value: tr.value };
              if (!Q.hasTransfer.get(tx.hash, tr.idx)) flows.push(flow);
              touch(flow.recipient, 0);
              Q.insTransfer.run(tx.hash, tr.idx, row.block, ts, flow.token, flow.sender, flow.recipient,
                flow.value, tr.tokenId);
              }
            }
            (traced.get(tx.hash) || []).forEach((c, k) => {
              Q.insInternal.run(tx.hash, k, row.block, ts, c.type, c.depth, c.from, c.to, c.value, c.error);
              touch(c.from, 0);
              touch(c.to, 0);
            });
          }
          liveTxs.set(b.hash, list);
        });
        blocks.forEach((b, i) => {
          const vote = b.miner && b.miner !== ZERO ? b.miner.toLowerCase() : null;
          Q.insBlock.run(num(b.number), b.hash, num(b.timestamp), sealers[i] ? sealers[i].toLowerCase() : null,
            num(b.difficulty) === 2 ? 1 : 0, vote, vote ? (b.nonce === '0xffffffffffffffff' ? 1 : 0) : null);
        });
        for (const [addr, t] of newTokens) Q.insToken.run(addr, t.name, t.symbol, t.decimals, t.kind, t.block);
        applyFlows(flows, 1n);
        sealers.forEach((s) => touch(s && s.toLowerCase(), 0));
        for (const [a, n] of touched) Q.accTouch.run(a, n);
        const last = blocks[blocks.length - 1];
        setMeta('last_block', num(last.number));
        setMeta('last_hash', last.hash);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      indexed = to;
      if (head - to <= 2 && to - from < 5) status.recordArrivals(blocks);
      if (txCount) log(`Indexed blocks ${from}-${to}: ${txCount} transactions`);
      else if (catchingUp && to % 1000 < BATCH) log(`Catching up... block ${to} / ${head}`);
      for (const t of newTokens.values()) log(`New token: ${t.symbol || '?'} (${t.kind})`);

      if (liveClients.size && to - from < 5) {
        blocks.forEach((b, i) => {
          broadcast('block', {
            ...blockSummary(b, sealers[i] ? sealers[i].toLowerCase() : null),
            txs: liveTxs.get(b.hash) || [],
          });
        });
      }
    }
    await refreshBalances();
  }

  let lastSweep = 0;
  async function readBalances(addrs) {
    if (!addrs.length) return;
    const res = await rpcBatch(addrs.map((a) => ['eth_getBalance', [a, 'latest']]), true);
    const t = Date.now();
    db.exec('BEGIN');
    try {
      addrs.forEach((a, i) => {
        if (res[i] == null) return;
        const v = big(res[i]);
        Q.accSet.run(v.toString(), rankKey(v), t, a);
      });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  async function refreshBalances() {
    for (let round = 0; round < 50; round++) {
      const dirty = Q.accDirty.all(200).map((r) => r.addr);
      if (!dirty.length) break;
      await readBalances(dirty);
    }
    if (Date.now() - lastSweep > 10000) {
      lastSweep = Date.now();
      await readBalances(Q.accStale.all(100).map((r) => r.addr));
    }
  }
  function seedAccounts(signers) {
    for (const a of [...Object.keys(labels), ...(signers || [])]) Q.accTouch.run(a.toLowerCase(), 0);
  }

  async function indexLoop() {
    for (;;) {
      try {
        await indexOnce();
        await vstats.syncSignerSets(indexed);
        if (indexerError) log('Connected to the RPC again.');
        indexerError = null;
      } catch (e) {
        if (isCorruption(e)) {
          log(`CRITICAL: the index database broke while running (${e.message}). The explorer stops; on the next start the database is restored automatically.`);
          process.exit(75);
        }
        if (indexerError !== e.message) log(`Indexer waiting for the RPC: ${e.message}`);
        indexerError = e.message;
        await sleep(3000);
      }
      await sleep(800);
    }
  }

  function cached(ms, fn) {
    let at = 0;
    let value;
    let inflight = null;
    return async () => {
      if (Date.now() - at < ms) return value;
      if (!inflight) {
        inflight = fn().then(
          (v) => ((value = v), (at = Date.now()), (inflight = null), v),
          (e) => ((inflight = null), Promise.reject(e))
        );
      }
      return inflight;
    };
  }

  const getSigners = cached(10000, async () => {
    try {
      return (await rpc('clique_getSigners')).map((s) => s.toLowerCase());
    } catch {
      return null;
    }
  });

  const majority = (n) => Math.floor(n / 2) + 1;
  const safeQuorum = (n) => Math.min(n, Math.max(3, majority(n))); // node 1.5.0: at most three, or more than half
  const SAFE_SCAN = 20000;
  let consensusCache = { at: -2, value: null };
  let lastSafeHead = null;
  let safeReorgs = 0;
  const nodeSafe = cached(2000, async () => {
    try {
      const b = await rpc('eth_getBlockByNumber', ['safe', false]);
      return b ? { number: num(b.number), hash: b.hash } : null;
    } catch {
      return null;
    }
  });
  async function consensus() {
    const signers = (await getSigners()) || [];
    if (consensusCache.at === indexed && consensusCache.value && consensusCache.value.validators === signers.length) {
      return consensusCache.value;
    }
    const n = Math.max(1, signers.length);
    const need = majority(n);
    const quorum = safeQuorum(n);
    const rows = indexed >= 0 ? Q.recentBlocks.all(indexed, SAFE_SCAN) : [];
    const seen = new Set();
    let counted = null;
    for (const r of rows) {
      if (r.signer && signers.includes(r.signer)) seen.add(r.signer);
      if (seen.size >= quorum) {
        counted = r.number;
        break;
      }
    }
    const ns = await nodeSafe();
    const fromNode = ns && ns.number <= indexed && Q.blockHash.get(ns.number)?.hash === ns.hash ? ns.number : null;
    const safeHead = fromNode != null ? fromNode : counted;
    if (safeHead != null) lastSafeHead = safeHead;
    const window = Math.max(2 * n, 6);
    const active = [...new Set(rows.filter((r) => r.number > indexed - window).map((r) => r.signer))]
      .filter((a) => signers.includes(a));
    const value = {
      validators: signers.length,
      required: need,
      safeQuorum: quorum,
      active: active.length,
      activeSigners: active,
      mode: !signers.length ? 'unknown' : active.length >= need ? 'normal' : 'fallback',
      safeHead,
      safeSource: fromNode != null ? 'node' : counted != null ? 'index' : null,
      period: clique.period,
      fallbackDelay: clique.fallbackDelay || 0,
    };
    consensusCache = { at: indexed, value };
    return value;
  }
  async function finalityOf(blockNumber) {
    if (blockNumber == null) return null;
    const c = await consensus();
    return {
      safe: c.safeHead != null && blockNumber <= c.safeHead,
      safeHead: c.safeHead, required: c.safeQuorum, validators: c.validators, mode: c.mode,
    };
  }

  const abiCache = new Map();
  const ABI_CACHE_MAX = 5000;
  function abiOf(address) {
    if (!address) return null;
    if (abiCache.has(address)) return abiCache.get(address);
    const row = Q.contract.get(address);
    let entry = null;
    if (row) {
      const abi = JSON.parse(row.abi);
      const fns = new Map();
      const events = new Map();
      for (const item of abi) {
        try {
          if (item.type === 'function') fns.set(toFunctionSelector(item), item);
          if (item.type === 'event' && !item.anonymous) events.set(toEventSelector(item), item);
        } catch {
        }
      }
      entry = { abi, fns, events, name: row.name };
    }
    // Bounded: every distinct address seen on tx pages and lists gets an entry, so the oldest entries go first.
    while (abiCache.size >= ABI_CACHE_MAX) abiCache.delete(abiCache.keys().next().value);
    abiCache.set(address, entry);
    return entry;
  }
  function methodNameFor(to, selector) {
    const a = selector && abiOf(to);
    const fn = a && a.fns.get(selector);
    return fn ? fn.name : null;
  }
  function decodeInputWithAbi(to, input) {
    const a = abiOf(to);
    if (!a || !input || input.length < 10) return null;
    const fn = a.fns.get(input.slice(0, 10));
    if (!fn) return null;
    try {
      const { args } = decodeCall(fn, input);
      return {
        name: fn.name, signature: formatAbiItem(fn), verified: true,
        params: fn.inputs.map((p, i) => ({ name: p.name || `arg${i}`, type: p.type, value: toPlain(args[i]) })),
      };
    } catch {
      return null;
    }
  }
  function decodeLogWithAbi(l) {
    const a = abiOf(l.address.toLowerCase());
    const ev = a && l.topics.length && a.events.get(l.topics[0]);
    if (!ev) return null;
    try {
      const { args } = decodeAbiLog({ abi: [ev], data: l.data, topics: l.topics });
      const out = {};
      ev.inputs.forEach((p, i) => {
        const key = p.name || `arg${i}`;
        out[key] = { type: p.type, value: toPlain(Array.isArray(args) ? args[i] : args[key]) };
      });
      return { name: ev.name, args: out, verified: true };
    } catch {
      return null;
    }
  }

  function rowToTx(r) {
    return {
      hash: r.hash, block: r.block, index: r.idx, timestamp: r.ts,
      from: r.sender, to: r.recipient, value: r.value, status: r.status,
      contract: r.contract, gasUsed: r.gas_used, fee: r.fee, method: r.method,
      methodName: methodNameFor(r.recipient, r.method),
    };
  }
  function rowToTransfer(r, t) {
    const m = t || r;
    return {
      tx: r.tx, logIndex: r.log_idx, block: r.block, timestamp: r.ts, token: r.token,
      from: r.sender, to: r.recipient, value: r.value, tokenId: r.token_id,
      name: m.name, symbol: m.symbol, decimals: m.decimals, kind: m.kind,
    };
  }
  function rowToInternal(r) {
    return {
      tx: r.tx, index: r.idx, block: r.block, timestamp: r.ts, type: r.type, depth: r.depth,
      from: r.sender, to: r.recipient, value: r.value, error: r.error,
    };
  }
  function blockSummary(b, signer) {
    return {
      number: num(b.number), hash: b.hash, timestamp: num(b.timestamp),
      txCount: b.transactions.length, gasUsed: num(b.gasUsed), gasLimit: num(b.gasLimit),
      baseFee: b.baseFeePerGas ? big(b.baseFeePerGas).toString() : null, signer,
      inturn: num(b.difficulty) === 2,
    };
  }
  async function signerOf(blockHash) {
    try {
      return (await rpc('clique_getSigner', [blockHash])).toLowerCase();
    } catch {
      return null;
    }
  }
  // the standard contracts every chain has at the same address (chain/<network>/contracts.json "standard"), named as on
  // oys.bio/contracts
  const STANDARD_NAMES = {
    DeterministicDeployer: 'Deterministic deployment proxy (Arachnid)', Multicall3: 'Multicall3', CreateX: 'CreateX', Permit2: 'Permit2 (Uniswap)',
    EntryPointV06: 'ERC-4337 EntryPoint v0.6', EntryPointV07: 'ERC-4337 EntryPoint v0.7', EntryPointV08: 'ERC-4337 EntryPoint v0.8',
  };
  function standardLabel(a) {
    let reg = null;
    try { reg = systemContracts(); } catch { return null; } // not before the registry reader exists (start-up)
    const st = reg && reg.standard;
    if (!st || typeof st !== 'object') return null;
    for (const [k, v] of Object.entries(st)) if (STANDARD_NAMES[k] && v && typeof v.address === 'string' && v.address.toLowerCase() === a) return STANDARD_NAMES[k];
    return null;
  }
  function labelFor(a, signers) {
    if (labels[a]) return labels[a];
    const sl = standardLabel(a);
    if (sl) return sl;
    const gl = govern.labelOf(a);
    if (gl) return gl;
    const r = regEntry(a);
    if (r && r.name) return r.name.replace(/^Validator \d+$/, 'Validator'); // the pages do not number them; /api/validators does
    if (signers && signers.includes(a)) return 'Validator';
    return null;
  }
  function applyFlows(rows, sign) {
    const d = new Map();
    const add = (t, h, v) => d.set(t + '|' + h, (d.get(t + '|' + h) || 0n) + v);
    for (const r of rows) {
      const v = (r.value == null ? 1n : BigInt(r.value)) * sign;
      if (r.sender !== ZERO) add(r.token, r.sender, -v);
      add(r.token, r.recipient, v);
    }
    for (const [k, v] of d) {
      if (v === 0n) continue;
      const [t, h] = k.split('|');
      const cur = Q.tbGet.get(t, h);
      const bal = (cur ? BigInt(cur.bal) : 0n) + v;
      Q.tbSet.run(t, h, bal.toString(), h === ZERO ? null : rankKey(bal));
    }
  }
  const share = (v, total) => (total > 0n ? Number((v * 1000000n) / total) / 10000 : 0);

  // the index totals (four COUNT(*) and a SUM over every transaction) are read again only when the indexer has moved on (and not
  // more often than every 2 s), or after 30 s: they are too heavy for every request
  let indexTotals = null;
  function totals() {
    const t = Date.now();
    const c = indexTotals;
    if (c && t - c.at < Math.max(20 * c.ms, c.indexed === indexed ? 30000 : 2000)) return c.v;
    const v = { txs: Q.countTxs.get().n, internal: Q.internalCount.get().n, tokens: Q.tokenCount.get().n, accounts: Q.accCount.get().n, burned: Q.burned.get().b || 0 };
    const done = Date.now();
    indexTotals = { at: done, ms: done - t, indexed, v };
    return v;
  }

  async function apiStats() {
    const head = num(await rpc('eth_blockNumber'));
    const back = Math.max(0, head - 30);
    const [latest, older, gasPrice, pool] = await rpcBatch(
      [
        ['eth_getBlockByNumber', [hex(head), false]],
        ['eth_getBlockByNumber', [hex(back), false]],
        ['eth_gasPrice', []],
        ['txpool_status', []],
      ],
      true
    );
    const span = head - back;
    const n = totals();
    return {
      network: {
        key: NETWORK, testnet: !!network.testnet, path: prefix,
        name: network.name, chainId: network.chainId, chainIdHex: hex(network.chainId),
        symbol: network.symbol, totalSupply: TOTAL_SUPPLY, publicRpcUrl: PUBLIC_RPC_URLS[0] || PUBLIC_RPC_URL, publicRpcUrls: PUBLIC_RPC_URLS,
        blockPeriod: network.blockPeriodSeconds, gasLimit: network.gasLimit, feeVault: FEE_VAULT,
      },
      head,
      indexed,
      indexerError: publicIndexerError(),
      tracing,
      avgBlockTime: span > 0 && latest && older ? (num(latest.timestamp) - num(older.timestamp)) / span : null,
      baseFee: latest && latest.baseFeePerGas ? big(latest.baseFeePerGas).toString() : null,
      gasPrice: big(gasPrice).toString(),
      pending: pool ? num(pool.pending) + num(pool.queued) : null,
      txCount: n.txs,
      internalCount: n.internal,
      tokenCount: n.tokens,
      accountCount: n.accounts,
      burnedWei: n.burned,
      signers: await getSigners(),
      consensus: await consensus(),
      service: SERVICE || null,
      labels: { ...Object.fromEntries(registry().filter((r) => r.name).map((r) => [r.address, r.name])), ...labels },
    };
  }

  const chartBlocks = cached(3000, async () => {
    const head = num(await rpc('eth_blockNumber'));
    const nums = [];
    for (let n = Math.max(0, head - 60); n <= head; n++) nums.push(n);
    const blocks = await rpcBatch(nums.map((n) => ['eth_getBlockByNumber', [hex(n), false]]));
    return blocks.slice(1).map((b, i) => ({
      number: num(b.number), timestamp: num(b.timestamp),
      blockTime: num(b.timestamp) - num(blocks[i].timestamp),
      txCount: b.transactions.length, gasUsed: num(b.gasUsed), gasLimit: num(b.gasLimit),
    }));
  });

  async function apiCharts() {
    const today = Math.floor(Date.now() / 1000 / 86400);
    const map = new Map(Q.daily.all((today - 13) * 86400).map((r) => [Number(r.d), Number(r.n)]));
    const daily = [];
    for (let d = today - 13; d <= today; d++) daily.push({ day: d * 86400, count: map.get(d) || 0 });
    return { daily, blocks: await chartBlocks(), target: network.blockPeriodSeconds };
  }

  async function apiBlocks(params) {
    const head = num(await rpc('eth_blockNumber'));
    // whole numbers only: a block number such as 0.5 becomes "0x0.8", which the node refuses
    const limit = Math.floor(Math.min(50, Math.max(1, Number(params.get('limit')) || PAGE)));
    const before = params.has('before') ? Math.floor(Number(params.get('before'))) : head + 1;
    const start = Math.min(head, before - 1);
    const nums = [];
    for (let n = start; n >= 0 && nums.length < limit; n--) nums.push(n);
    const blocks = await rpcBatch(nums.map((n) => ['eth_getBlockByNumber', [hex(n), false]]));
    const signers = await rpcBatch(blocks.map((b) => ['clique_getSigner', [b.hash]]), true);
    return {
      head,
      blocks: blocks.map((b, i) => blockSummary(b, signers[i] ? signers[i].toLowerCase() : null)),
    };
  }

  async function apiBlock(id) {
    let b;
    // A number past 2^53 cannot be a block: the node would refuse it ("hex number > 64 bits") and the caller got a 502.
    if (RE_NUM.test(id)) b = Number.isSafeInteger(Number(id)) ? await rpc('eth_getBlockByNumber', [hex(Number(id)), true]) : null;
    else if (RE_HASH.test(id)) b = await rpc('eth_getBlockByHash', [id, true]);
    else throw httpError(400, 'That is not a block number or block hash.');
    if (!b) throw httpError(404, 'Block not found. It may not have been produced yet.');
    const receipts = b.transactions.length ? await rpc('eth_getBlockReceipts', [b.hash]) : [];
    const head = num(await rpc('eth_blockNumber'));
    const txs = b.transactions.map((tx) => {
      const r = receipts.find((x) => x.transactionHash === tx.hash);
      const gasUsed = r ? big(r.gasUsed) : 0n;
      return {
        hash: tx.hash, from: tx.from.toLowerCase(), to: tx.to ? tx.to.toLowerCase() : null,
        value: big(tx.value).toString(), status: r ? num(r.status) : null,
        contract: r && r.contractAddress ? r.contractAddress.toLowerCase() : null,
        fee: (gasUsed * (r ? big(r.effectiveGasPrice) : 0n)).toString(),
        method: tx.input && tx.input.length >= 10 ? tx.input.slice(0, 10) : null,
        block: num(b.number), timestamp: num(b.timestamp),
      };
    });
    const number = num(b.number);
    const parent = number > 0 ? await rpc('eth_getBlockByHash', [b.parentHash, false]) : null;
    const vote = b.miner && b.miner !== ZERO
      ? { address: b.miner.toLowerCase(), authorize: b.nonce === '0xffffffffffffffff' }
      : null;
    return {
      ...blockSummary(b, await signerOf(b.hash)),
      finality: await finalityOf(number),
      secondsAfterParent: parent ? num(b.timestamp) - num(parent.timestamp) : null,
      fallbackAfter: clique.fallbackDelay ? clique.period + clique.fallbackDelay : null,
      vote,
      parentHash: b.parentHash, size: num(b.size), extraData: b.extraData,
      difficulty: num(b.difficulty), stateRoot: b.stateRoot,
      totalFees: txs.reduce((s, t) => s + BigInt(t.fee), 0n).toString(),
      confirmations: head - num(b.number), head,
      transactions: txs,
    };
  }

  async function apiTx(hash) {
    if (!RE_HASH.test(hash)) throw httpError(400, 'That is not a transaction hash (0x followed by 64 hex characters).');
    const [tx, r, headHex] = await rpcBatch([
      ['eth_getTransactionByHash', [hash]],
      ['eth_getTransactionReceipt', [hash]],
      ['eth_blockNumber', []],
    ]);
    if (!tx) throw httpError(404, 'Transaction not found on OysBio Chain.');
    const head = num(headHex);
    let block = null;
    if (tx.blockHash) block = await rpc('eth_getBlockByHash', [tx.blockHash, false]);

    const tokenMeta = new Map();
    const metaFor = async (a) => {
      if (!tokenMeta.has(a)) tokenMeta.set(a, Q.token.get(a) || (await fetchTokenMeta(a)));
      return tokenMeta.get(a);
    };
    const shown = txLogs((r && r.logs) || [], { num, decode: (l) => decodeLogWithAbi(l) || decodeLog(l), transfersOf: tokenTransfers });
    const transfers = [];
    for (const tr of shown.transfers) {
      const t = await metaFor(tr.token);
      transfers.push({
        token: tr.token, from: tr.sender, to: tr.recipient, value: tr.value, tokenId: tr.tokenId,
        name: t.name, symbol: t.symbol, decimals: tr.kind === 'ERC-20' ? t.decimals : null, kind: tr.kind,
      });
    }

    let internals = Q.txInternals.all(hash).map(rowToInternal);
    if (!internals.length && tracing && tx.blockHash && tx.input && tx.input !== '0x') {
      internals = (await traces.forView(hash, tx.blockHash)).map((c, i) => ({ ...c, index: i, tx: hash }));
    }

    const gasUsed = r ? big(r.gasUsed) : null;
    const price = r ? big(r.effectiveGasPrice) : big(tx.gasPrice);
    const baseFee = block && block.baseFeePerGas ? big(block.baseFeePerGas) : null;
    return {
      hash: tx.hash,
      status: r ? num(r.status) : null,
      block: num(tx.blockNumber),
      confirmations: tx.blockNumber ? head - num(tx.blockNumber) : 0,
      finality: tx.blockNumber ? await finalityOf(num(tx.blockNumber)) : null,
      timestamp: block ? num(block.timestamp) : null,
      from: tx.from.toLowerCase(),
      to: tx.to ? tx.to.toLowerCase() : null,
      toIsContract: tx.to ? (await rpc('eth_getCode', [tx.to, 'latest'])) !== '0x' : false,
      contract: r && r.contractAddress ? r.contractAddress.toLowerCase() : null,
      value: big(tx.value).toString(),
      fee: gasUsed != null ? (gasUsed * price).toString() : null,
      burned: gasUsed != null && baseFee != null ? burnedWei(FEE_VAULT, num(tx.blockNumber), gasUsed, baseFee).toString() : null,
      toFeeVault: gasUsed != null && paysVault(FEE_VAULT, num(tx.blockNumber)) ? (gasUsed * price).toString() : null,
      gasUsed: gasUsed != null ? gasUsed.toString() : null,
      gasLimit: big(tx.gas).toString(),
      gasPrice: price.toString(),
      baseFee: baseFee != null ? baseFee.toString() : null,
      maxFeePerGas: tx.maxFeePerGas ? big(tx.maxFeePerGas).toString() : null,
      maxPriorityFeePerGas: tx.maxPriorityFeePerGas ? big(tx.maxPriorityFeePerGas).toString() : null,
      nonce: num(tx.nonce),
      index: tx.transactionIndex != null ? num(tx.transactionIndex) : null,
      type: num(tx.type),
      hybrid: pqTxDetails(tx), // type 0x50: enrolment / key change and the ML-DSA-44 sizes, else null
      r: tx.r, s: tx.s, // the signature of the sender
      input: tx.input,
      decodedInput: tx.to ? decodeInputWithAbi(tx.to.toLowerCase(), tx.input) : null,
      toVerified: tx.to ? !!abiOf(tx.to.toLowerCase()) : false,
      transfers,
      transfersTotal: shown.transfersTotal,
      logs: shown.logs,
      logsTotal: shown.logsTotal,
      internals,
      tracing,
    };
  }

  const approvalAnswers = createApprovalAnswers();
  const UINT_HALF = 1n << 255n;
  const addrWord = (a) => a.slice(2).toLowerCase().padStart(64, '0');
  // What an address lets contracts spend (Approval and ApprovalForAll events since block 0), each with what is allowed now
  // (allowance or isApprovedForAll, read at the head), the token and the spender, for OysBio Wallet's permissions and the Token
  // approvals page of the app. ?fresh=1 reads
  // again at once, after a revoke; it counts against the same limit.
  async function apiApprovals(addr, req, params) {
    if (!RE_ADDR.test(addr)) throw httpError(400, 'That is not an address (0x followed by 40 hex characters).');
    const owner = addr.toLowerCase();
    const fresh = params && params.get('fresh') === '1';
    return approvalAnswers.ask(owner, { fresh, before: () => rateLimit(req, 'approvals', 20, 60), read: () => readApprovals(owner) });
  }
  async function readApprovals(owner) {
    const head = num(await rpc('eth_blockNumber'));
    const { read, ...scan } = await scanApprovals({ rpc, owner, head, known: (t) => !!Q.token.get(t) });
    const now = await rpcBatch(scan.approvals.map((a) => ['eth_call', [{ to: a.token, data: (a.kind === 'token' ? '0xdd62ed3e' : '0xe985e9c5') + addrWord(owner) + addrWord(a.spender), gas: READ_GAS }, 'latest']]), true);
    const approvals = scan.approvals.map((a, i) => {
      const r = typeof now[i] === 'string' && /^0x[0-9a-fA-F]{64}$/.test(now[i]) ? BigInt(now[i]) : null;
      const t = Q.token.get(a.token) || {};
      const c = Q.contractBrief.get(a.spender);
      const sc = a.kind === 'token' && r != null ? { allowance: r.toString(), unlimited: r >= UINT_HALF, active: r > 0n } : a.kind === 'all' && r != null ? { approved: r !== 0n, active: r !== 0n } : { active: null };
      return {
        ...a, ...sc,
        tokenName: t.name ? String(t.name).slice(0, 60) : null, tokenSymbol: t.symbol ? String(t.symbol).slice(0, 20) : null,
        tokenDecimals: Number.isInteger(t.decimals) ? t.decimals : null, tokenKind: t.kind || null,
        // spenderName: only an official label of this explorer. The name a verified contract gives itself is spenderContract and
        // never stands in for the address: anyone can verify a contract named "UniswapV2Router02".
        spenderName: labelFor(a.spender, null) || null, spenderContract: c && c.name ? String(c.name).slice(0, 60) : null, spenderVerified: !!(c && c.match),
      };
    });
    return { body: { owner, head, ...scan, approvals }, read };
  }

  // the counts and first/last seen of an address read its whole history: kept 30 s, and longer when they took long
  const addrStats = createCostCache({ ttlMs: 30000, max: 5000 });
  function statsOf(a, plain, V) {
    return addrStats.keep(a + (plain ? '|p' : ''), () => ({
      span: plain ? Q.plainSpan.get(a, a, a, V, V) : Q.addrSpan.get(a, a, a),
      txs: (plain ? Q.plainCount.get(a, a, a, V, V) : Q.addrCount.get(a, a, a)).n,
      internal: (plain ? Q.plainInternalCount.get(a, a, V, V, V) : Q.addrInternalCount.get(a, a)).n,
      transfers: Q.addrTransferCount.get(a, a).n,
    }));
  }
  // the same for a token: its holders and transfers are counted over all of them
  const tokenStats = createCostCache({ ttlMs: 15000, max: 5000 });
  const tokenCounts = (a) => tokenStats.keep(a, () => ({ holders: Q.tbCount.get(a).n, transfers: Q.tokenTransferCount.get(a).n }));
  const tokenSum = (a) => tokenStats.keep(a + '|sum', () => Q.tbAll.all(a).reduce((s, h) => s + BigInt(h.bal), 0n));
  const rankedAccounts = () => tokenStats.keep('accounts', () => Q.accRanked.get().n);

  async function apiAddress(addr, params) {
    if (!RE_ADDR.test(addr)) throw httpError(400, 'That is not an address (0x followed by 40 hex characters).');
    const a = addr.toLowerCase();
    const page = clampPage(params.get('page'));
    const [balance, nonce, code] = await rpcBatch([
      ['eth_getBalance', [a, 'latest']],
      ['eth_getTransactionCount', [a, 'latest']],
      ['eth_getCode', [a, 'latest']],
    ]);
    const isContract = !!code && code !== '0x';
    let creator = null;
    if (isContract) {
      const c = Q.creator.get(a);
      const ic = c ? null : addrStats.keep(a + '|c', () => Q.internalCreator.get(a) || null); // walks every inner call of the contract
      if (c) creator = { tx: c.hash, address: c.sender };
      else if (ic) creator = { tx: ic.tx, address: ic.sender };
    }
    const signers = (await getSigners()) || [];
    const token = isContract ? Q.token.get(a) || null : null;

    const perToken = new Map();
    const holdings = [];
    for (const r of heldTokens(a).rows) {
      const m = Q.token.get(r.token) || {};
      holdings.push({ token: r.token, name: m.name, symbol: m.symbol, decimals: m.decimals, kind: m.kind, balance: r.bal, logo: m.kind === 'ERC-20' ? logos.peek(r.token) : null });
    }

    const tabs = ['txs', 'internal', 'transfers', 'holdings', 'code'];
    const tab = tabs.includes(params.get('tab')) ? params.get('tab') : 'txs';
    const off = (page - 1) * PAGE;
    const plain = !!SERVICE && params.get('plain') !== '0' && params.get('raw') !== '1', V = SERVICE;
    const st = statsOf(a, plain, V), span = st.span;
    return {
      ...(plain ? { plain: true, service: a === V } : {}),
      address: a,
      label: labelFor(a, signers),
      isValidator: signers.includes(a),
      balance: big(balance).toString(),
      shareOfSupply: share(big(balance), TOTAL_SUPPLY_WEI),
      nonce: num(nonce),
      isContract,
      code: tab === 'code' && isContract ? code : null,
      codeSize: isContract ? (code.length - 2) / 2 : 0,
      verified: isContract ? Q.contractBrief.get(a) || null : null,
      creator,
      token,
      holdings,
      firstSeen: span.first,
      lastSeen: span.last,
      counts: {
        txs: st.txs,
        internal: st.internal,
        transfers: st.transfers,
        holdings: holdings.length,
      },
      tab,
      page,
      pageSize: PAGE,
      txs: tab === 'txs' ? (plain ? Q.plainTxs.all(a, a, a, V, V, PAGE, off) : Q.addrTxs.all(a, a, a, PAGE, off)).map(rowToTx) : [],
      internals: tab === 'internal' ? (plain ? Q.plainInternals.all(a, a, V, V, PAGE, off) : Q.addrInternals.all(a, a, PAGE, off)).map(rowToInternal) : [],
      transfers: tab === 'transfers' ? Q.addrTransfers.all(a, a, PAGE, off).map((r) => rowToTransfer(r)) : [],
      indexed,
      tracing,
    };
  }

  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function formatUnits(wei, decimals = 18) {
    const v = BigInt(wei || 0);
    const base = 10n ** BigInt(decimals);
    const frac = (v % base).toString().padStart(decimals, '0').replace(/0+$/, '');
    return (v / base).toString() + (frac ? '.' + frac : '');
  }
  // the same file asked again within 15 s is not built again; a few files at most (up to ~2.5 MB each)
  const csvCache = createTtlCache({ ttlMs: 15000, max: 8 });
  function apiAddressCsv(addr, params) {
    if (!RE_ADDR.test(addr)) throw httpError(400, 'That is not an address.');
    const a = addr.toLowerCase();
    const csvKey = a + '|' + (SERVICE && (!params || (params.get('plain') !== '0' && params.get('raw') !== '1')) ? 'plain' : 'all');
    const kept = csvCache.get(csvKey);
    if (kept !== undefined) return kept;
    return csvCache.set(csvKey, buildAddressCsv(a, params));
  }
  function buildAddressCsv(a, params) {
    const rows =(SERVICE && (!params || (params.get('plain') !== '0' && params.get('raw') !== '1')) ? Q.plainTxs.all(a, a, a, SERVICE, SERVICE, 10000, 0) : Q.addrTxs.all(a, a, a, 10000, 0)).map(rowToTx);
    const head = ['Transaction Hash', 'Block', 'DateTime (UTC)', 'From', 'To', 'Contract Created',
      `Value In (${network.symbol})`, `Value Out (${network.symbol})`, `Fee (${network.symbol})`, 'Status', 'Method'];
    const lines = [head.join(',')];
    for (const t of rows) {
      const out = t.from === a;
      lines.push([
        t.hash, t.block, new Date(t.timestamp * 1000).toISOString().replace('T', ' ').slice(0, 19),
        t.from, t.to || '', t.contract || '',
        out ? '0' : formatUnits(t.value), out ? formatUnits(t.value) : '0',
        out ? formatUnits(t.fee) : '0', t.status === 1 ? 'Success' : t.status === 0 ? 'Failed' : 'Pending', t.method || '',
      ].map(csvCell).join(','));
    }
    return lines.join('\n') + '\n';
  }

  function apiTxs(params) {
    const limit = Math.floor(Math.min(100, Math.max(1, Number(params.get('limit')) || PAGE)));
    const page = clampPage(params.get('page'));
    return {
      total: totals().txs,
      page,
      pageSize: limit,
      txs: Q.latestTxs.all(limit, (page - 1) * limit).map(rowToTx),
    };
  }

  // the whole pool is read at most once every 2 seconds, however many visitors ask
  let pendingCache = null;
  function apiPending() {
    const now = Date.now();
    if (pendingCache && now - pendingCache.at < 2000) return pendingCache.p;
    const p = readPending();
    pendingCache = { at: now, p };
    p.catch(() => { if (pendingCache && pendingCache.p === p) pendingCache = null; });
    return p;
  }
  async function readPending() {
    const content = await rpc('txpool_content');
    const out = [];
    for (const [state, byAddr] of Object.entries(content || {})) {
      for (const txs of Object.values(byAddr || {})) {
        for (const tx of Object.values(txs)) {
          out.push({
            hash: tx.hash, state, from: tx.from.toLowerCase(), to: tx.to ? tx.to.toLowerCase() : null,
            value: big(tx.value).toString(), nonce: num(tx.nonce), gasLimit: num(tx.gas),
            maxFeePerGas: tx.maxFeePerGas ? big(tx.maxFeePerGas).toString() : big(tx.gasPrice).toString(),
            maxPriorityFeePerGas: tx.maxPriorityFeePerGas ? big(tx.maxPriorityFeePerGas).toString() : null,
            method: tx.input && tx.input.length >= 10 ? tx.input.slice(0, 10) : null,
          });
        }
      }
    }
    out.sort((x, y) => (x.from === y.from ? x.nonce - y.nonce : x.from < y.from ? -1 : 1));
    return { count: out.length, txs: out.slice(0, 200) };
  }

  // OysBio contracts that a newer one has replaced: left out of the lists and of the search by name, their own pages stay
  function replaced() {
    const { contracts: c = {}, swap } = systemContracts() || {};
    return new Set([...(swap && Array.isArray(swap.retired) ? swap.retired : []).filter(isAddr).map((x) => x.toLowerCase()), ...Object.values(c).flatMap((x) => (x && Array.isArray(x.previous) ? x.previous : [])).filter((p) => p && p.retiredAt && isAddr(p.replacedBy) && isAddr(p.address)).map((p) => p.address.toLowerCase())]);
  }
  async function apiTokens() {
    const rows = await heavy.ask('tokens', 'tokens', { limit: 5000 }, 5000), old = replaced();
    return {
      tokens: rows.filter((t) => !old.has(t.address)).map((t) => ({
        address: t.address, name: t.name, symbol: t.symbol, decimals: t.decimals, kind: t.kind,
        firstBlock: t.first_block, transfers: t.transfers, holders: t.holders, logo: logos.peek(t.address),
      })),
    };
  }

  // a token made with OysBio Studio (verified by its template) is shown as such, with its creator as the issuer
  const studioMade = (a) => { const c = Q.contract.get(a); return !!(c && c.verified_by === 'OysBio Studio'); };
  async function apiToken(addr, params) {
    if (!RE_ADDR.test(addr)) throw httpError(400, 'That is not a token contract address.');
    const a = addr.toLowerCase();
    const t = Q.token.get(a);
    const page = clampPage(params.get('page'));
    const tab = params.get('tab') === 'holders' ? 'holders' : 'transfers';
    if (!t) {
      // An ERC-20 contract without a transfer yet (a new token; WOYS before its first deposit): read from the chain.
      const code = await rpc('eth_getCode', [a, 'latest']).catch(() => '0x');
      const meta = code && code !== '0x' ? await fetchTokenMeta(a).catch(() => null) : null;
      if (!meta || !meta.symbol || meta.decimals == null) throw httpError(404, 'No token transfers have been indexed for this contract yet.');
      const [supplyHex] = await rpcBatch([['eth_call', [{ to: a, data: '0x18160ddd', gas: READ_GAS }, 'latest']]], true);
      const creator = Q.creator.get(a);
      return {
        address: a, name: meta.name, symbol: meta.symbol, decimals: meta.decimals, kind: 'ERC-20', firstBlock: null, logo: await logos.get(a),
        totalSupply: (supplyHex && supplyHex !== '0x' ? big(supplyHex) : 0n).toString(), holderCount: 0, transferCount: 0,
        creator: creator ? { tx: creator.hash, address: creator.sender } : null, studio: studioMade(a), tab, page, pageSize: PAGE, transfers: [], holders: [],
      };
    }
    const [supplyHex] = await rpcBatch([['eth_call', [{ to: a, data: '0x18160ddd', gas: READ_GAS }, 'latest']]], true);
    const { holders: holderCount, transfers: transferCount } = tokenCounts(a);
    const supply = supplyHex && supplyHex !== '0x' ? big(supplyHex) : holderCount <= 20_000 ? tokenSum(a) : 0n;
    const signers = (await getSigners()) || [];
    const creator = Q.creator.get(a);
    const off = (page - 1) * PAGE;
    return {
      address: a, name: t.name, symbol: t.symbol, decimals: t.decimals, kind: t.kind, firstBlock: t.first_block, logo: await logos.get(a),
      totalSupply: supply.toString(),
      holderCount,
      transferCount,
      creator: creator ? { tx: creator.hash, address: creator.sender } : null,
      studio: studioMade(a),
      tab, page, pageSize: PAGE,
      transfers: tab === 'transfers' ? Q.tokenTransfers.all(a, PAGE, off).map((r) => rowToTransfer(r, t)) : [],
      holders: tab === 'holders'
        ? Q.tbPage.all(a, PAGE, off).map((r, i) => ({
            rank: off + i + 1, address: r.holder, balance: r.bal, label: labelFor(r.holder, signers), share: share(BigInt(r.bal), supply),
          }))
        : [],
    };
  }

  async function apiAccounts(params) {
    const page = clampPage(params.get('page'));
    const signers = (await getSigners()) || [];
    const off = (page - 1) * PAGE;
    const accounts = Q.accPage.all(PAGE, off).map((r, i) => ({
      rank: off + i + 1, address: r.addr, label: labelFor(r.addr, signers), txCount: r.txs,
      balance: r.wei, share: share(BigInt(r.wei), TOTAL_SUPPLY_WEI),
    }));
    return { total: rankedAccounts(), page, pageSize: PAGE, accounts };
  }

  async function apiValidators() {
    const signers = (await getSigners()) || [];
    let status = null;
    try {
      status = await rpc('clique_status');
    } catch {
      status = null;
    }
    const activity = {};
    if (status && status.sealerActivity) {
      for (const [k, v] of Object.entries(status.sealerActivity)) activity[k.toLowerCase()] = v;
    }
    const balances = await rpcBatch(signers.map((s) => ['eth_getBalance', [s, 'latest']]), true);
    const c = await consensus();
    let pending = [];
    try {
      const snap = await rpc('clique_getSnapshot', ['latest']);
      pending = Object.entries(snap.tally || {}).map(([address, t]) => ({
        address: address.toLowerCase(), authorize: t.authorize, votes: t.votes,
        needed: Math.floor(signers.length / 2) + 1,
        voters: (snap.votes || []).filter((v) => v.address.toLowerCase() === address.toLowerCase()).map((v) => v.signer.toLowerCase()),
      }));
    } catch {
      pending = [];
    }
    const reg = registry();
    const DONE = ['removed', 'replaced', 'withdrawn'];
    const lastOf = (a) => {
      const last = Q.signerLast.get(a);
      return { lastBlock: last ? last.number : null, lastSeen: last ? last.ts : null };
    };
    const pipeline = reg.filter((r) => r.status === 'removing' || (!signers.includes(r.address) && !DONE.includes(r.status))).map((r) => {
      const p = pending.find((x) => x.address === r.address);
      return { ...r, votes: p ? p.votes : 0, needed: Math.floor(signers.length / 2) + 1, authorize: p ? p.authorize : null,
        voters: p ? p.voters : [], isValidator: signers.includes(r.address), ...lastOf(r.address) };
    });
    const former = reg.filter((r) => !signers.includes(r.address) && DONE.includes(r.status))
      .map((r) => ({ ...r, ...lastOf(r.address) }))
      .sort((a, b) => String(b.removed || '').localeCompare(String(a.removed || '')));
    for (const p of pending) if (!pipeline.some((x) => x.address === p.address)) {
      pipeline.push({ address: p.address, name: '', status: p.authorize ? 'candidate' : 'removing', votes: p.votes, needed: p.needed,
        authorize: p.authorize, voters: p.voters, isValidator: signers.includes(p.address) });
    }
    const epoch = clique.epoch || 30000;
    const nextCheckpoint = Math.ceil((indexed + 1) / epoch) * epoch;
    return {
      inturnPercent: status ? status.inturnPercent : null,
      numBlocks: status ? status.numBlocks : null,
      consensus: c,
      head: indexed,
      epoch: { length: epoch, nextCheckpoint, blocksLeft: nextCheckpoint - indexed, etaSeconds: (nextCheckpoint - indexed) * (clique.period || 3) },
      validators: signers.map((s, i) => {
        const last = Q.signerLast.get(s);
        const r = regEntry(s);
        return {
          address: s, label: labels[s] || (r && r.name) || null, operator: r ? r.operator : null, location: r ? r.location : null,
          added: r ? r.added : null, registryStatus: r ? r.status : null,
          sealed: activity[s] || 0, balance: big(balances[i]).toString(),
          active: c.activeSigners.includes(s),
          lastBlock: last ? last.number : null, lastSeen: last ? last.ts : null,
          totalSealed: Q.signerTotal.get(s).n,
          sealed24h: Q.signerSince.get(s, Math.max(-1, indexed - Math.round(86400 / Math.max(1, clique.period)))).n,
        };
      }),
      pending,
      pipeline,
      former,
      votes: Q.recentVotes.all(20).map((v) => ({
        block: v.number, timestamp: v.ts, voter: v.signer, address: v.vote_addr, authorize: !!v.vote_auth,
      })),
    };
  }

  const CONTRACTS_FILE = path.join(CHAIN_DIR, 'contracts.json');
  let contractsCache = { mtime: -1, data: null };
  function systemContracts() {
    let mtime = 0;
    try {
      mtime = fs.statSync(CONTRACTS_FILE).mtimeMs;
    } catch {
      return null;
    }
    if (mtime !== contractsCache.mtime) {
      try {
        contractsCache = { mtime, data: JSON.parse(fs.readFileSync(CONTRACTS_FILE, 'utf8').replace(/^﻿/, '')) };
      } catch (e) {
        log(`contracts.json could not be read: ${e.message}`);
        contractsCache = { mtime, data: null };
      }
    }
    return contractsCache.data;
  }
  const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
  let msHistoryQ = null;
  async function apiMultisend(params) {
    const reg = systemContracts();
    // version 3 when the network has it, then version 2, then version 1
    const c = (reg && reg.contracts) || {};
    const v3 = c.OysBioMultiSenderV3 && isAddr(c.OysBioMultiSenderV3.address) ? c.OysBioMultiSenderV3 : null;
    const v2 = v3 || (c.OysBioMultiSenderV2 && isAddr(c.OysBioMultiSenderV2.address) ? c.OysBioMultiSenderV2 : null);
    const before = v3 ? c.OysBioMultiSenderV2 : c.OysBioMultiSender;
    const ms = v2 || c.OysBioMultiSender;
    const head = await rpc('eth_getBlockByNumber', ['latest', false]);
    let pause = null;
    if (ms === v2) {
      const word = async (sel) => {
        try {
          return await rpc('eth_call', [{ to: v2.address, data: sel }, 'latest']);
        } catch {
          return null;
        }
      };
      const [p, ad, gu] = await Promise.all([word('0x5c975abb'), word('0xf851a440'), word('0x452a9320')]);
      pause = { paused: p ? BigInt(p) !== 0n : null, admin: ad ? '0x' + ad.slice(-40) : null, guardian: gu ? '0x' + gu.slice(-40) : null };
      pause.adminLabel = pause.admin ? labelFor(pause.admin) : null;
      pause.guardianLabel = pause.guardian ? labelFor(pause.guardian) : null;
    }
    const out = {
      available: !!(ms && isAddr(ms.address)),
      chainId: network.chainId,
      blockGasLimit: head ? Number(BigInt(head.gasLimit)) : null,
      contract: ms && isAddr(ms.address)
        ? { address: ms.address.toLowerCase(), version: ms.version || null, verified: !!ms.verified, deployTx: ms.deployTx || null, block: ms.block ?? null, compiler: ms.compiler || null, review: ms.review || null }
        : null,
      pause,
      previous: ms === v2 && before && isAddr(before.address) ? { address: before.address.toLowerCase(), version: before.version || (v3 ? '2.0.0' : '1.0.0') } : null,
      testTokens: Object.values((reg && reg.testTokens) || {}).filter((t) => isAddr(t.address))
        .map((t) => ({ address: t.address.toLowerCase(), name: t.name, symbol: t.symbol, decimals: t.decimals, note: t.note || '' })),
      history: [],
    };
    const who = params.get('address');
    if (out.available && isAddr(who)) {
      msHistoryQ = msHistoryQ || db.prepare('SELECT hash, block, ts, status, value, fee, method FROM txs WHERE sender = ? AND recipient = ? ORDER BY block DESC, idx DESC LIMIT 50');
      out.history = msHistoryQ.all(who.toLowerCase(), out.contract.address).map((r) => ({ hash: r.hash, block: r.block, timestamp: r.ts, status: r.status, value: r.value, fee: r.fee, method: r.method }));
    }
    return out;
  }

  function apiVotes(params) {
    const page = Math.floor(Math.max(1, Math.min(1000, Number(params.get('page')) || 1)));
    const v = vstats.votes(page, PAGE);
    const name = (a) => labelFor(a, null);
    return {
      ...v,
      votes: v.votes.map((x) => ({ ...x, voterName: name(x.voter), addressName: name(x.address) })),
      changes: v.changes.map((x) => ({ ...x, added: x.added.map((a) => ({ address: a, name: name(a) })), removed: x.removed.map((a) => ({ address: a, name: name(a) })) })),
    };
  }

  const listedNames = new Map();
  async function apiSearch(req, q) {
    q = (q || '').trim();
    if (RE_NUM.test(q)) return { type: 'block', id: q };
    if (RE_ADDR.test(q)) {
      const a = q.toLowerCase();
      return { type: Q.hasToken.get(a) ? 'token' : 'address', id: a };
    }
    if (RE_HASH.test(q)) {
      if (await rpc('eth_getTransactionByHash', [q])) return { type: 'tx', id: q };
      if (await rpc('eth_getBlockByHash', [q, false])) return { type: 'block', id: q };
    }
    // a listed coin comes first, also when nobody has moved it yet and it is not in the index
    const listed = q ? ((systemContracts() || {}).swap || {}).listed || [] : [];
    if (listed.length) rateLimit(req, 'search-listed', 60, 60);
    for (const a of listed) {
      if (!listedNames.has(a)) { const t = await fetchTokenMeta(a).catch(() => null); if (t && t.symbol) listedNames.set(a, [t.symbol, t.name].map((x) => String(x || '').toLowerCase())); }
      if ((listedNames.get(a) || []).includes(q.toLowerCase())) return { type: 'token', id: a };
    }
    // two tokens with one symbol: none is opened for the other; the address finds the right one
    const ts = q ? Q.tokenBySymbol.all(q, q, JSON.stringify([...replaced()])) : [];
    if (ts.length > 1) throw httpError(409, 'More than one token uses that name or symbol. Search by its contract address.');
    if (ts.length === 1) return { type: 'token', id: ts[0].address };
    // an ENS name (vitalik.eth): the address it points to on Ethereum, only to open its page. A key-held address is the same key
    // here; a contract on Ethereum (a Safe, a smart account) may not be, so the answer says so. ENS is never used to choose where
    // funds go. an OysBio name (yourname): the address that holds it on this chain
    if (names.looksLikeName(q)) {
      rateLimit(req, 'names-resolve', 60, 60);
      const r = await names.resolve(q).catch(() => null);
      if (r) return { type: 'address', id: r.address, name: r.name };
    }
    if (ens.looksLikeName(q)) {
      rateLimit(req, 'ens-resolve', 60, 60);
      const r = await ens.resolve(q).catch(() => null);
      if (r && r.address) return { type: 'address', id: r.address, ens: r.name, ...(r.contract ? { ensContract: true, note: r.note } : {}) };
    }
    throw httpError(404, 'Nothing on OysBio Chain matches that. Try a block number, a 0x address, a transaction hash, a token symbol, an OysBio name or an ENS name.');
  }

  async function apiHealth() {
    const b = await rpc('eth_getBlockByNumber', ['latest', false]);
    const head = num(b.number);
    const age = Math.floor(Date.now() / 1000) - num(b.timestamp);
    const maxAge = Math.max(30, (clique.period + (clique.fallbackDelay || 0)) * 5);
    const lag = head - indexed;
    const ok = age <= maxAge && lag <= 20;
    const c = await consensus();
    return {
      ok, degraded: c.mode === 'fallback', head, indexed, safeHead: c.safeHead, safeSource: c.safeSource, safeReorgs,
      validators: c.validators, activeValidators: c.active, requiredForNormal: c.required, mode: c.mode,
      secondsSinceLastBlock: age, indexLag: lag, tracing, indexerError: publicIndexerError(),
      database: {
        recoveredAt: Number(meta('db_recovered_at')) || null, recoveryReason: meta('db_recovered_reason') || null,
        backup: publicBackupStatus(backups.status()),
      },
    };
  }

  const auth = createAuth({
    db, rpcUrl: RPC_URL, explorerUrl: EXPLORER_URL, appUrl: APP_URL, cookieName: `oys_session_${NETWORK}`,
    chain: { id: network.chainId, name: network.name, symbol: network.symbol },
  });

  // sources may be 8 MB and anybody can have them verified: such an answer takes a tenth of a second of the thread
  const LARGE_SOURCES = 512 * 1024;
  function limitSources(req, a) {
    const r = Q.sourceSize.get(a);
    if (r && r.n > LARGE_SOURCES) rateLimit(req, 'sources-large', 20, 60);
  }
  function contractView(row) {
    return {
      address: row.address, name: row.name, file: row.file, compiler: row.compiler,
      optimizer: !!row.optimizer, runs: row.runs, evmVersion: row.evm_version, viaIR: !!row.via_ir,
      match: row.match, abi: JSON.parse(row.abi), sources: JSON.parse(row.sources),
      settings: JSON.parse(row.settings || '{}'), constructorArgs: row.constructor_args,
      constructorDecoded: row.constructor_decoded ? JSON.parse(row.constructor_decoded) : null,
      license: row.license, verifiedBy: row.verified_by, verifiedAt: row.verified_at,
    };
  }

  async function apiVerify(req, session) {
    rateLimit(req, 'verify', 20, 3600);
    const body = await readJson(req);
    const address = String(body.address || '').toLowerCase();
    if (!RE_ADDR.test(address)) throw httpError(400, 'Enter the contract address (0x followed by 40 hex characters).');
    const existing = Q.contract.get(address);
    if (existing && existing.match === 'exact') throw httpError(409, 'This contract is already verified with an exact match.');
    const code = await rpc('eth_getCode', [address, 'latest']);
    let creationInput = null;
    const c = Q.creator.get(address);
    if (c) {
      const tx = await rpc('eth_getTransactionByHash', [c.hash]);
      creationInput = tx ? tx.input : null;
    }
    // per wallet and per IP: sign-in is free, so one IP with several wallets is still one caller
    const r = await verifier.verify({ address, code, creationInput, request: body },
      { callers: ['addr:' + String(session.address).toLowerCase(), 'ip:' + ipKey(clientIp(req))] });
    // read again after the compile (which waits in a queue): another request may have saved a match meanwhile, and an exact match
    // must never be replaced by a partial one
    const now = Q.contract.get(address);
    if (now && now.match === 'exact') throw httpError(409, 'This contract is already verified with an exact match.');
    if (now && now.match === 'partial' && r.match === 'partial') {
      throw httpError(409, 'This contract already has a partial match. Only an exact match can replace it.');
    }
    const sources = JSON.stringify(r.sources);
    storedSources.take('ip:' + ipKey(clientIp(req)), Buffer.byteLength(sources));
    Q.saveContract.run(address, r.name, r.file, r.compiler, r.optimizer ? 1 : 0, r.runs, r.evmVersion, r.viaIR ? 1 : 0,
      r.match, JSON.stringify(r.abi), sources, JSON.stringify(r.settings),
      r.constructorArgs, r.constructorDecoded ? JSON.stringify(r.constructorDecoded) : null, r.license,
      session.address, Math.floor(Date.now() / 1000));
    abiCache.delete(address);
    log(`Contract ${address} verified (${r.match}) as ${r.name} by ${session.address}`);
    return { ok: true, address, match: r.match, name: r.name, file: r.file, seconds: r.seconds };
  }

  async function apiCall(req) {
    rateLimit(req, 'call', 240, 60);
    const body = await readJson(req, CALL_BODY);
    const to = String(body.to || '').toLowerCase();
    const data = String(body.data || '');
    if (!RE_ADDR.test(to)) throw httpError(400, 'Bad contract address.');
    if (!/^0x([0-9a-fA-F]{2}){4,32768}$/.test(data)) throw httpError(400, 'Bad call data.');
    const from = RE_ADDR.test(String(body.from || '')) ? body.from : undefined;
    const tag = body.tag === 'finalized' ? 'finalized' : 'latest'; // a final block for the check of the private ledger against its anchor contract; the answer names it
    return callGuard.run(ipKey(clientIp(req)), async () => {
      try {
        return { result: await rpc('eth_call', [{ to, data, from, gas: '0x1c9c380' }, tag], { timeoutMs: CALL_TIMEOUT_MS }), tag };
      } catch (e) {
        if (e && e.name === 'TimeoutError') return { error: `The node did not answer within ${CALL_TIMEOUT_MS / 1000} s. Try again.` };
        return { error: e.message };
      }
    });
  }

  async function apiPost(req, p) {
    if (crossAppPost(req, p) || ownHostPost(req, p) || OPEN_POST.has(p) || walletPost(req, p)) {
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw httpError(415, 'Send JSON.');
    } else auth.checkSameSite(req);
    if (!ready) throw notReady();
    if (p === '/auth/login') {
      rateLimit(req, 'auth', 30, 60);
      return auth.login(req, await readJson(req, SMALL_BODY));
    }
    if (p === '/auth/logout') return { body: { ok: true }, cookie: auth.logout(req) };
    if (p === '/call') return { body: await apiCall(req) };
    const changed = (r) => {
      backups.touch();
      return r;
    };
    if (p === '/multisig/propose') return changed({ body: await msig.apiPropose(req) });
    if (p === '/multisig/sign') return changed({ body: await msig.apiSign(req) });
    if (p === '/faucet') return changed({ body: await faucet.apiDrip(req) });
    if (p === '/tasks/join') return { body: await tasks.apiJoin(req) };
    if (p === '/tasks/check') return { body: await tasks.apiCheck(req) };
    if (p === '/tasks/early') return { body: await tasks.apiEarly(req) };
    if (p === '/tasks/award') return { body: await tasks.apiAward(req) };
    if (p === '/studio/verify') return changed({ body: await studio.apiVerify(req) });
    if (p === '/privacy/relay') return { body: await privacy.apiRelay(req) };
    if (p === '/chat/relay') return { body: await chat.apiRelay(req) };
    if (p === '/names/relay') return { body: await names.apiRelay(req) };
    if (p === '/names/commit') return { body: await names.apiCommit(req) };
    if (p === '/chat/relay-many') return { body: await chat.apiRelayMany(req) };
    if (p === '/intents/quote') return { body: await intents.apiQuote(req) };
    if (p.startsWith('/private/')) return { body: await privateTx.apiPost(req, p.slice(8)) };
    if (p === '/xchain/quote') return { body: await xchain.apiQuote(req) };
    if (p === '/intents/deposit-tx') return { body: await intents.apiDepositTx(req) };
    if (p === '/mining/submit') return { body: await mining.apiSubmit(req) };
    if (p === '/mining/convert') return { body: await mining.apiConvert(req) };
    if (p === '/verify') {
      const session = auth.sessionOf(req);
      if (!session) throw httpError(401, 'Sign in with your wallet to verify contracts.');
      return changed({ body: await apiVerify(req, session) });
    }
    throw httpError(404, 'Unknown endpoint');
  }

  async function api(p, params, req) {
    if (!ready) throw notReady();
    let m;
    if (p === '/auth/nonce') {
      rateLimit(req, 'auth', 30, 60);
      auth.expected(req);
      return auth.nonce();
    }
    if (p === '/auth/me') {
      const s = auth.sessionOf(req);
      return { address: s ? s.address : null };
    }
    if (p === '/solc/versions') return { versions: await verifier.versions(), evmVersions: ['default', 'paris', 'shanghai', 'cancun', 'london', 'berlin', 'istanbul', 'petersburg', 'constantinople', 'byzantium', 'spuriousDragon', 'tangerineWhistle', 'homestead'] };
    if (p === '/contracts') {
      const page = clampPage(params.get('page')), old = JSON.stringify([...replaced()]);
      return {
        total: Q.verifiedCount.get(old).n, page, pageSize: PAGE,
        contracts: Q.verifiedList.all(old, PAGE, (page - 1) * PAGE).map((r) => ({
          address: r.address, name: r.name, compiler: r.compiler, match: r.match, license: r.license,
          verifiedBy: r.verified_by, verifiedAt: r.verified_at,
        })),
      };
    }
    if ((m = p.match(/^\/contract\/(0x[0-9a-fA-F]{40})$/))) {
      limitSources(req, m[1].toLowerCase());
      const row = Q.contract.get(m[1].toLowerCase());
      if (!row) throw httpError(404, 'This contract is not verified yet.');
      return contractView(row);
    }
    if (p === '/health') {
      let h;
      try {
        h = await apiHealth();
      } catch (e) {
        if (e && e.status && e.status < 500) throw e;
        h = { ok: false, degraded: true, nodeReachable: false, indexed, indexerError: publicIndexerError(), reason: 'The chain node does not answer.' };
      }
      const strict = params.get('strict') === '1';
      if (!h.ok || (strict && h.degraded)) throw Object.assign(new Error(JSON.stringify(h)), { status: 503, health: h });
      return h;
    }
    if (p === '/stats') return apiStats();
    if (p === '/status') return status.apiStatus();
    if (p === '/governance') {
      rateLimit(req, 'governance', 60, 60);
      return govern.apiGovernance();
    }
    if (p === '/supply') return supply.apiSupply();
    if (p === '/governance/treasury') {
      rateLimit(req, 'governance-treasury', 60, 60);
      return govern.apiTreasury(params);
    }
    if (p === '/charts') return apiCharts();
    if (p === '/blocks') return apiBlocks(params);
    if (p === '/txs') return apiTxs(params);
    if (p === '/pending') return apiPending();
    if (p === '/tokens') return apiTokens();
    if (p === '/accounts') return apiAccounts(params);
    if (p === '/validators') return apiValidators();
    if (p === '/validators/performance') {
      const window = params.get('window') || '24h';
      if (!Object.hasOwn(PERFORMANCE_TTL, window)) throw httpError(400, 'The window is 24h, 7d or 30d.');
      return heavy.ask(`performance:${window}`, 'performance', { window, clique }, PERFORMANCE_TTL[window]);
    }
    if (p === '/validators/votes') return apiVotes(params);
    if (p === '/multisend') return apiMultisend(params);
    if (p === '/multisig') return msig.apiInfo();
    if (p === '/faucet') return faucet.apiInfo(req);
    if (p === '/studio') return studio.info();
    if (p === '/studio/created') return studio.apiCreated(params);
    if (p === '/privacy') return privacy.apiInfo();
    if (p === '/chat' || p.startsWith('/chat/')) return chat.get(p.slice(5), params, req);
    if (p === '/names' || p.startsWith('/names/')) return names.get(p.slice(6), params, req);
    if (p === '/privacy/events') return privacy.apiEvents();
    if (p === '/privacy/set') return privacy.apiSet();
    if (p === '/mining') return mining.apiInfo();
    if (p === '/staking') {
      rateLimit(req, 'staking', 60, 60);
      return staking.apiInfo();
    }
    if (p === '/earn') return earn.apiInfo();
    if (p === '/release') return release.apiInfo();
    if (p === '/swap') return swap.apiInfo();
    if (p === '/swap/trades') return swap.apiTrades(params);
    if (p === '/swap/candles') return swap.apiCandles(params);
    if ((m = p.match(/^\/swap\/account\/([^/]+)$/))) {
      rateLimit(req, 'swap-account', 120, 60);
      return swap.apiAccount(m[1]);
    }
    if (p === '/market') return market.apiInfo();
    if (p === '/bridge') return bridge.apiInfo();
    if (p === '/intents') return intents.apiInfo();
    if (p.startsWith('/private/')) return privateTx.apiGet(req, p.slice(8));
    if ((m = p.match(/^\/pq-account\/([^/]+)$/))) {
      rateLimit(req, 'pq-account', 120, 60);
      return pqAccounts.read(m[1]);
    }
    if (p === '/prices') {
      rateLimit(req, 'prices', 240, 60);
      return prices.apiPrices();
    }
    if (p === '/portfolio') return portfolio.apiPortfolio(req, params);
    if (p === '/ens/names') {
      rateLimit(req, 'ens', 120, 60);
      return ens.apiNames(params);
    }
    if (p === '/ens/resolve') {
      rateLimit(req, 'ens-resolve', 60, 60);
      return ens.apiResolve(params);
    }
    if (p === '/tasks') return tasks.apiInfo();
    if (p === '/tasks/board') { rateLimit(req, 'tasks', 600, 60); return tasks.apiBoard(params.get('address')); }
    if ((m = p.match(/^\/tasks\/(0x[0-9a-fA-F]{40})$/))) {
      rateLimit(req, 'tasks', 600, 60); // many people share one address of a phone network
      return tasks.apiAccount(m[1]);
    }
    if (p === '/airdrop') return airdrop.apiInfo();
    if ((m = p.match(/^\/airdrop\/([^/]+)$/))) {
      rateLimit(req, 'airdrop', 60, 60);
      return airdrop.apiAccount(m[1]);
    }
    if (p === '/chainstats') {
      rateLimit(req, 'chainstats', 60, 60);
      return chainstats.apiChainStats(params);
    }
    if (p === '/xchain') return xchain.apiInfo();
    if (p === '/xchain/estimate') return xchain.apiEstimate(req, params);
    if (p === '/xchain/status') return xchain.apiStatus(req, params);
    if (p === '/intents/status') {
      rateLimit(req, 'intents-status', 240, 60);
      return intents.apiStatus(params.get('depositAddress'));
    }
    if (p === '/intents/route-fee') {
      rateLimit(req, 'intents-route-fee', 60, 60);
      return intents.apiRouteFee(params);
    }
    if ((m = p.match(/^\/bridge\/message\/([^/]+)$/))) {
      rateLimit(req, 'bridge-message', 120, 60);
      return bridge.apiMessage(m[1]);
    }
    if ((m = p.match(/^\/bridge\/account\/([^/]+)$/))) {
      rateLimit(req, 'bridge-account', 60, 60);
      return bridge.apiAccount(m[1]);
    }
    if ((m = p.match(/^\/market\/held\/([^/]+)$/))) {
      rateLimit(req, 'market-held', 60, 60);
      return market.apiHeld(m[1]);
    }
    // the NFT market site (nft.oys.bio): collections, a collection's items and traits, one item, an account, activity
    if (p === '/market/collections') {
      rateLimit(req, 'market-read', 240, 60);
      return market.apiCollections(params);
    }
    if ((m = p.match(/^\/market\/collection\/([^/]+)$/))) {
      rateLimit(req, 'market-read', 240, 60);
      return market.apiCollection(m[1]);
    }
    if ((m = p.match(/^\/market\/collection\/([^/]+)\/items$/))) {
      rateLimit(req, 'market-read', 240, 60);
      return market.apiItems(m[1], params);
    }
    if ((m = p.match(/^\/market\/collection\/([^/]+)\/traits$/))) {
      rateLimit(req, 'market-traits', 60, 60);
      return market.apiTraits(m[1]);
    }
    if ((m = p.match(/^\/market\/item\/([^/]+)\/([^/]+)$/))) {
      rateLimit(req, 'market-item', 120, 60);
      return market.apiItem(m[1], m[2]);
    }
    if ((m = p.match(/^\/market\/account\/([^/]+)$/))) {
      rateLimit(req, 'market-held', 60, 60);
      return market.apiAccount(m[1]);
    }
    if (p === '/market/activity') {
      rateLimit(req, 'market-read', 240, 60);
      return market.apiActivity(params);
    }
    if ((m = p.match(/^\/earn\/account\/([^/]+)$/))) {
      rateLimit(req, 'earn-account', 60, 60);
      return earn.apiAccount(m[1]);
    }
    if ((m = p.match(/^\/release\/account\/([^/]+)$/))) {
      rateLimit(req, 'release-account', 60, 60);
      return release.apiAccount(m[1]);
    }
    if ((m = p.match(/^\/staking\/operator\/([^/]+)$/))) {
      rateLimit(req, 'staking-operator', 60, 60);
      return staking.apiOperator(m[1]);
    }
    // each reads the node (logs of the last blocks; four calls and the logs for one address): limited per client like earn and
    // staking above; the page asks /mining/recent every 6 s
    if (p === '/mining/board') { rateLimit(req, 'mining-board', 240, 60); return mining.apiBoard(params.get('period'), params.get('address')); }
    if (p === '/mining/recent') { rateLimit(req, 'mining-recent', 120, 60); return mining.apiRecent(); }
    if ((m = p.match(/^\/mining\/address\/([^/]+)$/))) { rateLimit(req, 'mining-address', 60, 60); return mining.apiAccount(m[1]); }
    // both read the node (logs, owners of many Safes): limited per client
    if (p === '/multisig/safes') { rateLimit(req, 'multisig-safes', 30, 60); return msig.apiSafes(params); }
    if ((m = p.match(/^\/multisig\/safe\/(0x[0-9a-fA-F]{40})$/))) { rateLimit(req, 'multisig-safe', 30, 60); return msig.apiSafe(m[1]); }
    if (p === '/search') return apiSearch(req, params.get('q'));
    if ((m = p.match(/^\/block\/([^/]+)$/))) return apiBlock(m[1]);
    if ((m = p.match(/^\/tx\/([^/]+)$/))) return apiTx(m[1]);
    if ((m = p.match(/^\/nft\/([^/]+)\/([^/]+)$/))) {
      rateLimit(req, 'nft', 120, 60);
      return nftMedia.media(m[1], m[2]);
    }
    if ((m = p.match(/^\/address\/([^/]+)\/approvals$/))) return apiApprovals(m[1], req, params);
    if ((m = p.match(/^\/address\/([^/]+)$/))) return apiAddress(m[1], params);
    if ((m = p.match(/^\/vault-calls\/([^/]+)$/))) { rateLimit(req, 'vault-calls', 120, 60); return vaultCalls.list(m[1], params); }
    if ((m = p.match(/^\/token\/([^/]+)$/))) return apiToken(m[1], params);
    throw httpError(404, 'Unknown endpoint');
  }

  function live(req, res) {
    const who = clientIp(req);
    const release = liveSlots.admit(ipKey(who), netKey(who), () => {
      liveClients.delete(res);
      res.end();
    });
    if (!release) {
      return send(res, 429, 'Too many live connections. Close other explorer tabs or wait a moment.', 'text/plain; charset=utf-8', { 'retry-after': '30' });
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream', 'cache-control': 'no-store',
      connection: 'keep-alive', 'x-accel-buffering': 'no', 'access-control-allow-origin': '*',
    });
    res.write('retry: 3000\n\n');
    liveClients.add(res);
    req.on('close', () => {
      liveClients.delete(res);
      release();
    });
  }

  async function start() {
    let waiting = '';
    for (;;) {
      try {
        await checkGenesis();
        break;
      } catch (e) {
        if (e.message !== waiting) log(`Waiting for the RPC node at ${RPC_URL} ... (${e.message})`);
        waiting = e.message;
        await sleep(3000);
      }
    }
    ready = true;
    seedAccounts(await getSigners());
    const startTraces = async (again) => {
      try {
        await traces.version();
        tracing = true;
        log(`Internal transaction traces on through IPC ${IPC_PATH}`);
      } catch (e) {
        if (!again) log(`Internal transaction traces are OFF (IPC ${IPC_PATH} could not be opened: ${e.message}). Tried again every minute.`);
        setTimeout(() => startTraces(true), 60_000).unref();
      }
    };
    if (process.env.TRACE !== 'off') await startTraces(false);
    log(`${network.name} ready (RPC ${RPC_URL}, chain ID ${network.chainId}). Last indexed block: ${indexed}`);
    indexLoop();
    status.startProbes();
    govern.start();
    privacy.start();
    chat.start();
    intents.start();
  }

  function close() {
    privacy.stop();
    chat.stop();
    tasks.stop();
    intents.stop();
    for (const r of liveClients) r.end();
    try {
      db.close();
    } catch {
    }
  }

  function metrics() {
    let dbBytes = 0;
    for (const f of ['index.db', 'index.db-wal']) {
      try {
        dbBytes += fs.statSync(path.join(DATA_DIR, f)).size;
      } catch {
      }
    }
    return { indexed, head: lastHeadSeen, indexerError: !!indexerError, ready, dbBytes, backup: backups.status(), privacy: privacy.metrics(), chat: chat.metrics(), names: names.metrics(), faucet: faucet.metrics(), nft: nftMedia.metrics(), mining: mining.metrics(), staking: staking.metrics(), bridge: bridge.metrics(), intents: intents.metrics(), calls: callGuard.stats() };
  }

  return {
    key: NETWORK, prefix, network, publicRpcUrl: PUBLIC_RPC_URLS[0] || PUBLIC_RPC_URL, publicRpcUrls: PUBLIC_RPC_URLS, log, api, apiPost, live, start, close, metrics, picture, shielded,
    csv: apiAddressCsv,
    sourcify: (req, sub, params) => {
      const m = /^\/v2\/contract\/\d{1,12}\/(0x[0-9a-fA-F]{40})$/.exec(sub);
      if (m) limitSources(req, m[1].toLowerCase());
      return sourcify.handle(req, sub, params);
    },
    get ready() {
      return ready;
    },
  };
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.webp': 'image/webp', '.mp4': 'video/mp4',
  '.map': 'application/json', '.wasm': 'application/wasm', '.zkey': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=()',
  // no page opens a window that talks back to it (wallets are extensions, links open with noopener)
  'cross-origin-opener-policy': 'same-origin',
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self'",
    // fonts come from the host itself
    "style-src 'self' 'unsafe-inline'",
    // of whole <style> blocks only the one of the first text (lib/seo.js); style attributes stay open: the charts write them
    `style-src-elem 'self' 'sha256-${require('node:crypto').createHash('sha256').update(seo.STYLE.replace(/<\/?style>/g, '')).digest('base64')}'`,
    "style-src-attr 'unsafe-inline'",
    "font-src 'self'",
    // NFT pictures of a remote network come from its explorer (the NFT host's testnet pages)
    `img-src 'self' data:${[...APP_REMOTE_URL.values()].map((u) => ' ' + u).join('')}`,
    // the Private page asks Intents itself about a quote it routes through it (lib/intents-client.js verifyIntentsQuote);
    // the Bridge page's smart router asks Relay, Across and deBridge for quotes itself (lib/smart-bridge.js); receipts are read
    // from the networks' own public RPC (wallet.js waitForReceipt): lib/csp-origins.js
    `connect-src 'self'${[...APP_REMOTE_URL.values(), ...rpcOrigins(process.env)].map((u) => ' ' + u).join('')} https://api.relay.link https://app.across.to https://dln.debridge.finance`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    // plugins and embedded objects: never (default-src already covers it; stated so every browser and scanner sees it)
    "object-src 'none'",
  ].join('; '),
};

// The human check of the airdrop (Cloudflare Turnstile) is the one script of another site that may ever run here, and only on the page
// that holds nothing but that check: /join on the airdrop host. Nobody uses a wallet there, and the page is
// always opened and left with a full page load (web/src/router.js), so this policy never reaches another page.
const JOIN_PAGE = /^\/join\/?$/;
const CHECK_ORIGIN = 'https://challenges.cloudflare.com';
// the airdrop site asks our Discord bot (oys.bio/verify/early/site/) which steps of the role Early are done
const AIRDROP_POLICY = SECURITY_HEADERS['content-security-policy'].replace("connect-src 'self'", "connect-src 'self' https://oys.bio");
const JOIN_POLICY = SECURITY_HEADERS['content-security-policy'].replace("script-src 'self'", `script-src 'self' ${CHECK_ORIGIN}`) + `; frame-src ${CHECK_ORIGIN}`;

// The home-screen manifest: its name and start follow the host that serves the page (the explorer, the app, the DEX, the NFT
// market or the airdrop) and the network (a remote network that the app, DEX and NFT hosts serve under /<key>/ gets its own, so that the Testnet
// app opens on the Testnet). public/sw.js is the service worker.
const kindOf = (host) => (!host ? 'explorer' : host === APP_HOST ? 'app' : host === DEX_HOST ? 'dex' : host === NFT_HOST ? 'nft' : host === AIRDROP_HOST ? 'airdrop' : 'explorer');
function manifestFor(host, seg) {
  const remote = seg && APP_REMOTE_URL.has(seg) && [APP_HOST, NFT_HOST, DEX_HOST].includes(host) ? seg : '';
  const test = (remote || nets[0].key) !== 'mainnet';
  const kind = kindOf(host);
  const NAMES = {
    app: ['OysBio App', 'App', 'Studio, staking, mining, multisig, Multi-Send, chat and private transfers on OysBio Chain.'],
    dex: ['OysBio DEX', 'DEX', 'Trade, swap, bridge and provide liquidity on OysBio Chain.'],
    nft: ['OysBio NFT', 'NFT', 'Buy and sell NFTs at a fixed price on OysBio Chain.'],
    airdrop: ['OysBio Airdrop', 'Airdrop', 'Test OysBio from February to May 2027 and collect points for a share of 2,000,000 OYS.'],
    explorer: ['OysBio Explorer', 'Explorer', 'Blocks, transactions, tokens and verified contracts on OysBio Chain, live.'],
  };
  const [name, short, description] = NAMES[kind];
  const start = remote ? `/${remote}/` : '/';
  const icon = (size, purpose) => ({ src: `/favicon/${purpose === 'maskable' ? 'maskable' : 'icon'}-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose });
  return {
    id: start, name: test ? `${name} Testnet` : name, short_name: test ? `${short} Testnet` : name.length <= 12 ? name : short, description,
    start_url: start, scope: start, display: 'standalone', orientation: 'any', lang: 'en', dir: 'ltr',
    background_color: '#072e2b', theme_color: '#072e2b', categories: ['finance', 'utilities'],
    icons: [icon(192, 'any'), icon(512, 'any'), icon(192, 'maskable'), icon(512, 'maskable')],
  };
}

function send(res, status, body, type, extra = {}) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...SECURITY_HEADERS, ...extra });
  res.end(body);
}

// index.html with the title, description, preview tags and first text of the page asked for: lib/seo.js.
const seoData = seo.reader(PUBLIC_DIR);
// Which of the five sites answers, and whether for the Testnet (its own server, or a remote network under /<key>/).
function siteOf(host, seg, net) {
  const kind = kindOf(host);
  const remote = kind !== 'explorer' && kind !== 'airdrop' && APP_REMOTE_URL.has(seg);
  return { kind, testnet: remote || net.key !== 'mainnet', prefix: remote ? '/' + seg : net.prefix };
}
function servePage(site, pathname, res) {
  const data = seoData();
  const file = path.join(PUBLIC_DIR, 'index.html');
  if (!data || !fs.existsSync(file)) return serveStatic('/index.html', res);
  send(res, 200, seo.shell(fs.readFileSync(file, 'utf8'), data, { ...site, pathname }), TYPES['.html'], site.kind === 'airdrop' ? { 'content-security-policy': JOIN_PAGE.test(pathname) ? JOIN_POLICY : AIRDROP_POLICY } : {});
}

function serveStatic(pathname, res) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, 'Bad request', 'text/plain');
  }
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  if (rel === '/index.html' && !fs.existsSync(path.join(PUBLIC_DIR, 'index.html'))) {
    return send(res, 503, 'OysBio Explorer: the web interface is not built yet. Run: cd explorer/web && npm ci && npm run build', 'text/plain; charset=utf-8');
  }
  const file = path.resolve(PUBLIC_DIR, '.' + path.posix.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return send(res, 404, 'Not found', 'text/plain');
  }
  const immutable = rel.startsWith('/assets/') || rel.startsWith('/vendor/');
  const extra = immutable ? { 'cache-control': 'public, max-age=31536000, immutable' } : {};
  const { size } = fs.statSync(file);
  const range = path.extname(file) === '.mp4' ? byteRange(res.req.headers.range, size) : null; // a film is asked for in parts
  if (range === false) return send(res, 416, '', 'text/plain', { 'content-range': `bytes */${size}` });
  if (range) {
    res.writeHead(206, { 'content-type': TYPES['.mp4'], 'content-length': range.end - range.start + 1, 'content-range': `bytes ${range.start}-${range.end}/${size}`, 'accept-ranges': 'bytes', 'cache-control': 'no-store', ...SECURITY_HEADERS, ...extra });
    if (res.req.method === 'HEAD') return res.end();
    const part = fs.createReadStream(file, range);
    part.on('error', () => res.destroy());
    res.on('close', () => part.destroy());
    return part.pipe(res);
  }
  if (path.extname(file) === '.mp4') extra['accept-ranges'] = 'bytes';
  if (size > 1 << 20) {
    // the circuit files of the private transactions (up to 47 MB): in small parts, never as a whole in the memory
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': size, ...SECURITY_HEADERS, ...extra });
    if (res.req.method === 'HEAD') return res.end();
    const part = fs.createReadStream(file);
    part.on('error', () => res.destroy());
    res.on('close', () => part.destroy());
    return part.pipe(res);
  }
  send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream', extra);
}

const nets = NETWORKS.map((k, i) => createNetwork(k, i === 0 ? '' : '/' + k));
const byKey = new Map(nets.map((n) => [n.key, n]));
const REMOTE = String(process.env.REMOTE_NETWORKS || '').split(',').map((s) => s.trim()).filter(Boolean).map((item) => {
  const i = item.indexOf('=');
  const key = (i > 0 ? item.slice(0, i) : item).trim();
  const url = (i > 0 ? item.slice(i + 1) : '').trim().replace(/\/+$/, '');
  if (!/^[a-z0-9-]+$/.test(key) || !/^https?:\/\/[^\s/]+$/.test(url)) {
    console.error(`REMOTE_NETWORKS is not valid: "${item}" (for example testnet=https://explorer-testnet.oys.bio)`);
    process.exit(2);
  }
  if (byKey.has(key)) {
    console.error(`REMOTE_NETWORKS: ${key} is already served by this explorer (NETWORKS)`);
    process.exit(2);
  }
  let n = {};
  try {
    n = JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', key, 'network.json'), 'utf8').replace(/^﻿/, ''));
  } catch {
  }
  const K = key.toUpperCase().replace(/-/g, '_');
  const pubs = String(process.env[`PUBLIC_RPC_URLS_${K}`] || process.env[`PUBLIC_RPC_URL_${K}`] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    // without chain/<key>/network.json the chain id still comes from the environment or the two known OysBio chains: an "Add
    // network" button must never offer chain 0x0
    key, name: n.name || key, chainId: n.chainId || Number(process.env[`CHAIN_ID_${K}`]) || { mainnet: 69797, testnet: 69798 }[key] || null, symbol: n.symbol || '', testnet: n.testnet != null ? !!n.testnet : key !== 'mainnet',
    path: url, ready: true, remote: true, publicRpcUrl: pubs[0] || '', publicRpcUrls: pubs,
  };
});
const networksView = () => ({
  networks: [
    ...nets.map((n) => ({
      key: n.key, name: n.network.name, chainId: n.network.chainId, symbol: n.network.symbol,
      testnet: !!n.network.testnet, path: n.prefix, ready: n.ready, publicRpcUrl: n.publicRpcUrl, publicRpcUrls: n.publicRpcUrls,
    })),
    // On the app host a remote network's tools live under /<key>/ and read the remote API.
    ...REMOTE.map((n) => (APP_REMOTE_URL.has(n.key) ? { ...n, appPath: '/' + n.key, api: n.path + '/api' } : n)),
  ].sort((a, b) => Number(a.testnet) - Number(b.testnet)),
  appUrl: APP_URL || null,
  nftUrl: NFT_URL || null,
  dexUrl: DEX_URL || null,
  airdropUrl: AIRDROP_URL || null,
  explorerUrl: APP_URL || NFT_URL || DEX_URL ? EXPLORER_BASE : null,
});
// A POST from the app host when it is on another origin (the testnet tools on app.oys.bio/testnet).
// Sign-in stays same-site only.
// POSTs that use no session or cookie and change nothing here, taken from any origin: a quote for the bridge between chains,
// which OysBio Wallet asks for from its own extension page.
// The answer is Intents' signed quote, which the asker checks itself; the rate limit of the endpoint still applies.
const OPEN_POST = new Set(['/xchain/quote']);
// crossAppPost(req, p): a POST from the app host, the DEX host or the faucet site on another origin: the origin to
// answer with (CORS), else '' (defined above, from lib/cross-origin.js).
function redirect(res, to) {
  res.writeHead(302, { location: '/' + to.replace(/^\/+/, ''), 'cache-control': 'no-store', ...SECURITY_HEADERS });
  res.end();
}

const METRICS_LISTEN = process.env.EXPLORER_METRICS_LISTEN ?? '127.0.0.1:9670';
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const reqCount = new Map();
const reqTime = new Map();
const loopDelay = require('node:perf_hooks').monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
function observe(network, kind, status, seconds) {
  const k = `${network}|${kind}|${Math.floor(status / 100)}xx`;
  reqCount.set(k, (reqCount.get(k) || 0) + 1);
  if (kind === 'live' || kind === 'csv') return;
  const hk = `${network}|${kind}`;
  const h = reqTime.get(hk) || { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
  BUCKETS.forEach((b, i) => seconds <= b && h.buckets[i]++);
  h.sum += seconds;
  h.count++;
  reqTime.set(hk, h);
}
function explorerMetrics() {
  const out = [];
  const g = (name, help, type, rows) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const [labels, v] of rows) if (v != null && Number.isFinite(Number(v))) out.push(`${name}${labels} ${v}`);
  };
  const ms = nets.map((n) => [n.key, n.metrics()]);
  const per = (fn) => ms.map(([key, m]) => [`{network="${key}"}`, fn(m)]);
  g('oysbio_explorer_indexed_block', 'Newest block in the index', 'gauge', per((m) => (m.indexed >= 0 ? m.indexed : null)));
  g('oysbio_explorer_chain_head', 'Node head seen at the last indexing pass', 'gauge', per((m) => m.head));
  g('oysbio_explorer_index_lag_blocks', 'Node head minus newest indexed block', 'gauge', per((m) => (m.head != null && m.indexed >= 0 ? Math.max(0, m.head - m.indexed) : null)));
  g('oysbio_explorer_indexer_error', 'Indexer is waiting for its RPC node (1)', 'gauge', per((m) => (m.indexerError ? 1 : 0)));
  g('oysbio_explorer_rpc_ready', 'RPC node checked: it serves this network (1)', 'gauge', per((m) => (m.ready ? 1 : 0)));
  g('oysbio_explorer_db_bytes', 'index.db plus its write-ahead log', 'gauge', per((m) => m.dbBytes));
  g('oysbio_explorer_backup_timestamp_seconds', 'Last user-data backup (unix time)', 'gauge', per((m) => m.backup.lastBackupAt));
  g('oysbio_explorer_backup_error', 'The last user-data backup failed (1)', 'gauge', per((m) => (m.backup.error ? 1 : 0)));
  g('oysbio_explorer_snapshot_timestamp_seconds', 'Last index snapshot (unix time)', 'gauge', per((m) => m.backup.lastSnapshotAt));
  const pv = (fn) => ms.filter(([, m]) => m.privacy).map(([key, m]) => [`{network="${key}"}`, fn(m.privacy)]);
  const br = (fn) => ms.filter(([, m]) => m.bridge).map(([key, m]) => [`{network="${key}"}`, fn(m.bridge)]);
  g('oysbio_explorer_bridge_backed', 'Every bridged token is covered by what is locked on the other chain (1)', 'gauge', br((m) => m.backed));
  g('oysbio_explorer_bridge_health_in', 'Bridge direction into this chain: 0 ok, 1 relayer gas low, 2 slow, 3 not readable, 4 paused', 'gauge', br((m) => m.in));
  g('oysbio_explorer_bridge_health_out', 'Bridge direction out of this chain: 0 ok, 1 relayer gas low, 2 slow, 3 not readable, 4 paused', 'gauge', br((m) => m.out));
  g('oysbio_explorer_bridge_relayer_gas_local', 'Gas money of the bridge relayer on this chain', 'gauge', br((m) => m.gasLocal));
  g('oysbio_explorer_bridge_relayer_gas_remote', 'Gas money of the bridge relayer on the other chain', 'gauge', br((m) => m.gasRemote));
  g('oysbio_explorer_bridge_pending', 'Bridge transfers sent and not yet delivered', 'gauge', br((m) => m.pending));
  g('oysbio_explorer_bridge_data_age_seconds', 'Age of the bridge figures above', 'gauge', br((m) => m.age));
  // the bridge agents on this server (BRIDGE_AGENT_METRICS, lib/bridge-agents.js)
  const ag = (fn) => ms.filter(([, m]) => m.bridge && Array.isArray(m.bridge.agents)).flatMap(([key, m]) => m.bridge.agents.map((a) => [`{network="${key}",agent="${a.name}"}`, fn(a)]));
  g('oysbio_explorer_bridge_agent_up', 'Bridge agent on this server answers on its local metrics port (1)', 'gauge', ag((a) => a.up));
  g('oysbio_explorer_bridge_agent_sign_lag', 'Bridge validator: messages seen on its chain and not signed yet', 'gauge', ag((a) => a.signLag));
  g('oysbio_explorer_bridge_agent_relay_lag', 'Bridge relayer: newest message index minus the lowest checkpoint index it read from a validator', 'gauge', ag((a) => a.relayLag));
  const it = (fn) => ms.filter(([, m]) => m.intents).map(([key, m]) => [`{network="${key}"}`, fn(m.intents)]);
  g('oysbio_explorer_intents_solver_gas', 'Gas money of the OysBio Intents solver', 'gauge', it((m) => m.solverGas));
  g('oysbio_explorer_intents_open_quotes', 'Quotes waiting for a deposit or being settled', 'gauge', it((m) => m.open));
  g('oysbio_explorer_intents_unsettled', 'Paid quotes the solver could not settle yet', 'gauge', it((m) => m.unsettled));
  g('oysbio_explorer_intents_tick_age_seconds', 'Seconds since the solver last looked at its quotes', 'gauge', it((m) => m.tickAge));
  const st = (fn) => ms.filter(([, m]) => m.staking).map(([key, m]) => [`{network="${key}"}`, fn(m.staking)]);
  g('oysbio_explorer_staking_active', 'Staked validators that are active or jailed', 'gauge', st((m) => m.active));
  g('oysbio_explorer_staking_pending', 'Staked validator candidates waiting for approval', 'gauge', st((m) => m.pending));
  g('oysbio_explorer_staking_staked', 'OYS locked as validator stake', 'gauge', st((m) => m.staked));
  g('oysbio_explorer_staking_pool', 'OYS in the validator reward pool', 'gauge', st((m) => m.pool));
  g('oysbio_explorer_staking_coverage_years', 'Years of validator rewards the pool covers at the current APR', 'gauge', st((m) => m.coverageYears));
  g('oysbio_explorer_staking_signer_mismatch', 'Staked validators whose status does not match the signer set', 'gauge', st((m) => m.signerMismatch));
  const mn = (fn) => ms.filter(([, m]) => m.mining).map(([key, m]) => [`{network="${key}"}`, fn(m.mining)]);
  g('oysbio_explorer_mining_hashrate', 'Estimated hash rate of all miners (hashes per second, last hour)', 'gauge', mn((m) => m.hashrate));
  g('oysbio_explorer_mining_solutions_24h', 'Mining rewards paid in the last 24 hours', 'gauge', mn((m) => m.solutions24h));
  g('oysbio_explorer_mining_miners_24h', 'Addresses rewarded by mining in the last 24 hours', 'gauge', mn((m) => m.miners24h));
  g('oysbio_explorer_mining_pool_balance', 'Coins left in the mining pool', 'gauge', mn((m) => m.poolBalance));
  g('oysbio_explorer_mining_relayer_balance', 'Gas money of the mining relayer', 'gauge', mn((m) => m.relayerBalance));
  g('oysbio_explorer_mining_paused', 'Mining is paused (1)', 'gauge', mn((m) => m.paused));
  g('oysbio_explorer_mining_relayed_total', 'Solutions relayed since the explorer started', 'counter', mn((m) => m.relayed));
  g('oysbio_explorer_mining_refused_total', 'Solutions the contract refused in simulation', 'counter', mn((m) => m.refused));
  g('oysbio_explorer_mining_failed_total', 'Solution transactions the relayer could not send', 'counter', mn((m) => m.failed));
  g('oysbio_explorer_privacy_deposits', 'Deposits into the privacy pool', 'gauge', pv((m) => m.deposits));
  g('oysbio_explorer_privacy_withdrawals', 'Private withdrawals from the privacy pool', 'gauge', pv((m) => m.withdrawals));
  g('oysbio_explorer_privacy_returns', 'Deposits returned to their depositor (ragequit)', 'gauge', pv((m) => m.returns));
  g('oysbio_explorer_privacy_waiting', 'Deposits not in the approved set (waiting or flagged)', 'gauge', pv((m) => m.waiting));
  g('oysbio_explorer_privacy_root_age_seconds', 'Age of the approved-set root on the chain', 'gauge', pv((m) => m.rootAge));
  g('oysbio_explorer_privacy_list_available', 'This server holds the list behind the root on the chain (1)', 'gauge', pv((m) => m.listAvailable));
  g('oysbio_explorer_privacy_pool_balance', 'Coins held by the privacy pool', 'gauge', pv((m) => m.poolBalance));
  g('oysbio_explorer_privacy_relayer_balance', 'Gas money of the withdrawal relayer', 'gauge', pv((m) => m.relayerBalance));
  g('oysbio_explorer_privacy_postman_balance', 'Gas money of the approved-set poster', 'gauge', pv((m) => m.postmanBalance));
  g('oysbio_explorer_privacy_sync_age_seconds', 'Seconds since the pool history was last read', 'gauge', pv((m) => m.syncAge));
  g('oysbio_explorer_privacy_error', 'Reading the pool or posting the approved set failed last time (1)', 'gauge', pv((m) => m.error));
  g('oysbio_explorer_privacy_relayed_total', 'Withdrawals relayed since the explorer started', 'counter', pv((m) => m.relayed));
  g('oysbio_explorer_privacy_relay_refused_total', 'Relay requests the pool refused in simulation', 'counter', pv((m) => m.refused));
  g('oysbio_explorer_privacy_relay_failed_total', 'Relay transactions that failed after being sent', 'counter', pv((m) => m.failed));
  g('oysbio_explorer_privacy_roots_posted_total', 'Approved-set roots posted since the explorer started', 'counter', pv((m) => m.roots));
  const nv = (fn) => ms.filter(([, m]) => m.nft).map(([key, m]) => [`{network="${key}"}`, fn(m.nft)]);
  g('oysbio_explorer_nft_media_served_total', 'NFT picture requests answered (from cache or fetched)', 'counter', nv((m) => m.served));
  g('oysbio_explorer_nft_media_fetches_total', 'Outbound fetches made for NFT metadata and pictures', 'counter', nv((m) => m.fetched));
  g('oysbio_explorer_nft_media_refused_total', 'NFT addresses refused before connecting (private, reserved, not https)', 'counter', nv((m) => m.refused));
  g('oysbio_explorer_nft_media_failed_total', 'NFT pictures that could not be fetched or were not images', 'counter', nv((m) => m.failed));
  g('oysbio_explorer_nft_media_cache_bytes', 'Memory held by the NFT picture cache', 'gauge', nv((m) => m.cacheBytes));
  // chat relay use, so a flood of paid-for messages shows on the dashboard and in the alerts
  const cv = (fn) => ms.filter(([, m]) => m.chat).map(([key, m]) => [`{network="${key}"}`, fn(m.chat)]);
  g('oysbio_explorer_chat_relayed_total', 'Chat messages the relay put on the chain since the explorer started', 'counter', cv((m) => m.relayed || 0));
  g('oysbio_explorer_chat_relayed_bytes_total', 'Chat envelope bytes the relay put on the chain (the relay pays the gas)', 'counter', cv((m) => m.bytes || 0));
  g('oysbio_explorer_chat_busy_total', 'Chat messages refused because the relay limits were reached', 'counter', cv((m) => m.busy || 0));
  g('oysbio_explorer_chat_failed_total', 'Chat relay batches that failed after being sent', 'counter', cv((m) => m.failed || 0));
  g('oysbio_explorer_chat_queue', 'Chat messages waiting for the relay', 'gauge', cv((m) => m.queue || 0));
  // the gas money of the chat and names relays and of the faucet, and what the relays spent in the last 24 hours, for the alerts
  // OysbioChatRelayLow, OysbioChatRelayBudget, OysbioNamesRelayLow and OysbioFaucetLow
  g('oysbio_explorer_chat_relay_balance', 'Gas money of the chat relay', 'gauge', cv((m) => m.balance));
  g('oysbio_explorer_chat_relay_spent_24h', 'Gas money the chat relay booked in the last 24 hours (the most a batch can cost until it is mined)', 'gauge', cv((m) => m.spent24h));
  g('oysbio_explorer_chat_relay_daily_budget', 'The most gas money the chat relay spends in any 24 hours', 'gauge', cv((m) => m.dailyBudget));
  g('oysbio_explorer_chat_budget_total', 'Chat messages refused because the relay used its gas budget', 'counter', cv((m) => m.budget || 0));
  const nr = (fn) => ms.filter(([, m]) => m.names && m.names.relay).map(([key, m]) => [`{network="${key}"}`, fn(m.names)]);
  g('oysbio_explorer_names_relay_balance', 'Gas money of the free name relay', 'gauge', nr((m) => m.balance));
  g('oysbio_explorer_names_relay_spent_24h', 'Gas money the free name relay spent in the last 24 hours', 'gauge', nr((m) => m.spent24h));
  g('oysbio_explorer_names_relay_daily_budget', 'The most gas money the free name relay spends in 24 hours', 'gauge', nr((m) => m.dailyBudget));
  const fv = (fn) => ms.filter(([, m]) => m.faucet && m.faucet.faucet).map(([key, m]) => [`{network="${key}"}`, fn(m.faucet)]);
  g('oysbio_explorer_faucet_balance', 'Coins held by the testnet faucet', 'gauge', fv((m) => m.balance));
  g('oysbio_explorer_faucet_drip_amount', 'Coins the faucet hands out per drip', 'gauge', fv((m) => m.amount));
  g('oysbio_explorer_faucet_drips_24h', 'Faucet drips in the last 24 hours', 'gauge', fv((m) => m.drips24h));
  g('oysbio_explorer_live_clients', 'Open live (server-sent events) connections', 'gauge', [['', liveSlots.total]]);
  g('oysbio_explorer_verify_queue', 'Contract verifications compiling or waiting (busy answers above the limit)', 'gauge', [['', verifier.queued()]]);
  g('oysbio_explorer_calls_running', '/api/call eth_calls running on the node', 'gauge', per((m) => m.calls.running));
  g('oysbio_explorer_calls_waiting', '/api/call eth_calls waiting for a free slot (own lines and the shared one)', 'gauge', per((m) => m.calls.waiting));
  g('oysbio_explorer_requests_total', 'HTTP requests by network, kind and status class (499: client went away)', 'counter',
    [...reqCount].map(([k, v]) => {
      const [network, kind, cls] = k.split('|');
      return [`{network="${network}",kind="${kind}",status="${cls}"}`, v];
    }));
  out.push('# HELP oysbio_explorer_request_seconds Time to answer an HTTP request', '# TYPE oysbio_explorer_request_seconds histogram');
  for (const [k, h] of reqTime) {
    const [network, kind] = k.split('|');
    const l = `network="${network}",kind="${kind}"`;
    BUCKETS.forEach((b, i) => out.push(`oysbio_explorer_request_seconds_bucket{${l},le="${b}"} ${h.buckets[i]}`));
    out.push(`oysbio_explorer_request_seconds_bucket{${l},le="+Inf"} ${h.count}`, `oysbio_explorer_request_seconds_sum{${l}} ${h.sum}`, `oysbio_explorer_request_seconds_count{${l}} ${h.count}`);
  }
  g('process_resident_memory_bytes', 'Resident memory of the explorer process', 'gauge', [['', process.memoryUsage().rss]]);
  g('process_start_time_seconds', 'Start of the explorer process (unix time)', 'gauge', [['', Math.round(Date.now() / 1000 - process.uptime())]]);
  g('nodejs_eventloop_delay_p99_seconds', 'Event loop delay, 99th percentile since the previous scrape', 'gauge', [['', loopDelay.percentile(99) / 1e9]]);
  g('nodejs_eventloop_delay_max_seconds', 'Event loop delay, maximum since the previous scrape', 'gauge', [['', loopDelay.max / 1e9]]);
  loopDelay.reset();
  return out.join('\n') + '\n';
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    // a request target that is no path ("//", "//%/", "//@/") must not reach the code below: new URL throws there, and a throw
    // outside the try below ends the whole process
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
    return res.end('Bad request\n');
  }
  const seg = url.pathname.split('/')[1] || '';
  let net = byKey.get(seg);
  let p = url.pathname;
  if (net) {
    p = p.slice(seg.length + 1);
    if (!p.startsWith('/api/')) {
      if (!net.prefix) return redirect(res, (p || '/') + url.search);
      if (!p) return redirect(res, `/${seg}/${url.search}`);
    }
  } else net = nets[0];
  {
    const t0 = process.hrtime.bigint();
    const kind = p === '/api/live' ? 'live' : /\/export\.csv$/.test(p) ? 'csv' : p.startsWith('/api/') ? (req.method === 'POST' ? 'api_post' : 'api') : 'static';
    const key = net.key;
    res.on('close', () => observe(key, kind, res.writableFinished ? res.statusCode : 499, Number(process.hrtime.bigint() - t0) / 1e9));
  }
  try {
    const mf = /^(?:\/([a-z0-9-]+))?\/manifest\.webmanifest$/.exec(url.pathname);
    if (mf && (req.method === 'GET' || req.method === 'HEAD')) return send(res, 200, JSON.stringify(manifestFor(String(req.headers.host || '').toLowerCase(), mf[1] || '')), 'application/manifest+json', { 'cache-control': 'public, max-age=3600' });
    if (p.startsWith('/api/')) res.setHeader('x-robots-tag', 'noindex'); // data for pages, never a search result itself
    if (p === '/api/networks') return send(res, 200, JSON.stringify(networksView()), 'application/json');
    // Sourcify's API v2 (Foundry, Hardhat): any origin, no cookies, its own status codes and error shape
    if (p.startsWith('/api/sourcify/')) {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors);
        return res.end();
      }
      try {
        const r = await net.sourcify(req, p.slice('/api/sourcify'.length), url.searchParams);
        return send(res, r.status, JSON.stringify(r.body), 'application/json', cors);
      } catch (e) {
        const status = e.status || 500;
        return send(res, status, JSON.stringify(e.body || { customCode: status === 429 ? 'too_many_requests' : 'internal_error', message: status === 500 ? 'Internal error.' : e.message, errorId: require('node:crypto').randomUUID() }), 'application/json', cors);
      }
    }
    // version 2 of the private transactions: the service's own status, errors with a code, Retry-After, and pages as bytes
    if (p.startsWith('/api/shielded/')) {
      const sub = p.slice('/api/shielded'.length), from = appHostPost(req, p.slice(4));
      if (req.method === 'OPTIONS') {
        if (!from) return send(res, 403, 'Cross-site request refused.', 'text/plain');
        res.writeHead(204, { 'access-control-allow-origin': from, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600', vary: 'Origin' });
        return res.end();
      }
      const cors = req.method === 'POST' ? (from ? { 'access-control-allow-origin': from, 'access-control-expose-headers': 'retry-after', vary: 'Origin' } : {}) : { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'retry-after' };
      try {
        const r = await net.shielded(req, sub, url.searchParams);
        return send(res, r.status, r.body, r.type, { ...r.headers, ...cors });
      } catch (e) {
        if (!e.status) net.log(`private transactions version 2: ${e.message}`); // never the path: an address may stand in it
        return send(res, e.status || 502, JSON.stringify({ error: e.status ? e.message : 'The private service does not answer right now. Try again in a minute.' }), 'application/json', { ...(e.status === 429 ? { 'retry-after': '60' } : {}), ...cors });
      }
    }
    if (req.method === 'OPTIONS' && p.startsWith('/api/')) {
      // CORS preflight for POSTs from the app host or the DEX host on another server (JSON bodies need one).
      const from = crossAppPost(req, p.slice(4));
      if (!from) return send(res, 403, 'Cross-site request refused.', 'text/plain');
      res.writeHead(204, { 'access-control-allow-origin': from, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600', vary: 'Origin' });
      return res.end();
    }
    if (req.method === 'POST' && p.startsWith('/api/')) {
      const out = await net.apiPost(req, p.slice(4));
      const from = crossAppPost(req, p.slice(4));
      const cors = from ? { 'access-control-allow-origin': from, vary: 'Origin' } : {};
      return send(res, 200, JSON.stringify(out.body), 'application/json', { ...cors, ...(out.cookie ? { 'set-cookie': out.cookie } : {}) });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');
    if (p === '/api/live') return net.live(req, res);
    const csv = p.match(/^\/api\/address\/([^/]+)\/export\.csv$/);
    if (csv) {
      // up to 10,000 rows built on the main thread: 10 a minute per client, answers kept 15 s
      rateLimit(req, 'csv', 10, 60);
      return send(res, 200, net.csv(csv[1], url.searchParams), 'text/csv; charset=utf-8', {
        'content-disposition': `attachment; filename="oysbio-${net.prefix ? net.key + '-' : ''}${csv[1].toLowerCase()}.csv"`,
      });
    }
    // An NFT's picture as a file (the NFT market shows many at once; a file is cached by the browser, the JSON with the
    // picture inside is not). "collection" instead of an ID: the collection's own picture (contractURI).
    const pic = p.match(/^\/api\/nft-image\/(0x[0-9a-fA-F]{40})\/(\d{1,78}|collection)$/);
    if (pic) {
      rateLimit(req, 'nft-image', 900, 60);
      const r = await net.picture(pic[1], pic[2]);
      const open = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' };
      if (!r) return send(res, 404, 'No picture for this NFT.', 'text/plain; charset=utf-8', { ...open, 'cache-control': 'public, max-age=300' });
      // the bytes are someone else's: a picture only, never a page that could run script (an SVG opened on its own)
      return send(res, 200, req.method === 'HEAD' ? '' : r.body, r.type, {
        ...open, 'cache-control': 'public, max-age=21600', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'content-disposition': 'inline',
      });
    }
    if (p.startsWith('/api/')) {
      const cors = p.startsWith('/api/auth') ? {} : { 'access-control-allow-origin': '*' };
      return send(res, 200, JSON.stringify(await net.api(p.slice(4), url.searchParams, req)), 'application/json', cors);
    }
    if (AIRDROP_HOST && !path.extname(p)) {
      const host = String(req.headers.host || '').toLowerCase(), rest = APP_REMOTE_URL.has(seg) ? p.slice(seg.length + 1) || '/' : p;
      const go = (to) => { res.writeHead(302, { location: to + url.search, 'cache-control': 'no-store', ...SECURITY_HEADERS }); res.end(); };
      const old = /^\/airdrop(\/join)?\/?$/.exec(rest); // the pages of the time before the site
      if (old) return go(AIRDROP_URL + (old[1] || '/'));
      if (host === AIRDROP_HOST) {
        if (AIRDROP_PAGE.test(rest)) return rest === p ? servePage(siteOf(host, '', net), rest, res) : go(AIRDROP_URL + rest);
        return go((APP_PAGE.test(rest) ? APP_ORIGIN : EXPLORER_BASE) + p);
      }
    }
    if ((APP_HOST || NFT_HOST || DEX_HOST) && !path.extname(p)) {
      const host = String(req.headers.host || '').toLowerCase();
      const go = (to) => {
        res.writeHead(302, { location: to + url.search, 'cache-control': 'no-store', ...SECURITY_HEADERS });
        res.end();
      };
      const onNft = !!NFT_HOST && host === NFT_HOST;
      const onDex = !!DEX_HOST && host === DEX_HOST;
      const remoteSeg = (APP_HOST && host === APP_HOST) || onNft || onDex ? APP_REMOTE_URL.get(seg) : null;
      const prefix = remoteSeg ? '/' + seg : '';
      const rest = remoteSeg ? p.slice(seg.length + 1) || '/' : p;
      const market = /^\/market\/?$/.test(rest);
      // The NFT market and the DEX moved to their own hosts (a remote network keeps its /<key>/ prefix there).
      const toNft = NFT_URL && (market || NFT_PAGE.test(rest)) ? (remoteSeg ? NFT_ORIGIN + prefix : NFT_URL) + (market ? '/' : rest) : '';
      const toDex = DEX_URL && DEX_PAGE.test(rest) ? (remoteSeg ? DEX_ORIGIN + prefix : DEX_URL) + rest : '';
      // The NFT market site and the DEX site: their own pages; the app's tools to the app host, everything else to that
      // network's explorer.
      if (onNft || onDex) {
        if (rest === '/' || (onNft ? NFT_PAGE : DEX_PAGE).test(rest)) return servePage(siteOf(host, seg, net), rest, res);
        if (onNft && market) return go(NFT_ORIGIN + prefix + '/');
        if (toNft || toDex) return go(toNft || toDex);
        if (APP_URL && APP_PAGE.test(rest)) return go(APP_ORIGIN + prefix + rest);
        return go((remoteSeg || EXPLORER_BASE) + rest);
      }
      if (toNft || toDex) return go(toNft || toDex);
    }
    if (APP_HOST && !path.extname(p)) {
      const onApp = String(req.headers.host || '').toLowerCase() === APP_HOST;
      // The app host also serves the tools of remote networks under /<key>/ (the page reads their API).
      const remoteUrl = onApp && APP_REMOTE_URL.get(seg);
      if (remoteUrl) {
        const rest = p.slice(seg.length + 1) || '/';
        if (rest === '/' || APP_PAGE.test(rest)) return servePage(siteOf(APP_HOST, seg, net), rest, res);
        res.writeHead(302, { location: remoteUrl + rest + url.search, 'cache-control': 'no-store', ...SECURITY_HEADERS });
        return res.end();
      }
      const appPage = APP_PAGE.test(p);
      if (appPage !== onApp && !(onApp && p === '/')) {
        res.writeHead(302, { location: (onApp ? EXPLORER_BASE : APP_URL) + url.pathname + url.search, 'cache-control': 'no-store', ...SECURITY_HEADERS });
        return res.end();
      }
    }
    const site = siteOf(String(req.headers.host || '').toLowerCase(), seg, net);
    if (url.pathname === '/robots.txt' || url.pathname === '/sitemap.xml') {
      const data = seoData();
      const file = path.join(PUBLIC_DIR, 'robots.txt');
      if (p === '/robots.txt' && data && fs.existsSync(file)) return send(res, 200, seo.robots(fs.readFileSync(file, 'utf8'), site.kind, site.testnet), TYPES['.txt']);
      if (p === '/sitemap.xml' && data && !site.testnet) return send(res, 200, seo.sitemap(data, site.kind), 'application/xml; charset=utf-8');
    }
    let page = '';
    try {
      page = decodeURIComponent(p);
    } catch { /* serveStatic answers 400 */ }
    if (page && (page === '/index.html' || !path.extname(page))) return servePage(site, page === '/index.html' ? '/' : page, res);
    return serveStatic(p, res);
  } catch (e0) {
    const e = revertError(e0) || e0;
    const status = e.status || 502;
    if (!e.status) {
      if (net) net.log(`API ${url.pathname}: ${e.message}`);
      else console.error(`API ${url.pathname}: ${e.message}`);
    }
    // Errors stay readable for the pages that call this API from another origin (the app host).
    const api = p.startsWith('/api/') && !p.startsWith('/api/auth');
    const from = api && req.method === 'POST' ? crossAppPost(req, p.slice(4)) : '';
    const cors = !api ? {} : req.method === 'POST' ? (from ? { 'access-control-allow-origin': from, vary: 'Origin' } : {}) : { 'access-control-allow-origin': '*' };
    if (!res.headersSent) send(res, status, JSON.stringify(e.health || { error: publicError(e) }), 'application/json', cors);
  }
});
server.on('error', (e) => {
  logLine(`The explorer cannot use port ${PORT}: ${e.message}`);
  process.exit(1);
});
// Safety net: an error that escapes a request handler is logged; it must not end the process that serves every network and host.
process.on('unhandledRejection', (e) => logLine(`unhandled error: ${(e && e.stack) || e}`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    logLine(`${sig}: the explorer stops.`);
    server.close();
    for (const n of nets) n.close();
    process.exit(0);
  });
}

if (METRICS_LISTEN && METRICS_LISTEN !== 'off') {
  const i = METRICS_LISTEN.lastIndexOf(':');
  const mHost = METRICS_LISTEN.slice(0, i).replace(/^\[|\]$/g, '');
  const mPort = Number(METRICS_LISTEN.slice(i + 1));
  if (!/^(127\.|localhost$|::1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(mHost)) {
    logLine(`EXPLORER_METRICS_LISTEN=${METRICS_LISTEN} is not a local or private address: metrics stay off.`);
  } else {
    http
      .createServer((req, res) => {
        // compared as text: new URL() throws for a target such as "//", and an uncaught error here ends the process
        if (String(req.url).split('?')[0] !== '/metrics') {
          res.writeHead(404, { 'content-type': 'text/plain' });
          return res.end('only /metrics\n');
        }
        // A bug in one metric must never take the explorer down (an uncaught error here ends the process).
        let body;
        try {
          body = explorerMetrics();
        } catch (e) {
          logLine(`Prometheus metrics failed: ${e.message}`);
          res.writeHead(500, { 'content-type': 'text/plain' });
          return res.end('metrics failed\n');
        }
        res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4', 'cache-control': 'no-store' });
        res.end(body);
      })
      .on('error', (e) => logLine(`Prometheus metrics cannot use ${METRICS_LISTEN}: ${e.message} (the explorer keeps running)`))
      .listen(mPort, mHost, () => logLine(`Prometheus metrics: http://${METRICS_LISTEN}/metrics`))
      .unref();
  }
}

server.listen(PORT, HOST, () => {
  logLine(`OysBio Explorer running on http://127.0.0.1:${PORT}` + (nets.length > 1 ? `  (${nets.length} networks, pick one in the header)` : ''));
  for (const n of nets) {
    logLine(`  ${n.network.name.padEnd(22)} chain ID ${n.network.chainId}  ->  http://127.0.0.1:${PORT}${n.prefix}/`);
  }
});
for (const n of nets) n.start();
