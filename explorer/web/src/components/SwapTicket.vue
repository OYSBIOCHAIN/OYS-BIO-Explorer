<script setup>
// The swap ticket: what you pay, what you get, the route and its costs, and one button that does the next step
// (connect, approve, swap). In "trade" mode the pair is fixed and a Buy/Sell switch sets the direction.
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import TokenIcon from './TokenIcon.vue';
import TokenPicker from './TokenPicker.vue';
import Icon from './Icon.vue';
import WalletNet from './WalletNet.vue';
import {
  dex, NATIVE, showToken, symbolOf, decimalsOf, balanceOf, toUnits, fromUnits, num, percent, quoteRoute, executeSwap,
  allowance, loadDex, loadAccount, prefs, setSlippage, poolSide, isListed, lpFee, tokenOf,
} from '../lib/dex.js';
import { withSlippage } from '../lib/swap-core.js';
import { nativeShort, slippageFromPercent, NATIVE_RESERVE, WARN_SLIPPAGE_BPS, exactOutAllowed } from '../lib/dex-guard.js';
import { wallet, hasWallet, connect, walletError } from '../lib/wallet.js';
import { once } from '../lib/once.js';
import { explorerHref } from '../lib/net.js';
import { api } from '../lib/api.js';
import { useBalanceState } from '../lib/dex-wait.js';

const props = defineProps({
  from: { type: String, default: NATIVE },
  to: { type: String, default: '' },
  mode: { type: String, default: 'swap' },
  base: { type: String, default: '' },
  quote: { type: String, default: '' },
});
const emit = defineEmits(['pair', 'done']);

const side = ref('buy');
const fromT = ref(props.from);
const toT = ref(props.to);
watch(() => [props.from, props.to], ([f, t]) => { fromT.value = f; toT.value = t; });
const amountIn = ref('');
const amountOut = ref('');
// trade mode: buy = pay quote, get base; sell = pay base, get quote
watch(() => [props.mode, props.base, props.quote, side.value], () => {
  if (props.mode !== 'trade' || !props.base || !props.quote) return;
  const b = props.base === dex.info?.woys ? NATIVE : props.base;
  const q = props.quote === dex.info?.woys ? NATIVE : props.quote;
  [fromT.value, toT.value] = side.value === 'buy' ? [q, b] : [b, q];
  amountIn.value = '';
  amountOut.value = '';
}, { immediate: true });
const exact = ref('in');
const busy = ref('');
const msg = ref('');
const txHash = ref('');
const picking = ref('');
const slipOpen = ref(false);
const slipText = ref('');

