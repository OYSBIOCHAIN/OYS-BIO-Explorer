<script setup>
// Bridge with smart routing. Where a bridge route is live (the testnet: Sepolia ETH <-> sepETH, Hyperlane warp route with
// OysBio's own validators and relayer), one form moves value between the two chains and, on the way, into or out of any
// OysBio DeFi token. The page prices every pool path (lib/route-core.js, the router's own maths) and takes the best.
//   in:  Sepolia ETH is bridged as sepETH; to end in another token, the sepETH is swapped once it has arrived (a second
//        transaction on OysBio Chain, re-quoted at that moment).
//   out: any token is swapped into sepETH and bridged in one transaction through the route's swap bridge contract
//        (contracts/src/OysBioSwapBridge.sol); sepETH itself goes straight through the route.
// Transfers in progress are kept in this browser, so a reload or a later visit can still follow them and finish the swap.
// Where no route is live (the mainnet), only the status: a form that cannot move anything would mislead.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { encodeFunctionData, decodeEventLog, parseAbi, pad, formatUnits, parseEther, toEventSelector, zeroAddress } from 'viem';
import { PageHead } from '../components/Ui.js';
import TokenIcon from '../components/TokenIcon.vue';
import TokenPicker from '../components/TokenPicker.vue';
import Icon from '../components/Icon.vue';
import { api } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, sendTransaction, sendOnChain, callOnChain, estimateWithMargin, waitForReceipt, ensureChain, walletError } from '../lib/wallet.js';
import { ROUTER_NAMES, standardPins, routersFor, QUOTE, fromNear, rank, approveData, allowanceData, routeStatus, trackUrl, addressHex, S_TERMINAL } from '../lib/smart-bridge.js';
import { isTestnet, sym, store, loadStats } from '../lib/store.js';
import { ago, short } from '../lib/format.js';
import { explorerHref } from '../lib/net.js';
import { dex, NATIVE, loadDex, loadAccount, tokenOf, symbolOf, toUnits, num, percent, prefs, setSlippage, executeSwap, confirmRoute, approveIfNeeded } from '../lib/dex.js';
import { planRoutes, assess, MAX_IMPACT, WARN_IMPACT } from '../lib/route-core.js';
import { loadXchain, estimateX, requestXQuote, xStatus, xchainPinMismatch, verifyXQuote, XTERMINAL } from '../lib/xchain-client.js';
import { PINS } from '../lib/pins.js';
import qrcode from 'qrcode-generator';
import { copy } from '../lib/store.js';

const ROUTER = parseAbi(['function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) payable returns (bytes32)']);
const SWAP_BRIDGE = parseAbi([
  'function swapAndBridge(address tokenIn, uint256 amountIn, uint256 minBridged, address[] path, uint32 destination, bytes32 recipient, uint256 deadline) payable returns (bytes32 messageId, uint256 bridged)',
  'event SwapAndBridge(address indexed sender, address indexed tokenIn, uint256 amountIn, uint32 indexed destination, bytes32 recipient, uint256 bridged, bytes32 messageId)',
]);
const DISPATCH_ID = '0x788dbc1b7152732178210e7f4d9d010ef016f9eafbe66786bd7169f56e0c353a';
const SWAP_AND_BRIDGE = toEventSelector('SwapAndBridge(address,address,uint256,uint32,bytes32,uint256,bytes32)');
// Gas: estimated by the chain at the moment of sending, with a margin (wallet.js estimateWithMargin). A transfer that
// opens a new level of the message tree costs much more than the next one (528,402 gas measured for the first one on
// Sepolia), so a fixed limit would fail some transfers.
// coin kept back by Max for the gas of the transaction itself: on Sepolia, and for the OysBio coin
const GAS_RESERVE = 2_000_000_000_000_000n;
const NATIVE_RESERVE = 50_000_000_000_000_000n;
const SLIPS = [10, 50, 100, 300];

const q = useRoute();
const info = ref(null);
const loadError = ref('');
const acct = ref(null);
const dir = ref('in');
const tokenLocal = ref('');
const amount = ref('');
const busy = ref('');
const msg = ref('');
const picking = ref(false);
const showAlt = ref(false);
const slipOpen = ref(false);
const slipText = ref('');
const planPick = ref(0);
const jobs = ref([]);
let timer = null;
let poll = null;

const S = computed(() => (info.value && info.value.symbol) || sym());
const open = computed(() => !!(info.value && info.value.enabled));
const route = computed(() => (open.value ? info.value.routes[0] : null));
const R = computed(() => (open.value ? info.value.remote : null));
const bridged = computed(() => (route.value ? route.value.local : ''));
const dexOn = computed(() => !!(dex.info && dex.info.enabled));
// the OysBio side of the transfer: the bridged token unless the visitor picked another one
const local = computed(() => tokenLocal.value || bridged.value);
const tokenInfo = (a) => tokenOf(a) || (a === bridged.value && route.value ? { address: a, symbol: route.value.symbol, name: route.value.name, decimals: route.value.decimals || 18 } : { address: a, symbol: '???', decimals: 18 });
const localTok = computed(() => tokenInfo(local.value));
const fromName = computed(() => (dir.value === 'in' ? R.value.name : 'OysBio testnet'));
const toName = computed(() => (dir.value === 'in' ? 'OysBio testnet' : R.value.name));
const fromSym = computed(() => (dir.value === 'in' ? route.value.remoteSymbol : localTok.value.symbol));
const toSym = computed(() => (dir.value === 'in' ? localTok.value.symbol : route.value.remoteSymbol));
const fromDec = computed(() => (dir.value === 'in' ? 18 : localTok.value.decimals));
const toDec = computed(() => (dir.value === 'in' ? localTok.value.decimals : 18));
const amountUnits = computed(() => toUnits(amount.value, fromDec.value));
const fee = computed(() => (route.value && route.value.fee ? BigInt(route.value.fee[dir.value] || 0) : 0n));
const balance = computed(() => {
  if (!wallet.account || !open.value) return null;
  if (dir.value === 'in') return acct.value && acct.value.remote && acct.value.remote.native != null ? parseEther(String(acct.value.remote.native)) : null;
  if (dexOn.value && dex.loadedFor === wallet.account && dex.balances[local.value] != null) return BigInt(dex.balances[local.value]);
  if (local.value === bridged.value && acct.value && acct.value.local && acct.value.local[route.value.symbol] != null) return parseEther(String(acct.value.local[route.value.symbol]));
  return null;
});

const planned = computed(() => {
  if (!open.value) return { plans: [], error: null };
  return planRoutes({
    dir: dir.value, from: dir.value === 'in' ? NATIVE : local.value, to: dir.value === 'in' ? local.value : NATIVE, amount: amountUnits.value,
    route: route.value, pairs: dexOn.value ? dex.info.pairs : [], woys: dexOn.value ? dex.info.woys : '', slippageBps: prefs.slippageBps,
  });
});
watch([dir, local, amountUnits], () => { planPick.value = 0; });
const plan = computed(() => planned.value.plans[planPick.value] || planned.value.plans[0] || null);
const health = computed(() => (open.value && info.value.health ? info.value.health[dir.value] : null));
const gasPrice = computed(() => (store.stats && store.stats.gasPrice ? BigInt(store.stats.gasPrice) : 1_000_000_000n));
const verdict = computed(() => assess(plan.value, {
  health: health.value,
  gasBalance: plan.value && plan.value.kind === 'bridge-swap' && wallet.account && dex.loadedFor === wallet.account ? BigInt(dex.balances[NATIVE] || 0) : null,
  gasPrice: gasPrice.value,
}));
// Amounts on the ticket are cut, never rounded up, so the page never shows more than arrives.
function cut(s, group = true) {
  const [i, f = ''] = String(s).split('.');
  const n = Number(i);
  const frac = f.slice(0, n >= 1000 ? 2 : n >= 1 ? 6 : 8).replace(/0+$/, '');
  const int = group ? i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : i;
  return frac ? `${int}.${frac}` : int;
}
const trim = (s) => cut(s, false);
const fmt = (v, d = 18) => (v == null ? '—' : cut(formatUnits(BigInt(v), d)));
// a swap on the way makes the amount an estimate
const outText = computed(() => (plan.value ? `${plan.value.kind === 'bridge' ? '' : '≈ '}${fmt(plan.value.amountOut, toDec.value)}` : ''));
const symOf = (a) => (a === bridged.value ? route.value.symbol : symbolOf(a));
const pathText = (p) => {
  const leg = p.legs.find((l) => l.type === 'swap');
  return leg ? leg.path.map(symOf).join(' → ') : `${route.value.remoteSymbol} → ${route.value.symbol}`;
};
function legText(leg) {
  if (leg.type === 'bridge') {
    const [a, b] = dir.value === 'in' ? [route.value.remoteSymbol, route.value.symbol] : [route.value.symbol, route.value.remoteSymbol];
    return `${fmt(leg.amountIn)} ${a} → ${fmt(leg.amountOut)} ${b}`;
  }
  const dIn = leg.path[0] === bridged.value ? 18 : tokenInfo(leg.path[0] === dex.info?.woys ? NATIVE : leg.path[0]).decimals;
  const last = leg.path[leg.path.length - 1];
  const dOut = last === bridged.value ? 18 : tokenInfo(last === dex.info?.woys ? NATIVE : last).decimals;
  return `${fmt(leg.amounts[0], dIn)} ${symOf(leg.path[0])} → ${fmt(leg.amounts[leg.amounts.length - 1], dOut)} ${symOf(last)}`;
}
function legNote(leg) {
  if (leg.type === 'bridge') return `Hyperlane, ${dir.value === 'in' ? 'about 1 to 2 minutes' : 'about 1 minute'}, ${fee.value > 0n ? `bridge fee ${fmt(fee.value)} ${dir.value === 'in' ? R.value.symbol : S.value}` : 'no bridge fee'}`;
  const pools = leg.path.length - 1;
  const via = leg.path.map(symOf).join(' → ');
  if (dir.value === 'in') return `OysBio DeFi via ${via}, ${percent(0.003 * pools)} pool fee, after arrival (re-quoted then)`;
  return `OysBio DeFi via ${via}, ${percent(0.003 * pools)} pool fee${plan.value && plan.value.atomic ? ', same transaction as the bridge' : ''}`;
}
const impactText = computed(() => (!plan.value || plan.value.impact < 0.0001 ? '< 0.01%' : percent(plan.value.impact)));
const healthLabel = (h) => (!h ? '—' : { ok: 'Open', low: 'Open, relayer gas low', slow: 'Slow', down: 'Paused', unknown: 'Not readable' }[h.state] || h.state);

async function load() {
  try {
    info.value = await api('/bridge');
    loadError.value = '';
  } catch (e) {
    if (!info.value) loadError.value = e.message;
  }
}
async function loadAcct() {
  if (!wallet.account || !open.value) { acct.value = null; return; }
  acct.value = await api(`/bridge/account/${wallet.account}`).catch(() => acct.value);
  await loadAccount().catch(() => {});
}
// ?token=tUSDC&dir=out opens the form on that token and direction
function fromQuery() {
  if (!dexOn.value || !open.value) return;
  const t = String(q.query.token || '').toLowerCase();
  const hit = t && dex.info.tokens.find((x) => x.address === t || x.symbol.toLowerCase() === t);
  if (hit) tokenLocal.value = hit.address;
  if (q.query.dir === 'out' || q.query.dir === 'in') dir.value = q.query.dir;
}

