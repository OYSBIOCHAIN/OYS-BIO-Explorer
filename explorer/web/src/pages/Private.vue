<script setup>
// Private: one private balance to send, swap and bridge from (through OysBio Intents). Testnet, and Mainnet with a pool of ETH
// bridged from Base: there a bridge transfer goes to Base over the OysBio bridge, or on from Base through Across to the other
// chains the registry names (Ethereum, Robinhood Chain, Arbitrum). Into OysBio Chain only the OysBio bridge is used.
//
// The balance is this user's deposits in the OysBio privacy pool (Privacy Pools by 0xbow), opened with keys derived from a wallet
// signature that never leaves this tab (lib/privacy-core.js: the same keys as the Private transactions page). Every payment out
// is a zero-knowledge withdrawal proven in this browser and sent by the relayer, so no wallet of the user signs it or pays its
// gas:
//   send:   straight to the recipient, in the coin;
//   swap:   to a one-time OysBio Intents deposit address whose terms pay the chosen token to the recipient;
//   bridge: to a deposit address whose terms swap to sepETH and bridge it to the recipient on Sepolia.
// Adding funds: the coin goes straight into the pool from the wallet; another token, or ETH from Sepolia, goes to a deposit
// address whose terms swap it to the coin and shield it under this balance's next precommitment.
// Every deposit address is recomputed in this page from its quote terms before anything is sent to it
// (lib/intents-client.js), so the server cannot point a payment anywhere the quote does not say. Payments in progress are kept in
// this browser under the balance's fingerprint, never sent anywhere.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { encodeFunctionData, decodeFunctionResult, formatUnits, parseUnits, parseAbi, isAddress, getAddress, pad } from 'viem';
import { PageHead, Loading } from '../components/Ui.js';
import TokenIcon from '../components/TokenIcon.vue';
import Icon from '../components/Icon.vue';
import { api, post } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, ensureChain, sendTransaction, sendOnChain, estimateWithMargin, signTypedData, waitForReceipt, walletError, walletKind, network } from '../lib/wallet.js';
import { mustSucceed, txOutcome } from '../lib/tx-outcome.js';
import { RELAY_FAILED, RELAY_UNKNOWN, relayReceipt, relayUnknown } from '../lib/relay-outcome.js';
import { once } from '../lib/once.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { isTestnet, sym, now, copy } from '../lib/store.js';
import { short, ago } from '../lib/format.js';
import { net, explorerHref } from '../lib/net.js';
import { dex, loadDex, loadAccount, tokenOf, toUnits, num } from '../lib/dex.js';
import { bestExactIn } from '../lib/swap-core.js';
import * as P from '../lib/privacy-core.js';
import * as prover from '../lib/privacy-prover.js';
import { loadIntents, requestQuote, quoteStatus, reportDeposit, checkQuote, checkRemoteQuote, verifyIntentsQuote, paysDeposit, knownDestinations, isDepositAddressOf, termsArgs, firstFreeIndex, intentsPinMismatch, TERMINAL } from '../lib/intents-client.js';
import { bridgeMismatch, pinMismatch, pinnedBridge } from '../lib/pins.js';
import { mergeJobs } from '../lib/bridge-job.js';
import { pqFromApi } from '../lib/pq-core.js';

const ERC20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)']);
const APPROVE = parseAbi(['function approve(address spender, uint256 amount) returns (bool)']);
const ROUTE = parseAbi(['function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) payable returns (bytes32)']);
const ACCOUNT = parseAbi([
  'struct DepositTerms { address tokenIn; uint256 minAmountIn; address tokenOut; uint256 minAmountOut; uint8 action; address to; uint32 destination; bytes32 remoteRecipient; uint256 precommitment; address refundTo; uint256 deadline; bytes32 quoteId; }',
  'struct RagequitProof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[4] pubSignals; }',
  'function ragequit(DepositTerms t, RagequitProof proof)',
]);
// the quote may settle this far below its estimate (the price can move while the proof is made)
const SLIPPAGE = 100;
// a fresh quote may sit this far below this page's own estimate from the same pools before it is refused
const TOLERANCE = 300;
const GAS_KEEP = 50_000_000_000_000_000n;
const SEP_KEEP = 2_000_000_000_000_000n;
// beyond the bridge, the router's quote may take at most this much of a transfer before this page refuses it (the
// server refuses above its own, lower, limit; this one holds even against a server that does not)
const FAR_FLOOR = 300;
const TABS = [['send', 'Send'], ['swap', 'Swap'], ['bridge', 'Bridge'], ['add', 'Add']];
const KINDS = ['send', 'swap', 'bridge', 'add'];

const q = useRoute();
const pinfo = ref(null);
const events = ref(null);
const iinfo = ref(null);
const binfo = ref(null);
const loadError = ref('');
const sepBalance = ref(null);
const tab = ref(KINDS.includes(String(q.query.tab)) ? String(q.query.tab) : 'send');
const f = reactive({ amount: '', to: '', out: '', source: 'wallet', tokenIn: 'native', menu: '', dest: '', refund: '' });
const busy = ref('');
const msg = ref('');
const review = ref(null);
const showAll = ref(false);
const testnetPath = computed(() => (net.list.find((n) => n.key === 'testnet') || { path: '/testnet' }).path);

// the pool's asset: the coin (testnet), or a token (mainnet beta: ETH bridged from Base, a token pool)
const A = computed(() => (pinfo.value && pinfo.value.asset && pinfo.value.asset !== 'native' ? String(pinfo.value.asset).toLowerCase() : 'native'));
const tokenPool = computed(() => A.value !== 'native');
const S = computed(() => (pinfo.value && (tokenPool.value ? pinfo.value.assetSymbol : pinfo.value.symbol)) || sym());
// no swap tab where the pool's token has no OysBio DeFi pool to swap through (the mainnet beta)
const tabs = computed(() => (tokenPool.value ? TABS.filter(([k]) => k !== 'swap') : TABS));
const netName = computed(() => (isTestnet() ? 'the OysBio testnet' : 'OysBio Chain'));
const avail = computed(() => !!(pinfo.value && pinfo.value.available));
const relayOn = computed(() => !!(avail.value && pinfo.value.relayer && pinfo.value.relayer.available));
const intentsOn = computed(() => !!(iinfo.value && iinfo.value.enabled && iinfo.value.privacy && iinfo.value.privacy.pool));
const route = computed(() => (binfo.value && binfo.value.enabled ? binfo.value.routes[0] : null));
const R = computed(() => (binfo.value && binfo.value.enabled ? binfo.value.remote : null));
const bridgeOn = computed(() => !!(intentsOn.value && route.value && iinfo.value.bridge && iinfo.value.bridge.route === route.value.local));
// Where a bridge transfer can go: the chain the OysBio bridge reaches (Base), and beyond it the chains the routers
// (Across, Intents) reach from there, where this page knows the contracts and assets (lib/pins.js). Into OysBio
// Chain only the OysBio bridge is used.
const dests = computed(() => {
  const list = R.value ? [{ id: String(R.value.chainId), chainId: Number(R.value.chainId), name: R.value.name, explorer: R.value.explorer, symbol: 'ETH', decimals: 18, evm: true, re: /^0x[0-9a-fA-F]{40}$/, far: false }] : [];
  if (bridgeOn.value) for (const x of knownDestinations(iinfo.value)) list.push({ ...x, far: true });
  return list;
});
const D = computed(() => dests.value.find((d) => d.id === String(f.dest)) || dests.value[0] || null);
const isFar = computed(() => !!(tab.value === 'bridge' && D.value && D.value.far));
// a chain without 0x addresses (Bitcoin, Solana, TRON, ...): its own address form, and a refund address on Base
const farNonEvm = computed(() => !!(isFar.value && !D.value.evm));
const destName = computed(() => (D.value ? D.value.name : R.value ? R.value.name : 'Sepolia'));
const farFee = ref(null);
const feeBps = computed(() => BigInt(relayOn.value ? pinfo.value.relayer.feeBPS : 0));
const spread = computed(() => BigInt(iinfo.value && Number.isInteger(iinfo.value.spreadBps) ? iinfo.value.spreadBps : iinfo.value && iinfo.value.mode === 'router' ? 0 : 50));
const vetBps = computed(() => BigInt((pinfo.value && pinfo.value.vettingFeeBPS) || 0));
const minDeposit = computed(() => BigInt((pinfo.value && pinfo.value.minimumDeposit) || 0));
// the smallest trade the solver quotes, in the coin (it pays the gas of every settlement)
const minTrade = computed(() => {
  // a token pool: the smallest amount OysBio Intents takes of that token; the coin: the smallest trade, in the coin
  if (tokenPool.value) {
    const t = iinfo.value && iinfo.value.tokens.find((x) => x.address === A.value);
    return BigInt((t && t.minAmount) || 0);
  }
  return BigInt((iinfo.value && iinfo.value.minValue) || 0);
});
const waitSec = computed(() => (pinfo.value && pinfo.value.approval ? pinfo.value.approval.waitSeconds : 0));
const waitText = computed(() => { const s = waitSec.value; return s >= 120 ? `${Math.round(s / 60)} minutes` : `${s} seconds`; });