const T = (a) => showToken(a) || { symbol: '???', decimals: 18 };
const decIn = computed(() => decimalsOf(fromT.value));
const decOut = computed(() => decimalsOf(toT.value));
const route = computed(() => {
  if (!dex.info || !fromT.value || !toT.value) return null;
  if (exact.value === 'in') return quoteRoute(fromT.value, toT.value, toUnits(amountIn.value, decIn.value));
  return quoteRoute(fromT.value, toT.value, toUnits(amountOut.value, decOut.value), true);
});
// the other field follows the quote
watch(route, (r) => {
  if (exact.value === 'in') amountOut.value = r ? trimZeros(fromUnits(r.amounts[r.amounts.length - 1], decOut.value)) : '';
  else amountIn.value = r ? trimZeros(fromUnits(r.amounts[0], decIn.value)) : '';
});
function trimZeros(s) {
  if (!s.includes('.')) return s;
  const [i, f] = s.split('.');
  const keep = Number(i) >= 1 ? 6 : 8;
  const t = f.slice(0, keep).replace(/0+$/, '');
  return t ? `${i}.${t}` : i;
}
const inWei = computed(() => (route.value ? route.value.amounts[0] : toUnits(amountIn.value, decIn.value)));
const outWei = computed(() => (route.value ? route.value.amounts[route.value.amounts.length - 1] : 0n));
const balIn = computed(() => balanceOf(fromT.value));
const balOut = computed(() => balanceOf(toT.value));
// The native coin must also cover the network fee, and an exact-output swap sends the whole "Maximum paid" (the router refunds
// what it does not use), so that is what the balance is checked against.
const spendIn = computed(() => (exact.value === 'out' && route.value && !route.value.wrap ? withSlippage(inWei.value, prefs.slippageBps, true) : inWei.value));
const short = computed(() => wallet.account && (fromT.value === NATIVE ? nativeShort(spendIn.value, balIn.value) : spendIn.value > balIn.value));
const { known, late, again } = useBalanceState();
const impact = computed(() => (route.value ? route.value.impact : 0));
// the price impact is said in words from 3%, not only by the colour of the number
const impactWarn = computed(() => !!route.value && !route.value.wrap && impact.value > 0.03);
// an exact amount to receive only on a route of trusted tokens; otherwise the visitor types the amount paid
const exactOutBlocked = computed(() => exact.value === 'out' && !!route.value && !route.value.wrap && !exactOutAllowed(route.value.path, tokenOf, dex.info && dex.info.woys));
const hops = computed(() => (shown.value && !shown.value.wrap ? shown.value.path.length - 1 : 0));
// an unlisted token made with OysBio Studio names its creator as the issuer, read from the explorer token API
const issuers = ref({});
const unlisted = computed(() => [fromT.value, toT.value].filter((a) => a && !isListed(a)).map((a) => ({ symbol: (showToken(a) || {}).symbol || 'This token', address: a, issuer: issuers.value[String(a).toLowerCase()] || null })));
watch(() => [fromT.value, toT.value], (list) => {
  for (const a of list) {
    if (!a || a === NATIVE || isListed(a) || !/^0x[0-9a-fA-F]{40}$/.test(a)) continue;
    const k = a.toLowerCase();
    if (k in issuers.value) continue;
    issuers.value = { ...issuers.value, [k]: null };
    api(`/token/${k}`).then((t) => { if (t && t.studio) issuers.value = { ...issuers.value, [k]: { studio: true, creator: (t.creator && t.creator.address) || '' } }; }).catch(() => {});
  }
}, { immediate: true });
// middle tokens of the route that the OysBio list does not name (only used when no listed route exists)
const hopsUnlisted = computed(() => ((shown.value && shown.value.unlistedHops) || []).map((a) => ({ symbol: symbolOf(a), address: a })));
// before an amount is typed the ticket shows what one whole unit would get, and the way it would go
const idle = computed(() => (!route.value && dex.info && fromT.value && toT.value ? quoteRoute(fromT.value, toT.value, 10n ** BigInt(decIn.value)) : null));
const shown = computed(() => route.value || idle.value);
const rateFlip = ref(false);
const rate = computed(() => {
  const r = shown.value;
  if (!r || r.amounts[0] === 0n || r.amounts[r.amounts.length - 1] === 0n) return '';
  const a = Number(fromUnits(r.amounts[0], decIn.value)), b = Number(fromUnits(r.amounts[r.amounts.length - 1], decOut.value));
  return rateFlip.value ? `1 ${T(toT.value).symbol} = ${num(a / b)} ${T(fromT.value).symbol}` : `1 ${T(fromT.value).symbol} = ${num(b / a)} ${T(toT.value).symbol}`;
});
const limitText = computed(() => {
  if (!route.value || route.value.wrap) return '';
  return exact.value === 'in'
    ? `${num(fromUnits(withSlippage(outWei.value, prefs.slippageBps), decOut.value))} ${T(toT.value).symbol}`
    : `${num(fromUnits(withSlippage(inWei.value, prefs.slippageBps, true), decIn.value))} ${T(fromT.value).symbol}`;
});
const routeText = computed(() => {
  const r = shown.value;
  if (!r) return '';
  if (r.wrap) return r.wrap === 'wrap' ? `Wrap ${T(NATIVE).symbol} into WOYS, 1 to 1` : `Unwrap WOYS into ${T(NATIVE).symbol}, 1 to 1`;
  const odd = new Set(r.unlistedHops || []);
  return r.path.map((a, i) => (i === 0 ? T(fromT.value).symbol : i === r.path.length - 1 ? T(toT.value).symbol : odd.has(a) ? `${symbolOf(a)} (${a.slice(0, 8)}…, not listed)` : symbolOf(a))).join(' → ');
});