// ---- transfers kept in this browser ----
const jobsKey = () => `oys_bridge_jobs_${info.value ? info.value.chainId : 0}_${wallet.account || ''}`;
const KINDS = ['bridge', 'bridge-swap', 'swap-bridge'];
const needsAttention = (j) => !j.failed && (!j.delivered || (j.kind === 'bridge-swap' && j.swap && ['waiting', 'ready', 'busy'].includes(j.swap.state)));
function saveJobs() {
  if (!wallet.account || !info.value) return;
  try { localStorage.setItem(jobsKey(), JSON.stringify(jobs.value.slice(0, 6))); } catch {}
}
function loadJobs() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(jobsKey()) || '[]'); } catch {}
  jobs.value = (Array.isArray(list) ? list : []).filter((j) => j && typeof j.key === 'string' && KINDS.includes(j.kind) && (j.dir === 'in' || j.dir === 'out') && /^0x[0-9a-f]{64}$/i.test(j.hash || ''))
    .map((j) => (j.swap && j.swap.state === 'busy' ? { ...j, swap: { ...j.swap, state: 'ready' } } : j));
  follow();
}
watch(jobs, saveJobs, { deep: true });
const update = (key, patch) => { jobs.value = jobs.value.map((j) => (j.key === key ? { ...j, ...patch } : j)); };
// the newest transfer, and older ones that still need something (delivery or the swap after arrival)
const shownJobs = computed(() => jobs.value.filter((j, i) => i === 0 || needsAttention(j)).slice(0, 3));

// ---- the private bridge between other chains (mainnet, NEAR Intents 1Click; not into or out of OysBio Chain yet) ----
// The explorer asks 1Click for a quote; this page checks it with 1Click itself (lib/xchain-client.js) before it shows
// the deposit address. Transfers are kept in this browser only.
const xi = ref(null);
const xBad = computed(() => (xi.value ? xchainPinMismatch(xi.value, xi.value.chainId) : 'loading'));
const xOn = computed(() => !!(xi.value && xi.value.enabled && !xBad.value));
const xAssets = computed(() => (xOn.value ? xi.value.assets : []));
const x = ref({ from: 'base-eth', to: 'sol', amount: '', recipient: '', refund: '' });
// the standard bridge (smart router) or the private bridge; declared before the watchers that read it
const xMode = ref(q.query.mode === 'private' ? 'private' : 'standard');
const xA = (id) => xAssets.value.find((a) => a.id === id) || null;
const xFrom = computed(() => xA(x.value.from) || xAssets.value[0] || null);
const xTo = computed(() => xA(x.value.to) || xAssets.value[1] || null);
const xUnits = computed(() => (xFrom.value ? toUnits(x.value.amount, xFrom.value.decimals) : 0n));
const xEst = ref(null);
const xBusy = ref('');
const xMsg = ref('');
const xJobs = ref([]);
let xTimer = 0;
let xPoll = null;
const xLabel = (a) => (a ? `${a.chain} · ${a.symbol}` : '');
const xFmt = (v, a) => (v == null || !a ? '—' : num(formatUnits(BigInt(v), a.decimals), 8));
function xFlip() {
  const { from, to } = x.value;
  x.value = { ...x.value, from: to, to: from, recipient: '', refund: '' };
}
watch(() => [x.value.from, x.value.to, xUnits.value, xMode.value], () => {
  clearTimeout(xTimer);
  xEst.value = null;
  if (!xOn.value || isStd.value || xUnits.value <= 0n || x.value.from === x.value.to) return;
  const want = `${x.value.from}:${x.value.to}:${xUnits.value}`;
  xTimer = setTimeout(async () => {
    try {
      const e = await estimateX(x.value.from, x.value.to, xUnits.value.toString());
      if (`${x.value.from}:${x.value.to}:${xUnits.value}` === want) xEst.value = e;
    } catch (e) {
      if (`${x.value.from}:${x.value.to}:${xUnits.value}` === want) xEst.value = { error: e.message };
    }
  }, 450);
});
// Seamless (since 30 November 2026): from
// an EVM chain with a connected wallet, one press gets the quote, checks it and asks the wallet to pay; refunds go back
// to that wallet. Without a wallet, or from Solana, TRON or Dogecoin, the deposit address is shown with a QR code.
const evmOrigin = computed(() => !!(xFrom.value && xFrom.value.evm));
// an address typed for another destination is cleared when the destination changes to a chain it does not fit
const fitsTo = (a, t) => !!t && (t.evm ? /^0x[0-9a-fA-F]{40}$/.test(a) : t.id === 'doge' ? /^D[1-9A-HJ-NP-Za-km-z]{33}$/.test(a) : (addressHex(a) || '').length === (t.id === 'tron-usdt' ? 40 : 64));
watch(() => x.value.to, () => { const a = x.value.recipient.trim(); if (a && !fitsTo(a, xTo.value)) x.value.recipient = ''; });
const refundAuto = computed(() => evmOrigin.value && !!wallet.account);
const autoPay = computed(() => evmOrigin.value && !!wallet.account);
const refundOf = () => (refundAuto.value ? wallet.account : x.value.refund.trim());
const toEdit = ref(false);
const toIsWallet = computed(() => !!wallet.account && !!xTo.value && xTo.value.evm && x.value.recipient.trim().toLowerCase() === wallet.account);
const useMyWallet = () => { x.value.recipient = wallet.account || ''; toEdit.value = false; };
const xAction = computed(() => {
  if (xBusy.value) return { ok: false, label: xBusy.value };
  if (x.value.from === x.value.to) return { ok: false, label: 'Choose two different assets' };
  if (xUnits.value <= 0n) return { ok: false, label: 'Enter an amount' };
  if (xEst.value && xEst.value.error) return { ok: false, label: 'No route for this right now' };
  if (xEst.value && xEst.value.tooLow) return { ok: false, label: 'Too small: send more' };
  if (evmOrigin.value && !wallet.account && hasWallet()) return { ok: true, label: 'Connect wallet' };
  if (!x.value.recipient.trim()) return { ok: false, label: `Enter the address on ${xTo.value.chain}` };
  if (!refundOf()) return { ok: false, label: `Enter your refund address on ${xFrom.value.chain}` };
  return { ok: true, label: autoPay.value ? `Bridge privately to ${xTo.value.chain}` : 'Get the deposit address' };
});
const xKey = 'oys_xchain_jobs';
function xSave() { try { localStorage.setItem(xKey, JSON.stringify(xJobs.value.slice(0, 10))); } catch {} }
function xLoad() { try { const l = JSON.parse(localStorage.getItem(xKey) || '[]'); xJobs.value = Array.isArray(l) ? l : []; } catch { xJobs.value = []; } }
const xUpdate = (dep, patch) => { xJobs.value = xJobs.value.map((j) => (j.depositAddress === dep ? { ...j, ...patch } : j)); xSave(); };
function xFollow() {
  clearInterval(xPoll);
  if (!xJobs.value.some((j) => !XTERMINAL.includes(j.status))) return;
  xPoll = setInterval(async () => {
    for (const j of xJobs.value.filter((y) => !XTERMINAL.includes(y.status))) {
      const s = await xStatus(j.depositAddress).catch(() => null);
      if (s) xUpdate(j.depositAddress, { status: s.status, outTx: s.destinationTxs[0] || j.outTx || null, got: s.amountOut || j.got || null, refundReason: s.refundReason || null });
    }
    if (!xJobs.value.some((j) => !XTERMINAL.includes(j.status))) clearInterval(xPoll);
  }, 6000);
}
async function xGo() {
  xMsg.value = '';
  if (!xAction.value.ok) return;
  if (evmOrigin.value && !wallet.account) {
    try { await connect(); } catch (e) { xMsg.value = walletError(e); }
    return;
  }
  let job = null;
  try {
    const want = { from: x.value.from, to: x.value.to, amount: xUnits.value.toString(), recipient: x.value.recipient.trim(), refundTo: refundOf() };
    xBusy.value = 'Getting a deposit address…';
    const q = await requestXQuote(want);
    xBusy.value = 'Checking the quote signed by NEAR Intents…';
    // the quote as NEAR Intents signed it (its key is built into this page), not as the server describes it
    const v = verifyXQuote(q.signed, xi.value.chainId, want);
    job = { ...want, depositAddress: v.depositAddress, amountOut: v.amountOut, minAmountOut: v.minAmountOut, lossBps: v.lossBps, endsAt: v.endsAt, created: Date.now(), status: 'PENDING_DEPOSIT' };
    xJobs.value = [job, ...xJobs.value].slice(0, 10);
    xSave();
    xFollow();
    x.value = { ...x.value, amount: '' };
  } catch (e) {
    xMsg.value = walletError(e);
  } finally {
    xBusy.value = '';
  }
  if (job && autoPay.value) await xPay(job, true);
}
// an EVM origin can be paid from the connected wallet (it switches to that chain for one transaction)
const TRANSFER = parseAbi(['function transfer(address to, uint256 amount) returns (bool)']);
async function xPay(j, auto = false) {
  xMsg.value = '';
  const a = xA(j.from);
  if (!a || !a.evm) return;
  try {
    if (!wallet.account) await connect();
    xBusy.value = `Confirm in your wallet (on ${a.chain})`;
    const chain = { chainId: a.chainId, name: a.chain, symbol: a.chainId === 56 ? 'BNB' : 'ETH', walletRpc: a.walletRpc, explorer: a.explorer };
    // the token contract comes from this page's pins, not from the server
    const token = (PINS[xi.value.chainId].xchain.tokens || {})[a.id];
    const hash = token
      ? await sendOnChain(chain, { to: token, data: encodeFunctionData({ abi: TRANSFER, functionName: 'transfer', args: [j.depositAddress, BigInt(j.amount)] }), gas: 'estimate' })
      : await sendOnChain(chain, { to: j.depositAddress, value: BigInt(j.amount), gas: 'estimate' });
    xUpdate(j.depositAddress, { payTx: hash });
    xMsg.value = 'Sent. Follow it under Your transfers; it is delivered once the payment is confirmed.';
  } catch (e) {
    const t = String(e && e.message);
    const why = /Unrecognized|not supported|unsupported|did not switch|4200|4902/i.test(t) ? `Your wallet cannot use ${a.chain}. Use one that supports it, such as MetaMask or OysBio Wallet 0.5.` : walletError(e);
    xMsg.value = auto ? `${why} The deposit address stays open under Your transfers: pay it from there, or from any wallet or exchange.` : why;
  } finally {
    xBusy.value = '';
  }
}
const X_STATE = { PENDING_DEPOSIT: 'Waiting for your payment', KNOWN_DEPOSIT_TX: 'Payment seen', PROCESSING: 'Swapping', INCOMPLETE_DEPOSIT: 'Less than the amount arrived', SUCCESS: 'Delivered', REFUNDED: 'Refunded', FAILED: 'Failed' };

