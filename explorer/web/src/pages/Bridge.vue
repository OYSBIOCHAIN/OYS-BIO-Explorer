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
import { encodeFunctionData, decodeEventLog, decodeFunctionResult, parseAbi, pad, formatUnits, parseEther, toEventSelector, zeroAddress, isAddress } from 'viem';
import { PageHead } from '../components/Ui.js';
import BridgeScene from '../components/BridgeScene.vue';
import TokenIcon from '../components/TokenIcon.vue';
import TokenPicker from '../components/TokenPicker.vue';
import Icon from '../components/Icon.vue';
import { api } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, sendTransaction, sendOnChain, callOnChain, estimateWithMargin, waitForReceipt, ensureChain, walletError, rpcCall, network as listedNetwork } from '../lib/wallet.js';
import { ROUTER_NAMES, standardPins, routersFor, QUOTE, fromIntents, openRouters, rank, approveData, allowanceData, routeStatus, trackUrl, addressHex, usdPrices, S_TERMINAL } from '../lib/smart-bridge.js';
import { isTestnet, sym, store, loadStats } from '../lib/store.js';
import { ago, short } from '../lib/format.js';
import { explorerHref } from '../lib/net.js';
import { once } from '../lib/once.js';
import { dex, NATIVE, loadDex, loadAccount, tokenOf, symbolOf, toUnits, num, percent, prefs, setSlippage, executeSwap, confirmRoute, approveIfNeeded, isListed } from '../lib/dex.js';
import { trustedBySymbol, slippageFromPercent, routePairs } from '../lib/dex-guard.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { planRoutes, assess, MAX_IMPACT, WARN_IMPACT } from '../lib/route-core.js';
import { loadXchain, estimateX, requestXQuote, xStatus, xchainPinMismatch, verifyXQuote, XTERMINAL } from '../lib/xchain-client.js';
import { PINS, bridgeMismatch, pinnedBridge } from '../lib/pins.js';
import { afterReceipt, mergeJobs, reviveLegacy, resolveFromIndex, firstStepText, unconfirmedNote, nativeFeeOf, feeToSend } from '../lib/bridge-job.js';
import qrcode from 'qrcode-generator';
import '../styles/dexdesk.css';
import { copy } from '../lib/store.js';

const ROUTER = parseAbi([
  'function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) payable returns (bytes32)',
  'function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) view returns ((address token, uint256 amount)[])',
]);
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
const nowTick = ref(Date.now());
let timer = null;
let poll = null;

const S = computed(() => (info.value && info.value.symbol) || sym());
// The routers, the swap bridge, the other chain (id, RPC, explorer) and the fee limit are the ones built into this page
// (lib/pins.js HYPERLANE), never only what /api/bridge says. The chain id of the page's network comes from the host's own list
// (wallet.js network()); a server that names anything else closes the form.
const homeChainId = ref(0);
const bridgeBad = ref('');
const pinned = computed(() => (info.value && info.value.enabled && homeChainId.value && !bridgeBad.value ? pinnedBridge(homeChainId.value, info.value) : null));
const open = computed(() => !!pinned.value);
const route = computed(() => (open.value ? pinned.value.route : null));
const R = computed(() => (open.value ? pinned.value.remote : null));
// an account with contract code (a smart contract wallet) may not exist at the same address on the other chain
const walletIsContract = ref(false);
// null when the code of the account could not be read (twice); the transfer then asks the visitor to confirm
const walletCodeRead = ref(true);
const isContractCode = (code) => typeof code === 'string' && code !== '0x' && code !== '0x0' && !/^0xef0100[0-9a-f]{40}$/i.test(code);
async function checkWalletCode() {
  const a = wallet.account;
  if (!a) { walletIsContract.value = false; walletCodeRead.value = true; return; }
  let code = await rpcCall('eth_getCode', [a, 'latest']).catch(() => null);
  if (typeof code !== 'string') code = await rpcCall('eth_getCode', [a, 'latest']).catch(() => null);
  if (wallet.account !== a) return;
  walletCodeRead.value = typeof code === 'string';
  walletIsContract.value = isContractCode(code);
}
const bridged = computed(() => (route.value ? route.value.local : ''));
const dexOn = computed(() => !!(dex.info && dex.info.enabled));
// the OysBio side of the transfer: the bridged token unless the visitor picked another one
const local = computed(() => tokenLocal.value || bridged.value);
const tokenInfo = (a) => tokenOf(a) || (a === bridged.value && route.value ? { address: a, symbol: route.value.symbol, name: route.value.name, decimals: route.value.decimals || 18 } : { address: a, symbol: '???', decimals: 18 });
const localTok = computed(() => tokenInfo(local.value));
// a token the visitor picked that is neither the bridged one nor on the OysBio list: named with its address
const localUnlisted = computed(() => !!local.value && local.value !== bridged.value && dexOn.value && !isListed(local.value));
const fromName = computed(() => (dir.value === 'in' ? R.value.name : 'OysBio testnet'));
const toName = computed(() => (dir.value === 'in' ? 'OysBio testnet' : R.value.name));
const fromSym = computed(() => (dir.value === 'in' ? route.value.remoteSymbol : localTok.value.symbol));
const toSym = computed(() => (dir.value === 'in' ? localTok.value.symbol : route.value.remoteSymbol));
const fromDec = computed(() => (dir.value === 'in' ? 18 : localTok.value.decimals));
const toDec = computed(() => (dir.value === 'in' ? localTok.value.decimals : 18));
const amountUnits = computed(() => toUnits(amount.value, fromDec.value));
// a fee the bridge contract named above the server's (cached) one is shown from then on
const feeUp = ref({ in: 0n, out: 0n });
const fee = computed(() => {
  const s = route.value && route.value.fee ? BigInt(route.value.fee[dir.value] || 0) : 0n;
  const u = feeUp.value[dir.value] || 0n;
  return u > s ? u : s;
});
// the fee sent is the one the bridge contract names now, read just before signing (the Merkle tree hook refuses any coin above
// it); above the fee shown or the pinned cap, nothing is sent (lib/bridge-job.js feeToSend)
async function freshFee(side, to, amountForQuote) {
  const r = route.value;
  const data = encodeFunctionData({ abi: ROUTER, functionName: 'quoteTransferRemote', args: [side === 'in' ? info.value.chainId : R.value.chainId, to, amountForQuote] });
  let hex;
  if (side === 'in') hex = await callOnChain(R.value, { to: r.remote, data });
  else { await ensureChain(); hex = await rpcCall('eth_call', [{ to: r.local, data }, 'latest']); }
  const quotes = decodeFunctionResult({ abi: ROUTER, functionName: 'quoteTransferRemote', data: hex });
  const fresh = nativeFeeOf(quotes, amountForQuote, side === 'in' && r.kind === 'native');
  const res = feeToSend({ fresh, shown: fee.value, max: pinned.value.maxFee[side] });
  if (res.error) {
    if (res.fee != null) feeUp.value = { ...feeUp.value, [side]: res.fee };
    throw new Error(res.error);
  }
  return res.fee;
}
const balance = computed(() => {
  if (!wallet.account || !open.value) return null;
  if (dir.value === 'in') return acct.value && acct.value.remote && acct.value.remote.native != null ? parseEther(String(acct.value.remote.native)) : null;
  if (dexOn.value && dex.loadedFor === wallet.account && dex.balances[local.value] != null) return BigInt(dex.balances[local.value]);
  if (local.value === bridged.value && acct.value && acct.value.local && acct.value.local[route.value.symbol] != null) return parseEther(String(acct.value.local[route.value.symbol]));
  return null;
});

// the pools a transfer may go through on its way to or from `token`: as on the Swap page, a middle hop only through tokens
// the OysBio list names. A route through other tokens is never chosen here; the Swap page offers it by name.
const poolsFor = (token) => routePairs(dex.info.pairs, bridged.value, token === NATIVE ? dex.info.woys : token, tokenOf, dex.info.woys);
const planned = computed(() => {
  if (!open.value) return { plans: [], error: null };
  return planRoutes({
    dir: dir.value, from: dir.value === 'in' ? NATIVE : local.value, to: dir.value === 'in' ? local.value : NATIVE, amount: amountUnits.value,
    route: route.value, pairs: dexOn.value ? poolsFor(local.value) : [], woys: dexOn.value ? dex.info.woys : '', slippageBps: prefs.slippageBps,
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
  if (leg.type === 'bridge') return 'Hyperlane, one to one';
  const pools = leg.path.length - 1;
  const via = leg.path.map(symOf).join(' → ');
  if (dir.value === 'in') return `via ${via}, ${percent(0.003 * pools)} pool fee, priced again on arrival`;
  return `via ${via}, ${percent(0.003 * pools)} pool fee`;
}
const impactText = computed(() => (!plan.value || plan.value.impact < 0.0001 ? '< 0.01%' : percent(plan.value.impact)));
const healthLabel = (h) => (!h ? '—' : { ok: 'Open', low: 'Open, relayer gas low', slow: 'Slow', down: 'Paused', unknown: 'Not readable' }[h.state] || h.state);

async function load() {
  try {
    const got = await api('/bridge');
    if (got && got.enabled && !homeChainId.value) homeChainId.value = Number((await listedNetwork()).chainId) || 0;
    const bad = got && got.enabled ? bridgeMismatch(homeChainId.value, got) : null;
    bridgeBad.value = bad || '';
    info.value = got;
    loadError.value = bad || '';
  } catch (e) {
    if (!info.value) loadError.value = e.message;
  }
}
async function loadAcct() {
  if (!wallet.account || !open.value) { acct.value = null; return; }
  acct.value = await api(`/bridge/account/${wallet.account}`).catch(() => acct.value);
  await loadAccount().catch(() => {});
  settleUnconfirmed();
}
// ?token=tUSDC&dir=out opens the form on that token and direction
function fromQuery() {
  if (!dexOn.value || !open.value) return;
  const t = String(q.query.token || '').toLowerCase();
  // an address may name any token; a symbol only a token on the OysBio list
  const hit = t && (dex.info.tokens.find((x) => x.address === t) || trustedBySymbol(dex.info.tokens, t, dex.info.woys));
  if (hit) tokenLocal.value = hit.address;
  if (q.query.dir === 'out' || q.query.dir === 'in') dir.value = q.query.dir;
}

// ---- transfers kept in this browser ----
const jobsKey = () => `oys_bridge_jobs_${info.value ? info.value.chainId : 0}_${wallet.account || ''}`;
const KINDS = ['bridge', 'bridge-swap', 'swap-bridge'];
const needsAttention = (j) => !j.failed && (!j.delivered || (j.kind === 'bridge-swap' && j.swap && ['waiting', 'ready', 'busy'].includes(j.swap.state)));
function saveJobs() {
  if (!wallet.account || !info.value) return;
  try { localStorage.setItem(jobsKey(), JSON.stringify(mergeJobs(localStorage.getItem(jobsKey()), jobs.value, { id: 'key', open: needsAttention, max: 6 }))); } catch {}
}
function loadJobs() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(jobsKey()) || '[]'); } catch {}
  jobs.value = (Array.isArray(list) ? list : []).filter((j) => j && typeof j.key === 'string' && KINDS.includes(j.kind) && (j.dir === 'in' || j.dir === 'out') && /^0x[0-9a-f]{64}$/i.test(j.hash || ''))
    .map((j) => (j.swap && j.swap.state === 'busy' ? { ...j, swap: { ...j.swap, state: 'ready' } } : j)).map(reviveLegacy);
  follow();
  settleUnconfirmed();
}
watch(jobs, saveJobs, { deep: true });
const update = (key, patch) => { jobs.value = jobs.value.map((j) => (j.key === key ? { ...j, ...patch } : j)); };
// the newest transfer, and older ones that still need something (delivery or the swap after arrival)
const shownJobs = computed(() => jobs.value.filter((j, i) => i === 0 || needsAttention(j)).slice(0, 3));