// approval needed? checked once the amount settles
const needsApproval = ref(false);
let approvalTimer;
watch([fromT, inWei, () => wallet.account], () => {
  clearTimeout(approvalTimer);
  needsApproval.value = false;
  if (!wallet.account || fromT.value === NATIVE || !dex.info || inWei.value === 0n || (route.value && route.value.wrap)) return;
  approvalTimer = setTimeout(async () => {
    try {
      needsApproval.value = (await allowance(fromT.value, dex.info.router)) < inWei.value;
    } catch {
      needsApproval.value = false;
    }
  }, 350);
});
onBeforeUnmount(() => clearTimeout(approvalTimer));

const action = computed(() => {
  if (!wallet.account) return { label: 'Connect wallet', ok: hasWallet() };
  if (!fromT.value || !toT.value) return { label: 'Choose a token', ok: false };
  if (inWei.value === 0n && outWei.value === 0n) return { label: 'Enter an amount', ok: false };
  if (!route.value) return { label: poolSide(fromT.value) === poolSide(toT.value) ? 'Choose another token' : 'No pool for this pair yet', ok: false };
  if (short.value && !known.value) return { label: late.value ? 'Your balance could not be read' : 'Reading your balance…', ok: false };
  if (short.value) return { label: fromT.value === NATIVE ? `Not enough ${T(fromT.value).symbol} (keep 0.05 for fees)` : `Not enough ${T(fromT.value).symbol}`, ok: false };
  if (impact.value > 0.15) return { label: 'Price impact above 15%', ok: false };
  if (exactOutBlocked.value) return { label: 'Type the amount you pay', ok: false };
  const verb = route.value.wrap ? (route.value.wrap === 'wrap' ? 'Wrap' : 'Unwrap') : props.mode === 'trade' ? (side.value === 'buy' ? `Buy ${T(toT.value).symbol}` : `Sell ${T(fromT.value).symbol}`) : 'Swap';
  return { label: needsApproval.value ? `Approve ${T(fromT.value).symbol}, then ${verb[0].toLowerCase()}${verb.slice(1)}` : verb, ok: true };
});

const go = once(goNow);
async function goNow() {
  msg.value = '';
  txHash.value = '';
  if (!wallet.account) {
    try { await connect(); await loadAccount(); } catch (e) { msg.value = walletError(e); }
    return;
  }
  if (!action.value.ok) return;
  // the fields can change while the block is awaited: the message names what was sent
  const gave = `${num(fromUnits(inWei.value, decIn.value))} ${T(fromT.value).symbol}`;
  const got = `${num(fromUnits(outWei.value, decOut.value))} ${T(toT.value).symbol}`;
  try {
    const h = await executeSwap({
      from: fromT.value, to: toT.value, route: route.value, exactOut: exact.value === 'out', slippageBps: prefs.slippageBps,
      onStep: (s) => { busy.value = s === 'approve' ? `Approving ${T(fromT.value).symbol}…` : 'Confirm the swap in your wallet…'; },
    });
    txHash.value = h;
    busy.value = '';
    msg.value = `Done: ${gave} for about ${got}.`;
    amountIn.value = '';
    amountOut.value = '';
    await loadDex();
    await loadAccount();
    emit('done', h);
  } catch (e) {
    if (e.unsure) amountIn.value = amountOut.value = ''; // it may be on its way: not one press away from a second swap
    msg.value = /INSUFFICIENT_OUTPUT_AMOUNT|EXCESSIVE_INPUT_AMOUNT/.test(String(e.message)) ? 'The price moved beyond your slippage tolerance. Nothing was swapped; try again.' : walletError(e);
  } finally {
    busy.value = '';
  }
}