// amounts are cut, never rounded up, so the page never shows more than arrives
function cut(s) {
  const [i, fr = ''] = String(s).split('.');
  const n = Number(i);
  const frac = fr.slice(0, n >= 1000 ? 2 : n >= 1 ? 6 : 8).replace(/0+$/, '');
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${int}.${frac}` : int;
}
const fmt = (v, d = 18) => (v == null ? '—' : cut(formatUnits(BigInt(v), d)));
const less = (v, bps) => (v * (10000n - BigInt(bps))) / 10000n;
const afterVetting = (v) => v - (v * vetBps.value) / 10000n;
const clock = (ts) => new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ---- the pool, OysBio Intents, the bridge and the pools that price the swaps ----
let loading = null;
async function refresh(force) {
  if (loading) return loading;
  loading = (async () => {
    try {
      const raw = await api('/privacy');
      // the pool and entrypoint must be the ones built into this page (lib/pins.js); a server naming others is refused
      const bad = raw && raw.available ? pinMismatch(raw.chainId, 'privacy', raw) : null;
      const i = bad ? { ...raw, available: false, reason: `This page does not use this pool: ${bad}.` } : raw;
      pinfo.value = i;
      if (i.available && (force || !events.value || events.value.rev !== i.rev)) events.value = await api('/privacy/events');
      loadError.value = '';
    } catch (e) {
      if (!pinfo.value) loadError.value = e.message;
    } finally {
      loading = null;
    }
  })();
  return loading;
}
async function refreshSide() {
  const [i, b] = await Promise.all([loadIntents().catch(() => null), api('/bridge').catch(() => null)]);
  // where OysBio Intents is not open (the mainnet) the API sends no token list. Contracts other than the ones built
  // into this page (lib/pins.js) switch the feature off here; checkQuote refuses them again before anything is sent.
  const bad = i && i.enabled ? intentsPinMismatch(i) : null;
  if (i) iinfo.value = { ...i, tokens: Array.isArray(i.tokens) ? i.tokens : [], ...(bad ? { enabled: false, reason: `This page does not use these contracts: ${bad}.` } : {}) };
  if (b) {
    // the bridge contract, its fee limit and the other chain are the ones built into this page, as on the Bridge page
    const id = b.enabled ? await network().then((x) => x.chainId, () => 0) : 0;
    const pin = b.enabled && !bridgeMismatch(id, b) ? pinnedBridge(id, b) : null;
    binfo.value = pin ? { ...b, routes: [pin.route], remote: pin.remote } : { ...b, enabled: false };
  }
  await loadDex().catch(() => {});
  if (!f.out && iinfo.value) f.out = (iinfo.value.tokens.find((t) => t.address !== 'native' && !t.bridged) || {}).address || '';
  await refreshWallet();
}
async function refreshWallet() {
  if (!wallet.account) {
    sepBalance.value = null;
    return;
  }
  await loadAccount().catch(() => {});
  if (route.value) {
    const a = await api(`/bridge/account/${wallet.account}`).catch(() => null);
    sepBalance.value = a && a.remote && a.remote.native != null ? parseUnits(String(a.remote.native), 18) : sepBalance.value;
  }
}
// after a transaction of ours, wait until the explorer has read its block, so the balance is current when shown
async function catchUp(block) {
  const want = typeof block === 'string' ? parseInt(block, 16) : Number(block);
  for (let i = 0; i < 20; i++) {
    await refresh(true);
    if (!Number.isFinite(want) || !pinfo.value || !pinfo.value.available || pinfo.value.head >= want) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// ---- keys: a wallet signature, or the recovery key ----
const keys = ref(null);
const seed = ref('');
const unlockedBy = ref('');
const unlock = reactive({ busy: false, error: '', mismatch: false, recovery: '', showRecovery: false, showSeed: false });
// As on the Private transactions page: only OysBio Wallet keeps the key request to this site. With any other wallet a
// new balance starts from a random recovery key, and a balance opened with a signature can be spent but takes no new deposit.
const source = computed(() => { void wallet.account; return P.keySource(walletKind()); });
const fresh = reactive({ made: false, saved: false });
const older = ref(false); // opened with the signature of a wallet that signs for any site
function opened(s, by, { made = false, old = false } = {}) {
  const k = P.masterKeys(s);
  older.value = old;
  Object.assign(fresh, { made, saved: false });
  seed.value = s;
  unlockedBy.value = by;
  keys.value = k;
}
function createKey() {
  unlock.error = '';
  try {
    opened(P.newSeed(), '', { made: true });
    unlock.showSeed = true;
  } catch (e) {
    unlock.error = e.message;
  }
}
const fpKey = (account) => `oys_privacy_fp:${pinfo.value.chainId}:${pinfo.value.entrypoint}:${account}`;
const typedJson = () => {
  const req = P.keyRequest(pinfo.value.chainId, pinfo.value.entrypoint);
  return JSON.stringify({ ...req, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }], ...req.types } });
};
// the unlock key of this pool is a typed-data signature.
// The OysBio Wallet gives no typed-data signature for a hybrid account (8.12 point 3), so the wallet unlock would only fail. Such
// an account opens its balance with the recovery key it saved; the page says so before anything is asked.
const myPq = ref(null);
const hybrid = computed(() => !!(myPq.value && myPq.value.active && myPq.value.enrolled && wallet.account && myPq.value.address.toLowerCase() === wallet.account.toLowerCase()));
watch(() => wallet.account, async (a) => {
  myPq.value = null;
  if (!a) return;
  const got = pqFromApi(await api(`/pq-account/${a}`).catch(() => null), a);
  if (wallet.account === a) myPq.value = got;
}, { immediate: true });
const HYBRID_UNLOCK = 'This wallet is a hybrid account, and the wallet does not sign the unlock request for it. Open the balance with your recovery key (Use a recovery key, below).';
async function unlockWithWallet() {
  unlock.error = '';
  if (hybrid.value) {
    unlock.error = HYBRID_UNLOCK;
    unlock.showRecovery = true;
    return;
  }
  unlock.mismatch = false;
  unlock.busy = true;
  try {
    const account = await connect();
    await ensureChain();
    const json = typedJson();
    const first = P.seedFromSignature(await signTypedData(json));
    const k = P.masterKeys(first);
    let known = null;
    try { known = localStorage.getItem(fpKey(account)); } catch {}
    if (!known) {
      // a wallet that signs differently each time could never open this balance again
      const second = P.seedFromSignature(await signTypedData(json));
      if (second !== first) throw new Error('This wallet gives a different signature every time, so it could not reopen your private balance later. Use another wallet, or a recovery key.');
      try { localStorage.setItem(fpKey(account), k.fingerprint); } catch {}
    } else if (known !== k.fingerprint) unlock.mismatch = true;
    if (wallet.account !== account) throw new Error('Your wallet uses another account now. Unlock again with that account.');
    opened(first, account, { old: P.keySource(walletKind()) !== 'wallet' });
  } catch (e) {
    unlock.error = walletError(e);
  } finally {
    unlock.busy = false;
  }
}
function unlockWithKey() {
  unlock.error = '';
  try {
    opened(unlock.recovery.trim().toLowerCase(), '');
    unlock.recovery = '';
    unlock.showRecovery = false;
  } catch (e) {
    unlock.error = e.message;
  }
}
function lock() {
  keys.value = null;
  seed.value = '';
  unlockedBy.value = '';
  unlock.showSeed = false;
  unlock.mismatch = false;
  older.value = false;
  Object.assign(fresh, { made: false, saved: false });
  review.value = null;
  back.open = '';
  jobs.value = [];
}
watch(() => wallet.account, (a) => {
  if (unlockedBy.value && a !== unlockedBy.value) lock();
  refreshWallet();
});

// ---- the balance: this user's deposits among the public pool events ----
const acct = computed(() => {
  if (!keys.value || !events.value || !avail.value) return null;
  return P.scanAccount({ keys: keys.value, scope: BigInt(pinfo.value.scope), events: { deposits: events.value.deposits, withdrawals: events.value.withdrawals, ragequits: events.value.returns } });
});
const rows = computed(() => {
  if (!acct.value) return [];
  const wait = events.value.waitSeconds;
  return acct.value.notes.map((n) => {
    const d = n.deposit;
    const eta = d.status === 'waiting' ? Math.max(0, d.time + wait - Math.floor(now.value / 1000)) : 0;
    return { n, key: d.label, value: n.current.value, deposited: n.deposited, status: n.status, approval: d.status, eta, time: d.time, tx: d.tx, depositor: n.depositor, problem: n.problem };
  }).reverse();
});
const live = computed(() => rows.value.filter((r) => r.status === 'active'));
const total = computed(() => live.value.reduce((a, r) => a + r.value, 0n));
const readyRows = computed(() => live.value.filter((r) => r.approval === 'approved'));
const ready = computed(() => readyRows.value.reduce((a, r) => a + r.value, 0n));
const waiting = computed(() => live.value.filter((r) => r.approval === 'waiting'));
const waitingTotal = computed(() => waiting.value.reduce((a, r) => a + r.value, 0n));
const flagged = computed(() => live.value.filter((r) => r.approval === 'flagged'));
const flaggedTotal = computed(() => flagged.value.reduce((a, r) => a + r.value, 0n));
const nextEta = computed(() => (waiting.value.length ? Math.min(...waiting.value.map((r) => r.eta)) : 0));
// one payment spends one deposit: the most that can leave in one go is the largest approved one
const largest = computed(() => readyRows.value.reduce((a, r) => (r.value > a ? r.value : a), 0n));
// 'in 3 min', 'in 40 s', or 'any moment now' once the wait is over and the next approved list is due
const readyIn = (s) => (s <= 0 ? 'any moment now' : s < 90 ? `in ${s} s` : `in ${Math.ceil(s / 60)} min`);
// the smallest approved deposit that covers the payment, so larger ones stay whole
function pickNote(w) {
  return readyRows.value.filter((r) => r.value >= w).sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0))[0] || null;
}

// ---- tokens and estimates (the solver's own pricing: the OysBio DeFi pools less its spread) ----
const tokOf = (k) => {
  const t = iinfo.value && iinfo.value.tokens.find((x) => x.address === k);
  const d = tokenOf(k);
  return { address: k, symbol: t ? t.symbol : d ? d.symbol : '???', decimals: t ? t.decimals : d ? d.decimals : 18, logo: d && d.logo ? d.logo : null, bridged: !!(t && t.bridged) };
};
const coin = computed(() => ({ ...tokOf(A.value), symbol: S.value }));
const outTokens = computed(() => (iinfo.value ? iinfo.value.tokens.filter((t) => t.address !== 'native' && t.address !== A.value).map((t) => tokOf(t.address)) : []));
const addTokens = computed(() => (iinfo.value && iinfo.value.tokens.length ? iinfo.value.tokens.map((t) => tokOf(t.address)) : [coin.value]));
const outTok = computed(() => tokOf(f.out));
const inTok = computed(() => (f.source === 'sepolia' && route.value ? { address: route.value.local, symbol: R.value.symbol, decimals: 18, logo: null } : tokOf(f.tokenIn)));
const inDec = computed(() => (tab.value === 'add' ? inTok.value.decimals : 18));
const amountUnits = computed(() => toUnits(f.amount, inDec.value));
const afterRelay = computed(() => P.afterFee(amountUnits.value, feeBps.value));
const relayFee = computed(() => amountUnits.value - afterRelay.value);
// the router's fee to a far chain for this amount, asked of the server (an estimate: the quote fixes it)
let feeTimer = 0;
watch([isFar, () => f.dest, afterRelay], () => {
  clearTimeout(feeTimer);
  if (!isFar.value || afterRelay.value <= 0n) return;
  const want = afterRelay.value.toString();
  const id = D.value.id;
  feeTimer = setTimeout(async () => {
    try {
      const r = await api(`/intents/route-fee?chainId=${encodeURIComponent(id)}&amount=${want}`);
      if (afterRelay.value.toString() === want && D.value && D.value.id === id) farFee.value = { ...r, dest: id };
    } catch (e) {
      farFee.value = { dest: id, amount: want, error: e.message };
    }
  }, 400);
});
const farMine = computed(() => !!(farFee.value && D.value && farFee.value.dest === D.value.id && farFee.value.amount === afterRelay.value.toString()));
const farOut = computed(() => (farMine.value && !farFee.value.error ? BigInt(farFee.value.outputAmount) : null));
function estimate(kIn, kOut, amountIn) {
  if (amountIn <= 0n) return null;
  if (kIn === kOut) return amountIn;
  if (!dex.info || !dex.info.enabled) return null;
  const side = (k) => (k === 'native' ? dex.info.woys : k);
  const r = bestExactIn(dex.info.pairs, side(kIn), side(kOut), amountIn);
  if (!r) return null;
  return less(r.amounts[r.amounts.length - 1], spread.value);
}
const addKey = computed(() => (f.source === 'sepolia' ? (route.value ? route.value.local : '') : f.tokenIn));
const direct = computed(() => tab.value === 'add' && f.source === 'wallet' && f.tokenIn === A.value);
// what the solver delivers (before the pool's deposit fee, for adding)
const quoteOut = computed(() => {
  if (tab.value === 'send') return afterRelay.value > 0n ? afterRelay.value : null;
  if (tab.value === 'swap') return f.out ? estimate(A.value, f.out, afterRelay.value) : null;
  if (tab.value === 'bridge') return isFar.value ? farOut.value : route.value ? estimate(A.value, route.value.local, afterRelay.value) : null;
  return addKey.value ? estimate(addKey.value, A.value, amountUnits.value) : null;
});
const shown = computed(() => (tab.value === 'add' && quoteOut.value != null ? afterVetting(quoteOut.value) : quoteOut.value));
// the pool's deposit fee of this add, shown before signing
const addFee = computed(() => (tab.value === 'add' && quoteOut.value != null ? quoteOut.value - afterVetting(quoteOut.value) : null));
const outDec = computed(() => (tab.value === 'swap' ? outTok.value.decimals : isFar.value ? D.value.decimals : 18));
const outSym = computed(() => (tab.value === 'swap' ? outTok.value.symbol : isFar.value ? D.value.symbol : tab.value === 'bridge' ? (R.value ? R.value.symbol : 'ETH') : S.value));

const walletBal = computed(() => {
  if (!wallet.account) return null;
  if (f.source === 'sepolia') return sepBalance.value;
  if (dex.loadedFor !== wallet.account) return null;
  const v = dex.balances[f.tokenIn];
  return v == null ? null : BigInt(v);
});
function useMax() {
  if (tab.value !== 'add') {
    if (largest.value > 0n) f.amount = formatUnits(largest.value, 18);
    return;
  }
  let v = walletBal.value;
  if (v == null) return;
  if (f.source === 'sepolia') v -= SEP_KEEP + BigInt((route.value && route.value.fee && route.value.fee.in) || 0);
  else if (f.tokenIn === 'native') v -= GAS_KEEP;
  f.amount = v > 0n ? formatUnits(v, inDec.value) : '0';
}
const toOk = computed(() => (farNonEvm.value ? D.value.re.test(f.to.trim()) : isAddress(f.to.trim()) && !/^0x0{40}$/i.test(f.to.trim())));
const toIsMine = computed(() => toOk.value && !farNonEvm.value && wallet.account && f.to.trim().toLowerCase() === wallet.account);
// where a transfer to a chain without 0x addresses goes back if it cannot be completed: an address of the user on Base
const refundOk = computed(() => !farNonEvm.value || (isAddress(f.refund.trim()) && !/^0x0{40}$/i.test(f.refund.trim())));

function setTab(k) {
  if (busy.value) return;
  tab.value = k;
  f.menu = '';
  msg.value = '';
  if (k !== 'add' && keys.value) prover.warm('withdraw').catch(() => {});
}
// a token pool: what is added from this wallet is that token, not the coin
watch(A, (a) => {
  if (a !== 'native' && f.tokenIn === 'native') f.tokenIn = a;
}, { immediate: true });
watch([tab, () => f.amount, () => f.to, () => f.out, () => f.source, () => f.tokenIn, () => f.dest, () => f.refund], () => {
  if (!busy.value) review.value = null;
});

// ---- payments in progress, kept in this browser under this balance's fingerprint ----
const jobs = ref([]);
const jobsKey = () => (keys.value && pinfo.value ? `oys_private_jobs:${pinfo.value.chainId}:${keys.value.fingerprint}` : '');
const CUT = { proving: null, relaying: RELAY_UNKNOWN, sending: 'The page was closed while your wallet was asking. Look in your wallet before you try again.' };
function loadJobs() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(jobsKey()) || '[]'); } catch {}
  jobs.value = (Array.isArray(list) ? list : [])
    .filter((j) => j && typeof j.key === 'string' && KINDS.includes(j.kind))
    // a proof or a request cut off by a reload. Before the relayer or the wallet was asked nothing was sent; after it, it may have been
    .map((j) => (!j.dep && !j.final && CUT[j.phase] !== undefined ? { ...j, phase: 'stopped', error: CUT[j.phase] } : j));
  follow();
}
function saveJobs() {
  const k = jobsKey();
  if (!k) return;
  try { localStorage.setItem(k, JSON.stringify(mergeJobs(localStorage.getItem(k), jobs.value, { id: 'key', open: watched, max: 12 }))); } catch {}
}
watch(jobs, saveJobs, { deep: true });
watch(keys, (k) => {
  if (!k) return;
  loadJobs();
  if (tab.value !== 'add') prover.warm('withdraw').catch(() => {});
});
const update = (key, patch) => { jobs.value = jobs.value.map((j) => (j.key === key ? { ...j, ...patch } : j)); };
// at most 12 kept: the oldest finished ones go first, a quote still open is never dropped while finished ones remain
function addJob(j) {
  const list = [j, ...jobs.value];
  for (let i = list.length - 1; list.length > 12 && i > 0; i--) if (!watched(list[i])) list.splice(i, 1);
  jobs.value = list.slice(0, 12);
}
const newKey = () => `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const shownJobs = computed(() => (showAll.value ? jobs.value : jobs.value.slice(0, 3)));
function clearJobs() {
  jobs.value = jobs.value.filter((j) => j.dep && !j.final);
}

let poll = null;
// a quote is followed until the server says how it ended, also when this page stopped before paying it: its deposit
// index is held until then
const watched = (j) => !!j.dep && !j.final;
function follow() {
  clearInterval(poll);
  poll = null;
  if (!jobs.value.some(watched)) return;
  poll = setInterval(async () => {
    const list = jobs.value.filter(watched);
    if (!list.length) {
      clearInterval(poll);
      poll = null;
      return;
    }
    let ended = false;
    for (const j of list) {
      const s = await quoteStatus(j.dep).catch(() => null);
      if (!s) continue;
      const patch = { server: s.status, step: s.step || null, reason: s.reason || null, received: s.received || null, messageId: s.messageId || null, txs: { ...j.txs, execute: s.txs.execute, refund: s.txs.refund, delivered: s.txs.delivered, forward: s.remote ? s.remote.tx : null, deposit: j.txs.deposit || (s.txs.depositChain === 'oysbio' ? s.txs.deposit : null) } };
      // past the bridge, a refund happens on Base
      patch.onBase = !!(j.onBase || ['forwarding', 'relaying'].includes(s.step));
      if (TERMINAL.includes(s.status)) {
        patch.final = s.status;
        ended = true;
      }
      update(j.key, patch);
    }
    if (ended) {
      await refresh(true);
      refreshWallet();
    }
  }, 4000);
}

// the next deposit index for this balance: past the deposits on the chain and past every index an open quote holds
const isUsed = async (pre) => {
  const data = encodeFunctionData({ abi: P.ENTRYPOINT_ABI, functionName: 'usedPrecommitments', args: [pre] });
  const r = await post('/call', { to: pinfo.value.entrypoint, data });
  if (r.error) throw new Error(r.error);
  return decodeFunctionResult({ abi: P.ENTRYPOINT_ABI, functionName: 'usedPrecommitments', data: r.result });
};
async function nextPrecommitment() {
  await refresh(true);
  if (!acct.value) throw new Error('The pool history is not loaded yet. Try again in a moment.');
  const scope = BigInt(pinfo.value.scope);
  for (let i = firstFreeIndex(acct.value.nextDepositIndex, jobs.value); ; i++) {
    const s = P.depositSecrets(keys.value, scope, BigInt(i));
    const pre = P.precommitmentOf(s.nullifier, s.secret);
    if (!(await isUsed(pre))) return { index: i, pre };
  }
}

// ---- the button ----
const action = computed(() => {
  if (!avail.value) return { ok: false, label: 'Not available here' };
  if (!keys.value) {
    if (!hasWallet()) return { ok: false, label: 'Install a wallet, or use a recovery key' };
    if (hybrid.value) return { ok: true, label: 'Open with the recovery key', run: 'unlock' };
    if (unlock.busy) return { ok: false, label: 'Check your wallet…' };
    return source.value === 'wallet' ? { ok: true, label: 'Unlock private balance', run: 'unlock' } : { ok: true, label: 'Create a recovery key', run: 'create' };
  }
  if (busy.value) return { ok: false, label: busy.value };
  const a = amountUnits.value;
  if (review.value) {
    const k = review.value.kind;
    return { ok: true, run: 'confirm', label: k === 'swap' ? `Swap privately` : k === 'bridge' ? `Bridge privately to ${review.value.dest ? review.value.dest.name : R.value.name}` : review.value.from === 'sepolia' ? `Add from ${R.value.name}` : 'Add from my wallet' };
  }
  if (tab.value === 'add') {
    if (pinfo.value.dead) return { ok: false, label: 'The pool takes no new deposits' };
    if (older.value) return { ok: false, label: 'This balance takes no new deposits' };
    if (fresh.made && !fresh.saved) return { ok: false, label: 'Save your recovery key first' };
    if (f.source === 'sepolia' && !bridgeOn.value) return { ok: false, label: `Adding from ${R.value ? R.value.name : 'Sepolia'} is not open` };
    if (!direct.value && !intentsOn.value) return { ok: false, label: `Only ${S.value} can be added right now` };
    if (!wallet.account) return { ok: true, label: 'Connect wallet', run: 'connect' };
    if (a <= 0n) return { ok: false, label: 'Enter an amount' };
    if (walletBal.value != null && a > walletBal.value) return { ok: false, label: `Not enough ${inTok.value.symbol}${f.source === 'sepolia' ? ` on ${R.value.name}` : ''}` };
    if (direct.value) return a < minDeposit.value ? { ok: false, label: `At least ${fmt(minDeposit.value)} ${S.value}` } : { ok: true, label: `Add ${num(f.amount)} ${S.value}`, run: 'add' };
    if (quoteOut.value == null) return { ok: false, label: 'No pool prices this token yet' };
    const floor = minTrade.value > minDeposit.value ? minTrade.value : minDeposit.value;
    if (less(quoteOut.value, SLIPPAGE) < floor) return { ok: false, label: `Add more: at least ${fmt(floor)} ${S.value} must arrive` };
    return { ok: true, label: 'Review', run: 'review' };
  }
  if (!live.value.length) return { ok: true, label: 'Add funds first', run: 'toAdd' };
  if (!relayOn.value) return { ok: false, label: 'The relayer is not available right now' };
  if (largest.value === 0n) return { ok: false, label: waiting.value.length ? `Ready ${readyIn(nextEta.value)}` : 'Nothing approved to spend' };
  if (a <= 0n) return { ok: false, label: 'Enter an amount' };
  if (a > largest.value) return { ok: false, label: `At most ${fmt(largest.value)} ${S.value} in one payment` };
  if (!toOk.value) return { ok: false, label: tab.value === 'bridge' ? `Enter the ${destName.value} address` : 'Enter the receiving address' };
  if (!refundOk.value) return { ok: false, label: 'Enter a refund address on ' + (R.value ? R.value.name : 'Base') };
  if (tab.value === 'send') return { ok: true, label: `Send ${num(f.amount)} ${S.value} privately`, run: 'send' };
  if (!intentsOn.value || (tab.value === 'bridge' && !bridgeOn.value)) return { ok: false, label: tab.value === 'bridge' ? 'Private bridging is not open right now' : 'Private swaps are not open right now' };
  if (afterRelay.value < minTrade.value) return { ok: false, label: `Too small: at least ${fmt(minTrade.value)} ${S.value} after the fee` };
  if (isFar.value) {
    const x = farFee.value;
    const mine = farMine.value;
    if (mine && x.error) return { ok: false, label: `No route to ${destName.value} right now` };
    if (mine && x.tooLow) return { ok: false, label: `Too small for the router to ${destName.value}: send more` };
    if (quoteOut.value == null) return { ok: false, label: `Asking the router to ${destName.value}…` };
  }
  if (quoteOut.value == null || quoteOut.value <= 0n) return { ok: false, label: 'No pool path for this yet' };
  return { ok: true, label: tab.value === 'swap' ? 'Review swap' : 'Review transfer', run: 'review' };
});

// one run at a time, from the click: the first request of a run goes out before the busy text is there
const go = once(goNow);
async function goNow() {
  msg.value = '';
  const a = action.value;
  if (!a.ok) return;
  if (a.run === 'unlock') return unlockWithWallet();
  if (a.run === 'create') return createKey();
  if (a.run === 'connect') {
    try { await connect(); await refreshWallet(); } catch (e) { msg.value = walletError(e); }
    return;
  }
  if (a.run === 'toAdd') return setTab('add');
  if (a.run === 'review') return makeReview();
  if (a.run === 'send') return runPrivate('send');
  if (a.run === 'add') return runAddDirect();
  if (a.run === 'confirm') return review.value.kind === 'add' ? runAddQuoted(false) : runPrivate(review.value.kind);
}

// ---- quotes: asked for, then checked in this page before anything moves ----
async function makeReview() {
  busy.value = 'Getting a quote…';
  try {
    if (tab.value === 'add') {
      const me = await connect();
      const { index, pre } = await nextPrecommitment();
      const tokenIn = addKey.value;
      const want = { tokenIn, tokenOut: A.value, action: 'shield', amountIn: amountUnits.value.toString(), precommitment: pre.toString(), refundTo: me, minOut: quoteOut.value != null ? less(quoteOut.value, SLIPPAGE + TOLERANCE).toString() : null };
      const qt = await requestQuote({ tokenIn, amountIn: want.amountIn, tokenOut: A.value, action: 'shield', precommitment: want.precommitment, refundTo: me, slippageBps: SLIPPAGE });
      checkQuote(qt, iinfo.value, want);
      review.value = { kind: 'add', q: qt, want, index, from: f.source, sym: inTok.value.symbol, dec: inTok.value.decimals, amount: amountUnits.value };
    } else {
      const amountIn = afterRelay.value;
      const tokenOut = tab.value === 'swap' ? f.out : route.value.local;
      const act = tab.value === 'swap' ? 'pay' : 'bridge';
      // if the swap cannot settle before the quote ends, the coin goes to the recipient's address on this chain:
      // nothing comes back to a wallet of the sender, which would link the two
      if (isFar.value) {
        // beyond Base: the OysBio bridge to a deposit address on Base, then a router (Across, or Intents) to the
        // recipient there. If it stops on the way, the ETH goes to the recipient's own address on OysBio Chain or on
        // Base; for a chain without 0x addresses, to the refund address on Base the user gave.
        const dest = { id: D.value.id, chainId: D.value.chainId, name: D.value.name, symbol: D.value.symbol, decimals: D.value.decimals, txUrl: D.value.txUrl || null, explorer: D.value.explorer || null, evm: D.value.evm, far: true };
        const to = dest.evm ? getAddress(f.to.trim()) : f.to.trim();
        const back = dest.evm ? to : getAddress(f.refund.trim());
        const want = { tokenIn: A.value, tokenOut, id: dest.id, recipient: to, refundTo: back, remoteRefundTo: back, amountIn: amountIn.toString(), minOut: less(amountIn, FAR_FLOOR).toString() };
        const qt = await requestQuote({ tokenIn: A.value, amountIn: want.amountIn, tokenOut, action: 'bridge', recipient: to, refundTo: back, remoteRefundTo: back, slippageBps: SLIPPAGE, chainId: dest.id });
        checkRemoteQuote(qt, iinfo.value, want);
        let minOut = qt.remote.minAmountOut;
        let estOut = qt.remote.amountOut;
        if (paysDeposit(qt)) {
          // what Intents itself says of this quote, not what the server says it says
          busy.value = 'Checking the quote with the router…';
          const v = await verifyIntentsQuote(qt, iinfo.value, want);
          minOut = v.minAmountOut;
          estOut = v.amountOut;
        }
        dest.router = qt.remote.router;
        review.value = { kind: 'bridge', far: true, dest, q: qt, want, W: amountUnits.value, amountIn, to, back, outSym: dest.symbol, outDec: dest.decimals, minOut, estOut };
        return;
      }
      const to = getAddress(f.to.trim());
      const want = { tokenIn: A.value, tokenOut, action: act, amountIn: amountIn.toString(), recipient: to, refundTo: to, minOut: less(quoteOut.value, SLIPPAGE + TOLERANCE).toString() };
      const qt = await requestQuote({ tokenIn: A.value, amountIn: want.amountIn, tokenOut, action: act, recipient: to, refundTo: to, slippageBps: SLIPPAGE });
      checkQuote(qt, iinfo.value, want);
      const dest = tab.value === 'bridge' && D.value ? { ...D.value } : null;
      review.value = { kind: tab.value, q: qt, want, dest, W: amountUnits.value, amountIn, to, outSym: outSym.value, outDec: outDec.value, minOut: qt.minAmountOut, estOut: qt.amountOut };
    }
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
const quoteLeft = computed(() => (review.value ? Math.max(0, review.value.q.deadline - Math.floor(now.value / 1000)) : 0));
// a quote left open too long is dropped before it can be confirmed: the proof and the payment need a few minutes
watch(quoteLeft, (s) => {
  if (review.value && !busy.value && s < 5 * 60) {
    review.value = null;
    msg.value = 'That quote was about to end. Review again for a fresh one.';
  }
});

// ---- send, swap and bridge: a private withdrawal proven here, sent by the relayer ----
async function runPrivate(kind) {
  const r = kind === 'send' ? null : review.value;
  let job = null;
  try {
    if (r) {
      if (r.far) {
        checkRemoteQuote(r.q, iinfo.value, r.want);
        busy.value = 'Checking the quote with the router…';
        if (paysDeposit(r.q)) await verifyIntentsQuote(r.q, iinfo.value, r.want);
      } else checkQuote(r.q, iinfo.value, r.want);
    }
    const W = r ? r.W : amountUnits.value;
    const to = r ? r.to : getAddress(f.to.trim());
    const recipient = r ? getAddress(r.q.depositAddress) : to;
    job = {
      key: newKey(), kind, created: Date.now(), W: W.toString(), gets: P.afterFee(W, feeBps.value).toString(), to, dep: r ? r.q.depositAddress : null,
      minOut: r ? r.minOut : null, outSym: r ? r.outSym : S.value, outDec: r ? r.outDec : 18, deadline: r ? r.q.deadline : null, phase: 'proving', txs: {}, final: null,
      dest: r && r.dest ? r.dest : null,
    };
    addJob(job);
    busy.value = 'Reading the pool…';
    await refresh(true);
    const note = pickNote(W);
    if (!note) throw new Error(`No single approved deposit holds ${fmt(W)} ${S.value}. The largest one ready holds ${fmt(largest.value)} ${S.value}.`);
    const set = await api('/privacy/set');
    if (!set.available) throw new Error(set.reason || 'The list of approved deposits is not available right now.');
    if (P.cidOf(new TextEncoder().encode(set.body)) !== set.cid) throw new Error('The list of approved deposits does not match its fingerprint on the chain.');
    const list = P.parseAssociationSet(set.body);
    if (!list.tree.has(note.n.label)) throw new Error('This deposit is not on the approved list yet. Try again in a few minutes.');
    const state = new P.LeanTree(events.value.leaves.map(BigInt));
    const scope = BigInt(pinfo.value.scope);
    const withdrawal = { processooor: pinfo.value.entrypoint, data: P.relayData({ recipient, feeRecipient: pinfo.value.relayer.feeRecipient || pinfo.value.relayer.address, relayFeeBPS: feeBps.value }) };
    const next = P.withdrawalSecrets(keys.value, note.n.label, BigInt(note.n.nextWithdrawIndex));
    const inputs = P.withdrawInputs({
      commitment: note.n.current, withdrawnValue: W, stateProof: state.proof(state.indexOf(note.n.current.commitment)), aspProof: list.tree.proof(list.tree.indexOf(note.n.label)),
      context: P.contextOf(withdrawal, scope), next,
    });
    busy.value = 'Making the proof on this device…';
    const out = await prover.prove('withdraw', inputs, (p) => {
      busy.value = p === 'download' ? 'Downloading the proving key (first time only)…' : 'Making the proof on this device…';
    });
    update(job.key, { phase: 'relaying', proved: true, nf: String(P.nullifierHash(note.n.current.nullifier)) });
    busy.value = 'Sending through the relayer…';
    const res = await post('/privacy/relay', { withdrawal, proof: P.proofToJson(P.packProof(out.proof, out.publicSignals)), scope: scope.toString() });
    update(job.key, { phase: 'sent', txs: { relay: res.txHash } });
    if (job.dep) reportDeposit(job.dep, res.txHash, 'oysbio');
    f.amount = '';
    review.value = null;
    // "Done" only for a withdrawal that is in a block: the relayer may answer before it has seen one
    if (res.pending) busy.value = 'Waiting for the block…';
    const rc = await relayReceipt(res, waitForReceipt);
    if (txOutcome(rc) === 'failed') update(job.key, { final: 'FAILED' });
    mustSucceed(rc, RELAY_FAILED);
    if (kind === 'send') update(job.key, { final: 'SUCCESS' });
    busy.value = 'Updating your balance…';
    await catchUp(rc.blockNumber);
    follow();
  } catch (e) {
    msg.value = walletError(e);
    if (job) {
      const cur = jobs.value.find((j) => j.key === job.key);
      // Before the relayer was asked, nothing left the pool; a refusal of the relayer also means nothing moved. A request
      // without a clear answer leaves it open (lib/relay-outcome.js): then the deposit address tells what happened.
      const unknown = cur && cur.phase === 'relaying' && relayUnknown(e);
      if (unknown) msg.value = RELAY_UNKNOWN;
      if (cur && cur.phase === 'sent') { // it is on its way or done: never "stopped"
        if (!cur.final) update(job.key, { error: msg.value });
      } else if (unknown && job.dep) update(job.key, { error: msg.value });
      else update(job.key, { phase: 'stopped', error: msg.value });
      follow();
    }
  } finally {
    busy.value = '';
  }
}

// ---- adding: the coin straight into the pool ----
async function runAddDirect() {
  let job = null;
  const me = wallet.account; // the account this deposit was entered with; another one is refused
  busy.value = 'Check your wallet…';
  try {
    const value = amountUnits.value;
    await connect();
    await ensureChain();
    busy.value = 'Preparing…';
    const { index, pre } = await nextPrecommitment();
    job = { key: newKey(), kind: 'add', via: 'pool', created: Date.now(), amount: value.toString(), inSym: S.value, inDec: 18, gets: afterVetting(value).toString(), index, phase: 'sending', txs: {}, final: null };
    addJob(job);
    let hash;
    if (tokenPool.value) {
      // a token pool: the Entrypoint takes exactly this amount from the wallet, so it is approved first
      busy.value = 'Confirm the approval in your wallet';
      const token = getAddress(A.value);
      const ap = encodeFunctionData({ abi: APPROVE, functionName: 'approve', args: [getAddress(pinfo.value.entrypoint), value] });
      const ah = await sendTransaction({ to: token, data: ap, gas: await estimateWithMargin({ from: me, to: token, data: ap }), expect: me });
      mustSucceed(await waitForReceipt(ah), 'The approval did not go through. Nothing was deposited.');
      busy.value = 'Confirm the deposit in your wallet';
      const data = encodeFunctionData({ abi: P.ENTRYPOINT_ABI, functionName: 'deposit', args: [token, value, pre] });
      hash = await sendTransaction({ to: pinfo.value.entrypoint, data, gas: await estimateWithMargin({ from: me, to: pinfo.value.entrypoint, data }), expect: me });
    } else {
      busy.value = 'Confirm in your wallet';
      hash = await sendTransaction({ to: pinfo.value.entrypoint, data: encodeFunctionData({ abi: P.ENTRYPOINT_ABI, functionName: 'deposit', args: [pre] }), value, expect: me });
    }
    update(job.key, { phase: 'sent', txs: { deposit: hash } });
    busy.value = 'Waiting for the block…';
    const rc = await waitForReceipt(hash);
    if (!rc) throw new Error('The deposit was sent but is not confirmed yet. It shows in your balance once it is.');
    if (rc.status !== '0x1') {
      update(job.key, { final: 'FAILED' });
      throw new Error('The deposit transaction failed. Nothing was taken except the gas fee.');
    }
    update(job.key, { final: 'SUCCESS', addedAt: Math.floor(Date.now() / 1000) });
    f.amount = '';
    await catchUp(rc.blockNumber);
    refreshWallet();
  } catch (e) {
    msg.value = walletError(e);
    if (job && !jobs.value.find((j) => j.key === job.key).txs.deposit) update(job.key, { phase: 'stopped', error: msg.value });
  } finally {
    busy.value = '';
  }
}

// ---- adding through a deposit address: a token from this wallet, or ETH from Sepolia (or any sender, by hand) ----
async function runAddQuoted(manual) {
  const r = review.value;
  const me = r.want.refundTo; // the account the quote was made for: it pays, and it gets a refund
  let job = null;
  try {
    checkQuote(r.q, iinfo.value, r.want);
    job = {
      key: newKey(), kind: 'add', via: manual ? 'manual' : r.from === 'sepolia' ? 'sepolia' : 'wallet', created: Date.now(), amount: r.amount.toString(), inSym: r.sym, inDec: r.dec,
      gets: afterVetting(BigInt(r.q.minAmountOut)).toString(), index: r.index, dep: r.q.depositAddress, minOut: r.q.minAmountOut, deadline: r.q.deadline, phase: manual ? 'sent' : 'sending', txs: {}, final: null,
    };
    addJob(job);
    review.value = null;
    f.amount = '';
    follow();
    if (manual) return;
    let hash;
    if (r.from === 'sepolia') {
      busy.value = `Confirm in your wallet (on ${R.value.name})`;
      const data = encodeFunctionData({ abi: ROUTE, functionName: 'transferRemote', args: [Number(pinfo.value.chainId), pad(getAddress(r.q.depositAddress), { size: 32 }), r.amount] });
      hash = await sendOnChain(R.value, { to: route.value.remote, data, value: r.amount + BigInt((route.value.fee && route.value.fee.in) || 0), gas: 'estimate', expect: me });
      reportDeposit(r.q.depositAddress, hash, 'remote');
    } else {
      busy.value = 'Confirm in your wallet';
      await ensureChain();
      const token = getAddress(r.want.tokenIn);
      const data = encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [getAddress(r.q.depositAddress), r.amount] });
      const gas = await estimateWithMargin({ from: me, to: token, data });
      hash = await sendTransaction({ to: token, data, gas, expect: me });
      reportDeposit(r.q.depositAddress, hash, 'oysbio');
    }
    update(job.key, { phase: 'sent', txs: { deposit: hash }, remote: r.from === 'sepolia' });
    busy.value = 'Waiting for the transaction…';
    const rc = await waitForReceipt(hash, { timeoutMs: 240000, ...(r.from === 'sepolia' && { viaWallet: true, rpcUrl: R.value.walletRpc }) });
    if (rc && rc.status !== '0x1') throw new Error('The transaction failed. Nothing was sent except the gas fee.');
    refreshWallet();
  } catch (e) {
    const text = String(e && e.message);
    msg.value = /Unrecognized|not supported|unsupported|did not switch|4200|4902/i.test(text) && r && r.from === 'sepolia'
      ? `Your wallet cannot use ${R.value.name}. Add the network to it, or use a wallet that has it, such as MetaMask.` : walletError(e);
    if (job) {
      const cur = jobs.value.find((j) => j.key === job.key);
      if (cur && !cur.txs.deposit && cur.via !== 'manual') update(job.key, { phase: 'stopped', error: msg.value });
    }
  } finally {
    busy.value = '';
  }
}
// after a transaction on Sepolia the wallet stays there until it is switched back (any later wallet request of this
// page switches it too)
async function backHome(j) {
  try {
    await ensureChain();
    update(j.key, { home: true });
  } catch (e) {
    msg.value = walletError(e);
  }
}

// ---- how each payment is doing ----
// a transaction on OysBio Chain, on the bridge's other chain (remote: true), or on a far chain (remote: { explorer })
// a transaction on OysBio Chain, on the bridge's other chain (remote: true), or on a far chain (remote: { txUrl } or { explorer })
const txHref = (h, remote) => (remote && typeof remote === 'object' && remote.txUrl ? `${remote.txUrl}${h}` : remote && typeof remote === 'object' && remote.explorer ? `${remote.explorer}/tx/${h}` : remote && R.value ? `${R.value.explorer}/tx/${h}` : explorerHref(`/tx/${h}`));
function titleOf(j) {
  if (j.kind === 'send') return `${fmt(j.W)} ${S.value} sent privately`;
  if (j.kind === 'swap') return `${fmt(j.W)} ${S.value} swapped privately to ${j.outSym}`;
  if (j.kind === 'bridge') return `${fmt(j.W)} ${S.value} bridged privately to ${j.dest ? j.dest.name : R.value ? R.value.name : 'Sepolia'}`;
  return `${fmt(j.amount, j.inDec)} ${j.inSym} added${j.via === 'sepolia' ? ` from ${R.value ? R.value.name : 'Sepolia'}` : ''}`;
}
function stateOf(j) {
  if (j.phase === 'stopped') return { tone: 'off', text: j.error ? `Stopped: ${j.error}` : 'Stopped before anything was sent' };
  if (j.final === 'SUCCESS') return { tone: 'ok', text: 'Done' };
  if (j.final === 'REFUNDED') return { tone: 'warn', text: 'Refunded' };
  if (j.final === 'EXPIRED') return { tone: 'off', text: 'Quote ended, nothing arrived' };
  if (j.final === 'FAILED') return { tone: 'bad', text: 'Failed' };
  if (j.error) return { tone: 'warn', text: 'Checking…' };
  return { tone: 'run', text: 'In progress' };
}
function stepsOf(j) {
  const s = j.server;
  const done = j.final === 'SUCCESS';
  const st = [];
  const relayed = !!j.txs.relay;
  if (j.kind !== 'add') {
    st.push({ on: !!j.proved || relayed, text: j.proved || relayed ? 'Proof made on this device' : 'Proof made on this device (up to a minute)' });
    st.push({ on: relayed, text: j.kind === 'send' ? `Sent by the relayer: ${fmt(j.gets)} ${S.value} to ${short(j.to, 6, 4)}` : `Sent by the relayer to a one-time deposit address`, tx: j.txs.relay });
  }
  if (j.kind === 'swap') {
    st.push({ on: done, text: done ? `Paid: ${fmt(j.received, j.outDec)} ${j.outSym} to ${short(j.to, 6, 4)}` : s === 'PROCESSING' ? 'Swapping…' : `Swapped and paid to ${short(j.to, 6, 4)}`, tx: j.txs.execute });
  }
  if (j.kind === 'bridge') {
    const far = !!(j.dest && j.dest.far);
    const base = R.value ? R.value.name : 'Sepolia';
    const handed = done || (s === 'PROCESSING' && ['bridging', 'forwarding', 'relaying'].includes(j.step));
    st.push({ on: handed, text: tokenPool.value ? `Handed to the OysBio bridge to ${base}` : 'Swapped to sepETH and handed to the bridge', tx: j.txs.execute });
    if (far) {
      const routed = done || j.step === 'relaying';
      const via = j.dest.router || 'Across';
      st.push({ on: routed, text: routed ? `On ${base}, handed to ${via}` : `On ${base}, then on through ${via}`, tx: j.txs.forward, remote: true });
      st.push({ on: done, text: done ? `Arrived on ${j.dest.name}: ${j.received ? fmt(j.received, j.outDec) : 'about ' + fmt(j.minOut, j.outDec)} ${j.outSym} at ${short(j.to, 6, 4)}` : 'Arrives a few minutes after it leaves', tx: j.txs.delivered, remote: j.dest });
    } else {
      st.push({ on: done, text: done ? `Arrived on ${base}: ${fmt(j.received)} ETH at ${short(j.to, 6, 4)}` : 'Arrives in about 1 to 2 minutes', tx: j.txs.delivered, remote: true });
    }
  }
  if (j.kind === 'add') {
    if (j.via === 'pool') st.push({ on: done, text: done ? 'Deposited into the pool from your wallet' : 'Deposit from your wallet', tx: j.txs.deposit });
    else {
      const arrived = done || ['PROCESSING', 'INCOMPLETE_DEPOSIT'].includes(s);
      const from = j.via === 'sepolia' ? `Sent from ${R.value ? R.value.name : 'Sepolia'} through the bridge` : j.via === 'manual' ? (arrived ? 'Payment arrived at the deposit address' : 'Waiting for the payment to the deposit address') : 'Sent to a one-time deposit address';
      st.push({ on: !!j.txs.deposit || arrived, text: from, tx: j.txs.deposit, remote: j.via === 'sepolia' });
      st.push({ on: done, text: done ? `Swapped and added: ${fmt(j.received)} ${S.value}` : s === 'PROCESSING' ? 'Swapping and adding…' : `Swapped to ${S.value} and added`, tx: j.txs.execute });
    }
    st.push(readyStep(j));
  }
  return st;
}
// the deposit a finished "add" made, found among this balance's deposits by its index
const noteOf = (j) => (Number.isInteger(j.index) ? rows.value.find((r) => r.n.depositIndex === j.index) || null : null);
// a direct deposit whose receipt this page did not see (closed or reloaded meanwhile) is done once the deposit shows up
watch(rows, () => {
  for (const j of jobs.value) {
    if (j.kind === 'add' && !j.dep && !j.final && j.txs && j.txs.deposit && noteOf(j)) update(j.key, { final: 'SUCCESS', phase: 'sent', error: null });
    // a payment the relayer sent and this page did not see in a block: done once the pool lists its withdrawal
    // or one whose answer was lost: the number of the spent coin tells
    const w = j.kind === 'send' && !j.final && events.value && events.value.withdrawals.find((x) => (j.txs && j.txs.relay ? x.tx === j.txs.relay : j.nf && BigInt(x.spentNullifier) === BigInt(j.nf)));
    if (w) update(j.key, { final: 'SUCCESS', phase: 'sent', txs: { relay: w.tx }, error: null });
  }
});
function readyStep(j) {
  const r = j.final === 'SUCCESS' ? noteOf(j) : null;
  if (r && r.approval === 'approved') return { on: true, text: 'Approved: ready to spend privately' };
  if (r && r.approval === 'flagged') return { on: false, text: 'Flagged: it cannot be spent privately, only taken back' };
  if (r) return { on: false, text: `Ready to spend privately ${readyIn(r.eta)}` };
  return { on: false, text: `Ready to spend privately about ${waitText.value} after it is added` };
}

// ---- taking a deposit back to where it came from (for a flagged one, the only way out) ----
const back = reactive({ open: '', busy: false, step: '', error: '', who: null, done: '' });
async function openReturn(r) {
  if (back.busy) return;
  if (back.open === r.key) {
    back.open = '';
    return;
  }
  Object.assign(back, { open: r.key, error: '', who: null, done: '' });
  // a deposit made through OysBio Intents has its deposit address as depositor: that address returns it to the
  // refund address of its quote, for whoever holds this balance's proof
  if (wallet.account && r.depositor === wallet.account) back.who = { kind: 'wallet', to: r.depositor };
  else {
    const s = await quoteStatus(r.depositor).catch(() => null);
    if (s && s.terms && iinfo.value && isDepositAddressOf(s.terms, iinfo.value, r.depositor)) back.who = { kind: 'intents', to: s.terms.refundTo.toLowerCase(), terms: s.terms };
    else back.who = { kind: 'other', to: r.depositor };
  }
}
async function giveBack(r) {
  back.error = '';
  back.busy = true;
  try {
    const me = await connect();
    await ensureChain();
    if (back.who.kind !== 'intents' && me !== r.depositor) throw new Error(`Only the address that made this deposit (${short(r.depositor, 8, 6)}) can take it back. Switch your wallet to that address.`);
    back.step = 'Making the proof on this device…';
    const out = await prover.prove('commitment', P.ragequitInputs(r.n.current), (p) => { back.step = p === 'download' ? 'Downloading the proving key (first time only)…' : 'Making the proof on this device…'; });
    const proof = P.packProof(out.proof, out.publicSignals);
    back.step = 'Confirm the transaction in your wallet…';
    const hash = back.who.kind === 'intents'
      ? await sendTransaction({ to: getAddress(r.depositor), data: encodeFunctionData({ abi: ACCOUNT, functionName: 'ragequit', args: [termsArgs(back.who.terms), proof] }), expect: me })
      : await sendTransaction({ to: pinfo.value.pool, data: encodeFunctionData({ abi: P.POOL_ABI, functionName: 'ragequit', args: [proof] }), expect: me });
    back.step = 'Waiting for the block…';
    const rc = mustSucceed(await waitForReceipt(hash), 'The transaction failed. Your private balance is unchanged.');
    back.done = hash;
    await catchUp(rc.blockNumber);
  } catch (e) {
    back.error = walletError(e);
  } finally {
    back.busy = false;
    back.step = '';
  }
}

let timer = 0;
let slow = 0;
onMounted(async () => {
  await refresh(true);
  await restoreAccount();
  await refreshSide();
  timer = everySeen(() => refresh(false), 8000);
  slow = everySeen(() => { if (!busy.value) refreshSide(); }, 30000);
});
onBeforeUnmount(() => {
  clearSeen(timer);
  clearSeen(slow);
  clearInterval(poll);
  lock();
});
</script>

<template>
  <div>
    <PageHead art="private-pool" :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Private']" title="Private payments." quiet="Send, swap and bridge."
      sub="All from one private balance. Payments leave through a relayer and one-time deposit addresses, so on the chain they do not lead back to the wallet that paid in." />
    <div class="wrap desk pg-wrap">
      <div v-if="loadError" class="notice err"><b>This page could not load the pool.</b> {{ loadError }}</div>
      <section v-else-if="pinfo && !avail" class="card pg-na" data-test="pr-closed"><Spot k="lock" />
        <div>
          <h3>{{ isTestnet() ? 'Not running here yet' : 'Private bridge: opening soon' }}</h3>
          <p v-if="isTestnet()">{{ pinfo.reason }}</p>
          <template v-else>
            <p>Send ETH privately from OysBio Chain to Base, Ethereum, Robinhood Chain, Arbitrum, Bitcoin, Solana, TRON (USDT), BNB Chain and Dogecoin. Into OysBio Chain only through the OysBio bridge from Base; beyond Base through the router that delivers more.</p>
            <p>It opens on Mainnet as soon as the OysBio bridge to Base is live. Until then you can try it on the testnet.</p>
          </template>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/private/pool`">Open it on the testnet</a>
        </div>
      </section>

      <template v-else-if="avail">
        <p v-if="isTestnet()" class="notice warn" data-test="pr-testnet"><b>Testnet.</b> Test coins only, no value. The pool contracts are the audited Privacy Pools contracts rebuilt for OysBio; this deployment, OysBio Intents and its solver have had internal review only.</p>
        <p v-else class="notice warn" data-test="pr-mainnet"><b>Real funds, limits apply.</b> The pool contracts are the audited Privacy Pools contracts rebuilt for OysBio; this deployment, the deposit addresses, the bridge to {{ R ? R.name : 'Base' }} and the route on through Across are audited internally; an external audit will be commissioned once funding is available. The bridge is secured by OysBio's own validators.</p>
        <div class="pg-deal pr-open">
          <div class="pg-col">
            <section class="card pr-bal" :class="{ sealed: !keys }" aria-label="Private balance">
              <div class="card-h"><h2>Private balance</h2><button v-if="keys" type="button" class="st-link" data-test="pr-lock" @click="lock">Lock</button><span v-else class="tag-r">Locked</span></div>
              <div v-if="keys" class="pr-balb">
                <b class="pr-num" data-test="pr-total"><span>{{ fmt(total) }} {{ S }}</span></b>
                <p class="pr-sub" data-test="pr-ready">
                  <span>{{ fmt(ready) }} ready</span>
                  <span v-if="waiting.length"> · {{ fmt(waitingTotal) }} ready {{ readyIn(nextEta) }}</span>
                  <span v-if="flagged.length" class="t-bad"> · {{ fmt(flaggedTotal) }} flagged</span>
                </p>
                <p v-if="unlock.mismatch" class="st-warn">These are not the keys this wallet gave last time. If a balance is missing, open it with your recovery key.</p>
              </div>
              <div v-else class="pr-balb">
                <b class="pr-num pr-hidden" aria-label="Hidden until you unlock"><span aria-hidden="true">0000.0000 {{ S }}</span></b>
                <p v-if="source === 'wallet' || hybrid" class="pr-sub">Unlock with a signature from your wallet. It costs nothing, sends nothing and stays in this tab.</p>
                <p v-else class="pr-sub">A recovery key opens it. Your browser makes the key, and only you have it: save it, because nobody can restore it.</p>
              </div>
            </section>
            <section v-if="keys" class="card">
              <div class="card-h"><h2>Your deposits</h2><span class="tag-r">{{ live.length }} with a balance</span></div>
              <p v-if="!rows.length" class="pg-empty" data-test="pr-empty"><Spot k="empty" /><b>No deposits yet</b>Nothing was paid in with these keys. Add funds to start.</p>
              <ul v-else class="pr-notes" data-test="pr-notes">
                <li v-for="r in rows" :key="r.key" :data-test="`pr-note-${r.n.depositIndex}`">
                  <div class="pr-note-h">
                    <b class="mono">{{ fmt(r.value) }} {{ S }}</b>
                    <span v-if="r.status === 'returned'" class="pr-pill off">Returned</span>
                    <span v-else-if="r.status === 'empty'" class="pr-pill off">Spent</span>
                    <span v-else-if="r.status === 'unknown'" class="pr-pill bad">Cannot be opened</span>
                    <span v-else-if="r.approval === 'approved'" class="pr-pill ok">Ready</span>
                    <span v-else-if="r.approval === 'flagged'" class="pr-pill bad">Flagged</span>
                    <span v-else class="pr-pill warn">Ready {{ readyIn(r.eta) }}</span>
                  </div>
                  <div class="pr-meta">{{ fmt(r.deposited) }} added {{ ago(r.time, now) }} · <a :href="explorerHref(`/tx/${r.tx}`)" target="_blank" rel="noopener">transaction</a><template v-if="r.status === 'active'"> · <button type="button" class="st-link plain" :data-test="`pr-return-${r.n.depositIndex}`" @click="openReturn(r)">Take back</button></template></div>
                  <p v-if="r.approval === 'flagged' && r.status === 'active'" class="pr-note t-bad">Left out of the approved list. It cannot be spent privately; it can go back to where it came from.</p>
                  <div v-if="back.open === r.key" class="pr-back">
                    <p v-if="!back.who" class="pr-note">Checking where it came from…</p>
                    <template v-else-if="!back.done">
                      <p class="pr-note">This sends the remaining {{ fmt(r.value) }} {{ S }} back to <b class="mono">{{ short(back.who.to, 8, 6) }}</b>, {{ back.who.kind === 'intents' ? 'the refund address of the quote it came through' : 'the address that deposited it' }}. It is public, not private.</p>
                      <button class="btn sm" type="button" :disabled="back.busy" data-test="pr-return-go" @click="giveBack(r)">{{ back.busy ? back.step || 'Working…' : `Take back ${fmt(r.value)} ${S}` }}</button>
                    </template>
                    <p v-if="back.done" class="pr-note">Sent back. <a :href="explorerHref(`/tx/${back.done}`)" target="_blank" rel="noopener">Transaction ↗</a></p>
                    <p v-if="back.error" class="pr-note t-bad">{{ back.error }}</p>
                  </div>
                </li>
              </ul>
              <div class="pr-keys">
                <button type="button" class="st-link" data-test="pr-seed-show" @click="unlock.showSeed = !unlock.showSeed">{{ unlock.showSeed ? 'Hide recovery key' : 'Show recovery key' }}</button>
                <div v-if="unlock.showSeed" class="pr-seed">
                  <code class="mono" data-test="pr-seed">{{ seed }}</code>
                  <button class="btn sm" type="button" @click="copy(seed)">Copy</button>
                  <p class="pr-note t-warn">Whoever has this key can spend your private balance. Keep it offline. It opens this balance without your wallet.</p>
                </div>
              </div>
            </section>

            <section class="card">
              <div class="card-h"><h2>How it stays private</h2></div>
              <ol class="pr-steps">
                <li><b>Add</b><p>What you add is public, like any deposit. After about {{ waitText }} it joins the approved list and can be spent privately.</p></li>
                <li><b>Prove</b><p>This browser proves you own an approved deposit without saying which one. The relayer sends the transaction, so no wallet of yours signs or pays gas.</p></li>
                <li><b>Deliver</b><p>Swaps and bridge transfers go through a one-time deposit address made from your quote. It can only pay what the quote says, to whom it says, or refund.</p></li>
              </ol>
              <p class="pg-cap">Privacy comes from the crowd: wait a while, use amounts unlike your deposits, and a fresh address. {{ isTestnet() ? 'On the testnet the crowd is small.' : 'While the pool is new the crowd is still small.' }}</p>
            </section>

            <section class="card">
              <div class="card-h"><h2>The rules</h2></div>
              <dl class="pr-rules">
                <div v-if="vetBps > 0n" data-test="pr-rule-dep-fee"><dt>Deposit fee</dt><dd>{{ Number(vetBps) / 100 }}% of each deposit, taken by the pool as it comes in, for the OysBio vault</dd></div>
                <div data-test="pr-rule-relay-fee"><dt>Relayer fee</dt><dd>{{ feeBps > 0n ? `${Number(feeBps) / 100}% of each private payment${relayOn && pinfo.relayer.feeToVault ? ', to the OysBio vault' : ''}` : relayOn ? 'none: the relayer pays the gas of each private payment' : 'the relayer does not answer right now' }}</dd></div>
                <div v-if="iinfo && iinfo.mode === 'router'"><dt>Swaps</dt><dd>through the OysBio DeFi pools at the moment of payment, never below the quoted minimum{{ Number(spread) ? `, less ${Number(spread) / 100}%` : '' }}; quotes hold {{ Math.round(iinfo.quoteTtlSec / 60) }} minutes</dd></div>
                <div v-else><dt>Solver</dt><dd>OysBio Intents: pool price less {{ Number(spread) / 100 }}%, quotes hold {{ iinfo ? Math.round(iinfo.quoteTtlSec / 60) : 30 }} minutes</dd></div>
                <div><dt>Approval</dt><dd>new deposits wait {{ waitText }}; a flagged one can only go back where it came from</dd></div>
                <div><dt>Approved list</dt><dd>{{ pinfo.approval.root ? `updated ${ago(pinfo.approval.updatedAt, now)}` : 'not published yet' }}</dd></div>
                <div><dt>What OysBio sees</dt><dd>who each payment goes to and when, and the connection it came from, as in any web server log; never your private keys</dd></div>
              </dl>
              <p class="pg-cap">Pool <a :href="explorerHref(`/address/${pinfo.pool}`)">{{ short(pinfo.pool, 6, 4) }}</a><template v-if="iinfo && iinfo.enabled"><template v-if="iinfo.verifier">, OysBio Intents <a :href="explorerHref(`/address/${iinfo.verifier}`)">{{ short(iinfo.verifier, 6, 4) }}</a></template>, deposit addresses <a :href="explorerHref(`/address/${iinfo.deposits}`)">{{ short(iinfo.deposits, 6, 4) }}</a></template>. Reports for an auditor and every deposit in detail: <RouterLink to="/privacy">Private transactions</RouterLink>.</p>
            </section>
          </div>
          <section class="card iv pg-act pr-ticket" data-test="pr-form" aria-label="Private payment">
            <div class="pr-tabs" role="tablist" aria-label="What to do">
              <button v-for="[k, label] in tabs" :key="k" type="button" role="tab" :aria-selected="tab === k" :class="{ on: tab === k }" :data-test="`pr-tab-${k}`" @click="setTab(k)">{{ label }}</button>
            </div>

            <label v-if="tab === 'bridge' && dests.length > 1" class="pr-to pr-dest">
              <span>Bridge to</span>
              <select v-model="f.dest" :disabled="!!busy" data-test="pr-dest">
                <option v-for="d in dests" :key="d.id" :value="d.id">{{ d.name }}{{ d.far && d.symbol !== 'ETH' ? ` (${d.symbol})` : '' }}</option>
              </select>
            </label>
            <div v-if="tab === 'add'" class="pr-src" role="radiogroup" aria-label="Add from">
              <button type="button" role="radio" :aria-checked="f.source === 'wallet'" :class="{ on: f.source === 'wallet' }" data-test="pr-source-wallet" @click="f.source = 'wallet'">From this wallet</button>
              <button type="button" role="radio" :aria-checked="f.source === 'sepolia'" :class="{ on: f.source === 'sepolia' }" :disabled="!bridgeOn" data-test="pr-source-sepolia" @click="f.source = 'sepolia'">From {{ R ? R.name : 'Sepolia' }}</button>
            </div>

            <div class="st-leg">
              <div class="st-row">
                <span>{{ tab === 'add' ? (f.source === 'sepolia' ? `You add from ${R ? R.name : 'Sepolia'}` : 'You add from this wallet') : 'You send from your private balance' }}</span>
                <span v-if="tab === 'add' && wallet.account" class="st-bal">Balance <b class="mono" data-test="pr-wallet-bal">{{ walletBal == null ? '—' : fmt(walletBal, inDec) }}</b><button v-if="walletBal && walletBal > 0n" type="button" class="st-link" data-test="pr-max" @click="useMax">Max</button></span>
                <span v-else-if="tab !== 'add' && keys" class="st-bal">Up to <b class="mono">{{ fmt(largest) }}</b><button v-if="largest > 0n" type="button" class="st-link" data-test="pr-max" @click="useMax">Max</button></span>
              </div>
              <div class="st-in">
                <input v-model="f.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${tab === 'add' ? inTok.symbol : S}`" :disabled="!!busy" data-test="pr-amount">
                <div v-if="tab === 'add' && f.source === 'wallet'" class="pr-pick">
                  <button type="button" class="st-tok" :disabled="!!busy" data-test="pr-token-in" @click="f.menu = f.menu === 'in' ? '' : 'in'"><TokenIcon :token="inTok" :size="24" /><b>{{ inTok.symbol }}</b><Icon name="chevD" /></button>
                  <ul v-if="f.menu === 'in'" class="pr-menu" role="listbox">
                    <li v-for="t in addTokens" :key="t.address"><button type="button" role="option" :aria-selected="t.address === f.tokenIn" :data-token="t.symbol" @click="f.tokenIn = t.address; f.menu = ''"><TokenIcon :token="t" :size="22" /><b>{{ t.symbol }}</b><small v-if="t.address === 'native'">straight into the pool</small><small v-else-if="t.bridged">bridged from {{ R ? R.name : 'Sepolia' }}</small></button></li>
                  </ul>
                </div>
                <span v-else class="st-tok fixed"><TokenIcon v-if="tab !== 'add'" :token="coin" :size="24" /><b>{{ tab === 'add' ? inTok.symbol : S }}</b></span>
              </div>
            </div>
            <div class="st-mid" aria-hidden="true"><span class="pr-arrow">↓</span></div>
            <div class="st-leg">
              <div class="st-row">
                <span>{{ tab === 'add' ? 'Your private balance gets' : tab === 'bridge' ? `They receive on ${destName}` : 'They receive' }}</span>
                <span v-if="tab !== 'send' && quoteOut != null" class="st-bal">{{ tab === 'add' && direct ? 'no swap' : 'estimate' }}</span>
              </div>
              <div class="st-in">
                <input :value="shown == null ? '' : `${tab === 'send' || direct ? '' : '≈ '}${fmt(shown, outDec)}`" type="text" readonly tabindex="-1" placeholder="0" aria-label="Amount received" data-test="pr-out">
                <div v-if="tab === 'swap'" class="pr-pick">
                  <button type="button" class="st-tok" :disabled="!!busy" data-test="pr-token-out" @click="f.menu = f.menu === 'out' ? '' : 'out'"><TokenIcon :token="outTok" :size="24" /><b>{{ outTok.symbol }}</b><Icon name="chevD" /></button>
                  <ul v-if="f.menu === 'out'" class="pr-menu" role="listbox">
                    <li v-for="t in outTokens" :key="t.address"><button type="button" role="option" :aria-selected="t.address === f.out" :data-token="t.symbol" @click="f.out = t.address; f.menu = ''"><TokenIcon :token="t" :size="22" /><b>{{ t.symbol }}</b><small v-if="t.bridged">bridged from {{ R ? R.name : 'Sepolia' }}</small></button></li>
                  </ul>
                </div>
                <span v-else class="st-tok fixed"><TokenIcon v-if="tab !== 'bridge'" :token="coin" :size="24" /><b>{{ outSym }}</b></span>
              </div>
            </div>

            <label v-if="tab !== 'add'" class="pr-to">
              <span>{{ tab === 'bridge' ? `To, on ${destName}` : `To, on ${netName}` }}</span>
              <input v-model="f.to" class="mono" :placeholder="farNonEvm ? (D.addressHint || 'Address') : '0x…'" spellcheck="false" autocomplete="off" :disabled="!!busy" data-test="pr-to">
            </label>
            <label v-if="farNonEvm" class="pr-to">
              <span>Refund address on {{ R ? R.name : 'Base' }}, if it cannot be completed</span>
              <input v-model="f.refund" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" :disabled="!!busy" data-test="pr-refund">
            </label>
            <p v-if="tab !== 'add' && toIsMine" class="st-warn" data-test="pr-mine">This is your connected wallet. The chain will show the private balance paying it, which links the two. Use a new address for privacy.</p>
            <p v-else-if="tab !== 'add'" class="pr-hint">Use a new address with no history with your wallet. It needs no coins: the relayer pays the gas.</p>

            <div v-if="review" class="pr-review" data-test="pr-review">
              <div class="pr-review-h"><b>Quote</b><span>holds until {{ clock(review.q.deadline) }}, {{ Math.ceil(quoteLeft / 60) }} min left</span></div>
              <dl class="st-facts">
                <template v-if="review.kind === 'add'">
                  <div><dt>You pay</dt><dd class="mono">{{ fmt(review.amount, review.dec) }} {{ review.sym }}</dd></div>
                  <div><dt>Swapped to</dt><dd><span class="mono" data-test="pr-review-min">at least {{ fmt(review.q.minAmountOut) }} {{ S }}</span> <small>estimate {{ fmt(review.q.amountOut) }}</small></dd></div>
                  <div v-if="vetBps > 0n"><dt>Pool deposit fee</dt><dd>{{ Number(vetBps) / 100 }}% <small>of what reaches the pool, for the OysBio vault</small></dd></div>
                  <div><dt>If not settled</dt><dd>by {{ clock(review.q.deadline) }}: everything goes back to {{ short(review.want.refundTo, 6, 4) }}</dd></div>
                </template>
                <template v-else>
                  <div><dt>From your balance</dt><dd class="mono">{{ fmt(review.W) }} {{ S }}</dd></div>
                  <div><dt>Relayer fee</dt><dd v-if="review.W > review.amountIn" class="mono">{{ fmt(review.W - review.amountIn) }} {{ S }} <small>{{ Number(feeBps) / 100 }}%</small></dd><dd v-else>none <small>the relayer pays the gas</small></dd></div>
                  <div v-if="review.far && review.q.remote.fee"><dt>Router fee</dt><dd class="mono">{{ fmt(review.q.remote.fee) }} ETH <small>{{ review.dest.router }}, {{ (review.q.remote.feeBps / 100).toFixed(2) }}%</small></dd></div>
                  <div v-else-if="review.far"><dt>Router</dt><dd>{{ review.dest.router }} <small>about {{ (review.q.remote.feeBps / 100).toFixed(2) }}% of the value lost on the way (its fee, the network fee there, the price)</small></dd></div>
                  <div><dt>{{ review.kind === 'bridge' ? 'Arrives' : 'They receive' }}</dt><dd><span class="mono" data-test="pr-review-min">at least {{ fmt(review.minOut, review.outDec) }} {{ review.outSym }}</span> <small>estimate {{ fmt(review.estOut, review.outDec) }}</small></dd></div>
                  <div><dt>To</dt><dd class="mono">{{ short(review.to, 8, 6) }}{{ review.kind === 'bridge' ? ` on ${review.dest ? review.dest.name : R.name}` : '' }}</dd></div>
                  <div v-if="review.far"><dt>Route</dt><dd>OysBio bridge to {{ R.name }}, then {{ review.dest.router }} to {{ review.dest.name }}</dd></div>
                  <div><dt>If not settled</dt><dd>by {{ clock(review.q.deadline) }}: the {{ S }} goes to {{ review.far && !review.dest.evm ? short(review.back, 6, 4) : 'that same address' }} on {{ netName }}<template v-if="review.far">; once on {{ R.name }}, to {{ review.dest.evm ? 'that same address' : short(review.back, 6, 4) }} there</template></dd></div>
                </template>
              </dl>
              <p class="pr-check"><span>Deposit address <span class="mono">{{ short(review.q.depositAddress, 8, 6) }}</span> recomputed in this page from the quote: it can only do what the quote says.</span></p>
            </div>

            <dl v-else class="st-facts" data-test="pr-facts">
              <template v-if="tab === 'add'">
                <div><dt>On the chain</dt><dd>public, like any deposit: your address and the amount</dd></div>
                <div v-if="vetBps > 0n" data-test="pr-dep-fee"><dt>Deposit fee</dt><dd><span class="mono">{{ addFee != null && addFee > 0n ? `${fmt(addFee)} ${S}` : `${Number(vetBps) / 100}%` }}</span> <small>{{ addFee != null && addFee > 0n ? `${Number(vetBps) / 100}%, ` : '' }}taken by the pool, for the OysBio vault</small></dd></div>
                <div v-if="!direct"><dt>Swap</dt><dd>OysBio Intents, pool price less {{ Number(spread) / 100 }}% <small>quote holds {{ iinfo ? Math.round(iinfo.quoteTtlSec / 60) : 30 }} min</small></dd></div>
                <div><dt>Spend privately</dt><dd>after about {{ waitText }}, once it joins the approved list</dd></div>
                <div v-if="f.source === 'sepolia'"><dt>Your wallet</dt><dd>switches to {{ R ? R.name : 'Sepolia' }} for one transaction; add that network to it first when it does not know it</dd></div>
                <div><dt>Smallest</dt><dd>{{ fmt(minDeposit) }} {{ S }} must reach the pool</dd></div>
              </template>
              <template v-else>
                <div><dt>Relayer fee</dt><dd v-if="feeBps > 0n"><span class="mono">{{ amountUnits > 0n ? `${fmt(relayFee)} ${S}` : `${Number(feeBps) / 100}%` }}</span> <small>{{ amountUnits > 0n ? `${Number(feeBps) / 100}%, ` : '' }}{{ pinfo.relayer.feeToVault ? 'to the OysBio vault' : 'to the relayer' }}</small></dd><dd v-else data-test="pr-no-relay-fee">none, <small>{{ vetBps > 0n ? `the ${Number(vetBps) / 100}% fee was taken when the coins were added` : 'nothing is taken from the payment' }}</small></dd></div>
                <div v-if="tab !== 'send'"><dt>Swap</dt><dd>OysBio Intents, pool price less {{ Number(spread) / 100 }}%</dd></div>
                <div v-if="tab === 'bridge'"><dt>Bridge</dt><dd>OysBio bridge (Hyperlane) to {{ R ? R.name : 'Sepolia' }}, about 1 to 2 minutes, no bridge fee</dd></div>
                <div v-if="isFar"><dt>Router</dt><dd>then {{ farMine && !farFee.error ? farFee.router : (D.routers || []).join(' or ') }} to {{ destName }} <small>{{ farMine && !farFee.error ? `about ${(farFee.feeBps / 100).toFixed(2)}% on the way` : 'fee shown with the quote' }}</small></dd></div>
                <div><dt>Gas</dt><dd>paid by the relayer: no wallet of yours signs</dd></div>
                <div><dt>Proof</dt><dd>made on this device, up to a minute</dd></div>
              </template>
            </dl>

            <label v-if="keys && fresh.made" class="pr-saved"><input v-model="fresh.saved" type="checkbox" data-test="pr-key-saved"><span>I saved my recovery key. Without it this balance is lost.</span></label>
            <p v-if="keys && older" class="st-warn" data-test="pr-older"><b>Move this balance to a recovery key.</b> It was opened with a signature that this wallet gives to any site that asks. Send it out, lock this page, then create a recovery key.</p>
            <button class="btn primary pg-cta st-go" type="button" :disabled="!action.ok" data-test="pr-go" @click="go">{{ action.label }}</button>
            <div v-if="review" class="pr-alt">
              <button v-if="review.kind === 'add' && review.from === 'wallet'" type="button" class="st-link" :disabled="!!busy" data-test="pr-manual" @click="runAddQuoted(true)">Pay it from another wallet instead</button>
              <button type="button" class="st-link plain" :disabled="!!busy" data-test="pr-back" @click="review = null">Change</button>
            </div>
            <p v-if="hybrid && !keys" class="notice warn" role="note" data-test="pr-hybrid"><b>Hybrid account.</b> This wallet is a hybrid account (hybrid signatures, ECDSA + ML-DSA-44). The private balance is unlocked with a typed-data signature, which the OysBio Wallet does not give for a hybrid account. Open a balance you paid in before enrolling with the recovery key you saved, and withdraw it to any address. Without the recovery key this page cannot open it. Before enrolling another account, withdraw its private balance first.</p>
            <div v-if="!keys" class="pr-alt">
              <button type="button" class="st-link" data-test="pr-recovery-toggle" @click="unlock.showRecovery = !unlock.showRecovery">Use a recovery key</button>
              <button v-if="source !== 'wallet' && !hybrid && hasWallet()" type="button" class="st-link plain" :disabled="unlock.busy" data-test="pr-unlock-older" @click="unlockWithWallet">Open an older balance with a signature</button>
            </div>
            <div v-if="!keys && unlock.showRecovery" class="pr-recover">
              <input v-model="unlock.recovery" class="mono" type="password" aria-label="Recovery key" placeholder="Recovery key, 0x…" spellcheck="false" autocomplete="off" data-test="pr-recovery-input" @keydown.enter.prevent="unlockWithKey">
              <button class="btn" type="button" data-test="pr-recovery-use" @click="unlockWithKey">Open</button>
            </div>
            <p v-if="!keys && !unlock.error && source === 'wallet'" class="pr-hint">The first time, your wallet asks twice: that checks it always signs the same, so the balance opens again later.</p>
            <p v-if="unlock.error" class="st-msg" data-test="pr-unlock-error">{{ unlock.error }}</p>
            <p v-if="msg" class="st-msg" data-test="pr-msg">{{ msg }}</p>

            <div v-for="j in shownJobs" :key="j.key" class="pr-job" :class="stateOf(j).tone" data-test="pr-job" aria-live="polite">
              <div class="pr-job-h"><b>{{ titleOf(j) }}</b><span :class="['pr-pill', stateOf(j).tone]" data-test="pr-job-state">{{ stateOf(j).text }}</span></div>
              <ol>
                <li v-for="(s, i) in stepsOf(j)" :key="i" :class="{ on: s.on }">{{ s.text }} <a v-if="s.tx" :href="txHref(s.tx, s.remote)" target="_blank" rel="noopener">↗</a></li>
              </ol>
              <div v-if="j.via === 'manual' && !j.final" class="pr-pay">
                <p>Send exactly <b class="mono">{{ fmt(j.amount, j.inDec) }} {{ j.inSym }}</b> on {{ netName }}, from any wallet, before {{ clock(j.deadline) }} to:</p>
                <div class="pr-addr"><code class="mono" data-test="pr-deposit-address">{{ j.dep }}</code><button class="btn sm" type="button" @click="copy(j.dep)">Copy</button></div>
                <p class="faint">Send only {{ j.inSym }}. Any other token sent to this address cannot be returned.</p>
              </div>
              <p v-if="j.final === 'REFUNDED'" class="pr-note">{{ j.onBase && j.reason ? j.reason : 'Not settled in time: everything went back to the refund address.' }} <a v-if="j.txs.refund" :href="txHref(j.txs.refund, j.onBase)" target="_blank" rel="noopener">Refund ↗</a></p>
              <p v-else-if="j.reason && !j.final && j.server" class="pr-note">{{ j.reason }}</p>
              <button v-if="j.remote && j.txs.deposit && !j.home" type="button" class="btn sm" data-test="pr-home" @click="backHome(j)">Switch my wallet back to {{ netName }}</button>
            </div>
            <div v-if="jobs.length" class="pr-alt">
              <button v-if="jobs.length > 3" type="button" class="st-link plain" @click="showAll = !showAll">{{ showAll ? 'Show fewer' : `Show all ${jobs.length}` }}</button>
              <button type="button" class="st-link plain" data-test="pr-clear" @click="clearJobs">Clear finished from this browser</button>
            </div>
          </section>

        </div>
      </template>
      <Loading v-else />
    </div>
  </div>
</template>

<style scoped>
/* the balance: one large figure in its own window, blurred until it is unlocked */
.pr-balb { display: grid; gap: 10px; padding: 34px 30px 32px; }
.pr-num { display: block; font: 500 var(--fs-h1)/var(--lh-h1) var(--display); letter-spacing: var(--ls-h1); font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; }
.pr-hidden span { display: inline-block; filter: blur(14px); user-select: none; opacity: .7; }
.pr-sub { margin: 0; max-width: 52ch; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.card-h .st-link { font-size: var(--fs-small); color: var(--t2); }
.card-h .st-link:hover { color: var(--t1); }

/* how it works and the rules: the name of the row, then what it says */
.pr-steps, .pr-rules { margin: 0; padding: 4px 26px 8px; list-style: none; }
.pr-steps li, .pr-rules > div { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 4px 22px; padding: 16px 0; border-top: 1px solid var(--hair); font-size: var(--fs-body); line-height: var(--lh-body); }
.pr-steps li:first-child, .pr-rules > div:first-child { border-top: 0; }
.pr-steps b { font-weight: 500; color: var(--t1); }
.pr-steps p { margin: 0; color: var(--t2); }
.pr-rules dt { color: var(--t3); }
.pr-rules dd { margin: 0; color: var(--t2); }
.pr-rules dd::first-letter { text-transform: uppercase; }
.pg-cap a { color: var(--t2); }

/* the ticket, on ivory */
.pr-ticket { align-self: start; position: sticky; top: 92px; gap: 0; }
.pr-tabs { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 2px; margin: 0 0 16px; padding: 4px; border-radius: 999px; background: #eaf0e4; }
.pr-tabs button { height: 42px; border: 0; border-radius: 999px; background: none; color: var(--t2); font: 500 var(--fs-small) var(--font); cursor: pointer; transition: color .2s, background-color .2s; }
.pr-tabs button:hover { color: var(--t1); }
.pr-tabs button.on { background: #072e2b; color: #fff; }
.pr-src { display: flex; gap: 8px; margin: 0 0 14px; flex-wrap: wrap; }
.pr-src button { height: 38px; padding: 0 16px; border-radius: 999px; border: 1px solid var(--border-strong); background: #fff; color: var(--t2); font: 500 var(--fs-small) var(--font); cursor: pointer; }
.pr-src button:hover { border-color: var(--t1); color: var(--t1); }
.pr-src button.on { border-color: var(--t1); color: var(--t1); box-shadow: inset 0 0 0 1px var(--t1); }
.pr-src button[disabled] { opacity: .5; cursor: not-allowed; }

.st-leg { padding: 18px 20px 20px; border-radius: 20px; background: #f1f5eb; box-shadow: inset 0 0 0 1px transparent; transition: box-shadow .2s; }
.st-leg:focus-within { box-shadow: inset 0 0 0 1px var(--t1); }
.st-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: var(--fs-small); color: var(--t3); }
.st-bal { display: inline-flex; gap: 6px; align-items: baseline; white-space: nowrap; }
.st-bal b { color: var(--t2); font-weight: 500; font-size: var(--fs-small); }
.st-link { display: inline-flex; align-items: center; gap: 6px; border: 0; background: none; padding: 0; color: var(--t1); font: 500 var(--fs-small) var(--font); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; cursor: pointer; }
.st-link .icon { display: none; }
.st-link:hover { text-decoration-color: currentColor; }
.st-link[disabled] { opacity: .5; cursor: not-allowed; }
.st-bal .st-link { padding: 8px 6px; margin: -8px -6px; }
.st-link.plain { color: var(--t2); }
.st-in { display: flex; align-items: center; gap: 12px; margin-top: 8px; }
.st-in input { flex: 1; min-width: 0; border: 0; background: none; outline: none; padding: 0; color: var(--t1); font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; }
.st-in input[readonly] { color: var(--t2); }
.st-in input::placeholder { color: var(--t3); opacity: .45; }
.st-tok { display: inline-flex; align-items: center; gap: 8px; flex: none; height: 44px; padding: 0 14px 0 9px; border-radius: 22px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); cursor: pointer; }
.st-tok:hover:not([disabled]):not(.fixed) { border-color: var(--t1); }
.st-tok.fixed { padding: 0 16px 0 9px; border-color: transparent; cursor: default; }
.st-tok[disabled] { opacity: .6; cursor: progress; }
.st-tok b { font: 500 var(--fs-body) var(--font); }
.st-tok .icon { width: 14px; height: 14px; color: var(--t3); }
.st-mid { display: grid; place-items: center; height: 6px; position: relative; z-index: 1; }
.pr-arrow { width: 34px; height: 34px; display: grid; place-items: center; border-radius: 50%; border: 4px solid #fbfdf8; background: #f1f5eb; color: var(--t3); font-size: var(--fs-small); }
.pr-pick { position: relative; flex: none; }
.pr-menu { position: absolute; right: 0; top: calc(100% + 6px); z-index: 5; min-width: 250px; margin: 0; padding: 6px; list-style: none; border: 1px solid var(--hair); border-radius: 20px; background: #fff; box-shadow: 0 24px 48px -18px rgba(3, 21, 19, .35); }
.pr-menu button { width: 100%; display: grid; grid-template-columns: auto auto minmax(0, 1fr); align-items: center; gap: 10px; padding: 10px 12px; border: 0; border-radius: 14px; background: none; color: var(--t1); text-align: left; cursor: pointer; }
.pr-menu button:hover, .pr-menu button[aria-selected="true"] { background: #f1f5eb; }
.pr-menu b { font: 500 var(--fs-small) var(--font); }
.pr-menu small { color: var(--t3); font-size: var(--fs-small); text-align: right; }

.pr-to { display: grid; gap: 7px; margin-top: 16px; }
.pr-to > span { font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.pr-to :is(input, select), .pr-recover input { width: 100%; min-width: 0; height: 50px; padding: 0 16px; border-radius: 15px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 400 var(--fs-small) var(--mono); }
.pr-to select { font: 500 var(--fs-body) var(--font); }
.pr-to :is(input, select):focus, .pr-recover input:focus { outline: 0; border-color: var(--t1); box-shadow: 0 0 0 4px var(--brand-soft); }
.pr-dest { margin: 0 0 14px; }
.pr-saved { display: flex; align-items: flex-start; gap: 10px; margin: 14px 0 0; color: var(--t2); font-size: var(--fs-small); line-height: var(--lh-small); }
.pr-hint { margin: 10px 0 0; color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); }

.pr-review { margin-top: 18px; padding: 18px 20px 16px; border: 1px solid var(--border-strong); border-radius: 20px; background: #fff; }
.pr-review-h { display: flex; justify-content: space-between; align-items: baseline; gap: 4px 12px; flex-wrap: wrap; font-size: var(--fs-small); }
.pr-review-h b { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); }
.pr-review-h span { color: var(--t3); }
.pr-review .st-facts { margin: 10px 0 0; }
.pr-check { margin: 0; padding-top: 12px; border-top: 1px solid var(--hair); color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); }

.st-facts { margin: 18px 0 0; display: grid; font-size: var(--fs-small); line-height: var(--lh-small); }
.st-facts div { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 14px; padding: 9px 0; border-top: 1px solid var(--hair); }
.st-facts dt { color: var(--t3); }
.st-facts dd { margin: 0; color: var(--t1); overflow-wrap: anywhere; }
.st-facts small { color: var(--t3); font-size: var(--fs-small); }
.st-warn { margin: 14px 0 0; padding: 14px 18px; border-radius: 16px; background: var(--warn-soft); color: var(--warn); font-size: var(--fs-small); line-height: var(--lh-small); }
.st-go { margin-top: 20px; }
.st-msg { margin: 14px 0 0; padding: 14px 18px; border-radius: 16px; background: var(--fill-2); color: var(--t1); font-size: var(--fs-small); line-height: var(--lh-small); overflow-wrap: anywhere; }
.pr-alt { display: flex; justify-content: center; gap: 8px 22px; flex-wrap: wrap; margin-top: 16px; }
.pr-recover { display: flex; gap: 8px; margin-top: 12px; }
.pr-recover .btn { height: 50px; padding: 0 22px; }

/* payments in progress */
.pr-job { margin-top: 16px; padding: 18px 20px; border-radius: 20px; background: #f1f5eb; font-size: var(--fs-small); }
.pr-job.off { opacity: .8; }
.pr-job-h { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
.pr-job-h b { font-weight: 500; }
.pr-job ol { list-style: none; margin: 12px 0 0; padding: 0; }
.pr-job li { display: flex; gap: 8px; padding: 8px 0; border-top: 1px solid var(--hair); color: var(--t3); line-height: 1.5; }
.pr-job li::before { content: ''; flex: none; width: 7px; height: 7px; margin-top: 7px; border-radius: 50%; background: #c8d4c1; }
.pr-job li.on { color: var(--t1); }
.pr-job li.on::before { background: #0c5f5a; }
.pr-job a, .pr-note a { color: var(--t1); border-bottom: 1px solid var(--link); text-decoration: none; }
.pr-job > .btn { margin-top: 12px; }
.pr-pay { margin-top: 10px; padding-top: 14px; border-top: 1px solid var(--hair); }
.pr-pay p { margin: 0 0 10px; color: var(--t2); line-height: 1.55; }
.pr-addr { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.pr-addr code, .pr-seed code { word-break: break-all; padding: 10px 14px; border-radius: 12px; background: var(--surface); border: 1px solid var(--hair); font-size: var(--fs-mono); }
.pr-note { margin: 8px 0 0; color: var(--t2); font-size: var(--fs-small); line-height: var(--lh-small); }
.pr-pill { flex: none; display: inline-block; padding: 3px 10px; border-radius: 999px; background: var(--fill-2); font-size: var(--fs-label); font-weight: 500; color: var(--t2); white-space: nowrap; }
.pr-ticket .pr-pill { background: #fff; }
.pr-pill.ok, .pr-ticket .pr-pill.ok { background: var(--ok-soft); color: var(--ok); }
.pr-pill.warn, .pr-ticket .pr-pill.warn { background: var(--warn-soft); color: var(--warn); }
.pr-pill.bad, .pr-ticket .pr-pill.bad { background: var(--bad-soft); color: var(--bad); }
.t-bad { color: var(--bad); }
.t-warn { color: var(--warn); }

/* deposits made with these keys */
.pr-notes { list-style: none; margin: 0; padding: 0; }
.pr-notes > li { display: grid; gap: 5px; padding: 16px 26px; border-top: 1px solid var(--hair); }
.pr-notes > li:first-child { border-top: 0; }
.pr-note-h { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.pr-note-h b { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; }
.pr-meta { color: var(--t3); font-size: var(--fs-small); }
.pr-meta a { color: var(--t2); }
.pr-back { margin-top: 8px; padding: 16px 18px; border-radius: 16px; background: var(--fill); display: grid; gap: 12px; justify-items: start; }
.pr-back .pr-note { margin: 0; }
.pr-keys { display: grid; gap: 14px; justify-items: start; padding: 16px 26px 20px; border-top: 1px solid var(--hair); }
.pr-seed { display: grid; gap: 10px; justify-items: start; }

@media (max-width: 1020px) {
  /* balance, then the ticket, then the rest */
  .pr-open > .pg-col { display: contents; }
  .pr-open > .pg-col > * { order: 3; }
  .pr-open > .pg-col > .pr-bal { order: 1; }
  .pr-ticket { order: 2; position: static; }
}
@media (max-width: 720px) {
  .pr-balb { padding: 26px 18px 24px; }
  .pr-steps, .pr-rules { padding: 2px 18px 6px; }
  .pr-steps li, .pr-rules > div { grid-template-columns: minmax(0, 1fr); gap: 3px; padding: 13px 0; }
  .st-leg { padding: 16px 16px 18px; }
  .st-in input { font-size: var(--fs-h2); }
  .st-facts div { grid-template-columns: 104px minmax(0, 1fr); gap: 12px; }
  .pr-tabs button { font-size: var(--fs-small); }
  .pr-notes > li, .pr-keys { padding-inline: 18px; }
  .pr-review { padding: 16px 16px 14px; }
}
</style>