// ---- the private bridge between other chains (mainnet, Intents 1Click; not into or out of OysBio Chain yet) ----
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
// an amount to pay is shown with every decimal: a rounded one would leave the deposit incomplete
const xExact = (v, a) => (v == null || !a ? '—' : formatUnits(BigInt(v), a.decimals));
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
// Seamless: from
// an EVM chain with a connected wallet, one press gets the quote, checks it and asks the wallet to pay; refunds go back to that
// wallet. Without a wallet, or from Solana, TRON or Dogecoin, the deposit address is shown with a QR code.
const evmOrigin = computed(() => !!(xFrom.value && xFrom.value.evm));
// an address typed for another destination is cleared when the destination changes to a chain it does not fit
const fitsTo = (a, t) => !!t && (t.evm ? isAddress(a) : t.id === 'doge' ? /^D[1-9A-HJ-NP-Za-km-z]{33}$/.test(a) : (addressHex(a) || '').length === (t.id === 'tron-usdt' ? 40 : 64));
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
const xStored = () => { try { return localStorage.getItem(xKey); } catch { return null; } };
function xSave() { try { localStorage.setItem(xKey, JSON.stringify(mergeJobs(localStorage.getItem(xKey), xJobs.value, { id: 'depositAddress', open: (j) => !xDone(j), max: 10, keep: ['payTx'] }))); } catch {} }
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
// Paid from the wallet at once, so the signed quote may not sit far below the figure on the page. It becomes that figure when it does:
// nothing is paid, and the next press accepts it.
function priceMoved(v, shown, show) {
  if (!autoPay.value || (shown != null && BigInt(v.amountOut) * 100n >= BigInt(shown) * 98n)) return;
  show(v);
  throw new Error(`${shown == null ? 'This quote' : 'The price moved: it now'} delivers about ${xFmt(v.amountOut, xTo.value)} ${xTo.value.symbol}. Nothing was sent; press again to accept it.`);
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
    xBusy.value = 'Checking the signed quote…';
    // the quote as Intents signed it (its key is built into this page), not as the server describes it
    const v = verifyXQuote(q.signed, xi.value.chainId, want);
    priceMoved(v, xEst.value && xEst.value.amountOut, (y) => { xEst.value = { ...xEst.value, amountOut: y.amountOut, minAmountOut: y.minAmountOut, lossBps: y.lossBps }; });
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
    // another tab may have paid it: what is stored says so
    const paid = mergeJobs(xStored(), [j], { id: 'depositAddress', open: () => false, max: 1, keep: ['payTx'] })[0].payTx;
    if (paid) {
      xUpdate(j.depositAddress, { payTx: paid });
      throw new Error('This transfer was already paid from your wallet. Nothing more was sent.');
    }
    if (j.endsAt <= Date.now()) throw new Error('The time to pay this quote is over. Nothing was sent; ask for a new one.');
    const me = wallet.account || (await connect()); // the account at the click pays, or nothing is sent
    xBusy.value = `Confirm in your wallet (on ${a.chain})`;
    const chain = { chainId: a.chainId, name: a.chain, symbol: a.chainId === 56 ? 'BNB' : 'ETH', walletRpc: a.walletRpc, explorer: a.explorer };
    // the token contract comes from this page's pins, not from the server
    const token = (PINS[xi.value.chainId].xchain.tokens || {})[a.id];
    const hash = token
      ? await sendOnChain(chain, { to: token, data: encodeFunctionData({ abi: TRANSFER, functionName: 'transfer', args: [j.depositAddress, BigInt(j.amount)] }), gas: 'estimate', expect: me })
      : await sendOnChain(chain, { to: j.depositAddress, value: BigInt(j.amount), gas: 'estimate', expect: me });
    xUpdate(j.depositAddress, { payTx: hash });
    xMsg.value = 'Sent. Follow it under Your transfers; it is delivered once the payment is confirmed.';
  } catch (e) {
    const t = String(e && e.message);
    const why = /Unrecognized|not supported|unsupported|did not switch|4200|4902/i.test(t) ? `Your wallet cannot use ${a.chain}. Use one that supports it, such as MetaMask or OysBio Wallet.` : walletError(e);
    xMsg.value = auto ? `${why} The deposit address stays open under Your transfers: pay it from there, or from any wallet or exchange.` : why;
  } finally {
    xBusy.value = '';
  }
}
const X_STATE = { PENDING_DEPOSIT: 'Waiting for your payment', KNOWN_DEPOSIT_TX: 'Payment seen', PROCESSING: 'Swapping', INCOMPLETE_DEPOSIT: 'Less than the amount arrived', SUCCESS: 'Delivered', REFUNDED: 'Refunded', FAILED: 'Failed' };