// ---- the standard bridge: a smart router (lib/smart-bridge.js) ----
// Relay, Across, deBridge and NEAR Intents are asked at once; each route shows what arrives, what it costs and how long
// it takes, and the user picks one. The private bridge (NEAR Intents, confidential) stays the other mode (xMode, declared
// with the form above).
const sp = computed(() => (xOn.value ? standardPins(xi.value.chainId) : null));
const sOpen = computed(() => (sp.value && xi.value.standard && Array.isArray(xi.value.standard.routers) ? xi.value.standard.routers : []));
const standardOn = computed(() => sOpen.value.length > 0);
const isStd = computed(() => standardOn.value && xMode.value === 'standard');
const sRoutes = ref([]);
const sLoading = ref(false);
const sPick = ref('');
const sJobs = ref([]);
let sTimer = 0;
let sPoll = null;
const sRoute = computed(() => sRoutes.value.find((r) => r.router === sPick.value && !r.error && !r.tooCostly) || null);
const fmtTime = (s) => (s == null ? '—' : s < 60 ? `~${Math.max(1, Math.round(s))} s` : s < 3600 ? `~${Math.round(s / 60)} min` : `~${Math.round(s / 3600)} h`);
const fmtUsd = (v) => (v == null ? '—' : v < 0.01 ? '< $0.01' : `$${v.toFixed(2)}`);
const nativeOf = (a) => (a && a.chainId === 56 ? 'BNB' : 'ETH');
function setMode(m) { xMode.value = m; xMsg.value = ''; }
// the connected wallet as the recipient (EVM destinations) and the refund address (EVM origins), unless typed
watch(() => [wallet.account, x.value.to, x.value.from, xMode.value], () => {
  if (!wallet.account || !isStd.value) return;
  if (xTo.value && xTo.value.evm && !x.value.recipient) x.value.recipient = wallet.account;
  if (xTo.value && !xTo.value.evm && x.value.recipient === wallet.account) x.value.recipient = '';
});
async function sEstimate() {
  clearTimeout(sTimer);
  sRoutes.value = [];
  if (!isStd.value || xUnits.value <= 0n || x.value.from === x.value.to) { sLoading.value = false; return; }
  const want = `${x.value.from}:${x.value.to}:${xUnits.value}`;
  sLoading.value = true;
  sTimer = setTimeout(async () => {
    const from = x.value.from;
    const to = x.value.to;
    const amount = xUnits.value.toString();
    const list = routersFor(sp.value, from, to, sOpen.value);
    const got = await Promise.all(list.map((r) => (r === 'near'
      ? estimateX(from, to, amount, false).then((e) => (e.error ? { router: r, error: e.error } : fromNear(e)))
      : QUOTE[r]({ sp: sp.value, from, to, amount })
    ).catch((e) => ({ router: r, error: e.message }))));
    if (`${x.value.from}:${x.value.to}:${xUnits.value}` !== want) return;
    const ranked = rank(got, sp.value.maxLossBps);
    sRoutes.value = ranked;
    sLoading.value = false;
    // keep the user's choice while it still works; otherwise the best price
    if (!ranked.some((r) => r.router === sPick.value && !r.error && !r.tooCostly)) sPick.value = (ranked.find((r) => r.best) || {}).router || '';
  }, 450);
}
watch(() => [x.value.from, x.value.to, xUnits.value, xMode.value, standardOn.value], sEstimate);
// prices move: the routes are asked again every 30 seconds while nothing is being sent
let sRefresh = setInterval(() => { if (isStd.value && !xBusy.value && !sLoading.value && xUnits.value > 0n && !document.hidden) sEstimate(); }, 30000);
// a QR code of a deposit address, for paying it from a phone or an exchange
const qrSvg = (text) => { try { const qr = qrcode(0, 'M'); qr.addData(String(text)); qr.make(); return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch { return ''; } };
const sAction = computed(() => {
  if (xBusy.value) return { ok: false, label: xBusy.value };
  if (x.value.from === x.value.to) return { ok: false, label: 'Choose two different assets' };
  if (xUnits.value <= 0n) return { ok: false, label: 'Enter an amount' };
  if (sLoading.value) return { ok: false, label: 'Comparing routes…' };
  if (!sRoutes.value.some((r) => !r.error && !r.tooCostly)) return { ok: false, label: sRoutes.value.some((r) => r.tooCostly) ? 'Too small: send more' : 'No route for this right now' };
  if (!sRoute.value) return { ok: false, label: 'Choose a route' };
  // connecting fills the recipient (an EVM destination) and the refund address (an EVM origin)
  if (!x.value.recipient.trim()) return !wallet.account && hasWallet() && xTo.value.evm ? { ok: true, label: 'Connect wallet' } : { ok: false, label: `Enter the address on ${xTo.value.chain}` };
  const name = ROUTER_NAMES[sRoute.value.router];
  if (sRoute.value.router === 'near') {
    if (evmOrigin.value && !wallet.account && hasWallet()) return { ok: true, label: 'Connect wallet' };
    if (!refundOf()) return { ok: false, label: `Enter your refund address on ${xFrom.value.chain}` };
    return { ok: true, label: autoPay.value ? `Bridge with ${name}` : `Get the deposit address (${name})` };
  }
  if (!hasWallet()) return { ok: false, label: 'Install a wallet to bridge' };
  if (!wallet.account) return { ok: true, label: 'Connect wallet' };
  return { ok: true, label: `Bridge with ${name}` };
});
const sKey = 'oys_smart_jobs';
function sSave() { try { localStorage.setItem(sKey, JSON.stringify(sJobs.value.slice(0, 10))); } catch {} }
function sLoad() { try { const l = JSON.parse(localStorage.getItem(sKey) || '[]'); sJobs.value = Array.isArray(l) ? l.filter((j) => j && ROUTER_NAMES[j.router] && /^0x[0-9a-f]{64}$/i.test(j.hash || '')) : []; } catch { sJobs.value = []; } }
const sUpdate = (hash, patch) => { sJobs.value = sJobs.value.map((j) => (j.hash === hash ? { ...j, ...patch } : j)); sSave(); };
function sFollow() {
  clearInterval(sPoll);
  if (!sJobs.value.some((j) => !S_TERMINAL.includes(j.state))) return;
  sPoll = setInterval(async () => {
    for (const j of sJobs.value.filter((y) => !S_TERMINAL.includes(y.state))) {
      const s = await routeStatus(j, sp.value || standardPins(69797)).catch(() => null);
      if (s) sUpdate(j.hash, { state: s.state, label: s.label, outTx: s.outTx || j.outTx || null });
    }
    if (!sJobs.value.some((j) => !S_TERMINAL.includes(j.state))) clearInterval(sPoll);
  }, 8000);
}
async function sGo() {
  xMsg.value = '';
  if (!sAction.value.ok || !sRoute.value) return;
  const r = sRoute.value;
  const recipient = x.value.recipient.trim();
  // the wallet first: it fills the recipient and the refund address, and pays
  if (!recipient || (!wallet.account && (r.router !== 'near' || evmOrigin.value))) {
    try { await connect(); } catch (e) { xMsg.value = walletError(e); }
    return;
  }
  if (recipient.length > 128 || (xTo.value.evm ? !/^0x[0-9a-fA-F]{40}$/.test(recipient) : x.value.to !== 'doge' && !addressHex(recipient))) {
    xMsg.value = `This is not an address on ${xTo.value.chain}${xTo.value.addressHint ? ` (${xTo.value.addressHint})` : ''}.`;
    return;
  }
  if (r.router === 'near') {
    // the deposit-address flow of the private bridge, without the confidential setting; paid from the wallet when it can
    const refundTo = refundOf();
    const want = { from: x.value.from, to: x.value.to, amount: xUnits.value.toString(), recipient, refundTo, private: false };
    let job = null;
    try {
      xBusy.value = 'Getting a deposit address…';
      const qq = await requestXQuote(want);
      xBusy.value = 'Checking the quote signed by NEAR Intents…';
      const v = verifyXQuote(qq.signed, xi.value.chainId, want);
      job = { ...want, depositAddress: v.depositAddress, amountOut: v.amountOut, minAmountOut: v.minAmountOut, lossBps: v.lossBps, endsAt: v.endsAt, created: Date.now(), status: 'PENDING_DEPOSIT', standard: true };
      xJobs.value = [job, ...xJobs.value].slice(0, 10);
      xSave();
      xFollow();
      x.value = { ...x.value, amount: '' };
    } catch (e) {
      xMsg.value = walletError(e);
    } finally {
      xBusy.value = '';
    }
    if (job && autoPay.value) await xPay(job, true);
    return;
  }
  if (!wallet.account) {
    try { await connect(); } catch (e) { xMsg.value = walletError(e); }
    return;
  }
  const a = xFrom.value;
  const chain = { chainId: a.chainId, name: a.chain, symbol: nativeOf(a), walletRpc: a.walletRpc, explorer: a.explorer };
  const amount = xUnits.value.toString();
  let job = null;
  try {
    xBusy.value = `Getting a firm quote from ${ROUTER_NAMES[r.router]}…`;
    // a firm quote for this wallet and this recipient, checked against what was asked (lib/smart-bridge.js)
    const f = await QUOTE[r.router]({ sp: sp.value, from: x.value.from, to: x.value.to, amount, sender: wallet.account, recipient });
    // priced like the others (deBridge's fixed fee in the coin needs another router's coin price)
    const [checked] = rank([f, ...sRoutes.value.filter((y) => y.router !== r.router && !y.error).map((y) => ({ ...y }))], sp.value.maxLossBps).filter((y) => y === f);
    if (checked.tooCostly) throw new Error(`This route now costs more than ${sp.value.maxLossBps / 100}% of the amount. Nothing was sent; choose another route or send more.`);
    if (BigInt(f.amountOut) * 100n < BigInt(r.amountOut) * 98n) {
      sRoutes.value = sRoutes.value.map((y) => (y.router === r.router ? { ...y, ...f } : y));
      throw new Error(`The price moved: ${ROUTER_NAMES[r.router]} now delivers about ${xFmt(f.amountOut, xTo.value)} ${xTo.value.symbol}. Nothing was sent; press again to accept it.`);
    }
    const p = f.plan;
    if (p.approve) {
      xBusy.value = `Checking your ${a.symbol} allowance on ${a.chain}…`;
      const have = BigInt(await callOnChain(chain, { to: p.approve.token, data: allowanceData(wallet.account, p.approve.spender) }));
      if (have < BigInt(p.approve.amount)) {
        // USDT on Ethereum refuses a new allowance over one that is not zero
        if (have > 0n) {
          xBusy.value = `Reset the ${a.symbol} allowance in your wallet`;
          const h0 = await sendOnChain(chain, { to: p.approve.token, data: approveData(p.approve.spender, 0n), gas: 'estimate' });
          await waitForReceipt(h0, { timeoutMs: 240000 });
        }
        xBusy.value = `Approve exactly ${xFmt(amount, a)} ${a.symbol} in your wallet`;
        const h1 = await sendOnChain(chain, { to: p.approve.token, data: approveData(p.approve.spender, p.approve.amount), gas: 'estimate' });
        const rc1 = await waitForReceipt(h1, { timeoutMs: 240000 });
        if (!rc1 || rc1.status !== '0x1') throw new Error('The approval did not go through. Nothing was bridged.');
      }
    }
    xBusy.value = `Confirm in your wallet (on ${a.chain})`;
    const hash = await sendOnChain(chain, { to: p.tx.to, data: p.tx.data, value: BigInt(p.tx.value), gas: 'estimate' });
    job = { router: r.router, hash, chainId: a.chainId, track: f.track, from: x.value.from, to: x.value.to, amount, amountOut: f.amountOut, minOut: f.minOut, recipient, created: Date.now(), state: 'run', label: 'Sent', outTx: null };
    sJobs.value = [job, ...sJobs.value].slice(0, 10);
    sSave();
    x.value = { ...x.value, amount: '' };
    xBusy.value = 'Waiting for the transaction';
    xMsg.value = 'Sent. Follow it under Your transfers.';
    const rc = await waitForReceipt(hash, { timeoutMs: 240000 });
    if (rc && rc.status !== '0x1') { sUpdate(hash, { state: 'failed', label: 'The transaction failed on the origin chain; nothing left your wallet but the fee' }); xMsg.value = ''; }
    else sFollow();
  } catch (e) {
    const t = String(e && e.message);
    xMsg.value = /Unrecognized|not supported|unsupported|did not switch|4200|4902/i.test(t) ? `Your wallet cannot use ${a.chain}. Use one that supports it, such as MetaMask or OysBio Wallet 0.5.`
      : walletError(e);
  } finally {
    xBusy.value = '';
  }
}

onMounted(async () => {
  await load();
  if (!store.stats) loadStats().catch(() => {});
  await loadDex().catch(() => {});
  fromQuery();
  await restoreAccount();
  await loadAcct();
  loadJobs();
  if (!isTestnet()) {
    xi.value = await loadXchain().catch(() => ({ enabled: false }));
    xLoad();
    xFollow();
    sLoad();
    sFollow();
  }
  timer = setInterval(async () => { await load(); await loadDex().catch(() => {}); await loadAcct(); }, 20000);
});
onBeforeUnmount(() => { clearInterval(timer); clearInterval(poll); clearInterval(xPoll); clearTimeout(xTimer); clearInterval(sPoll); clearTimeout(sTimer); clearInterval(sRefresh); });
// the transfers of the account now connected, before anything else can save the list under its key
watch(() => wallet.account, () => { loadJobs(); loadAcct(); });

const action = computed(() => {
  if (!hasWallet()) return { ok: false, label: 'Install a wallet to bridge' };
  if (!wallet.account) return { ok: true, label: 'Connect wallet' };
  if (amountUnits.value <= 0n) return { ok: false, label: 'Enter an amount' };
  if (planned.value.error) return { ok: false, label: 'No route for this token yet' };
  if (!plan.value) return { ok: false, label: dexOn.value ? 'No route' : 'Loading the pools…' };
  const need = amountUnits.value + (dir.value === 'in' || local.value === NATIVE ? fee.value : 0n);
  if (balance.value != null && need > balance.value) return { ok: false, label: `Not enough ${fromSym.value} on ${fromName.value}` };
  if (verdict.value.block) return { ok: false, label: plan.value.impact > MAX_IMPACT ? 'Price impact above 15%' : 'This direction is paused' };
  const amt = `${num(amount.value)} ${fromSym.value}`;
  if (plan.value.kind === 'bridge') return { ok: true, label: `Bridge ${amt} to ${toName.value}` };
  if (plan.value.kind === 'bridge-swap') return { ok: true, label: `Bridge ${amt}, then swap to ${toSym.value}` };
  return { ok: true, label: plan.value.atomic ? `Swap and bridge ${amt} to ${toName.value}` : `Swap, then bridge ${amt} to ${toName.value}` };
});

function useMax() {
  if (balance.value == null) return;
  let v = balance.value;
  // keep gas for the transaction itself when the coin of the sending chain is what is sent
  if (dir.value === 'in') v -= fee.value + GAS_RESERVE;
  else if (local.value === NATIVE) v -= fee.value + NATIVE_RESERVE;
  amount.value = v > 0n ? trim(formatUnits(v, fromDec.value)) : '0';
}
function customSlip() {
  const v = Number(slipText.value);
  if (v > 0 && v <= 50) setSlippage(Math.round(v * 100));
}

// Swap into the bridged token and bridge it: one transaction through the swap bridge, or two without it.
async function swapThenBridge(p, a, to) {
  const r = route.value;
  const leg = p.legs[0];
  const native = local.value === NATIVE;
  // the router's own numbers just before signing: the pools may have moved since the page priced them
  const fresh = await confirmRoute({ path: leg.path, amounts: leg.amounts }, false);
  if (fresh[fresh.length - 1] < p.minOut) throw new Error('INSUFFICIENT_OUTPUT_AMOUNT');
  if (r.swapBridge) {
    if (!native) await approveIfNeeded(local.value, r.swapBridge, a, (s) => { if (s === 'approve') busy.value = `Approve ${localTok.value.symbol} in your wallet (exact amount)`; });
    busy.value = 'Confirm in your wallet';
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
    const data = encodeFunctionData({ abi: SWAP_BRIDGE, functionName: 'swapAndBridge', args: [native ? zeroAddress : local.value, a, p.minOut, leg.path, R.value.chainId, to, deadline] });
    const value = (native ? a : 0n) + fee.value;
    await ensureChain();
    const gas = await estimateWithMargin({ from: wallet.account, to: r.swapBridge, data, value });
    return sendTransaction({ to: r.swapBridge, data, value, gas });
  }
  await loadAccount();
  const before = BigInt(dex.balances[r.local] || 0);
  await executeSwap({ from: local.value, to: r.local, route: { path: leg.path, pools: leg.pools, amounts: leg.amounts }, exactOut: false, slippageBps: prefs.slippageBps, onStep: (s) => { busy.value = s === 'approve' ? `Approve ${localTok.value.symbol} in your wallet` : 'Confirm the swap in your wallet'; } });
  await loadAccount();
  const got = BigInt(dex.balances[r.local] || 0) - before;
  if (got <= 0n) throw new Error(`The swap went through but no ${r.symbol} shows in your wallet yet. Bridge it from here once it does.`);
  busy.value = 'Confirm the bridge transfer in your wallet';
  const data = encodeFunctionData({ abi: ROUTER, functionName: 'transferRemote', args: [R.value.chainId, to, got] });
  const gas = await estimateWithMargin({ from: wallet.account, to: r.local, data, value: fee.value });
  return sendTransaction({ to: r.local, data, value: fee.value, gas });
}

async function go() {
  msg.value = '';
  if (!wallet.account) {
    try { await connect(); await loadAcct(); loadJobs(); } catch (e) { msg.value = walletError(e); }
    return;
  }
  if (!action.value.ok || !plan.value) return;
  const p = plan.value;
  const a = amountUnits.value;
  const r = route.value;
  const to = pad(wallet.account, { size: 32 });
  const job = {
    key: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`, kind: p.kind, atomic: p.atomic, dir: dir.value, amount: amount.value, fromSym: fromSym.value,
    toSym: toSym.value, toName: toName.value, hash: null, id: null, step: 0, delivered: false, deliveredTx: null, created: Date.now(),
    arrived: null, arrivedSym: dir.value === 'in' ? r.symbol : R.value.symbol, failed: false, slow: false, swap: null,
  };
  let added = false;
  try {
    let hash;
    if (dir.value === 'in') {
      busy.value = `Confirm in your wallet (on ${R.value.name})`;
      const data = encodeFunctionData({ abi: ROUTER, functionName: 'transferRemote', args: [info.value.chainId, to, a] });
      hash = await sendOnChain(R.value, { to: r.remote, data, value: a + fee.value, gas: 'estimate' });
      job.arrived = a.toString();
      if (p.kind === 'bridge-swap') {
        job.swap = { to: local.value, toSym: localTok.value.symbol, toDec: localTok.value.decimals, amountIn: a.toString(), estimate: p.amountOut.toString(), state: 'waiting', tx: null, got: null };
      }
    } else if (p.kind === 'bridge') {
      busy.value = 'Confirm in your wallet';
      const data = encodeFunctionData({ abi: ROUTER, functionName: 'transferRemote', args: [R.value.chainId, to, a] });
      await ensureChain();
      const gas = await estimateWithMargin({ from: wallet.account, to: r.local, data, value: fee.value });
      hash = await sendTransaction({ to: r.local, data, value: fee.value, gas });
      job.arrived = a.toString();
    } else {
      hash = await swapThenBridge(p, a, to);
      job.arrived = p.amountOut.toString();
    }
    job.hash = hash;
    job.step = 1;
    // a new transfer replaces a finished one on screen, so "Arrived" never belongs to an older transfer
    jobs.value = [job, ...jobs.value.filter(needsAttention)].slice(0, 6);
    added = true;
    busy.value = 'Waiting for the transaction';
    const rc = await waitForReceipt(hash, { timeoutMs: 240000 });
    if (!rc || rc.status !== '0x1') throw new Error('The transaction failed or is still pending.');
    const log = rc.logs.find((l) => l.topics && l.topics[0] === DISPATCH_ID);
    if (!log) throw new Error('The transaction went through but sent no bridge message. Nothing was locked or burned.');
    const patch = { id: log.topics[1], step: 2 };
    // the swap bridge reports the exact amount it bridged
    const sb = rc.logs.find((l) => l.topics && l.topics[0] === SWAP_AND_BRIDGE);
    if (sb) {
      try { patch.arrived = decodeEventLog({ abi: SWAP_BRIDGE, data: sb.data, topics: sb.topics }).args.bridged.toString(); } catch {}
    }
    update(job.key, patch);
    amount.value = '';
    busy.value = '';
    follow();
  } catch (e) {
    busy.value = '';
    if (added) update(job.key, { failed: true });
    const text = String(e && e.message);
    msg.value = /INSUFFICIENT_OUTPUT_AMOUNT/.test(text) ? 'The price moved beyond your slippage tolerance. Nothing was sent; try again.'
      : /Unrecognized|not supported|unsupported|did not switch|4200|4902/i.test(text) && dir.value === 'in'
        ? `Your wallet cannot use ${R.value.name}. For this direction use a wallet that supports it, such as MetaMask; OysBio Wallet only knows OysBio Chain.`
        : walletError(e);
  }
}

function follow() {
  clearInterval(poll);
  if (!jobs.value.some((j) => j.id && !j.delivered && !j.failed)) return;
  poll = setInterval(async () => {
    const waiting = jobs.value.filter((j) => j.id && !j.delivered && !j.failed);
    if (!waiting.length) { clearInterval(poll); return; }
    let arrived = false;
    for (const j of waiting) {
      const m = await api(`/bridge/message/${j.id}`).catch(() => null);
      if (m && m.delivered) {
        arrived = true;
        update(j.key, { step: 3, delivered: true, deliveredTx: m.deliveredTx || null, ...(j.swap && j.swap.state === 'waiting' ? { swap: { ...j.swap, state: 'ready' } } : {}) });
      } else if (!j.slow && Date.now() - j.created > 15 * 60 * 1000) update(j.key, { slow: true });
    }
    if (arrived) { await load(); await loadAcct(); }
  }, 4000);
}

// The second step of "bridge, then swap": the bridged sepETH into the token chosen, re-quoted now.
async function finishSwap(j) {
  msg.value = '';
  const s = j.swap;
  try {
    await loadDex();
    const amountIn = BigInt(s.amountIn);
    const { plans } = planRoutes({ dir: 'in', from: NATIVE, to: s.to, amount: amountIn, route: route.value, pairs: dex.info.pairs, woys: dex.info.woys, slippageBps: prefs.slippageBps });
    const p = plans[0];
    if (!p) throw new Error(`No pool path for this swap right now. The ${route.value.symbol} is in your wallet; swap it later on the Swap page.`);
    const v = assess(p, {});
    if (v.block) throw new Error(v.block);
    await loadAccount();
    const have = BigInt(dex.balances[bridged.value] || 0);
    if (have < amountIn) throw new Error(`Your wallet holds ${fmt(have)} ${route.value.symbol}, less than this transfer brought. Swap what you have on the Swap page.`);
    const before = BigInt(dex.balances[s.to] || 0);
    update(j.key, { swap: { ...s, state: 'busy' } });
    const leg = p.legs[1];
    const h = await executeSwap({
      from: bridged.value, to: s.to, route: { path: leg.path, pools: leg.pools, amounts: leg.amounts }, exactOut: false, slippageBps: prefs.slippageBps,
      onStep: (x) => { busy.value = x === 'approve' ? `Approve ${route.value.symbol} in your wallet (exact amount)` : 'Confirm the swap in your wallet'; },
    });
    await loadAccount();
    // the coin also pays the gas, so its balance difference is not what the swap paid: show the quote instead
    const got = s.to === NATIVE ? null : BigInt(dex.balances[s.to] || 0) - before;
    update(j.key, { swap: { ...s, state: 'done', tx: h, got: got != null && got > 0n ? got.toString() : null, estimate: p.amountOut.toString() } });
  } catch (e) {
    update(j.key, { swap: { ...s, state: 'ready' } });
    msg.value = /INSUFFICIENT_OUTPUT_AMOUNT/.test(String(e && e.message)) ? 'The price moved beyond your slippage tolerance. Nothing was swapped; try again.' : walletError(e);
  } finally {
    busy.value = '';
  }
}
const keepBridged = (j) => update(j.key, { swap: { ...j.swap, state: 'kept' } });
function swapStepText(j) {
  const s = j.swap;
  if (s.state === 'done') return `Swapped: ${s.got ? fmt(s.got, s.toDec) : `about ${fmt(s.estimate, s.toDec)}`} ${s.toSym}`;
  if (s.state === 'kept') return `Kept as ${j.arrivedSym}; swap it any time on the Swap page`;
  if (s.state === 'ready' || s.state === 'busy') return `Ready to swap to ${s.toSym}`;
  return `Then: swap to ${s.toSym}`;
}
const jobTitle = (j) => (j.kind === 'bridge' ? `${num(j.amount)} ${j.fromSym} to ${j.toName}` : `${num(j.amount)} ${j.fromSym} to ${j.toSym} on ${j.toName}`);

async function backHome() {
  try { await ensureChain(); } catch (e) { msg.value = walletError(e); }
}
const flip = () => { dir.value = dir.value === 'in' ? 'out' : 'in'; amount.value = ''; msg.value = ''; };
function pick(a) {
  tokenLocal.value = a;
  picking.value = false;
}
const remoteTx = (h) => `${R.value.explorer}/tx/${h}`;
const txLink = (side, h) => (side === 'remote' ? remoteTx(h) : explorerHref(`/tx/${h}`));
const fmtNum = (v) => (v == null ? '—' : num(v));

// closed state (no live route on this network)
// the mainnet plan (30 November 2026): ETH from Base over the OysBio bridge, OysBio's two validators, every
// transfer through the private bridge, and beyond Base a router (Across or NEAR Intents, whichever delivers more)
const routesPlanned = [
  ['ETH', 'Base', 'First', 'ETH locked on Base, the same amount issued on OysBio Chain by the OysBio bridge'],
  ['ETH to Ethereum, Robinhood Chain, Arbitrum', 'Base, then Across or NEAR Intents', 'With it', 'Whichever router delivers more; no liquidity of OysBio is needed'],
  ['BTC, SOL, USDT (TRON), BNB, DOGE', 'Base, then NEAR Intents', 'With it', 'Swapped and delivered by NEAR Intents solvers from their own funds'],
];
const steps = computed(() => [
  ['Lock', open.value ? `Your ${route.value.remoteSymbol} goes into the bridge contract on ${R.value.name} and stays there as backing.` : 'You send ETH to the bridge contract on Base. It stays there as backing.'],
  ['Sign', open.value ? 'The bridge validator signs the message. Without its signature nothing is issued.' : "OysBio's two bridge validators (Validator 1 and Validator 2) both sign the transfer. Without both signatures nothing is issued."],
  ['Receive', open.value ? `The relayer delivers it: the same amount of ${route.value.symbol} arrives in your wallet. Sending it back burns it here and releases it there.` : 'The same amount of ETH arrives on OysBio Chain, into your private balance. Sending it out burns it here and releases it on Base, or sends it on to another chain through a router.'],
]);
</script>

<template>
  <div>
    <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Bridge']" title="Bridge"
      :sub="open ? `Move value between ${R.name} and the OysBio testnet: ${route.remoteSymbol} is bridged one to one, and on the way it can be swapped into or out of any OysBio DeFi token. Test funds only.` : 'Bridge between Base, Ethereum, Arbitrum, Robinhood Chain, Solana, TRON, BNB Chain and Dogecoin: compare Relay, Across, deBridge and NEAR Intents by what arrives, the cost and the time, or send privately. Into and out of OysBio Chain opens soon.'" />
    <div class="wrap pg-wrap">
      <p v-if="loadError" class="dx-empty">The bridge information could not be loaded: {{ loadError }}</p>

      <template v-if="open">
        <p class="dx-test" data-test="bridge-testnet"><b>Testnet bridge.</b> {{ R.name }} test ETH and {{ route.symbol }} have no value. Get {{ R.name }} ETH from a public faucet. The mainnet bridge is not open.</p>
        <div class="br-open">
          <section class="br-ticket" data-test="bridge-form">
            <div class="st-leg">
              <div class="st-row"><span>From {{ fromName }}</span>
                <span v-if="wallet.account" class="st-bal">Balance <b class="mono" data-test="bridge-balance">{{ balance == null ? '—' : fmt(balance, fromDec) }}</b><button v-if="balance && balance > 0n" type="button" class="st-link" data-test="bridge-max" @click="useMax">Max</button></span>
              </div>
              <div class="st-in">
                <input v-model="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${fromSym} to send`" data-test="bridge-amount">
                <span v-if="dir === 'in'" class="st-tok fixed"><b>{{ route.remoteSymbol }}</b></span>
                <button v-else type="button" class="st-tok" data-test="bridge-pick" :disabled="!dexOn" @click="picking = true"><TokenIcon :token="localTok" :size="24" /><b>{{ localTok.symbol }}</b><Icon name="chevD" /></button>
              </div>
            </div>
            <div class="st-mid"><button type="button" class="st-flip" aria-label="Switch direction" data-test="bridge-flip" @click="flip">⇅</button></div>
            <div class="st-leg">
              <div class="st-row"><span>To {{ toName }}</span><span v-if="wallet.account" class="st-bal">to <b class="mono">{{ short(wallet.account, 6, 4) }}</b></span></div>
              <div class="st-in">
                <input :value="outText" type="text" readonly tabindex="-1" placeholder="0" :aria-label="`Amount of ${toSym} you receive`" data-test="bridge-out">
                <button v-if="dir === 'in'" type="button" class="st-tok" data-test="bridge-pick" :disabled="!dexOn" @click="picking = true"><TokenIcon :token="localTok" :size="24" /><b>{{ localTok.symbol }}</b><Icon name="chevD" /></button>
                <span v-else class="st-tok fixed"><b>{{ route.remoteSymbol }}</b></span>
              </div>
            </div>

            <div v-if="plan" class="br-route" data-test="bridge-route" aria-live="polite">
              <div class="br-route-h">
                <b>Route</b>
                <span>{{ plan.kind === 'bridge' ? 'Straight through the bridge' : planned.plans.length > 1 ? `Best of ${planned.plans.length} pool paths` : 'One pool path' }}</span>
                <em data-test="bridge-txs">{{ plan.txs === 1 ? 'One transaction' : 'Two transactions' }}</em>
              </div>
              <ol class="br-legs">
                <li v-for="(leg, i) in plan.legs" :key="i" :class="leg.type">
                  <span class="br-leg-k">{{ leg.type === 'bridge' ? 'Bridge' : 'Swap' }}</span>
                  <span class="br-leg-v mono">{{ legText(leg) }}</span>
                  <small>{{ legNote(leg) }}</small>
                </li>
              </ol>
              <button v-if="planned.plans.length > 1" type="button" class="st-link" data-test="bridge-alt-toggle" @click="showAlt = !showAlt">{{ showAlt ? 'Hide the other paths' : `Compare the other paths (${planned.plans.length - 1})` }}</button>
              <ul v-if="showAlt && planned.plans.length > 1" class="br-alt" data-test="bridge-alts">
                <li v-for="(p, i) in planned.plans" :key="i">
                  <button type="button" :class="{ on: p === plan }" @click="planPick = i"><span>{{ pathText(p) }}</span><b class="mono">{{ fmt(p.amountOut, toDec) }} {{ toSym }}</b></button>
                </li>
              </ul>
            </div>
            <p v-else-if="planned.error && amountUnits > 0n" class="st-warn" data-test="bridge-noroute">{{ planned.error }} Pick another token, or <RouterLink to="/liquidity">add liquidity</RouterLink> for it.</p>

            <dl class="st-facts">
              <template v-if="plan && plan.kind !== 'bridge'">
                <div><dt>Minimum received</dt><dd data-test="bridge-min"><span class="mono">{{ fmt(plan.minOut, toDec) }} {{ toSym }}</span> <small>{{ plan.requote ? 'set again when it arrives' : `slippage ${prefs.slippageBps / 100}%` }}</small></dd></div>
                <div><dt>Price impact</dt><dd :class="{ warn: plan.impact > WARN_IMPACT, bad: plan.impact > 0.1 }" data-test="bridge-impact">{{ impactText }}</dd></div>
                <div><dt>Slippage</dt><dd><button type="button" class="st-link plain" data-test="bridge-slippage" @click="slipOpen = !slipOpen">{{ prefs.slippageBps / 100 }}%</button></dd></div>
              </template>
              <div><dt>Bridge fee</dt><dd>{{ fee > 0n ? `${fmt(fee)} ${dir === 'in' ? R.symbol : S}` : 'none' }} <small>delivery gas is paid by the OysBio relayer</small></dd></div>
              <div><dt>Arrives in</dt><dd>about {{ dir === 'in' ? '1 to 2 minutes' : '1 minute' }}{{ plan && plan.kind === 'bridge-swap' ? ', then you sign the swap' : '' }}</dd></div>
              <div><dt>Your wallet</dt><dd>{{ dir === 'in' ? `switches to ${R.name}${plan && plan.kind === 'bridge-swap' ? ', then back for the swap' : ''}; OysBio Wallet cannot, use one that supports ${R.name}` : 'stays on the OysBio testnet' }}</dd></div>
            </dl>
            <div v-if="slipOpen" class="st-slip">
              <span>Slippage tolerance: the swap stops if the price moves more than this before it is mined.</span>
              <div>
                <button v-for="b in SLIPS" :key="b" type="button" class="btn sm" :class="{ primary: prefs.slippageBps === b }" @click="setSlippage(b)">{{ b / 100 }}%</button>
                <input v-model="slipText" class="st-slip-in" type="text" inputmode="decimal" placeholder="Custom %" aria-label="Custom slippage in percent" @change="customSlip">
              </div>
            </div>
            <p v-for="w in verdict.warn" :key="w" class="st-warn" data-test="bridge-warn">{{ w }}<template v-if="/coin for gas/.test(w)"> Get some from the <RouterLink to="/faucet">faucet</RouterLink> first.</template></p>
            <p v-if="verdict.block && amountUnits > 0n" class="st-warn bad" data-test="bridge-block">{{ verdict.block }}</p>

            <button class="btn primary st-go" type="button" :disabled="!!busy || !action.ok" data-test="bridge-go" @click="go">{{ busy || action.label }}</button>
            <p v-if="msg" class="st-msg" data-test="bridge-msg">{{ msg }}</p>

            <div v-for="j in shownJobs" :key="j.key" class="br-job" :class="{ failed: j.failed }" data-test="bridge-job" aria-live="polite">
              <b>{{ jobTitle(j) }}</b>
              <ol>
                <li :class="{ on: j.step >= 1 && !j.failed }">{{ j.failed ? 'Not sent' : j.kind === 'swap-bridge' && j.atomic ? 'Swapped and sent, one transaction' : 'Sent' }} <a v-if="j.hash" :href="txLink(j.dir === 'in' ? 'remote' : 'local', j.hash)" target="_blank" rel="noopener">transaction ↗</a></li>
                <li :class="{ on: j.step >= 2 }">Accepted by the bridge<small v-if="j.id" class="mono">{{ short(j.id, 10, 6) }}</small></li>
                <li :class="{ on: j.step >= 3 }" data-test="bridge-delivered">{{ j.step >= 3 ? `Arrived: ${fmt(j.arrived)} ${j.arrivedSym}` : 'Waiting for delivery' }} <a v-if="j.deliveredTx" :href="txLink(j.dir === 'in' ? 'local' : 'remote', j.deliveredTx)" target="_blank" rel="noopener">↗</a></li>
                <li v-if="j.swap" :class="{ on: j.swap.state === 'done' }" data-test="bridge-swapstep">{{ swapStepText(j) }} <a v-if="j.swap.tx" :href="explorerHref(`/tx/${j.swap.tx}`)" target="_blank" rel="noopener">↗</a></li>
              </ol>
              <p v-if="j.slow && !j.delivered" class="br-slow">Taking longer than usual. The transfer is safe: it is delivered as soon as the relayer is back.</p>
              <div v-if="j.swap && (j.swap.state === 'ready' || j.swap.state === 'busy')" class="br-finish">
                <p>{{ fmt(j.arrived) }} {{ j.arrivedSym }} arrived. Swap it to {{ j.swap.toSym }} now at the current pool price; your wallet switches back to the OysBio testnet.</p>
                <div>
                  <button class="btn primary sm" type="button" :disabled="!!busy" data-test="bridge-finish" @click="finishSwap(j)">Swap {{ fmt(j.arrived) }} {{ j.arrivedSym }} to {{ j.swap.toSym }}</button>
                  <button class="btn sm" type="button" :disabled="!!busy" data-test="bridge-keep" @click="keepBridged(j)">Keep {{ j.arrivedSym }}</button>
                </div>
              </div>
              <button v-if="j.dir === 'in' && j.kind === 'bridge' && j.step >= 2" type="button" class="btn sm" @click="backHome">Switch my wallet back to the OysBio testnet</button>
            </div>
          </section>

          <section class="br-side">
            <div class="dx-sec-h"><h2 class="dx-h2">Backing</h2><span>read from both chains</span></div>
            <dl class="br-back" data-test="bridge-backing">
              <div><dt>Locked on {{ R.name }}</dt><dd class="mono">{{ fmtNum(route.locked) }} {{ route.remoteSymbol }}</dd></div>
              <div><dt>Issued here</dt><dd class="mono">{{ fmtNum(route.supply) }} {{ route.symbol }}</dd></div>
              <div><dt>Status</dt><dd><span class="br-pill" :class="{ ok: route.backed, bad: route.backed === false }">{{ route.backed == null ? 'Not readable' : route.backed ? 'Fully backed' : 'Under-backed' }}</span></dd></div>
              <template v-if="info.health">
                <div><dt>{{ R.name }} → OysBio</dt><dd><span class="br-pill" :class="{ ok: info.health.in.state === 'ok', warn: ['low', 'slow', 'unknown'].includes(info.health.in.state), bad: info.health.in.state === 'down' }" data-test="bridge-health-in">{{ healthLabel(info.health.in) }}</span></dd></div>
                <div><dt>OysBio → {{ R.name }}</dt><dd><span class="br-pill" :class="{ ok: info.health.out.state === 'ok', warn: ['low', 'slow', 'unknown'].includes(info.health.out.state), bad: info.health.out.state === 'down' }" data-test="bridge-health-out">{{ healthLabel(info.health.out) }}</span></dd></div>
              </template>
            </dl>
            <ol class="br-steps compact">
              <li v-for="([h, p], i) in steps" :key="h"><b>{{ h }}</b><p>{{ p }}</p><small class="mono">{{ i + 1 }}/3</small></li>
            </ol>
            <div class="br-smart">
              <b>Smart routing</b>
              <p>Pick any OysBio DeFi token on the OysBio side. Coming in, the bridged {{ route.symbol }} is swapped into it once it arrives. Going out, it is swapped into {{ route.symbol }} and bridged in one transaction<template v-if="route.swapBridge"> by the <a :href="explorerHref(`/address/${route.swapBridge}`)">swap bridge contract</a> (no owner, keeps nothing)</template>. Every pool path is priced and the best one is used; the swap stops if the price moves beyond your slippage tolerance.</p>
            </div>
            <p class="dx-foot">Contracts: <a :href="explorerHref(`/address/${route.local}`)">{{ route.symbol }} on OysBio testnet</a>, <a :href="`${R.explorer}/address/${route.remote}`" target="_blank" rel="noopener">lock on {{ R.name }} ↗</a>. Hyperlane 12.3.0 contracts; the validator and the relayer are run by OysBio.</p>
          </section>
        </div>

        <section class="dx-sec">
          <div class="dx-sec-h"><h2 class="dx-h2">Recent transfers</h2><span>{{ info.totals.transfers }} in total</span></div>
          <p v-if="!info.recent.length" class="dx-empty" data-test="bridge-empty">No transfers yet.</p>
          <div v-else class="tbl-scroll">
            <table class="dx-table br-recent">
              <thead><tr><th>When</th><th>Direction</th><th class="r">Amount</th><th class="hide-s">To</th><th>State</th></tr></thead>
              <tbody>
                <tr v-for="t in info.recent" :key="t.id">
                  <td>{{ ago(t.ts) }}</td>
                  <td>{{ t.direction === 'in' ? `${R.name} → OysBio` : `OysBio → ${R.name}` }}</td>
                  <td class="r mono">{{ num(t.amount) }} {{ t.direction === 'in' ? route.remoteSymbol : route.symbol }}</td>
                  <td class="hide-s mono">{{ short(t.recipient, 6, 4) }}</td>
                  <td><a v-if="t.delivered" :href="txLink(t.direction === 'in' ? 'local' : 'remote', t.deliveredTx)" target="_blank" rel="noopener">Delivered</a><span v-else class="br-wait">On its way</span></td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
        <TokenPicker v-if="picking" :exclude="''" @pick="pick" @close="picking = false" />
      </template>

      <template v-else-if="info">
        <div v-if="xOn" class="br-open xc" data-test="xchain">
          <section class="br-ticket" data-test="xchain-form">
            <div v-if="standardOn" class="xc-tabs" role="tablist" data-test="xchain-mode">
              <button type="button" role="tab" :aria-selected="xMode === 'standard'" :class="{ on: xMode === 'standard' }" data-test="xchain-mode-standard" @click="setMode('standard')">Bridge</button>
              <button type="button" role="tab" :aria-selected="xMode === 'private'" :class="{ on: xMode === 'private' }" data-test="xchain-mode-private" @click="setMode('private')">Private bridge</button>
            </div>
            <div v-else class="xc-h"><b>Private bridge between chains</b></div>
            <div class="st-leg">
              <div class="st-row"><span>You send, on {{ xFrom.chain }}</span></div>
              <div class="st-in">
                <input v-model="x.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${xFrom.symbol}`" data-test="xchain-amount">
                <select v-model="x.from" class="xc-sel" aria-label="From" data-test="xchain-from"><option v-for="a in xAssets" :key="a.id" :value="a.id">{{ xLabel(a) }}</option></select>
              </div>
            </div>
            <div class="st-mid"><button type="button" class="st-flip" aria-label="Switch" data-test="xchain-flip" @click="xFlip">⇅</button></div>
            <div class="st-leg">
              <div class="st-row"><span>They receive, on {{ xTo.chain }}</span><span v-if="xEst && !xEst.error" class="st-bal">estimate</span></div>
              <div class="st-in">
                <input :value="isStd ? (sRoute ? `≈ ${xFmt(sRoute.amountOut, xTo)}` : '') : xEst && !xEst.error ? `≈ ${xFmt(xEst.amountOut, xTo)}` : ''" type="text" readonly tabindex="-1" placeholder="0" aria-label="Amount received" data-test="xchain-out">
                <select v-model="x.to" class="xc-sel" aria-label="To" data-test="xchain-to"><option v-for="a in xAssets" :key="a.id" :value="a.id">{{ xLabel(a) }}</option></select>
              </div>
            </div>
            <div v-if="isStd" class="rt" data-test="smart-routes" aria-live="polite">
              <div class="rt-h"><b>Routes</b><span>{{ sLoading ? 'comparing…' : sRoutes.length ? `${sRoutes.filter((r) => !r.error).length} of ${sRoutes.length} routers answered` : 'enter an amount to compare' }}</span></div>
              <button v-for="r in sRoutes" :key="r.router" type="button" class="rt-row" :class="{ on: sPick === r.router && !r.error && !r.tooCostly, off: r.error || r.tooCostly }" :disabled="!!(r.error || r.tooCostly)" :data-test="`route-${r.router}`" @click="sPick = r.router">
                <span class="rt-name"><b>{{ ROUTER_NAMES[r.router] }}</b><em v-if="r.best" class="rt-tag best">Best price</em><em v-if="r.fastest" class="rt-tag">Fastest</em></span>
                <template v-if="r.error"><span class="rt-err">No route: {{ r.error }}</span></template>
                <template v-else>
                  <span class="rt-out mono">{{ xFmt(r.amountOut, xTo) }} {{ xTo.symbol }}</span>
                  <span class="rt-meta"><span>Cost {{ fmtUsd(r.totalUsd) }}<template v-if="r.costPct != null"> ({{ (r.costPct * 100).toFixed(2) }}%)</template></span><span>{{ fmtTime(r.timeSec) }}</span></span>
                  <span v-if="r.extraNative !== '0'" class="rt-note">includes a fixed {{ xFmt(r.extraNative, { decimals: 18 }) }} {{ nativeOf(xFrom) }} protocol fee</span>
                  <span v-if="r.tooCostly" class="rt-note bad">costs more than {{ sp.maxLossBps / 100 }}% at this amount: send more</span>
                  <span v-else-if="r.router === 'near'" class="rt-note">pay a deposit address from any wallet or exchange</span>
                </template>
              </button>
            </div>
            <div v-if="toIsWallet && !toEdit" class="xc-to" data-test="xchain-to-wallet"><span>To your wallet on {{ xTo.chain }}</span><b class="mono">{{ short(wallet.account, 6, 4) }}</b><button type="button" class="st-link" data-test="xchain-to-change" @click="toEdit = true">Change</button></div>
            <label v-else class="xc-field"><span class="xc-lab">To, on {{ xTo.chain }}<button v-if="wallet.account && xTo.evm && !toIsWallet" type="button" class="st-link" data-test="xchain-to-mine" @click="useMyWallet">Use my wallet</button></span><input v-model="x.recipient" class="mono" :placeholder="xTo.addressHint || 'Address'" spellcheck="false" autocomplete="off" data-test="xchain-recipient"></label>
            <p v-if="refundAuto && (!isStd || (sRoute && sRoute.router === 'near'))" class="xc-small xc-refund">If it cannot be completed, everything goes back to your wallet on {{ xFrom.chain }}.</p>
            <label v-if="!refundAuto && (!isStd || (sRoute && sRoute.router === 'near'))" class="xc-field"><span>Your refund address on {{ xFrom.chain }}, if it cannot be completed</span><input v-model="x.refund" class="mono" :placeholder="xFrom.addressHint || 'Address'" spellcheck="false" autocomplete="off" data-test="xchain-refund"></label>
            <template v-if="isStd">
              <dl class="st-facts">
                <div><dt>Fee</dt><dd>{{ sp.feeBps / 100 }}% OysBio, in every route's cost <small>plus the router's own fee; the network fee on {{ xFrom.chain }} comes on top</small></dd></div>
                <div v-if="sRoute"><dt>At least</dt><dd class="mono">{{ xFmt(sRoute.minOut, xTo) }} {{ xTo.symbol }}</dd></div>
              </dl>
              <p v-if="sRoutes.some((r) => r.tooCostly) && !sRoutes.some((r) => !r.error && !r.tooCostly)" class="st-warn">At this amount every route loses more than {{ sp.maxLossBps / 100 }}% on the way: the fees there are mostly fixed. Send more.</p>
              <button class="btn primary st-go" type="button" :disabled="!sAction.ok" data-test="xchain-go" @click="sGo">{{ sAction.label }}</button>
              <p v-if="xMsg" class="st-msg" data-test="xchain-msg">{{ xMsg }}</p>
              <p class="xc-note">OysBio holds nothing: each router's solvers deliver from their own funds. Compare what arrives, the cost and the time, and pick. Your wallet signs one transaction on {{ xFrom.chain }} (and, for a token, an approval of exactly the amount).</p>
            </template>
            <dl v-if="!isStd" class="st-facts">
              <div><dt>Route</dt><dd>NEAR Intents, confidential swap <small>the payment in and the payout are not matched on the chains</small></dd></div>
              <div><dt>Fee</dt><dd>{{ xi.feeBps / 100 }}% OysBio <small>+ NEAR Intents and the network fee there{{ xEst && !xEst.error && xEst.lossBps != null ? `: about ${(xEst.lossBps / 100).toFixed(2)}% in all` : '' }}</small></dd></div>
              <div v-if="xEst && !xEst.error"><dt>At least</dt><dd class="mono">{{ xFmt(xEst.minAmountOut, xTo) }} {{ xTo.symbol }}</dd></div>
              <div><dt>Arrives</dt><dd>{{ xEst && xEst.timeEstimate ? `about ${xEst.timeEstimate < 120 ? `${xEst.timeEstimate} seconds` : `${Math.round(xEst.timeEstimate / 60)} minutes`} after your payment` : 'a few minutes after your payment' }}</dd></div>
            </dl>
            <p v-if="!isStd && xEst && xEst.error" class="st-warn">{{ xEst.error }}</p>
            <p v-else-if="!isStd && xEst && xEst.tooLow" class="st-warn">This amount would lose more than {{ xi.maxLossBps / 100 }}% on the way: the fees there are mostly fixed. Send more.</p>
            <button v-if="!isStd" class="btn primary st-go" type="button" :disabled="!xAction.ok" data-test="xchain-go" @click="xGo">{{ xAction.label }}</button>
            <p v-if="!isStd && xMsg" class="st-msg" data-test="xchain-msg">{{ xMsg }}</p>
            <p v-if="!isStd" class="xc-note">Use a new receiving address with no history with your wallets. OysBio holds nothing: NEAR Intents solvers deliver from their own funds, or everything goes back to your refund address.</p>
          </section>
          <aside class="xc-side">
            <div class="dx-sec-h"><h2 class="dx-h2">Your transfers</h2><span>kept in this browser only</span></div>
            <p v-if="!xJobs.length && !sJobs.length" class="dx-empty">No transfers yet.</p>
            <div v-for="j in sJobs" :key="j.hash" class="xc-job" data-test="smart-job">
              <div class="xc-job-h"><b>{{ xFmt(j.amount, xA(j.from)) }} {{ xA(j.from) ? xA(j.from).symbol : '' }} → {{ xA(j.to) ? xLabel(xA(j.to)) : j.to }}</b><span class="xc-pill" :class="j.state === 'done' ? 'ok' : ['refunded', 'failed'].includes(j.state) ? 'bad' : 'run'">{{ j.label || j.state }}</span></div>
              <p class="xc-small">{{ ROUTER_NAMES[j.router] }} · to {{ short(j.recipient, 8, 6) }} · about {{ xFmt(j.amountOut, xA(j.to)) }} {{ xA(j.to) ? xA(j.to).symbol : '' }}</p>
              <p class="xc-small"><a v-if="xA(j.from) && xA(j.from).explorer" :href="`${xA(j.from).explorer}/tx/${j.hash}`" target="_blank" rel="noopener">Your transaction ↗</a><template v-if="trackUrl(j)"> · <a :href="trackUrl(j)" target="_blank" rel="noopener">Follow on {{ ROUTER_NAMES[j.router] }} ↗</a></template><template v-if="j.outTx && xA(j.to) && xA(j.to).txUrl"> · <a :href="xA(j.to).txUrl + j.outTx" target="_blank" rel="noopener">Delivery ↗</a></template></p>
            </div>
            <div v-for="j in xJobs" :key="j.depositAddress" class="xc-job" data-test="xchain-job">
              <div class="xc-job-h"><b>{{ xFmt(j.amount, xA(j.from)) }} {{ xA(j.from) ? xA(j.from).symbol : '' }} → {{ xA(j.to) ? xLabel(xA(j.to)) : j.to }}<small class="xc-via"> · {{ j.standard ? 'NEAR Intents' : 'private' }}</small></b><span class="xc-pill" :class="j.status === 'SUCCESS' ? 'ok' : ['REFUNDED', 'FAILED'].includes(j.status) ? 'bad' : 'run'">{{ X_STATE[j.status] || j.status }}</span></div>
              <p v-if="j.payTx && ['PENDING_DEPOSIT', 'KNOWN_DEPOSIT_TX'].includes(j.status)" class="xc-small" data-test="xchain-paid">Paid from your wallet<template v-if="xA(j.from) && xA(j.from).txUrl"> · <a :href="xA(j.from).txUrl + j.payTx" target="_blank" rel="noopener">transaction ↗</a></template>; NEAR Intents delivers it once the payment is confirmed on {{ xA(j.from) ? xA(j.from).chain : '' }}. Deposit address <code class="mono">{{ short(j.depositAddress, 8, 6) }}</code> <button class="st-link" type="button" @click="copy(j.depositAddress)">Copy</button></p>
              <template v-else-if="['PENDING_DEPOSIT', 'INCOMPLETE_DEPOSIT'].includes(j.status) && j.endsAt > Date.now()">
                <p>Send exactly <b class="mono">{{ xFmt(j.amount, xA(j.from)) }} {{ xA(j.from) ? xA(j.from).symbol : '' }}</b> on {{ xA(j.from) ? xA(j.from).chain : '' }}, from any wallet or exchange, before {{ new Date(j.endsAt).toLocaleString() }}, to:</p>
                <div class="xc-pay">
                  <span class="xc-qr" aria-hidden="true" v-html="qrSvg(j.depositAddress)"></span>
                  <div>
                    <div class="xc-addr"><code class="mono" data-test="xchain-deposit">{{ j.depositAddress }}</code><button class="btn sm" type="button" @click="copy(j.depositAddress)">Copy</button></div>
                    <button v-if="xA(j.from) && xA(j.from).evm && j.status === 'PENDING_DEPOSIT'" class="btn sm primary xc-paybtn" type="button" :disabled="!!xBusy" data-test="xchain-pay" @click="xPay(j)">Pay {{ xFmt(j.amount, xA(j.from)) }} {{ xA(j.from).symbol }} from my wallet</button>
                  </div>
                </div>
              </template>
              <p class="xc-small">To {{ short(j.recipient, 8, 6) }} · at least {{ xFmt(j.minAmountOut, xA(j.to)) }} {{ xA(j.to) ? xA(j.to).symbol : '' }}<template v-if="j.got"> · received {{ xFmt(j.got, xA(j.to)) }}</template></p>
              <p v-if="j.outTx && xA(j.to) && xA(j.to).txUrl" class="xc-small"><a :href="xA(j.to).txUrl + j.outTx" target="_blank" rel="noopener">Delivery transaction ↗</a></p>
              <p v-if="j.status === 'REFUNDED'" class="xc-small">Paid back to {{ short(j.refundTo, 8, 6) }} on {{ xA(j.from) ? xA(j.from).chain : '' }}{{ j.refundReason ? ` (${j.refundReason})` : '' }}.</p>
            </div>
          </aside>
        </div>

        <section class="br-status" data-test="bridge-status">
          <span class="br-dot" aria-hidden="true"></span>
          <div>
            <h2>{{ xOn ? 'Into and out of OysBio Chain: opening soon' : 'Opening soon' }}</h2>
            <p>The OysBio bridge to Base is being prepared. Until it opens no asset can be bridged into or out of OysBio Chain, and any token on OysBio Chain calling itself ETH is not backed by this bridge. Between the other chains, the form above works now.</p>
            <RouterLink class="btn primary br-go" to="/private?tab=bridge" data-test="bridge-private">Open the private bridge</RouterLink>
          </div>
        </section>

        <div class="br-grid">
          <section>
            <div class="dx-sec-h"><h2 class="dx-h2">How it will work</h2></div>
            <ol class="br-steps">
              <li v-for="([h, p], i) in steps" :key="h"><b>{{ h }}</b><p>{{ p }}</p><small class="mono">{{ i + 1 }}/3</small></li>
            </ol>
          </section>
          <section>
            <div class="dx-sec-h"><h2 class="dx-h2">Routes</h2><span>all through the private bridge</span></div>
            <table class="dx-table br-routes">
              <thead><tr><th>Asset</th><th class="hide-s">Through</th><th>When</th></tr></thead>
              <tbody>
                <tr v-for="[a, f, w, note] in routesPlanned" :key="a"><td><b>{{ a }}</b><small>{{ note }}</small></td><td class="hide-s">{{ f }}</td><td>{{ w }}</td></tr>
              </tbody>
            </table>
          </section>
        </div>

        <section class="dx-sec">
          <div class="dx-sec-h"><h2 class="dx-h2">Done so far</h2></div>
          <dl class="br-done">
            <div><dt>Bridge on OysBio Chain</dt><dd>The bridge's own contracts (Hyperlane 12.3.0) are live on the mainnet since 30 November 2026: every message needs the signatures of both OysBio bridge validators.</dd></div>
            <div><dt>Testnet</dt><dd>The bridge and the private bridge run on the testnet with Sepolia: dex.oys.bio/testnet/bridge and app.oys.bio/testnet/private.</dd></div>
            <div><dt>Network upgrade</dt><dd>OysBio Chain runs the EVM extension the standard bridge contracts need (live on mainnet since block 57,000).</dd></div>
            <div><dt>Still to do</dt><dd>The bridge contracts on Base, then the private pool of bridged ETH and the routers. The contracts have had internal review only; an independent audit and independent validators come later.</dd></div>
          </dl>
        </section>

        <section v-if="isTestnet()" class="dx-sec br-test">
          <p>On the testnet, test stand-ins for USDC, USDT, ETH, BNB, SOL and BTC come free from the <RouterLink to="/faucet">faucet</RouterLink>. They have no value and are not bridged; use them to try <RouterLink to="/swap">Swap</RouterLink> and <RouterLink to="/liquidity">Liquidity</RouterLink>.</p>
        </section>
        <section v-else class="dx-sec br-test">
          <p>Fees on OysBio Chain are paid in {{ S }}. Until the bridge opens, {{ S }} is the only asset with official backing on the mainnet.</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.br-status { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 16px; align-items: start; max-width: 820px; padding: 4px 0 34px; }
.br-dot { width: 10px; height: 10px; margin-top: 13px; border-radius: 50%; background: var(--warn); }
.br-status h2 { margin: 0; font: 600 30px/1.15 var(--display); letter-spacing: -0.03em; }
.br-status p { margin: 10px 0 0; color: var(--text-2); font-size: 15px; line-height: 1.65; }
.br-go { display: inline-flex; margin-top: 18px; }
.xc { margin-bottom: 40px; }
.xc-tabs { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 4px; margin: 0 0 14px; border-radius: 14px; background: var(--surface-2); }
.xc-tabs button { height: 38px; border: 0; border-radius: 10px; background: none; color: var(--text-2); font: 600 14px var(--font); cursor: pointer; }
.xc-tabs button.on { background: var(--surface); color: var(--text); box-shadow: var(--shadow-sm); }
.xc-via { font-weight: 500; color: var(--text-3); font-size: 12px; }
.xc-to { display: flex; align-items: baseline; gap: 8px; margin-top: 12px; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--bg); font-size: 13px; color: var(--text-2); }
.xc-to b { color: var(--text); font-weight: 600; }
.xc-to .st-link { margin-left: auto; }
.xc-lab { display: flex; justify-content: space-between; gap: 8px; }
.xc-refund { margin: 8px 2px 0 !important; }
.xc-pay { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 12px; align-items: start; }
.xc-qr { display: block; width: 112px; height: 112px; padding: 4px; border-radius: 10px; background: #fff; border: 1px solid var(--border); }
.xc-qr :deep(svg) { display: block; width: 100%; height: 100%; }
.xc-pay > div { display: grid; gap: 8px; min-width: 0; }
.xc-paybtn { justify-self: start; }
.rt { margin-top: 14px; margin-bottom: 2px; display: grid; gap: 8px; }
.rt-h { display: flex; align-items: baseline; gap: 10px; margin: 0 2px; font-size: 13px; }
.rt-h b { font: 600 14px var(--font); }
.rt-h span { color: var(--text-3); }
.rt-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; align-items: baseline; width: 100%; padding: 12px 14px; border: 1px solid var(--border); border-radius: 14px; background: var(--bg); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.rt-row:hover:not([disabled]) { border-color: var(--border-strong); }
.rt-row.on { border-color: var(--brand); box-shadow: 0 0 0 1px var(--brand) inset; }
.rt-row.off { opacity: .62; cursor: default; }
.rt-name { display: inline-flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.rt-name b { font: 600 14.5px var(--font); }
.rt-tag { font-style: normal; font-size: 11.5px; font-weight: 600; padding: 1px 8px; border-radius: 999px; background: var(--surface-2); color: var(--text-2); }
.rt-tag.best { background: var(--brand-soft); color: var(--brand); }
.rt-out { justify-self: end; font-size: 14px; font-weight: 600; }
.rt-meta { grid-column: 1 / -1; display: flex; justify-content: space-between; gap: 12px; color: var(--text-3); font-size: 12.5px; }
.rt-note { grid-column: 1 / -1; color: var(--text-3); font-size: 12px; }
.rt-note.bad { color: var(--warn); }
.rt-err { grid-column: 1 / -1; color: var(--text-3); font-size: 12.5px; overflow-wrap: anywhere; }
.xc-h { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin: 0 2px 12px; }
.xc-h b { font: 600 17px var(--display); letter-spacing: -0.01em; }
.xc-h span { color: var(--text-3); font-size: 12.5px; font-weight: 600; }
.xc-sel { flex: none; max-width: 52%; height: 42px; padding: 0 10px; border-radius: 21px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font: 600 13.5px var(--font); }
.xc-field { display: grid; gap: 6px; margin-top: 12px; font-size: 12.5px; font-weight: 600; color: var(--text-3); }
.xc-field input { height: 44px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font-size: 13.5px; }
.xc-field input:focus { outline: none; border-color: var(--border-strong); }
.xc-note { margin: 12px 2px 0; color: var(--text-3); font-size: 12.5px; line-height: 1.55; }
.xc-side { display: grid; gap: 12px; align-content: start; }
.xc-job { display: grid; gap: 8px; padding: 14px 16px; border: 1px solid var(--border); border-radius: 16px; background: var(--surface); }
.xc-job p { margin: 0; font-size: 13.5px; line-height: 1.55; color: var(--text-2); }
.xc-job-h { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; }
.xc-job-h b { font-size: 14px; }
.xc-pill { flex: none; padding: 2px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: var(--surface-2); color: var(--text-2); }
.xc-pill.ok { background: var(--ok-soft, var(--surface-2)); color: var(--ok, var(--text)); }
.xc-pill.bad { background: var(--warn-soft); color: var(--bad); }
.xc-addr { display: flex; gap: 8px; align-items: center; padding: 10px 12px; border-radius: 12px; background: var(--bg); border: 1px solid var(--border); }
.xc-addr code { flex: 1; min-width: 0; word-break: break-all; font-size: 13px; }
.xc-small { font-size: 12.5px !important; color: var(--text-3) !important; }
.xc-small a { color: var(--brand); font-weight: 600; }
.br-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 32px 48px; }
.br-steps { list-style: none; margin: 0; padding: 0; }
.br-steps li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 16px; padding: 16px 0; border-bottom: 1px solid var(--border); }
.br-steps.compact li { padding: 12px 0; }
.br-steps b { font: 600 16px var(--display); letter-spacing: -0.01em; }
.br-steps p { grid-column: 1; margin: 0; color: var(--text-2); font-size: 14px; line-height: 1.6; }
.br-steps small { grid-column: 2; grid-row: 1; color: var(--text-3); }
.br-routes { table-layout: fixed; }
.br-routes td { white-space: normal; overflow-wrap: anywhere; }
.br-routes th:last-child, .br-routes td:last-child { width: 28%; }
.br-routes td b { display: block; font-weight: 600; }
.br-routes td small { display: block; margin-top: 2px; color: var(--text-3); font-size: 12.5px; }
.br-done { margin: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px 36px; padding-top: 18px; }
.br-done dt { font: 600 14px var(--font); }
.br-done dd { margin: 6px 0 0; color: var(--text-2); font-size: 14px; line-height: 1.6; }
.br-test p { margin: 0; padding: 16px 0 0; border-top: 1px solid var(--border-strong); color: var(--text-2); font-size: 14px; line-height: 1.6; max-width: 820px; }
.br-test a { color: var(--brand); font-weight: 600; }

.br-open { display: grid; grid-template-columns: minmax(0, 480px) minmax(0, 1fr); gap: 32px 56px; align-items: start; }
.br-ticket { display: grid; grid-template-columns: minmax(0, 1fr); padding: 18px; border: 1px solid var(--border); border-radius: 22px; background: var(--surface); box-shadow: var(--shadow-sm); }
.st-leg { padding: 16px 18px 18px; border: 1px solid var(--border); border-radius: 16px; background: var(--bg); }
.st-leg:focus-within { border-color: var(--border-strong); }
.st-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 12.5px; color: var(--text-3); font-weight: 600; }
.st-bal { display: inline-flex; gap: 6px; align-items: baseline; font-weight: 500; }
.st-bal b { color: var(--text-2); font-weight: 500; }
.st-link { border: 0; background: none; padding: 0; color: var(--brand); font: 600 12.5px var(--font); cursor: pointer; }
.st-bal .st-link { padding: 8px 6px; margin: -8px -6px; }
.st-link.plain { color: var(--text); font-weight: 500; font-size: 13px; text-decoration: underline dotted; text-underline-offset: 3px; }
.st-in { display: flex; align-items: center; gap: 12px; margin-top: 8px; }
.st-in input { flex: 1; min-width: 0; border: 0; background: none; outline: none; padding: 0; color: var(--text); font: 600 34px/1.15 var(--display); letter-spacing: -0.04em; font-variant-numeric: tabular-nums; }
.st-in input[readonly] { color: var(--text-2); }
.st-in input::placeholder { color: var(--text-3); opacity: .5; }
.st-tok { display: inline-flex; align-items: center; gap: 8px; flex: none; height: 42px; padding: 0 12px 0 8px; border-radius: 21px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; }
.st-tok:hover:not([disabled]):not(.fixed) { border-color: var(--border-strong); }
.st-tok.fixed { padding: 0 14px; cursor: default; }
.st-tok[disabled] { opacity: .6; cursor: progress; }
.st-tok b { font: 600 15px var(--font); }
.st-mid { display: grid; place-items: center; height: 10px; position: relative; z-index: 1; }
.st-flip { width: 38px; height: 38px; display: grid; place-items: center; border-radius: 12px; border: 4px solid var(--surface); background: var(--surface-2); color: var(--text-2); font-size: 17px; cursor: pointer; }
.st-flip:hover { color: var(--text); background: var(--border); }
.br-route { margin-top: 14px; padding: 14px 16px; border: 1px solid var(--border); border-radius: 16px; background: var(--bg); display: grid; gap: 10px; }
.br-route-h { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; font-size: 13px; }
.br-route-h b { font: 600 14px var(--font); }
.br-route-h span { color: var(--text-3); }
.br-route-h em { margin-left: auto; font-style: normal; font-size: 12px; font-weight: 600; color: var(--brand); padding: 2px 9px; border-radius: 999px; background: var(--brand-soft); }
.br-legs { list-style: none; margin: 0; padding: 0; display: grid; gap: 0; position: relative; }
.br-legs li { position: relative; display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 2px 12px; padding: 8px 0 8px; }
.br-legs li + li { border-top: 1px dashed var(--border); }
.br-leg-k { grid-row: span 2; align-self: start; justify-self: start; margin-top: 1px; padding: 2px 8px; border-radius: 7px; background: var(--surface-2); color: var(--text-2); font: 600 11.5px var(--font); letter-spacing: .02em; text-transform: uppercase; }
.br-legs li.swap .br-leg-k { background: var(--brand-soft); color: var(--brand); }
.br-leg-v { font-size: 13.5px; color: var(--text); overflow-wrap: anywhere; }
.br-legs small { color: var(--text-3); font-size: 12px; line-height: 1.45; }
.br-alt { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.br-alt button { width: 100%; display: flex; justify-content: space-between; gap: 12px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); color: var(--text-2); font: 500 12.5px var(--font); cursor: pointer; text-align: left; }
.br-alt button.on { border-color: var(--brand); color: var(--text); }
.br-alt b { color: var(--text); font-weight: 600; white-space: nowrap; }
.st-facts { margin: 16px 2px 0; display: grid; gap: 8px; font-size: 13px; }
.st-facts div { display: grid; grid-template-columns: 120px minmax(0, 1fr); gap: 12px; }
.st-facts dt { color: var(--text-3); }
.st-facts dd { margin: 0; color: var(--text); }
.st-facts dd.warn { color: var(--warn); }
.st-facts dd.bad { color: var(--bad); font-weight: 600; }
.st-facts small { color: var(--text-3); }
.st-slip { display: grid; gap: 10px; margin-top: 12px; padding: 12px 14px; border-radius: 12px; background: var(--surface-2); font-size: 12.5px; color: var(--text-2); }
.st-slip div { display: flex; gap: 8px; flex-wrap: wrap; }
.st-slip-in { width: 96px; height: 30px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font: 500 12.5px var(--font); }
.st-warn { margin: 12px 2px 0; padding: 10px 12px; border-radius: 10px; background: var(--warn-soft); color: var(--text-2); font-size: 12.5px; line-height: 1.5; }
.st-warn.bad { background: var(--bad-soft, var(--warn-soft)); color: var(--bad); font-weight: 600; }
.st-warn a { color: var(--brand); font-weight: 600; }
.st-go { width: 100%; height: 52px; margin-top: 16px; font-size: 15.5px; }
.st-msg { margin: 12px 2px 0; color: var(--text-2); font-size: 13.5px; line-height: 1.55; }
.br-job { margin-top: 16px; padding: 14px 16px; border-radius: 14px; background: var(--surface-2); font-size: 13.5px; }
.br-job.failed { opacity: .75; }
.br-job ol { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 8px; }
.br-job li { position: relative; padding-left: 22px; color: var(--text-3); }
.br-job li::before { content: ''; position: absolute; left: 2px; top: 5px; width: 9px; height: 9px; border-radius: 50%; border: 2px solid var(--border-strong); }
.br-job li.on { color: var(--text); }
.br-job li.on::before { border-color: var(--ok); background: var(--ok); }
.br-job li small { margin-left: 8px; color: var(--text-3); }
.br-job a { color: var(--brand); font-weight: 600; }
.br-job > .btn { margin-top: 12px; }
.br-finish { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); display: grid; gap: 10px; }
.br-finish p { margin: 0; color: var(--text-2); line-height: 1.5; }
.br-finish div { display: flex; gap: 8px; flex-wrap: wrap; }
.br-slow { margin: 10px 0 0; color: var(--warn); }
.br-back { margin: 0 0 18px; display: grid; gap: 0; }
.br-back div { display: flex; justify-content: space-between; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--border); font-size: 14px; }
.br-back dt { color: var(--text-2); }
.br-back dd { margin: 0; }
.br-pill { display: inline-block; padding: 2px 10px; border-radius: 999px; background: var(--surface-2); font-size: 12.5px; font-weight: 600; }
.br-pill.ok { background: var(--ok-soft, var(--surface-2)); color: var(--ok); }
.br-pill.warn { background: var(--warn-soft, var(--surface-2)); color: var(--warn); }
.br-pill.bad { background: var(--bad-soft, var(--surface-2)); color: var(--bad); }
.br-smart { margin: 6px 0 18px; padding: 14px 16px; border-radius: 14px; border: 1px solid var(--border); }
.br-smart b { font: 600 15px var(--display); letter-spacing: -0.01em; }
.br-smart p { margin: 6px 0 0; color: var(--text-2); font-size: 13.5px; line-height: 1.6; }
.br-smart a { color: var(--brand); font-weight: 600; }
.br-wait { color: var(--warn); }
.br-recent a { color: var(--ok); font-weight: 600; }
.tbl-scroll { overflow-x: auto; }
@media (max-width: 960px) {
  .br-open { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 860px) {
  .br-grid, .br-done { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 520px) {
  .br-ticket { padding: 12px; border-radius: 18px; }
  .st-leg { padding: 14px 14px 16px; }
  .st-in input { font-size: 28px; }
  .st-facts div { grid-template-columns: 104px minmax(0, 1fr); }
  .br-legs li { grid-template-columns: 56px minmax(0, 1fr); }
}
</style>