function flip() {
  if (props.mode === 'trade') { side.value = side.value === 'buy' ? 'sell' : 'buy'; return; }
  [fromT.value, toT.value] = [toT.value, fromT.value];
  [amountIn.value, amountOut.value] = [amountOut.value, amountIn.value];
  exact.value = exact.value === 'in' ? 'out' : 'in';
  emit('pair', fromT.value, toT.value);
}
function pick(a) {
  if (picking.value === 'from') { if (a === toT.value) toT.value = fromT.value; fromT.value = a; }
  else { if (a === fromT.value) fromT.value = toT.value; toT.value = a; }
  picking.value = '';
  emit('pair', fromT.value, toT.value);
}
function useMax() {
  const reserve = fromT.value === NATIVE ? NATIVE_RESERVE : 0n; // keep 0.05 of the coin for network fees
  const m = balIn.value > reserve ? balIn.value - reserve : 0n;
  exact.value = 'in';
  amountIn.value = trimZeros(fromUnits(m, decIn.value));
}
const slipOptions = [10, 50, 100];
// a whole number of basis points from 0.01% to 15%; anything else is refused with a reason
const slipErr = ref('');
function customSlip() {
  const r = slippageFromPercent(slipText.value);
  slipErr.value = r.error || '';
  if (r.bps) setSlippage(r.bps);
}
const typeIn = () => { exact.value = 'in'; };
const typeOut = () => { exact.value = 'out'; };
// what the ticket shows, nothing it sends: the bar of the price impact runs to the 15% where the page stops
const impactBar = computed(() => `${Math.min(100, Math.max(1.5, (impact.value / 0.15) * 100))}%`);
const verbNow = computed(() => (props.mode === 'trade' ? (side.value === 'buy' ? 'Buy' : 'Sell') : 'Swap'));
const noWallet = computed(() => !wallet.account && !hasWallet());
</script>