// ---- the standard bridge: a smart router (lib/smart-bridge.js) ----
// Relay, Across, deBridge and Intents are asked at once; each route shows what arrives, what it costs and how long
// it takes, and the user picks one. The private bridge (Intents, confidential) stays the other mode (xMode, declared
// with the form above).
const sp = computed(() => (xOn.value ? standardPins(xi.value.chainId) : null));
const sOpen = computed(() => (sp.value && xi.value.standard && Array.isArray(xi.value.standard.routers) ? openRouters(xi.value.standard.routers) : []));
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
// the connected wallet as the recipient (EVM destinations) and the refund address (EVM origins), unless typed (not when the
// connected account is a smart contract wallet, which may not exist on the other chain: then the recipient is typed, and a
// warning says why)
watch(() => [wallet.account, x.value.to, x.value.from, xMode.value, walletIsContract.value], () => {
  if (!wallet.account || !isStd.value) return;
  if (walletIsContract.value && x.value.recipient === wallet.account) x.value.recipient = '';
  if (xTo.value && xTo.value.evm && !x.value.recipient && !walletIsContract.value) x.value.recipient = wallet.account;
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
    const prices = api('/prices').then(usdPrices, () => null);
    const got = await Promise.all(list.map((r) => (r === 'intents'
      ? estimateX(from, to, amount, false).then((e) => (e.error ? { router: r, error: e.error } : fromIntents(e)))
      : QUOTE[r]({ sp: sp.value, from, to, amount })
    ).catch((e) => ({ router: r, error: e.message }))));
    if (`${x.value.from}:${x.value.to}:${xUnits.value}` !== want) return;
    const ranked = rank(got, sp.value.maxLossBps, { usd: await prices });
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
  if (sRoute.value.router === 'intents') {
    if (evmOrigin.value && !wallet.account && hasWallet()) return { ok: true, label: 'Connect wallet' };
    if (!refundOf()) return { ok: false, label: `Enter your refund address on ${xFrom.value.chain}` };
    return { ok: true, label: autoPay.value ? `Bridge with ${name}` : `Get the deposit address (${name})` };
  }
  if (!hasWallet()) return { ok: false, label: 'Install a wallet to bridge' };
  if (!wallet.account) return { ok: true, label: 'Connect wallet' };
  return { ok: true, label: `Bridge with ${name}` };
});
const sKey = 'oys_smart_jobs';
function sSave() { try { localStorage.setItem(sKey, JSON.stringify(mergeJobs(localStorage.getItem(sKey), sJobs.value, { id: 'hash', open: (j) => !S_TERMINAL.includes(j.state), max: 10 }))); } catch {} }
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
  if (!recipient || (!wallet.account && (r.router !== 'intents' || evmOrigin.value))) {
    try { await connect(); } catch (e) { xMsg.value = walletError(e); }
    return;
  }
  if (recipient.length > 128 || !fitsTo(recipient, xTo.value)) {
    xMsg.value = `This is not an address on ${xTo.value.chain}${xTo.value.addressHint ? ` (${xTo.value.addressHint})` : ''}, or it has a typing error. Copy it again from the source.`;
    return;
  }
  if (r.router === 'intents') {
    // the deposit-address flow of the private bridge, without the confidential setting; paid from the wallet when it can
    const refundTo = refundOf();
    const want = { from: x.value.from, to: x.value.to, amount: xUnits.value.toString(), recipient, refundTo, private: false };
    let job = null;
    try {
      xBusy.value = 'Getting a deposit address…';
      const qq = await requestXQuote(want);
      xBusy.value = 'Checking the signed quote…';
      const v = verifyXQuote(qq.signed, xi.value.chainId, want);
      priceMoved(v, r.amountOut, (y) => { sRoutes.value = sRoutes.value.map((z) => (z.router === 'intents' ? { ...z, amountOut: y.amountOut, minOut: y.minAmountOut } : z)); });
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
  const me = wallet.account; // the quote is for this account: another one is refused
  let job = null;
  try {
    xBusy.value = `Getting a firm quote from ${ROUTER_NAMES[r.router]}…`;
    // a firm quote for this wallet and this recipient, checked against what was asked (lib/smart-bridge.js)
    const usd = usdPrices(await api('/prices').catch(() => null));
    const f = await QUOTE[r.router]({ sp: sp.value, from: x.value.from, to: x.value.to, amount, sender: me, recipient, usd });
    // priced like the others (deBridge's fixed fee in the coin needs another router's coin price)
    const [checked] = rank([f, ...sRoutes.value.filter((y) => y.router !== r.router && !y.error).map((y) => ({ ...y }))], sp.value.maxLossBps, { usd }).filter((y) => y === f);
    // a fixed fee that cannot be priced now is no route (rank() marks it)
    if (checked.error) throw new Error(`${ROUTER_NAMES[r.router]}: ${checked.error}. Nothing was sent; choose another route.`);
    if (checked.tooCostly) throw new Error(`This route now costs more than ${sp.value.maxLossBps / 100}% of the amount. Nothing was sent; choose another route or send more.`);
    if (BigInt(f.amountOut) * 100n < BigInt(r.amountOut) * 98n) {
      sRoutes.value = sRoutes.value.map((y) => (y.router === r.router ? { ...y, ...f } : y));
      throw new Error(`The price moved: ${ROUTER_NAMES[r.router]} now delivers about ${xFmt(f.amountOut, xTo.value)} ${xTo.value.symbol}. Nothing was sent; press again to accept it.`);
    }
    const p = f.plan;
    if (p.approve) {
      xBusy.value = `Checking your ${a.symbol} allowance on ${a.chain}…`;
      const have = BigInt(await callOnChain(chain, { to: p.approve.token, data: allowanceData(me, p.approve.spender) }));
      if (have < BigInt(p.approve.amount)) {
        // USDT on Ethereum refuses a new allowance over one that is not zero
        if (have > 0n) {
          xBusy.value = `Reset the ${a.symbol} allowance in your wallet`;
          const h0 = await sendOnChain(chain, { to: p.approve.token, data: approveData(p.approve.spender, 0n), gas: 'estimate', expect: me });
          const rc0 = await waitForReceipt(h0, { timeoutMs: 240000, viaWallet: true, rpcUrl: chain.walletRpc });
          if (!rc0 || rc0.status !== '0x1') throw new Error('Resetting the allowance did not go through. Nothing was bridged.');
        }
        xBusy.value = `Approve exactly ${xFmt(amount, a)} ${a.symbol} in your wallet`;
        const h1 = await sendOnChain(chain, { to: p.approve.token, data: approveData(p.approve.spender, p.approve.amount), gas: 'estimate', expect: me });
        const rc1 = await waitForReceipt(h1, { timeoutMs: 240000, viaWallet: true, rpcUrl: chain.walletRpc });
        if (!rc1 || rc1.status !== '0x1') throw new Error('The approval did not go through. Nothing was bridged.');
      }
    }
    xBusy.value = `Confirm in your wallet (on ${a.chain})`;
    const hash = await sendOnChain(chain, { to: p.tx.to, data: p.tx.data, value: BigInt(p.tx.value), gas: 'estimate', expect: me });
    job = { router: r.router, hash, chainId: a.chainId, track: f.track, from: x.value.from, to: x.value.to, amount, amountOut: f.amountOut, minOut: f.minOut, recipient, created: Date.now(), state: 'run', label: 'Sent', outTx: null };
    sJobs.value = [job, ...sJobs.value].slice(0, 10);
    sSave();
    x.value = { ...x.value, amount: '' };
    xBusy.value = 'Waiting for the transaction';
    xMsg.value = 'Sent. Follow it under Your transfers.';
    const rc = await waitForReceipt(hash, { timeoutMs: 240000, viaWallet: true, rpcUrl: chain.walletRpc });
    if (rc && rc.status !== '0x1') { sUpdate(hash, { state: 'failed', label: 'The transaction failed on the origin chain; nothing left your wallet but the fee' }); xMsg.value = ''; }
    else sFollow();
  } catch (e) {
    const t = String(e && e.message);
    xMsg.value = /Unrecognized|not supported|unsupported|did not switch|4200|4902/i.test(t) ? `Your wallet cannot use ${a.chain}. Use one that supports it, such as MetaMask or OysBio Wallet.`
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
  checkWalletCode();
  loadJobs();
  if (!isTestnet()) {
    xi.value = (await loadXchain().catch(() => null)) || { enabled: false };
    xLoad();
    xFollow();
    sLoad();
    sFollow();
  }
  timer = everySeen(async () => { nowTick.value = Date.now(); await load(); await loadDex().catch(() => {}); await loadAcct(); }, 20000);
});
onBeforeUnmount(() => { clearSeen(timer); clearInterval(poll); clearInterval(xPoll); clearTimeout(xTimer); clearInterval(sPoll); clearTimeout(sTimer); clearInterval(sRefresh); });
// the transfers of the account now connected, before anything else can save the list under its key
watch(() => wallet.account, () => { loadJobs(); loadAcct(); checkWalletCode(); });

const action = computed(() => {
  if (!hasWallet()) return { ok: false, label: 'Install a wallet to bridge' };
  if (!wallet.account) return { ok: true, label: 'Connect wallet' };
  if (walletIsContract.value) return { ok: false, label: 'Connect a regular account' };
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
// 0.01% to 15% in whole basis points; anything else leaves the tolerance as it was and clears the field
function customSlip() {
  const r = slippageFromPercent(slipText.value);
  if (r.bps) setSlippage(r.bps);
  else slipText.value = '';
}

// Swap into the bridged token and bridge it: one transaction through the swap bridge, or two without it.
async function swapThenBridge(p, a, to, me) {
  const r = route.value;
  const leg = p.legs[0];
  const native = local.value === NATIVE;
  // the router's own numbers just before signing: the pools may have moved since the page priced them
  const fresh = await confirmRoute({ path: leg.path, amounts: leg.amounts }, false);
  if (fresh[fresh.length - 1] < p.minOut) throw new Error('INSUFFICIENT_OUTPUT_AMOUNT');
  if (r.swapBridge) {
    if (!native) await approveIfNeeded(local.value, r.swapBridge, a, (s) => { if (s === 'approve') busy.value = `Approve ${localTok.value.symbol} in your wallet (exact amount)`; }, me);
    busy.value = 'Confirm in your wallet';
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
    const data = encodeFunctionData({ abi: SWAP_BRIDGE, functionName: 'swapAndBridge', args: [native ? zeroAddress : local.value, a, p.minOut, leg.path, R.value.chainId, to, deadline] });
    await ensureChain();
    const f = await freshFee('out', to, p.minOut);
    const value = (native ? a : 0n) + f;
    const gas = await estimateWithMargin({ from: wallet.account, to: r.swapBridge, data, value });
    return sendTransaction({ to: r.swapBridge, data, value, gas, expect: me });
  }
  await loadAccount();
  const before = BigInt(dex.balances[r.local] || 0);
  await executeSwap({ from: local.value, to: r.local, route: { path: leg.path, pools: leg.pools, amounts: leg.amounts }, exactOut: false, slippageBps: prefs.slippageBps, onStep: (s) => { busy.value = s === 'approve' ? `Approve ${localTok.value.symbol} in your wallet` : 'Confirm the swap in your wallet'; } });
  await loadAccount();
  const got = BigInt(dex.balances[r.local] || 0) - before;
  if (got <= 0n) throw new Error(`The swap went through but no ${r.symbol} shows in your wallet yet. Bridge it from here once it does.`);
  busy.value = 'Confirm the bridge transfer in your wallet';
  const f = await freshFee('out', to, got);
  const data = encodeFunctionData({ abi: ROUTER, functionName: 'transferRemote', args: [R.value.chainId, to, got] });
  const gas = await estimateWithMargin({ from: wallet.account, to: r.local, data, value: f });
  return sendTransaction({ to: r.local, data, value: f, gas, expect: me });
}

const go = once(goNow);
async function goNow() {
  msg.value = '';
  if (!wallet.account) {
    try { await connect(); await loadAcct(); loadJobs(); } catch (e) { msg.value = walletError(e); }
    return;
  }
  if (!action.value.ok || !plan.value) return;
  const p = plan.value;
  const a = amountUnits.value;
  const r = route.value;
  const me = wallet.account; // the account this transfer was reviewed with: every step below refuses another one
  const to = pad(me, { size: 32 });
  const job = {
    key: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`, kind: p.kind, atomic: p.atomic, dir: dir.value, amount: amount.value, fromSym: fromSym.value,
    toSym: toSym.value, toName: toName.value, hash: null, id: null, step: 0, delivered: false, deliveredTx: null, created: Date.now(),
    arrived: null, arrivedSym: dir.value === 'in' ? r.symbol : R.value.symbol, failed: false, slow: false, swap: null,
  };
  let added = false;
  try {
    let hash;
    // the chain the coins go to is the one this host lists for the network, and the routers, the other chain and the fee are the
    // pinned ones; checked again just before signing
    const home = await listedNetwork();
    if (Number(info.value.chainId) !== Number(home.chainId)) throw new Error(`The bridge server names chain ${info.value.chainId}, not ${home.chainId}. Nothing was sent.`);
    const bad = bridgeMismatch(home.chainId, info.value);
    if (bad || Number(home.chainId) !== homeChainId.value) throw new Error(bad ? bad.replace('Nothing can be sent.', 'Nothing was sent.') : 'The network of this page changed. Reload the page. Nothing was sent.');
    // the bridge delivers to the same address on the other chain; a smart contract wallet may not exist there
    await checkWalletCode();
    if (walletIsContract.value) throw new Error('Your connected account is a smart contract wallet. The bridge delivers to the same address on the other chain, where that wallet may not exist, so the funds could be lost. Connect a regular account. Nothing was sent.');
    if (!walletCodeRead.value && !window.confirm('Your wallet did not let us check whether the connected account is a regular account. The bridge delivers to the same address on the other chain; a smart contract wallet may not exist there, and the funds could be lost. Continue only if this is a regular account.')) throw new Error('Nothing was sent.');
    if (dir.value === 'in') {
      busy.value = `Confirm in your wallet (on ${R.value.name})`;
      const f = await freshFee('in', to, a);
      const data = encodeFunctionData({ abi: ROUTER, functionName: 'transferRemote', args: [info.value.chainId, to, a] });
      hash = await sendOnChain(R.value, { to: r.remote, data, value: a + f, gas: 'estimate', expect: me });
      job.arrived = a.toString();
      if (p.kind === 'bridge-swap') {
        job.swap = { to: local.value, toSym: localTok.value.symbol, toDec: localTok.value.decimals, amountIn: a.toString(), estimate: p.amountOut.toString(), state: 'waiting', tx: null, got: null };
      }
    } else if (p.kind === 'bridge') {
      busy.value = 'Confirm in your wallet';
      const data = encodeFunctionData({ abi: ROUTER, functionName: 'transferRemote', args: [R.value.chainId, to, a] });
      await ensureChain();
      const f = await freshFee('out', to, a);
      const gas = await estimateWithMargin({ from: wallet.account, to: r.local, data, value: f });
      hash = await sendTransaction({ to: r.local, data, value: f, gas, expect: me });
      job.arrived = a.toString();
    } else {
      hash = await swapThenBridge(p, a, to, me);
      job.arrived = p.amountOut.toString();
    }
    job.hash = hash;
    job.step = 1;
    // a new transfer replaces a finished one on screen, so "Arrived" never belongs to an older transfer
    jobs.value = [job, ...jobs.value.filter(needsAttention)].slice(0, 6);
    added = true;
    busy.value = 'Waiting for the transaction';
    const rc = await waitForReceipt(hash, { timeoutMs: 240000, viaWallet: dir.value === 'in', rpcUrl: dir.value === 'in' ? R.value.walletRpc : undefined });
    // no receipt seen in the waiting time is not a failure; the transfer is settled later (settleUnconfirmed)
    const out = afterReceipt(rc, DISPATCH_ID);
    if (out.unconfirmed) {
      update(job.key, { unconfirmed: true });
      amount.value = '';
      busy.value = '';
      msg.value = 'Sent, but the confirmation has not been seen yet. Do not send again: the transfer below updates on its own.';
      return;
    }
    if (out.failed) {
      update(job.key, { failed: true, reverted: !!out.reverted, noMessage: !!out.noMessage });
      busy.value = '';
      msg.value = out.reverted ? 'The transaction failed on chain. Nothing was bridged; only the network fee was used.' : 'The transaction went through but sent no bridge message. Nothing was locked or burned.';
      return;
    }
    const patch = { id: out.id, step: 2 };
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
    // after the wallet sent it, an unexpected error says nothing about the transfer: it is checked like any unconfirmed one
    if (added) update(job.key, { unconfirmed: true });
    const text = String(e && e.message);
    msg.value = /INSUFFICIENT_OUTPUT_AMOUNT/.test(text) ? 'The price moved beyond your slippage tolerance. Nothing was sent; try again.'
      : /Unrecognized|not supported|unsupported|did not switch|4200|4902/i.test(text) && dir.value === 'in'
        ? `Your wallet cannot use ${R.value.name}. Add ${R.value.name} to it, or use a wallet that supports it, such as MetaMask.`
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

// transfers sent without a receipt seen in time. The explorer's index of this account's transfers (same origin) gives the message
// id and delivery; a receipt read now (public RPC of the page, or the wallet) settles the rest: status 0x0 is the only "failed".
// Runs after every account refresh (20 s) and when the list loads.
let settling = false;
async function settleUnconfirmed() {
  if (settling || !jobs.value.some((j) => j.unconfirmed && !j.failed)) return;
  settling = true;
  try {
    for (const { key, patch } of resolveFromIndex(jobs.value, acct.value && acct.value.transfers)) {
      const j = jobs.value.find((x) => x.key === key);
      update(key, { ...patch, ...(patch.delivered && j && j.swap && j.swap.state === 'waiting' ? { swap: { ...j.swap, state: 'ready' } } : {}) });
    }
    for (const j of jobs.value.filter((x) => x.unconfirmed && !x.failed)) {
      const rc = await waitForReceipt(j.hash, { timeoutMs: 1000, intervalMs: 500, viaWallet: j.dir === 'in', rpcUrl: j.dir === 'in' && R.value ? R.value.walletRpc : undefined }).catch(() => null);
      if (!rc) continue;
      const out = afterReceipt(rc, DISPATCH_ID);
      if (out.failed) update(j.key, { unconfirmed: false, failed: true, reverted: !!out.reverted, noMessage: !!out.noMessage });
      else if (out.id) update(j.key, { unconfirmed: false, id: out.id, step: Math.max(2, j.step || 0) });
    }
  } finally {
    settling = false;
  }
  follow();
}

// The second step of "bridge, then swap": the bridged sepETH into the token chosen, re-quoted now.
const finishSwap = once(finishSwapNow);
async function finishSwapNow(j) {
  msg.value = '';
  const s = j.swap;
  try {
    await loadDex();
    const amountIn = BigInt(s.amountIn);
    const { plans } = planRoutes({ dir: 'in', from: NATIVE, to: s.to, amount: amountIn, route: route.value, pairs: poolsFor(s.to), woys: dex.info.woys, slippageBps: prefs.slippageBps });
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
    if (!e.unsure) update(j.key, { swap: { ...s, state: 'ready' } }); // one that may still go through is not offered again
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
// the mainnet plan: ETH from Base over the OysBio bridge, OysBio's bridge validators, every transfer through the private bridge,
// and beyond Base a router (Across or Intents, whichever delivers more)
const routesPlanned = [
  ['ETH', 'Base', 'First', 'ETH locked on Base, the same amount issued on OysBio Chain by the OysBio bridge'],
  ['ETH to Ethereum, Robinhood Chain, Arbitrum', 'Base, then a router', 'With it', 'Whichever router delivers more; no liquidity of OysBio is needed'],
  ['BTC, SOL, USDT (TRON), BNB, DOGE', 'Base, then a router', 'With it', 'Swapped and delivered by independent solvers from their own funds'],
];
const allSent = ref(false);
const xOutText = computed(() => (isStd.value ? (sRoute.value ? `≈ ${xFmt(sRoute.value.amountOut, xTo.value)}` : '') : xEst.value && !xEst.value.error ? `≈ ${xFmt(xEst.value.amountOut, xTo.value)}` : ''));
const WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const xChains = computed(() => [...new Set(xAssets.value.map((a) => a.chain))]);
// until the answer is there the heading holds the same number of lines, so nothing below it moves
const waiting = computed(() => (isTestnet() ? !info.value && !loadError.value : !xi.value));
const xQuiet = computed(() => (waiting.value ? (isTestnet() ? 'to Sepolia and back.' : 'between chains.') : xChains.value.length > 1 ? `between ${WORDS[xChains.value.length] || xChains.value.length} chains.` : ''));
const xSub = computed(() => {
  const c = xChains.value;
  if (waiting.value) return isTestnet() ? 'ETH is bridged one to one, and on the way it can be swapped into or out of any OysBio DeFi token. Test funds only.' : 'Compare what arrives, the cost and the time, or send privately. Into and out of OysBio Chain it is not open yet.';
  if (c.length < 2) return 'The bridge into and out of OysBio Chain is not open yet.';
  return `${standardOn.value ? 'Compare what arrives, the cost and the time, or send privately.' : 'Send privately from one to another.'} Into and out of OysBio Chain it is not open yet.`;
});
const steps = computed(() => [
  ['Lock', open.value ? `Your ${route.value.remoteSymbol} goes into the bridge contract on ${R.value.name} and stays there as backing.` : 'You send ETH to the bridge contract on Base. It stays there as backing.'],
  ['Sign', open.value ? 'The bridge validators sign the message (a multisig: several keys kept apart, so no single key or server can sign alone). Without enough signatures nothing is issued.' : "The bridge validators, run by OysBio, all sign the transfer. Without every signature nothing is issued."],
  ['Receive', open.value ? `The relayer delivers it: the same amount of ${route.value.symbol} arrives in your wallet. Sending it back burns it here and releases it there.` : 'The same amount of ETH arrives on OysBio Chain, into your private balance. Sending it out burns it here and releases it on Base, or sends it on to another chain through a router.'],
]);

// ---- what the page draws: display only, nothing below is sent or signed ----
const noWallet = computed(() => !wallet.account && !hasWallet());
const hint = (then) => (noWallet.value ? 'No browser wallet found. Install OysBio Wallet or another EVM wallet, then reload.' : !wallet.account ? 'Connecting shows your balances. Nothing is signed until you confirm it in your wallet.' : then);
const impactBar = computed(() => `${Math.min(100, ((plan.value ? plan.value.impact : 0) / MAX_IMPACT) * 100)}%`);
// what the wallet will ask for, when it is more than one thing
const signs = computed(() => {
  const p = plan.value;
  if (!p || p.kind === 'bridge' || !(busy.value || action.value.ok)) return [];
  if (p.kind === 'bridge-swap') return [['Bridge', `on ${R.value.name}`], ['Swap', 'here, once it has arrived']];
  const first = local.value === NATIVE ? [] : [['Approve', 'exactly this amount, if needed']];
  return p.atomic ? (first.length ? [...first, ['Swap and bridge', 'in one transaction']] : []) : [...first, ['Swap', `into ${route.value.symbol}`], ['Bridge', `to ${R.value.name}`]];
});
const signNow = computed(() => (/^Approve/.test(busy.value) || (plan.value && plan.value.kind === 'bridge-swap') ? 0 : /the swap/.test(busy.value) ? signs.value.length - 2 : signs.value.length - 1));
const xSigns = computed(() => (isStd.value && sRoute.value && sRoute.value.router !== 'intents' && xFrom.value.token && (xBusy.value || sAction.value.ok) ? [['Approve', 'exactly this amount, if needed'], ['Bridge', `on ${xFrom.value.chain}`]] : []));
const xSignNow = computed(() => (/allowance|^Approve|quote/.test(xBusy.value) ? 0 : 1));
// your transfers between chains: the open ones and the newest; the finished ones on request
const xAll = ref(false);
const xDone = (j) => (j.hash ? S_TERMINAL.includes(j.state) : XTERMINAL.includes(j.status) || (j.status === 'PENDING_DEPOSIT' && !j.payTx && j.endsAt < Date.now()));
const newest = computed(() => [...sJobs.value, ...xJobs.value].sort((a, b) => (b.created || 0) - (a.created || 0))[0] || null);
const sShown = computed(() => sJobs.value.filter((j) => xAll.value || j === newest.value || !xDone(j)));
const xShown = computed(() => xJobs.value.filter((j) => xAll.value || j === newest.value || !xDone(j)));
const xMore = computed(() => sShown.value.length + xShown.value.length < sJobs.value.length + xJobs.value.length);
const xStep = (j) => (XTERMINAL.includes(j.status) ? 3 : j.payTx || !['PENDING_DEPOSIT', 'INCOMPLETE_DEPOSIT'].includes(j.status) ? 2 : 1);
const xEnd = (j) => { const u = xA(j.to) ? xA(j.to).symbol : ''; return j.status === 'SUCCESS' ? (j.got ? `Arrived: ${xFmt(j.got, xA(j.to))} ${u}` : 'Arrived') : j.status === 'REFUNDED' ? 'Refunded' : j.status === 'FAILED' ? 'Failed' : `At least ${xFmt(j.minAmountOut, xA(j.to))} ${u}`; };
const tall = computed(() => (open.value ? shownJobs.value.length > 1 : sShown.value.length + xShown.value.length > 1));
// the drawing follows the newest transfer, and the form as soon as an amount is typed
const HOME = 'OysBio testnet';
const scene = computed(() => {
  if (open.value) {
    const j = !amount.value && shownJobs.value[0] && !shownJobs.value[0].failed ? shownJobs.value[0] : null;
    const d = j ? j.dir : dir.value, other = R.value.name, n = j ? 1 : planned.value.plans.length || 1;
    const shut = !j && health.value && health.value.state === 'down';
    return { from: d === 'in' ? other : HOME, to: d === 'in' ? HOME : other, fromOys: d === 'out', toOys: d === 'in', state: shut ? 'shut' : !j ? 'idle' : j.delivered ? 'done' : 'run', lanes: n, lit: j ? 0 : plan.value ? Math.max(0, planned.value.plans.indexOf(plan.value)) : -1 };
  }
  if (xOn.value) {
    const j = x.value.amount ? null : newest.value, going = j && (j.hash ? !xDone(j) : xStep(j) === 2), done = j && (j.state === 'done' || j.status === 'SUCCESS');
    const a = j && (going || done) ? xA(j.from) : xFrom.value, b = j && (going || done) ? xA(j.to) : xTo.value;
    const good = isStd.value ? sRoutes.value.filter((r) => !r.error && !r.tooCostly) : [];
    return { from: a ? a.chain : '', to: b ? b.chain : '', state: going ? 'run' : done ? 'done' : 'idle', covered: j && (going || done) ? !j.hash && !j.standard : !isStd.value, lanes: good.length || 1, lit: going ? 0 : isStd.value ? good.findIndex((r) => r.router === sPick.value) : xEst.value && !xEst.value.error ? 0 : -1 };
  }
  if (loadError.value || waiting.value || (!info.value && !xi.value)) return isTestnet() ? { from: 'Sepolia', to: HOME, toOys: true } : { from: 'Base', to: 'Solana' };
  return { from: 'Base', to: 'OysBio Chain', toOys: true, state: 'shut' };
});
const idleLine = computed(() => (open.value || (isTestnet() && (waiting.value || loadError.value))
  ? [['Sent', `one transaction on ${dir.value === 'in' ? (R.value ? R.value.name : 'Sepolia') : HOME}`], ['Checked', 'signed by several bridge keys'], ['Arrived', `about ${dir.value === 'in' ? '1 to 2 minutes' : '1 minute'} later`]]
  : xOn.value || waiting.value || loadError.value
    ? (isStd.value || waiting.value || loadError.value ? [['Sent', `one transaction${xFrom.value ? ` on ${xFrom.value.chain}` : ''}`], ['Delivered', 'by the solvers of the route you pick'], ['Arrived', sRoute.value ? `after ${fmtTime(sRoute.value.timeSec)}` : 'at the address you name']] : [['Paid', 'to a deposit address'], ['Swapped', 'by independent solvers'], ['Arrived', 'or paid back to you']])
    : [['Locked', 'ETH, on Base'], ['Signed', 'by the bridge validators'], ['Issued', 'the same amount on OysBio Chain']]));
</script>

<template>
  <div class="dx dq brg">
    <div class="wrap desk pg-wrap dq-desk">
      <div class="dq-bench" :class="{ tall }">
        <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Bridge']" title="Bridge" :quiet="open ? `to ${R.name} and back.` : xQuiet"
          :sub="open ? `${route.remoteSymbol} is bridged one to one, and on the way it can be swapped into or out of any OysBio DeFi token. Test funds only.` : !loadError && (info || waiting) ? xSub : ''">
          <template #after><p v-if="open" class="dq-test" data-test="bridge-testnet"><b>Testnet bridge.</b> {{ R.name }} test ETH and {{ route.symbol }} have no value. Get {{ R.name }} ETH from a public faucet. On Mainnet the Bridge page moves coins between other chains; into and out of OysBio Chain it is not open yet.</p></template>
        </PageHead>

        <!-- the ticket -->
        <section v-if="loadError" class="card iv pg-act dx-ticket br-shut" role="alert">
          <h2>Not available right now</h2>
          <p><b>The bridge information could not be loaded.</b> {{ loadError }}</p>
          <div class="st-end"><button class="btn primary st-go" type="button" @click="load">Try again</button></div>
        </section>
        <!-- on Mainnet the form comes with its own list of chains: the page is drawn once, with both -->
        <section v-else-if="!info || (!open && !xi && !isTestnet())" class="card iv pg-act dx-ticket dq-wait" aria-busy="true" aria-label="Loading"><i></i><i></i><i></i><i></i></section>

        <section v-else-if="open" class="card iv pg-act dx-ticket" data-test="bridge-form" aria-label="Bridge">
          <div class="st-top">
            <h2>Bridge</h2>
            <button v-if="plan && plan.kind !== 'bridge'" type="button" class="st-set" :aria-expanded="slipOpen" aria-label="Slippage tolerance" data-test="bridge-slippage" @click="slipOpen = !slipOpen"><span>Slippage </span><b>{{ prefs.slippageBps / 100 }}%</b><Icon name="chevD" /></button>
          </div>
          <div v-if="slipOpen" class="st-slip">
            <span>Slippage tolerance: the swap stops if the price moves more than this before it is mined.</span>
            <div>
              <button v-for="b in SLIPS" :key="b" type="button" class="btn" :class="{ primary: prefs.slippageBps === b }" @click="setSlippage(b)">{{ b / 100 }}%</button>
              <input v-model="slipText" class="st-slip-in" type="text" inputmode="decimal" placeholder="Custom %" aria-label="Custom slippage in percent" @change="customSlip">
            </div>
          </div>
          <div class="st-leg">
            <div class="st-row"><span>From <b class="br-at">{{ fromName }}</b></span>
              <span v-if="wallet.account" class="st-bal">Balance <b class="mono" data-test="bridge-balance">{{ balance == null ? '—' : fmt(balance, fromDec) }}</b><button v-if="balance && balance > 0n" type="button" class="st-link" data-test="bridge-max" @click="useMax">Max</button></span>
            </div>
            <div class="st-in">
              <input v-model="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${fromSym} to send`" :style="{ '--n': String(amount).length || 1 }" data-test="bridge-amount">
              <span v-if="dir === 'in'" class="st-tok fixed plain"><b>{{ route.remoteSymbol }}</b></span>
              <button v-else type="button" class="st-tok" data-test="bridge-pick" :disabled="!dexOn" @click="picking = true"><TokenIcon :token="localTok" :size="26" /><b>{{ localTok.symbol }}</b><Icon name="chevD" /></button>
            </div>
          </div>
          <div class="st-mid"><button type="button" class="st-flip" aria-label="Switch direction" data-test="bridge-flip" @click="flip"><Icon name="swap" /></button></div>
          <div class="st-leg">
            <div class="st-row"><span>To <b class="br-at">{{ toName }}</b></span><span v-if="wallet.account" class="st-bal">to <b class="mono">{{ short(wallet.account, 6, 4) }}</b></span></div>
            <div class="st-in">
              <input :value="outText" type="text" readonly tabindex="-1" placeholder="0" :aria-label="`Amount of ${toSym} you receive`" :style="{ '--n': String(outText || '').length || 1 }" data-test="bridge-out">
              <button v-if="dir === 'in'" type="button" class="st-tok" data-test="bridge-pick" :disabled="!dexOn" @click="picking = true"><TokenIcon :token="localTok" :size="26" /><b>{{ localTok.symbol }}</b><Icon name="chevD" /></button>
              <span v-else class="st-tok fixed plain"><b>{{ route.remoteSymbol }}</b></span>
            </div>
          </div>

          <dl class="st-facts">
            <div class="st-min"><dt>Minimum received</dt><dd v-if="plan" data-test="bridge-min">{{ fmt(plan.minOut, toDec) }} {{ toSym }}<small v-if="plan.requote">set again when it arrives</small></dd><dd v-else>—</dd></div>
            <div v-if="plan && plan.kind !== 'bridge'"><dt>Price impact</dt><dd class="st-imp" :class="{ warn: plan.impact > WARN_IMPACT, bad: plan.impact > 0.1 }"><i aria-hidden="true"><u :style="{ width: impactBar }"></u></i><span data-test="bridge-impact">{{ impactText }}</span></dd></div>
            <div><dt>Bridge fee</dt><dd>{{ fee > 0n ? `${fmt(fee)} ${dir === 'in' ? R.symbol : S}` : 'none' }} <small>delivery gas is paid by the OysBio relayer</small></dd></div>
            <div><dt>Arrives in</dt><dd>about {{ dir === 'in' ? '1 to 2 minutes' : '1 minute' }}{{ plan && plan.kind === 'bridge-swap' ? ', then you sign the swap' : '' }}</dd></div>
          </dl>
          <div v-if="plan" class="br-route" data-test="bridge-route" aria-live="polite">
            <p><span>{{ plan.kind === 'bridge' ? 'Straight through the bridge' : planned.plans.length > 1 ? `Best of ${planned.plans.length} pool paths` : 'One pool path' }}</span><em data-test="bridge-txs">{{ plan.txs === 1 ? 'One transaction' : 'Two transactions' }}</em></p>
            <ol v-if="plan.kind !== 'bridge'">
              <li v-for="(leg, i) in plan.legs" :key="i"><span>{{ leg.type === 'bridge' ? 'Bridge' : 'Swap' }}</span><b>{{ legText(leg) }}</b><small>{{ legNote(leg) }}</small></li>
            </ol>
            <button v-if="planned.plans.length > 1" type="button" class="st-link" data-test="bridge-alt-toggle" @click="showAlt = !showAlt">{{ showAlt ? 'Hide the other paths' : `Compare the other paths (${planned.plans.length - 1})` }}</button>
            <ul v-if="showAlt && planned.plans.length > 1" class="br-alt" data-test="bridge-alts">
              <li v-for="(p, i) in planned.plans" :key="i">
                <button type="button" :class="{ on: p === plan }" @click="planPick = i"><span>{{ pathText(p) }}</span><b class="mono">{{ fmt(p.amountOut, toDec) }} {{ toSym }}</b></button>
              </li>
            </ul>
          </div>
          <p v-else-if="planned.error && amountUnits > 0n" class="st-warn" data-test="bridge-noroute">{{ planned.error }} Pick another token, or <RouterLink to="/liquidity">add liquidity</RouterLink> for it.</p>
          <p v-if="localUnlisted" class="st-warn" data-test="bridge-unlisted"><b>{{ localTok.symbol }} is not on the OysBio list.</b> Anyone can create a token with any name and picture. Check its address <a :href="explorerHref(`/token/${local}`)" target="_blank" rel="noopener">{{ String(local).slice(0, 10) }}…</a> before you go on.</p>
          <p v-for="w in verdict.warn" :key="w" class="st-warn" data-test="bridge-warn">{{ w }}<template v-if="/coin for gas/.test(w)"> Get some from the <RouterLink to="/faucet">faucet</RouterLink> first.</template></p>
          <p v-if="verdict.block && amountUnits > 0n" class="st-warn bad" data-test="bridge-block">{{ verdict.block }}</p>
          <p v-if="walletIsContract" class="st-warn bad" data-test="bridge-contract-wallet"><b>Smart contract wallet.</b> The bridge delivers to the same address on the other chain, where your wallet may not exist. Connect a regular account to bridge.</p>

          <div class="st-end">
            <ol v-if="signs.length" class="st-steps"><li v-for="([h, p], i) in signs" :key="h" :class="{ on: busy && i === signNow, done: busy && i < signNow }"><b>{{ h }}</b>{{ p }}</li></ol>
            <button class="btn primary st-go" :class="{ busy: !!busy }" type="button" :disabled="!!busy || !action.ok" data-test="bridge-go" @click="go">{{ busy || action.label }}</button>
            <p v-if="msg" class="st-msg" role="status" data-test="bridge-msg">{{ msg }}</p>
            <p v-else class="st-hint">{{ hint(dir === 'in' ? `Your wallet switches to ${R.name}${plan && plan.kind === 'bridge-swap' ? ', then back for the swap' : ''}.` : 'Your wallet stays on the OysBio testnet.') }}</p>
          </div>
        </section>

        <section v-else-if="xOn" class="card iv pg-act dx-ticket" data-test="xchain-form" aria-label="Bridge">
          <div v-if="standardOn" class="dx-tabs" role="tablist" data-test="xchain-mode">
            <button type="button" role="tab" :aria-selected="xMode === 'standard'" :class="{ on: xMode === 'standard' }" data-test="xchain-mode-standard" @click="setMode('standard')">Bridge</button>
            <button type="button" role="tab" :aria-selected="xMode === 'private'" :class="{ on: xMode === 'private' }" data-test="xchain-mode-private" @click="setMode('private')">Private bridge</button>
          </div>
          <div v-else class="st-top"><h2>Private bridge between chains</h2></div>
          <div class="st-leg">
            <div class="st-row"><span>You send, on <b class="br-at">{{ xFrom.chain }}</b></span></div>
            <div class="st-in">
              <input v-model="x.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${xFrom.symbol}`" :style="{ '--n': String(x.amount).length || 1 }" data-test="xchain-amount">
              <select v-model="x.from" class="xc-sel" aria-label="From" data-test="xchain-from"><option v-for="a in xAssets" :key="a.id" :value="a.id">{{ xLabel(a) }}</option></select>
            </div>
          </div>
          <div class="st-mid"><button type="button" class="st-flip" aria-label="Switch" data-test="xchain-flip" @click="xFlip"><Icon name="swap" /></button></div>
          <div class="st-leg">
            <div class="st-row"><span>They receive, on <b class="br-at">{{ xTo.chain }}</b></span><span v-if="xEst && !xEst.error" class="st-bal">estimate</span></div>
            <div class="st-in">
              <input :value="xOutText" :style="{ '--n': xOutText.length || 1 }" type="text" readonly tabindex="-1" placeholder="0" aria-label="Amount received" data-test="xchain-out">
              <select v-model="x.to" class="xc-sel" aria-label="To" data-test="xchain-to"><option v-for="a in xAssets" :key="a.id" :value="a.id">{{ xLabel(a) }}</option></select>
            </div>
          </div>
          <div v-if="isStd" class="rt" data-test="smart-routes" aria-live="polite">
            <div class="rt-h"><b>Routes</b><span>{{ sLoading ? 'comparing…' : sRoutes.length ? `${sRoutes.filter((r) => !r.error).length} of ${sRoutes.length} routers answered` : 'enter an amount to compare' }}</span></div>
            <template v-if="sLoading && !sRoutes.length"><i v-for="n in routersFor(sp, x.from, x.to, sOpen).length" :key="n" class="rt-wait" /></template>
            <button v-for="r in sRoutes" :key="r.router" type="button" class="rt-row" :class="{ on: sPick === r.router && !r.error && !r.tooCostly, off: r.error || r.tooCostly }" :disabled="!!(r.error || r.tooCostly)" :aria-pressed="sPick === r.router" :data-test="`route-${r.router}`" @click="sPick = r.router">
              <span class="rt-name"><b>{{ ROUTER_NAMES[r.router] }}</b><em v-if="r.best" class="rt-tag best">Best price</em><em v-if="r.fastest" class="rt-tag">Fastest</em></span>
              <template v-if="r.error"><span class="rt-err">No route: {{ r.error }}</span></template>
              <template v-else>
                <span class="rt-out">{{ xFmt(r.amountOut, xTo) }} {{ xTo.symbol }}</span>
                <span class="rt-meta"><span>Cost {{ fmtUsd(r.totalUsd) }}<template v-if="r.costPct != null"> ({{ (r.costPct * 100).toFixed(2) }}%)</template></span><span>{{ fmtTime(r.timeSec) }}</span></span>
                <span v-if="r.extraNative !== '0'" class="rt-note">includes a fixed {{ xFmt(r.extraNative, { decimals: 18 }) }} {{ nativeOf(xFrom) }} protocol fee</span>
                <span v-if="r.tooCostly" class="rt-note bad">costs more than {{ sp.maxLossBps / 100 }}% at this amount: send more</span>
                <span v-else-if="r.router === 'intents'" class="rt-note">pay a deposit address from any wallet or exchange</span>
              </template>
            </button>
          </div>
          <p v-if="walletIsContract && xTo && xTo.evm" class="st-warn" data-test="xchain-contract-wallet">Your connected account is a smart contract wallet: it may not exist at the same address on {{ xTo.chain }}. Type an address you control there.</p>
          <div v-if="toIsWallet && !toEdit" class="xc-to" data-test="xchain-to-wallet"><span>To your wallet on {{ xTo.chain }}</span><b class="mono">{{ short(wallet.account, 6, 4) }}</b><button type="button" class="st-link" data-test="xchain-to-change" @click="toEdit = true">Change</button></div>
          <label v-else class="xc-field"><span class="xc-lab">To, on {{ xTo.chain }}<button v-if="wallet.account && xTo.evm && !toIsWallet" type="button" class="st-link" data-test="xchain-to-mine" @click="useMyWallet">Use my wallet</button></span><input v-model="x.recipient" class="mono" :placeholder="xTo.addressHint || 'Address'" spellcheck="false" autocomplete="off" data-test="xchain-recipient"></label>
          <label v-if="!refundAuto && (!isStd || (sRoute && sRoute.router === 'intents'))" class="xc-field"><span>Your refund address on {{ xFrom.chain }}, if it cannot be completed</span><input v-model="x.refund" class="mono" :placeholder="xFrom.addressHint || 'Address'" spellcheck="false" autocomplete="off" data-test="xchain-refund"></label>
          <template v-if="isStd">
            <dl class="st-facts">
              <div class="st-min"><dt>Minimum received</dt><dd>{{ sRoute ? `${xFmt(sRoute.minOut, xTo)} ${xTo.symbol}` : '—' }}</dd></div>
              <div><dt>Arrives in</dt><dd>{{ sRoute ? fmtTime(sRoute.timeSec) : '—' }}</dd></div>
              <div><dt>Fee</dt><dd>{{ sp.feeBps / 100 }}% OysBio, in every route's cost <small>plus the router's own fee; the network fee on {{ xFrom.chain }} comes on top</small></dd></div>
            </dl>
            <p v-if="sRoutes.some((r) => r.tooCostly) && !sRoutes.some((r) => !r.error && !r.tooCostly)" class="st-warn">At this amount every route loses more than {{ sp.maxLossBps / 100 }}% on the way: the fees there are mostly fixed. Send more.</p>
          </template>
          <template v-else>
            <dl class="st-facts">
              <div class="st-min"><dt>Minimum received</dt><dd>{{ xEst && !xEst.error ? `${xFmt(xEst.minAmountOut, xTo)} ${xTo.symbol}` : '—' }}</dd></div>
              <div><dt>Arrives</dt><dd>{{ xEst && xEst.timeEstimate ? `about ${xEst.timeEstimate < 120 ? `${xEst.timeEstimate} seconds` : `${Math.round(xEst.timeEstimate / 60)} minutes`} after your payment` : 'a few minutes after your payment' }}</dd></div>
              <div><dt>Fee</dt><dd>{{ xi.feeBps / 100 }}% OysBio <small>+ the router and the network fee there{{ xEst && !xEst.error && xEst.lossBps != null ? `: about ${(xEst.lossBps / 100).toFixed(2)}% in all` : '' }}</small></dd></div>
              <div><dt>Route</dt><dd>Confidential swap <small>the payment in and the payout are not matched on the chains</small></dd></div>
            </dl>
            <p v-if="xEst && xEst.error" class="st-warn">{{ xEst.error }}</p>
            <p v-else-if="xEst && xEst.tooLow" class="st-warn">This amount would lose more than {{ xi.maxLossBps / 100 }}% on the way: the fees there are mostly fixed. Send more.</p>
          </template>
          <div class="st-end">
            <ol v-if="xSigns.length" class="st-steps"><li v-for="([h, p], i) in xSigns" :key="h" :class="{ on: xBusy && i === xSignNow, done: xBusy && i < xSignNow }"><b>{{ h }}</b>{{ p }}</li></ol>
            <button v-if="isStd" class="btn primary st-go" :class="{ busy: !!xBusy }" type="button" :disabled="!sAction.ok" data-test="xchain-go" @click="sGo">{{ sAction.label }}</button>
            <button v-else class="btn primary st-go" :class="{ busy: !!xBusy }" type="button" :disabled="!xAction.ok" data-test="xchain-go" @click="xGo">{{ xAction.label }}</button>
            <p v-if="xMsg" class="st-msg" role="status" data-test="xchain-msg">{{ xMsg }}</p>
            <p v-if="refundAuto && (!isStd || (sRoute && sRoute.router === 'intents'))" class="st-note">If it cannot be completed, everything goes back to your wallet on {{ xFrom.chain }}.</p>
            <p v-if="isStd && noWallet && evmOrigin" class="st-hint">{{ hint('') }}</p>
            <p v-if="isStd" class="st-note">OysBio holds nothing: each router's solvers deliver from their own funds. Your wallet signs one transaction on {{ xFrom.chain }} (and, for a token, an approval of exactly the amount).</p>
            <p v-else class="st-note">Use a new receiving address with no history with your wallets. OysBio holds nothing: independent solvers deliver from their own funds, or everything goes back to your refund address.</p>
          </div>
        </section>

        <section v-else class="card iv pg-act dx-ticket br-shut" data-test="bridge-status">
          <h2>Not open yet</h2>
          <p>The OysBio bridge to Base is being prepared. Until it opens no asset can be bridged into or out of OysBio Chain, and any token on OysBio Chain calling itself ETH is not backed by this bridge.</p>
          <div class="st-end"><RouterLink class="btn primary st-go" to="/private?tab=bridge" data-test="bridge-private">Open the private bridge</RouterLink></div>
        </section>

        <!-- where the transfer is: the drawing, then one line per transfer -->
        <section class="card dq-pic br-now" :data-test="xOn && !open ? 'xchain' : undefined" aria-label="The way of a transfer">
          <div class="br-scene"><BridgeScene v-bind="scene" /></div>
          <template v-if="open && shownJobs.length">
            <div v-for="j in shownJobs" :key="j.key" class="br-job" data-test="bridge-job" aria-live="polite">
              <div class="br-job-h"><b>{{ jobTitle(j) }}</b></div>
              <ol class="br-line">
                <li :class="{ on: j.step >= 1 && !j.failed, bad: j.failed, now: !j.failed && j.step === 1 }" data-test="bridge-sent">{{ firstStepText(j) }} <a v-if="j.hash" :href="txLink(j.dir === 'in' ? 'remote' : 'local', j.hash)" target="_blank" rel="noopener">transaction ↗</a></li>
                <li :class="{ on: j.step >= 2, now: !j.failed && j.step === 2 }">Accepted by the bridge<small v-if="j.id" class="mono">{{ short(j.id, 10, 6) }}</small></li>
                <li :class="{ on: j.step >= 3 }" data-test="bridge-delivered">{{ j.step >= 3 ? `Arrived: ${fmt(j.arrived)} ${j.arrivedSym}` : 'Waiting for delivery' }} <a v-if="j.deliveredTx" :href="txLink(j.dir === 'in' ? 'local' : 'remote', j.deliveredTx)" target="_blank" rel="noopener" aria-label="Delivery transaction">↗</a></li>
                <li v-if="j.swap" :class="{ on: j.swap.state === 'done', now: j.swap.state === 'busy' }" data-test="bridge-swapstep">{{ swapStepText(j) }} <a v-if="j.swap.tx" :href="explorerHref(`/tx/${j.swap.tx}`)" target="_blank" rel="noopener" aria-label="Swap transaction">↗</a></li>
              </ol>
              <p v-if="j.unconfirmed && !j.failed" class="br-slow" data-test="bridge-unconfirmed">{{ unconfirmedNote(j, nowTick) }}</p>
              <p v-if="j.slow && !j.delivered" class="br-slow">Taking longer than usual. The transfer is safe: it is delivered as soon as the relayer is back.</p>
              <div v-if="j.swap && (j.swap.state === 'ready' || j.swap.state === 'busy')" class="br-finish">
                <p>{{ fmt(j.arrived) }} {{ j.arrivedSym }} arrived. Swap it to {{ j.swap.toSym }} now at the current pool price; your wallet switches back to the OysBio testnet.</p>
                <div>
                  <button class="btn primary" type="button" :disabled="!!busy || j.swap.state === 'busy'" data-test="bridge-finish" @click="finishSwap(j)">Swap {{ fmt(j.arrived) }} {{ j.arrivedSym }} to {{ j.swap.toSym }}</button>
                  <button class="btn" type="button" :disabled="!!busy" data-test="bridge-keep" @click="keepBridged(j)">Keep {{ j.arrivedSym }}</button>
                </div>
              </div>
              <button v-if="j.dir === 'in' && j.kind === 'bridge' && j.step >= 2" type="button" class="btn br-home" @click="backHome">Switch my wallet back to the OysBio testnet</button>
            </div>
          </template>
          <template v-else-if="!open && xOn && xJobs.length + sJobs.length">
            <div class="br-mine"><h2>Your transfers</h2><span>kept in this browser only</span></div>
            <div v-for="j in sShown" :key="j.hash" class="br-job" data-test="smart-job">
              <div class="br-job-h"><b>{{ xFmt(j.amount, xA(j.from)) }} {{ xA(j.from) ? xA(j.from).symbol : '' }} → {{ xA(j.to) ? xLabel(xA(j.to)) : j.to }}</b><span class="dx-pill" :class="j.state === 'done' ? 'ok' : ['refunded', 'failed'].includes(j.state) ? 'bad' : 'run'">{{ j.label || j.state }}</span></div>
              <ol class="br-line">
                <li :class="j.state === 'failed' ? 'bad' : 'on'">Sent <a v-if="xA(j.from) && xA(j.from).explorer" :href="`${xA(j.from).explorer}/tx/${j.hash}`" target="_blank" rel="noopener">transaction ↗</a></li>
                <li :class="{ on: j.state === 'done', now: !S_TERMINAL.includes(j.state) }">{{ ROUTER_NAMES[j.router] }} <a v-if="trackUrl(j)" :href="trackUrl(j)" target="_blank" rel="noopener">Follow on {{ ROUTER_NAMES[j.router] }} ↗</a></li>
                <li :class="{ on: j.state === 'done', bad: j.state === 'refunded' }">{{ j.state === 'refunded' ? 'Refunded' : `${j.state === 'done' ? 'Arrived: about' : 'About'} ${xFmt(j.amountOut, xA(j.to))} ${xA(j.to) ? xA(j.to).symbol : ''}` }} <a v-if="j.outTx && xA(j.to) && xA(j.to).txUrl" :href="xA(j.to).txUrl + j.outTx" target="_blank" rel="noopener">Delivery ↗</a><small class="mono">to {{ short(j.recipient, 8, 6) }}</small></li>
              </ol>
            </div>
            <div v-for="j in xShown" :key="j.depositAddress" class="br-job" data-test="xchain-job">
              <div class="br-job-h"><b>{{ xFmt(j.amount, xA(j.from)) }} {{ xA(j.from) ? xA(j.from).symbol : '' }} → {{ xA(j.to) ? xLabel(xA(j.to)) : j.to }}<small class="xc-via"> · {{ j.standard ? 'Intents' : 'private' }}</small></b><span class="dx-pill" :class="j.status === 'SUCCESS' ? 'ok' : ['REFUNDED', 'FAILED'].includes(j.status) ? 'bad' : 'run'">{{ X_STATE[j.status] || j.status }}</span></div>
              <template v-if="!(j.payTx && j.status === 'PENDING_DEPOSIT') && ['PENDING_DEPOSIT', 'INCOMPLETE_DEPOSIT'].includes(j.status) && j.endsAt > Date.now()">
                <p>Send exactly <b class="mono" data-test="xchain-exact">{{ xExact(j.amount, xA(j.from)) }} {{ xA(j.from) ? xA(j.from).symbol : '' }}</b> on {{ xA(j.from) ? xA(j.from).chain : '' }}, from any wallet or exchange, before {{ new Date(j.endsAt).toLocaleString() }}, to:</p>
                <div class="xc-pay">
                  <span class="xc-qr" aria-hidden="true" v-html="qrSvg(j.depositAddress)"></span>
                  <div>
                    <div class="xc-addr"><code class="mono" data-test="xchain-deposit">{{ j.depositAddress }}</code><button class="btn sm" type="button" @click="copy(j.depositAddress)">Copy</button></div>
                    <button v-if="xA(j.from) && xA(j.from).evm && j.status === 'PENDING_DEPOSIT'" class="btn primary xc-paybtn" type="button" :disabled="!!xBusy" data-test="xchain-pay" @click="xPay(j)">Pay {{ xFmt(j.amount, xA(j.from)) }} {{ xA(j.from).symbol }} from my wallet</button>
                  </div>
                </div>
              </template>
              <ol class="br-line">
                <li :class="{ on: xStep(j) > 1, now: xStep(j) === 1 }">{{ xStep(j) > 1 ? 'Paid' : 'Your payment' }} <a v-if="j.payTx && xA(j.from) && xA(j.from).txUrl" :href="xA(j.from).txUrl + j.payTx" target="_blank" rel="noopener">transaction ↗</a></li>
                <li :class="{ on: j.status === 'SUCCESS', now: xStep(j) === 2 }">Swapped by solvers</li>
                <li :class="{ on: j.status === 'SUCCESS', bad: ['REFUNDED', 'FAILED'].includes(j.status) }">{{ xEnd(j) }} <a v-if="j.outTx && xA(j.to) && xA(j.to).txUrl" :href="xA(j.to).txUrl + j.outTx" target="_blank" rel="noopener">Delivery ↗</a><small class="mono">to {{ short(j.recipient, 8, 6) }}</small></li>
              </ol>
              <p v-if="j.payTx && ['PENDING_DEPOSIT', 'KNOWN_DEPOSIT_TX'].includes(j.status)" class="xc-small" data-test="xchain-paid">Paid from your wallet; it is delivered once the payment is confirmed on {{ xA(j.from) ? xA(j.from).chain : '' }}. Deposit address <code class="mono">{{ short(j.depositAddress, 8, 6) }}</code> <button class="st-link" type="button" @click="copy(j.depositAddress)">Copy</button></p>
              <p v-if="j.status === 'REFUNDED'" class="xc-small">Paid back to {{ short(j.refundTo, 8, 6) }} on {{ xA(j.from) ? xA(j.from).chain : '' }}{{ j.refundReason ? ` (${j.refundReason})` : '' }}.</p>
            </div>
            <button v-if="xMore || xAll" type="button" class="dx-more" @click="xAll = !xAll">{{ xAll ? 'Show only the newest' : `Show all ${sJobs.length + xJobs.length}` }}</button>
          </template>
          <ol v-else class="br-line br-idle"><li v-for="[h, p] in idleLine" :key="h"><b>{{ h }}</b>{{ p }}</li></ol>
        </section>
      </div>

      <template v-if="open">
        <section class="card pg-win dx-win">
          <div class="card-h"><h2>Backing</h2><span class="sub">read from both chains</span></div>
          <dl class="br-back" data-test="bridge-backing">
            <div><dt>Locked on {{ R.name }}</dt><dd>{{ fmtNum(route.locked) }} <small>{{ route.remoteSymbol }}</small></dd></div>
            <div><dt>Issued here</dt><dd>{{ fmtNum(route.supply) }} <small>{{ route.symbol }}</small></dd></div>
            <div><dt>Status</dt><dd><span class="dx-pill" :class="{ ok: route.backed, bad: route.backed === false }">{{ route.backed == null ? 'Not readable' : route.backed ? 'Fully backed' : 'Under-backed' }}</span></dd></div>
            <template v-if="info.health">
              <div><dt>{{ R.name }} → OysBio</dt><dd><span class="dx-pill" :class="{ ok: info.health.in.state === 'ok', warn: ['low', 'slow', 'unknown'].includes(info.health.in.state), bad: info.health.in.state === 'down' }" data-test="bridge-health-in">{{ healthLabel(info.health.in) }}</span></dd></div>
              <div><dt>OysBio → {{ R.name }}</dt><dd><span class="dx-pill" :class="{ ok: info.health.out.state === 'ok', warn: ['low', 'slow', 'unknown'].includes(info.health.out.state), bad: info.health.out.state === 'down' }" data-test="bridge-health-out">{{ healthLabel(info.health.out) }}</span></dd></div>
            </template>
          </dl>
        </section>
        <section class="card pg-win dx-win">
          <div class="card-h"><h2>Recent transfers</h2><span class="sub">{{ info.totals.transfers }} in total</span></div>
          <p v-if="!info.recent.length" class="pg-empty" data-test="bridge-empty"><Spot k="empty" /><b>No transfers yet</b>The first one shows here as soon as it is accepted.</p>
          <template v-else>
            <div class="table-wrap">
              <table class="br-recent">
                <thead><tr><th>Direction</th><th class="r">Amount</th><th class="hide-s">To</th><th class="hide-s">When</th><th class="r hide-s">State</th></tr></thead>
                <tbody>
                  <tr v-for="t in allSent ? info.recent : info.recent.slice(0, 6)" :key="t.id">
                    <td><span class="br-dir">{{ t.direction === 'in' ? R.name : 'OysBio' }} <i aria-hidden="true">→</i> {{ t.direction === 'in' ? 'OysBio' : R.name }}</span><span class="only-s">{{ ago(t.ts) }}</span></td>
                    <td class="r mono">{{ num(t.amount) }} {{ t.direction === 'in' ? route.remoteSymbol : route.symbol }}<span class="only-s">{{ t.delivered ? 'Delivered' : 'On its way' }}</span></td>
                    <td class="hide-s mono">{{ short(t.recipient, 6, 4) }}</td>
                    <td class="hide-s">{{ ago(t.ts) }}</td>
                    <td class="r hide-s"><a v-if="t.delivered" class="br-ok" :href="txLink(t.direction === 'in' ? 'local' : 'remote', t.deliveredTx)" target="_blank" rel="noopener">Delivered ↗</a><span v-else class="br-wait">On its way</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-if="info.recent.length > 6" class="card-f"><button type="button" class="dx-more" @click="allSent = !allSent">{{ allSent ? 'Show the newest 6' : `Show the last ${info.recent.length}` }}</button></div>
          </template>
        </section>
        <details class="card dq-how">
          <summary><b class="dq-h">How the bridge works</b><span>locked there, issued here, one to one</span></summary>
          <dl>
            <div v-for="[h, p] in steps" :key="h"><dt>{{ h }}</dt><dd>{{ p }}</dd></div>
            <div><dt>Coming in</dt><dd>Any OysBio DeFi token will do on the OysBio side: the {{ route.symbol }} is swapped into it once it arrives.</dd></div>
            <div><dt>Going out</dt><dd>The token is swapped into {{ route.symbol }} and bridged in one transaction.</dd></div>
            <div><dt>The price</dt><dd>Every pool path is priced and the best one is used. The swap stops if the price moves beyond your slippage tolerance.</dd></div>
            <div><dt>Contract on OysBio testnet</dt><dd><a :href="explorerHref(`/address/${route.local}`)">{{ route.symbol }}</a>: issued when a transfer arrives, burned when it leaves.</dd></div>
            <div><dt>Contract on {{ R.name }}</dt><dd><a :href="`${R.explorer}/address/${route.remote}`" target="_blank" rel="noopener">The lock ↗</a> that holds the {{ route.remoteSymbol }} as backing.</dd></div>
            <div v-if="route.swapBridge"><dt>Swap and bridge</dt><dd><a :href="explorerHref(`/address/${route.swapBridge}`)">One contract</a> without an owner; it keeps nothing.</dd></div>
            <div><dt>Who runs it</dt><dd>Hyperlane 12.3.0. The bridge validators and the relayer are run by OysBio.</dd></div>
          </dl>
        </details>
        <TokenPicker v-if="picking" :exclude="''" @pick="pick" @close="picking = false" />
      </template>

      <template v-else-if="info && !loadError && (xi || isTestnet())">
        <section v-if="xOn" class="card br-oys" data-test="bridge-status">
          <div>
            <h2>Into and out of OysBio Chain: opening soon</h2>
            <p>The OysBio bridge to Base is being prepared. Until it opens no asset can be bridged into or out of OysBio Chain, and any token on OysBio Chain calling itself ETH is not backed by this bridge.</p>
            <RouterLink class="btn" to="/private?tab=bridge" data-test="bridge-private">Open the private bridge</RouterLink>
          </div>
          <BridgeScene from="Base" to="OysBio Chain" to-oys state="shut" />
        </section>
        <details class="card dq-how">
          <summary><b class="dq-h">How the OysBio bridge will work</b><span>locked on Base, issued on OysBio Chain</span></summary>
          <dl>
            <div v-for="[h, p] in steps" :key="h"><dt>{{ h }}</dt><dd>{{ p }}</dd></div>
            <div v-for="[a, f, w, note] in routesPlanned" :key="a"><dt>{{ w }}: {{ a }}</dt><dd>Through {{ f }}. {{ note }}.</dd></div>
            <div><dt>Done on OysBio Chain</dt><dd>The bridge's own contracts (Hyperlane 12.3.0) are live on the mainnet since 30 November 2026: every message needs the signatures of all bridge validators, which OysBio runs.</dd></div>
            <div><dt>Done on Testnet</dt><dd>The bridge and the private bridge run on the testnet with Sepolia: dex.oys.bio/testnet/bridge and app.oys.bio/testnet/private/pool.</dd></div>
            <div><dt>Still to do</dt><dd>The bridge contracts on Base, then the private pool of bridged ETH and the routers. The contracts are audited internally; an external audit will be commissioned once funding is available, and independent validators come later.</dd></div>
            <div v-if="isTestnet()"><dt>Test tokens</dt><dd>On the testnet, test stand-ins for USDC, USDT, ETH, BNB, SOL and BTC come free from the <RouterLink to="/faucet">faucet</RouterLink>. They have no value and are not bridged; use them to try <RouterLink to="/swap">Swap</RouterLink> and <RouterLink to="/liquidity">Liquidity</RouterLink>.</dd></div>
            <div v-else><dt>Fees and backing</dt><dd>Fees on OysBio Chain are paid in {{ S }}. Until the bridge opens, {{ S }} is the only asset with official backing on the mainnet.</dd></div>
          </dl>
        </details>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* the ticket: what differs from Swap */
.br-at { font-weight: 600; color: var(--t1); }
.brg .dx-ticket .st-slip > div { grid-template-columns: repeat(4, minmax(0, 1fr)) minmax(0, 1.5fr); }
.brg .dx-ticket .st-facts small { margin-top: 1px; }
.br-shut { min-height: 420px !important; }
html.night .dq .br-shut h2 { margin: 6px 6px 0; }
html.night .dq .br-shut > p { margin: 14px 6px 0; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); text-wrap: pretty; }
.br-shut .st-go { display: flex; align-items: center; text-decoration: none; }
html.night .dq-bench.tall > .dx-ticket { min-height: 0; position: sticky; top: 92px; }

.br-route { display: grid; gap: 10px; margin: 6px 6px 0; padding: 12px 0 0; border-top: 1px solid var(--hair); font-size: var(--fs-small); }
.br-route p { display: flex; justify-content: space-between; gap: 12px; margin: 0; color: var(--t3); }
.br-route em { font-style: normal; color: var(--t1); }
.br-route ol { list-style: none; margin: 0; padding: 2px 16px; border-radius: 16px; background: #f1f5eb; }
.br-route ol li { display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: 1px 10px; padding: 10px 0; border-top: 1px solid var(--hair); }
.br-route ol li:first-child { border-top: 0; }
.br-route li > span { grid-row: span 2; color: var(--t3); }
.br-route li b { font-weight: 500; color: var(--t1); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.br-route li small { color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); }
.br-route > .st-link { justify-self: start; min-height: 44px; margin: -10px 0; }
.br-alt { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.br-alt button { width: 100%; min-height: 44px; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 14px; border: 1px solid var(--border); border-radius: 14px; background: none; color: var(--t2); font: 400 var(--fs-small) var(--font); cursor: pointer; text-align: left; }
.br-alt button:hover, .br-alt button.on { border-color: var(--t1); color: var(--t1); }
.br-alt b { color: var(--t1); font-weight: 500; white-space: nowrap; }

/* where the transfer is */
.br-now { gap: 0; }
.br-scene { flex: 1; min-height: 400px; container-type: size; padding: 26px 34px 18px; }
.br-now:has(.br-job) .br-scene { min-height: 330px; }
.br-mine { display: flex; align-items: baseline; justify-content: space-between; gap: 4px 14px; flex-wrap: wrap; padding: 18px 28px 0; border-top: 1px solid var(--hair); font-size: var(--fs-small); color: var(--t3); }
html.night .dq .br-mine h2 { margin: 0; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }
.br-job { padding: 18px 28px 22px; border-top: 1px solid var(--hair); font-size: var(--fs-small); }
.br-mine + .br-job { border-top: 0; }
.br-job-h { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.br-job-h b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); overflow-wrap: anywhere; }
.br-job > p { margin: 14px 0 0; line-height: 1.6; color: var(--t2); overflow-wrap: anywhere; }
.br-line { list-style: none; margin: 0; padding: 0; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); }
.br-job .br-line { margin-top: 16px; }
.br-line li { position: relative; padding: 17px 14px 0 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); text-wrap: pretty; }
.br-line li::before { content: ''; position: absolute; left: 0; right: 0; top: 4px; height: 2px; background: rgba(232, 246, 236, .14); }
.br-line li::after { content: ''; position: absolute; left: 0; top: 0; width: 10px; height: 10px; border-radius: 50%; background: #5d8579; box-shadow: 0 0 0 4px #0b2b27; }
.br-line li:last-child::before { right: 14px; }
.br-line li b { display: block; font-weight: 500; font-size: var(--fs-body); color: var(--t1); }
.br-line li small { display: block; color: var(--t3); font-size: var(--fs-small); }
.br-line li.on { color: var(--t1); } .br-line li.on::after { background: #a9e8cb; } .br-line li.on::before { background: #4f9c87; }
.br-line li.now { color: var(--t1); } .br-line li.now::after { background: #b9f055; }
.br-line li.now::before { background: linear-gradient(90deg, #b9f055 0 30%, rgba(232, 246, 236, .14) 30%) 0 / 100% 100%; animation: br-now 1.6s ease-in-out infinite alternate; }
.br-line li.bad { color: var(--bad); } .br-line li.bad::after { background: var(--bad); }
@keyframes br-now { from { background-position: 0 0; background-size: 60% 100%; } to { background-size: 200% 100%; } }
.br-line a, .xc-small a { color: var(--t1); border-bottom: 1px solid var(--link); text-decoration: none; white-space: nowrap; }
.br-idle { padding: 6px 28px 28px 34px; }
.br-slow { color: var(--warn) !important; }
.br-finish { margin-top: 16px; padding: 16px 18px 18px; border-radius: 18px; background: var(--fill); }
.br-finish p { margin: 0; line-height: 1.55; color: var(--t2); }
.br-finish div { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
.br-now .btn { height: 44px; padding: 0 20px; border-radius: 999px; } .br-home { margin-top: 16px; }

/* below the bench */
.br-back { margin: 0; display: grid; grid-template-columns: 1.1fr 1.1fr 1fr 1fr 1fr; }
.br-back > div { padding: 20px 24px 24px; border-left: 1px solid var(--hair); } .br-back > div:first-child { border-left: 0; }
.br-back dt { font-size: var(--fs-small); color: var(--t3); }
.br-back dd { margin: 8px 0 0; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; } .br-back dd small { font: 400 var(--fs-small) var(--font); letter-spacing: 0; color: var(--t3); }
.br-back .dx-pill { letter-spacing: 0; font-size: var(--fs-small); padding: 4px 13px; vertical-align: 2px; }
.br-dir { font-weight: 500; color: var(--t1); } .br-dir i { margin: 0 5px; font-style: normal; color: var(--t3); }
.br-ok { display: inline-block; padding: 10px 0; color: var(--ok); } .br-wait { color: var(--warn); }
.br-oys { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 420px); align-items: center; gap: 20px 40px; padding: 30px 34px 30px 28px; }
.br-oys h2 { margin: 0; max-width: 15em; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); color: var(--t1); text-wrap: balance; }
.br-oys p { margin: 14px 0 22px; max-width: 56ch; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); text-wrap: pretty; }
.br-oys .bs { container-type: size; height: 268px; }
.br-oys .btn { height: 44px; padding: 0 20px; border-radius: 999px; }

/* between chains */
.xc-sel { flex: none; width: 178px; height: 44px; padding: 0 38px 0 16px; border-radius: 22px; border: 1px solid var(--border-strong); background: #fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' fill='none' stroke='%235f736b' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round' viewBox='0 0 24 24'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 14px center; color: var(--t1); font: 500 var(--fs-small) var(--font); text-overflow: ellipsis; appearance: none; cursor: pointer; }
.xc-sel:hover { border-color: var(--t1); }
.rt { display: grid; gap: 6px; margin-top: 16px; }
.rt-h { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin: 0 6px 4px; font-size: var(--fs-small); }
.rt-h b { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); }
.rt-h span { color: var(--t3); }
.rt-wait { display: block; height: 92px; border-radius: 18px; background: #f1f5eb; }
.rt-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 3px 12px; align-items: baseline; width: 100%; padding: 12px 17px; border: 1px solid var(--border); border-radius: 18px; background: #fff; color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: border-color .2s; }
.rt-row:hover:not([disabled]) { border-color: var(--t1); }
.rt-row.on { border-color: var(--t1); box-shadow: inset 0 0 0 1px var(--t1); }
.rt-row.off { background: none; cursor: default; }
.rt-row.off .rt-name b { color: var(--t3); }
.rt-name { display: inline-flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.rt-name b { font: 500 var(--fs-body) var(--font); }
.rt-tag { padding: 2px 9px; border-radius: 999px; background: #eef3e8; color: var(--t2); font: 500 var(--fs-label)/var(--lh-label) var(--font); }
.rt-tag.best { background: #072e2b; color: #fff; }
.rt-out { justify-self: end; font-size: var(--fs-small); font-weight: 600; font-variant-numeric: tabular-nums; }
.rt-meta { grid-column: 1 / -1; display: flex; justify-content: space-between; gap: 12px; color: var(--t3); font-size: var(--fs-small); }
.rt-note, .rt-err { grid-column: 1 / -1; color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); overflow-wrap: anywhere; }
.rt-note.bad { color: var(--warn); }
.xc-to { display: flex; align-items: center; gap: 8px; min-height: 50px; margin-top: 12px; padding: 0 18px; border-radius: 16px; border: 1px solid var(--border); font-size: var(--fs-small); color: var(--t2); }
.xc-to b { color: var(--t1); font-weight: 500; font-size: var(--fs-small); white-space: nowrap; }
.xc-to .st-link { margin-left: auto; min-height: 44px; }
.xc-field { display: grid; gap: 7px; margin-top: 14px; }
.xc-field > span { display: flex; justify-content: space-between; gap: 8px; margin: 0 6px; font-size: var(--fs-small); color: var(--t3); }
.xc-field .st-link { padding: 12px 0; margin: -12px 0; }
.xc-field input { width: 100%; min-width: 0; height: 50px; padding: 0 16px; border-radius: 15px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 400 var(--fs-small) var(--mono); }
.xc-field input:focus { outline: 0; border-color: var(--t1); box-shadow: 0 0 0 4px var(--brand-soft); }
.xc-via { font: 400 var(--fs-small) var(--font); letter-spacing: 0; color: var(--t3); }
.xc-small { font-size: var(--fs-small) !important; color: var(--t3) !important; }
.xc-small .st-link { border: 0; background: none; padding: 12px 6px; margin: -12px 0; color: var(--t1); font: 500 var(--fs-small) var(--font); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; cursor: pointer; }
.xc-pay { display: grid; grid-template-columns: 116px minmax(0, 1fr); gap: 16px; align-items: start; margin: 14px 0 6px; }
.xc-qr { display: block; width: 116px; height: 116px; padding: 7px; border-radius: 16px; background: #fff; }
.xc-qr :deep(svg) { display: block; width: 100%; height: 100%; }
.xc-pay > div { display: grid; gap: 10px; min-width: 0; }
.xc-addr { display: flex; gap: 8px; align-items: center; padding: 8px 8px 8px 16px; border-radius: 16px; background: rgba(2, 14, 13, .35); border: 1px solid var(--hair-2); }
.xc-addr code { flex: 1; min-width: 0; word-break: break-all; font-size: var(--fs-mono); color: var(--t1); background: none; padding: 0; }
.xc-paybtn { justify-self: start; }

@media (max-width: 1020px) { html.night .dq-bench.tall > .dx-ticket { position: static; } .br-back { grid-template-columns: 1fr 1fr 1fr; } .br-back > div:nth-child(n + 4) { border-top: 1px solid var(--hair); } .br-back > div:nth-child(4) { border-left: 0; } .br-shut { min-height: 300px !important; } }
@media (max-width: 720px) {
  .br-scene, .br-now:has(.br-job) .br-scene { min-height: calc((100vw - 60px) * .66 + 30px); padding: 18px 16px 12px; } @media (max-width: 480px) { .br-scene, .br-now:has(.br-job) .br-scene { min-height: calc((100vw - 60px) * .66 + 74px); } }
  .brg .dx-tabs button { min-height: 44px; }
  .br-job { padding: 16px 18px 20px; } .br-mine { padding: 16px 18px 0; } .br-idle { padding: 4px 18px 22px; }
  .br-idle li { padding-right: 10px; font-size: var(--fs-small); line-height: var(--lh-small); } .br-idle li b { font-size: var(--fs-body); }
  /* on a phone the state of a transfer comes first, right under the form */
  .br-now:has(.br-job) .br-scene { order: 9; border-top: 1px solid var(--hair); }
  .br-job .br-line { display: block; } .br-job .br-line li { padding: 0 0 14px 24px; font-size: var(--fs-small); } .br-job .br-line li:last-child { padding-bottom: 0; }
  .br-job .br-line li::before { left: 4px; right: auto; top: 6px; bottom: -6px; width: 2px; height: auto; } .br-job .br-line li:last-child::before { display: none; } .br-job .br-line li::after { top: 5px; }
  .br-job .br-line li.now::before { background: #b9f055; animation: none; }
  .br-line a, .br-ok { display: inline-block; padding: 12px 4px; margin: -12px -4px; border: 0; }
  .br-line a { text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 5px; }
  /* long amounts (1,601.29313684) stay whole */
  .brg .dx-ticket .st-in input[readonly] { font-size: clamp(12px, calc((100cqw - var(--tok)) / (var(--n, 1) * .57)), 32px); }
  .xc-to { padding-inline: 16px; font-size: var(--fs-small); }
  .br-back { grid-template-columns: 1fr 1fr; } .br-back > div { padding: 14px 18px 16px; border-left: 0; border-top: 1px solid var(--hair); } .br-back > div:nth-child(-n + 2) { border-top: 0; } .br-back > div:nth-child(3) { grid-column: 1 / -1; } .br-back dd { font-size: var(--fs-h3); margin-top: 5px; }
  .br-oys { grid-template-columns: minmax(0, 1fr); padding: 22px 18px 18px; }
  .xc-pay { grid-template-columns: minmax(0, 1fr); }
  .xc-sel { font-size: var(--fs-small); width: 152px; padding-inline: 14px 32px; }
  .brg .dx-ticket .st-slip > div { grid-template-columns: repeat(4, minmax(0, 1fr)); } .brg .dx-ticket .st-slip-in { grid-column: 1 / -1; }
}
@media (prefers-reduced-motion: reduce) { .br-line li.now::before { animation: none; } }
</style>