<template>
  <div class="st" data-test="swap-ticket">
    <div class="st-top">
      <div v-if="mode === 'trade'" class="st-side" role="tablist" aria-label="Buy or sell">
        <button type="button" role="tab" :aria-selected="side === 'buy'" :class="{ on: side === 'buy' }" data-test="side-buy" @click="side = 'buy'">Buy {{ symbolOf(base) }}</button>
        <button type="button" role="tab" :aria-selected="side === 'sell'" :class="{ on: side === 'sell', sell: true }" data-test="side-sell" @click="side = 'sell'">Sell {{ symbolOf(base) }}</button>
      </div>
      <h2 v-else>Swap</h2>
      <button type="button" class="st-set" :aria-expanded="slipOpen" aria-label="Slippage tolerance" data-test="slippage" @click="slipOpen = !slipOpen"><span>Slippage </span><b>{{ prefs.slippageBps / 100 }}%</b><Icon name="chevD" /></button>
    </div>
    <div v-if="slipOpen" class="st-slip">
      <span>Slippage tolerance: the swap stops if the price moves more than this before it is mined.</span>
      <div>
        <button v-for="b in slipOptions" :key="b" type="button" class="btn" :class="{ primary: prefs.slippageBps === b }" @click="setSlippage(b)">{{ b / 100 }}%</button>
        <input v-model="slipText" class="st-slip-in" type="text" inputmode="decimal" placeholder="Custom %" aria-label="Custom slippage in percent" @change="customSlip">
      </div>
      <span v-if="slipErr" class="st-slip-warn" role="alert" data-test="slip-err">{{ slipErr }}</span>
      <span v-if="prefs.slippageBps > WARN_SLIPPAGE_BPS" class="st-slip-warn" data-test="slip-warn">Above 5%: another trader can push the price against you by up to {{ prefs.slippageBps / 100 }}% and your swap still goes through.</span>
    </div>

    <WalletNet />
    <div class="st-leg">
      <div class="st-row"><span>{{ mode === 'trade' ? (side === 'buy' ? 'You spend' : 'You sell') : 'You pay' }}</span>
        <span v-if="wallet.account" class="st-bal">Balance <b class="mono">{{ known ? num(fromUnits(balIn, decIn)) : late ? 'not read' : '…' }}</b><button v-if="late" type="button" class="st-link" data-test="bal-again" @click="again">Read again</button><button v-if="known && balIn > 0n" type="button" class="st-link" data-test="max" @click="useMax">Max</button></span>
      </div>
      <div class="st-in">
        <input v-model="amountIn" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount you pay" :style="{ '--n': amountIn.length || 1 }" data-test="amount-in" @input="typeIn">
        <button v-if="mode !== 'trade'" type="button" class="st-tok" data-test="pick-from" @click="picking = 'from'"><TokenIcon :token="T(fromT)" :size="26" /><b>{{ T(fromT).symbol }}</b><Icon name="chevD" /></button>
        <span v-else class="st-tok fixed"><TokenIcon :token="T(fromT)" :size="26" /><b>{{ T(fromT).symbol }}</b></span>
      </div>
    </div>

    <div class="st-mid"><button type="button" class="st-flip" :aria-label="mode === 'trade' ? 'Switch between buy and sell' : 'Switch the two tokens'" data-test="flip" @click="flip"><Icon name="swap" /></button></div>

    <div class="st-leg">
      <div class="st-row"><span>You get{{ exact === 'in' && route && !route.wrap ? ' about' : '' }}</span>
        <span v-if="wallet.account && toT" class="st-bal">Balance <b class="mono">{{ known ? num(fromUnits(balOut, decOut)) : late ? 'not read' : '…' }}</b></span>
      </div>
      <div class="st-in">
        <input v-model="amountOut" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount you get" :style="{ '--n': amountOut.length || 1 }" data-test="amount-out" @input="typeOut">
        <button v-if="mode !== 'trade'" type="button" class="st-tok" :class="{ blank: !toT }" data-test="pick-to" @click="picking = 'to'"><template v-if="toT"><TokenIcon :token="T(toT)" :size="26" /><b>{{ T(toT).symbol }}</b></template><b v-else>Choose</b><Icon name="chevD" /></button>
        <span v-else class="st-tok fixed"><TokenIcon :token="T(toT)" :size="26" /><b>{{ T(toT).symbol }}</b></span>
      </div>
    </div>

    <dl v-if="shown" class="st-facts" aria-live="polite">
      <div><dt>Rate</dt><dd><button type="button" class="st-link" title="Show the other way round" @click="rateFlip = !rateFlip">{{ rate }}</button></dd></div>
      <template v-if="!shown.wrap">
        <template v-if="route">
          <div class="st-min"><dt>{{ exact === 'in' ? 'Minimum received' : 'Maximum paid' }}</dt><dd>{{ limitText }}</dd></div>
          <div><dt>Price impact</dt><dd class="st-imp" :class="{ warn: impact > 0.03, bad: impact > 0.1 }"><i aria-hidden="true"><u :style="{ width: impactBar }"></u></i><span data-test="impact">{{ impact < 0.0001 ? '< 0.01%' : percent(impact) }}</span></dd></div>
          <div><dt>Pool fee</dt><dd>{{ percent(0.003 * hops) }} <small>{{ dex.info && dex.info.protocolFee === 'on' ? `${lpFee()} to liquidity providers, 0.05% to the FeeVault${hops > 1 ? ', per pool' : ''}` : 'to liquidity providers' }}</small></dd></div>
          <div><dt>Time limit</dt><dd>20 minutes <small>after that it no longer goes through</small></dd></div>
        </template>
        <div><dt>Route</dt><dd data-test="route">{{ routeText }}</dd></div>
      </template>
      <div v-else><dt>Route</dt><dd>{{ routeText }}</dd></div>
    </dl>
    <p v-else-if="toT && poolSide(fromT) !== poolSide(toT)" class="st-note">No pool connects these two tokens yet. <RouterLink class="dx-link" to="/liquidity">Add liquidity</RouterLink> for them and they can be swapped.</p>
    <div v-else-if="mode === 'swap' && !toT && dex.info && !dex.info.pairs.some((p) => !p.empty)" class="st-first">
      <p><b>Ready for the first pool.</b> Until then {{ T(NATIVE).symbol }} can be wrapped into WOYS and back, 1&nbsp;to&nbsp;1.</p>
      <button type="button" class="btn" @click="picking = 'to'; pick(dex.info.woys)">Wrap {{ T(NATIVE).symbol }}</button>
    </div>
    <p v-if="impactWarn" class="st-warn" :class="{ bad: impact > 0.1 }" role="status" data-test="impact-warn"><b>{{ impact > 0.1 ? 'High price impact' : 'Price impact' }}: {{ percent(impact) }}.</b> This swap moves the pool's price against you: you get about {{ percent(impact) }} less than the current rate. {{ impact > 0.15 ? 'Above 15% the page does not send a swap. ' : '' }}A smaller amount costs less.</p>
    <p v-if="exactOutBlocked" class="st-warn" data-test="exact-out-blocked"><b>Type the amount you pay instead.</b> A token on this route is not on the OysBio list and may keep part of every transfer, so an exact amount to receive cannot be guaranteed. A swap from the amount you pay stops on its own when less than "Minimum received" would arrive.</p>
    <p v-if="dex.stale" class="st-warn" data-test="stale"><b>The prices may be old.</b> The pools could not be read again; what you see was read at {{ new Date(dex.readAt).toLocaleTimeString() }}. A swap reads the pools again before it is sent.</p>
    <p v-for="t in hopsUnlisted" :key="'hop' + t.address" class="st-warn" data-test="unlisted-hop"><b>This route passes through {{ t.symbol }}, which is not on the OysBio list.</b> No route through listed tokens exists for this pair. Check its address <a :href="explorerHref(`/token/${t.address}`)" target="_blank" rel="noopener">{{ t.address.slice(0, 10) }}…</a> before you trade.</p>
    <p v-for="t in unlisted" :key="t.address" class="st-warn" data-test="unlisted"><b>{{ t.symbol }} is not on the OysBio list.</b> <template v-if="t.issuer && t.issuer.studio"> Made with OysBio Studio; the issuer is its creator<template v-if="t.issuer.creator"> <a class="mono" :href="explorerHref(`/address/${t.issuer.creator}`)" target="_blank" rel="noopener">{{ t.issuer.creator.slice(0, 10) }}…</a></template>, not OysBio.</template> Anyone can create a token with any name and picture. Check its address <a :href="explorerHref(`/token/${t.address}`)" target="_blank" rel="noopener">{{ t.address.slice(0, 10) }}…</a> before you trade.</p>

    <div class="st-end">
      <ol v-if="needsApproval && action.ok || busy" class="st-steps" :class="{ one: !needsApproval }">
        <li v-if="needsApproval" :class="{ on: /^Approving/.test(busy), done: busy && !/^Approving/.test(busy) }"><b>Approve</b>exactly this amount, once</li>
        <li :class="{ on: busy && !/^Approving/.test(busy) }"><b>{{ verbNow }}</b>confirm it in your wallet</li>
      </ol>
      <button class="btn primary st-go" type="button" :class="{ busy: !!busy }" :disabled="!!busy || !action.ok" data-test="swap-go" @click="go">{{ busy || action.label }}</button>
      <p v-if="!wallet.account && !msg" class="st-hint">{{ noWallet ? 'No browser wallet found. Install OysBio Wallet or another EVM wallet, then reload.' : 'Connecting shows your balances. Nothing is signed until you confirm it in your wallet.' }}</p>
      <p v-if="msg" class="st-msg" :class="txHash ? 'ok' : 'no'" role="status" data-test="swap-msg">{{ msg }} <a v-if="txHash" :href="explorerHref(`/tx/${txHash}`)" target="_blank" rel="noopener">View transaction ↗</a></p>
    </div>

    <TokenPicker v-if="picking" :exclude="picking === 'from' ? toT : fromT" @pick="pick" @close="picking = ''" />
  </div>
</template>
