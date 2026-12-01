<script setup>
// The swap ticket: what you pay, what you get, the route and its costs, and one button that does the next step
// (connect, approve, swap). In "trade" mode the pair is fixed and a Buy/Sell switch sets the direction.
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import TokenIcon from './TokenIcon.vue';
import TokenPicker from './TokenPicker.vue';
import Icon from './Icon.vue';
import {
  dex, NATIVE, showToken, symbolOf, decimalsOf, balanceOf, toUnits, fromUnits, num, percent, quoteRoute, executeSwap,
  allowance, loadDex, loadAccount, prefs, setSlippage, poolSide, isListed, lpFee,
} from '../lib/dex.js';
import { withSlippage } from '../lib/swap-core.js';
import { wallet, hasWallet, connect, walletError } from '../lib/wallet.js';
import { explorerHref } from '../lib/net.js';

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
const short = computed(() => wallet.account && inWei.value > balIn.value);
const impact = computed(() => (route.value ? route.value.impact : 0));
const hops = computed(() => (route.value && !route.value.wrap ? route.value.path.length - 1 : 0));
const unlisted = computed(() => [fromT.value, toT.value].filter((a) => a && !isListed(a)).map((a) => T(a)));
const rateFlip = ref(false);
const rate = computed(() => {
  if (!route.value || inWei.value === 0n || outWei.value === 0n) return '';
  const a = Number(fromUnits(inWei.value, decIn.value)), b = Number(fromUnits(outWei.value, decOut.value));
  return rateFlip.value ? `1 ${T(toT.value).symbol} = ${num(a / b)} ${T(fromT.value).symbol}` : `1 ${T(fromT.value).symbol} = ${num(b / a)} ${T(toT.value).symbol}`;
});
const limitText = computed(() => {
  if (!route.value || route.value.wrap) return '';
  return exact.value === 'in'
    ? `${num(fromUnits(withSlippage(outWei.value, prefs.slippageBps), decOut.value))} ${T(toT.value).symbol}`
    : `${num(fromUnits(withSlippage(inWei.value, prefs.slippageBps, true), decIn.value))} ${T(fromT.value).symbol}`;
});
const routeText = computed(() => {
  if (!route.value) return '';
  if (route.value.wrap) return route.value.wrap === 'wrap' ? `Wrap ${T(NATIVE).symbol} into WOYS, 1 to 1` : `Unwrap WOYS into ${T(NATIVE).symbol}, 1 to 1`;
  return route.value.path.map((a, i) => (i === 0 ? T(fromT.value).symbol : i === route.value.path.length - 1 ? T(toT.value).symbol : symbolOf(a))).join(' → ');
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
  if (short.value) return { label: `Not enough ${T(fromT.value).symbol}`, ok: false };
  if (impact.value > 0.15) return { label: 'Price impact above 15%', ok: false };
  const verb = route.value.wrap ? (route.value.wrap === 'wrap' ? 'Wrap' : 'Unwrap') : props.mode === 'trade' ? (side.value === 'buy' ? `Buy ${T(toT.value).symbol}` : `Sell ${T(fromT.value).symbol}`) : 'Swap';
  return { label: needsApproval.value ? `Approve ${T(fromT.value).symbol}, then ${verb.toLowerCase()}` : verb, ok: true };
});

async function go() {
  msg.value = '';
  txHash.value = '';
  if (!wallet.account) {
    try { await connect(); await loadAccount(); } catch (e) { msg.value = walletError(e); }
    return;
  }
  if (!action.value.ok) return;
  try {
    const h = await executeSwap({
      from: fromT.value, to: toT.value, route: route.value, exactOut: exact.value === 'out', slippageBps: prefs.slippageBps,
      onStep: (s) => { busy.value = s === 'approve' ? `Approving ${T(fromT.value).symbol}…` : 'Confirm the swap in your wallet…'; },
    });
    txHash.value = h;
    busy.value = '';
    msg.value = `Done: ${num(fromUnits(inWei.value, decIn.value))} ${T(fromT.value).symbol} for about ${num(fromUnits(outWei.value, decOut.value))} ${T(toT.value).symbol}.`;
    amountIn.value = '';
    amountOut.value = '';
    await loadDex();
    await loadAccount();
    emit('done', h);
  } catch (e) {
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
  const reserve = fromT.value === NATIVE ? 5n * 10n ** 16n : 0n; // keep 0.05 of the coin for network fees
  const m = balIn.value > reserve ? balIn.value - reserve : 0n;
  exact.value = 'in';
  amountIn.value = trimZeros(fromUnits(m, decIn.value));
}
const slipOptions = [10, 50, 100];
function customSlip() {
  const v = Number(slipText.value);
  if (v > 0 && v <= 50) setSlippage(Math.round(v * 100));
}
const typeIn = () => { exact.value = 'in'; };
const typeOut = () => { exact.value = 'out'; };
</script>

<template>
  <div class="st" data-test="swap-ticket">
    <div v-if="mode === 'trade'" class="st-side" role="tablist" aria-label="Buy or sell">
      <button type="button" role="tab" :aria-selected="side === 'buy'" :class="{ on: side === 'buy' }" data-test="side-buy" @click="side = 'buy'">Buy {{ symbolOf(base) }}</button>
      <button type="button" role="tab" :aria-selected="side === 'sell'" :class="{ on: side === 'sell', sell: true }" data-test="side-sell" @click="side = 'sell'">Sell {{ symbolOf(base) }}</button>
    </div>

    <div class="st-leg">
      <div class="st-row"><span>{{ mode === 'trade' ? (side === 'buy' ? 'You spend' : 'You sell') : 'You pay' }}</span>
        <span v-if="wallet.account" class="st-bal">Balance <b class="mono">{{ num(fromUnits(balIn, decIn)) }}</b><button v-if="balIn > 0n" type="button" class="st-link" data-test="max" @click="useMax">Max</button></span>
      </div>
      <div class="st-in">
        <input v-model="amountIn" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount you pay" data-test="amount-in" @input="typeIn">
        <button v-if="mode !== 'trade'" type="button" class="st-tok" data-test="pick-from" @click="picking = 'from'"><TokenIcon :token="T(fromT)" :size="26" /><b>{{ T(fromT).symbol }}</b><Icon name="chevD" /></button>
        <span v-else class="st-tok fixed"><TokenIcon :token="T(fromT)" :size="26" /><b>{{ T(fromT).symbol }}</b></span>
      </div>
    </div>

    <div class="st-mid"><button type="button" class="st-flip" :aria-label="mode === 'trade' ? 'Switch between buy and sell' : 'Switch the two tokens'" data-test="flip" @click="flip"><Icon name="swap" /></button></div>

    <div class="st-leg">
      <div class="st-row"><span>You get{{ exact === 'in' && route && !route.wrap ? ' about' : '' }}</span>
        <span v-if="wallet.account && toT" class="st-bal">Balance <b class="mono">{{ num(fromUnits(balOut, decOut)) }}</b></span>
      </div>
      <div class="st-in">
        <input v-model="amountOut" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount you get" data-test="amount-out" @input="typeOut">
        <button v-if="mode !== 'trade'" type="button" class="st-tok" :class="{ empty: !toT }" data-test="pick-to" @click="picking = 'to'"><template v-if="toT"><TokenIcon :token="T(toT)" :size="26" /><b>{{ T(toT).symbol }}</b></template><b v-else>Choose</b><Icon name="chevD" /></button>
        <span v-else class="st-tok fixed"><TokenIcon :token="T(toT)" :size="26" /><b>{{ T(toT).symbol }}</b></span>
      </div>
    </div>

    <dl v-if="route && (inWei > 0n || outWei > 0n)" class="st-facts" aria-live="polite">
      <div><dt>Rate</dt><dd><button type="button" class="st-link plain" title="Show the other way round" @click="rateFlip = !rateFlip">{{ rate }}</button></dd></div>
      <template v-if="!route.wrap">
        <div><dt>Price impact</dt><dd :class="{ warn: impact > 0.03, bad: impact > 0.1 }" data-test="impact">{{ impact < 0.0001 ? '< 0.01%' : percent(impact) }}</dd></div>
        <div><dt>{{ exact === 'in' ? 'Minimum received' : 'Maximum paid' }}</dt><dd class="mono">{{ limitText }}</dd></div>
        <div><dt>Pool fee</dt><dd>{{ percent(0.003 * hops) }} <small>{{ dex.info && dex.info.protocolFee === 'on' ? `${lpFee()} to liquidity providers, 0.05% to the Treasury${hops > 1 ? ', per pool' : ''}` : 'to liquidity providers' }}</small></dd></div>
        <div><dt>Route</dt><dd data-test="route">{{ routeText }}</dd></div>
        <div><dt>Slippage tolerance</dt><dd><button type="button" class="st-link plain" data-test="slippage" @click="slipOpen = !slipOpen">{{ prefs.slippageBps / 100 }}%</button></dd></div>
      </template>
      <div v-else><dt>Route</dt><dd>{{ routeText }}</dd></div>
    </dl>
    <p v-for="t in unlisted" :key="t.address" class="st-warn" data-test="unlisted"><b>{{ t.symbol }} is not on the OysBio list.</b> Anyone can create a token with any name and picture. Check its address <a :href="explorerHref(`/token/${t.address}`)" target="_blank" rel="noopener">{{ t.address.slice(0, 10) }}…</a> before you trade.</p>
    <div v-if="slipOpen" class="st-slip">
      <span>Slippage tolerance: the swap stops if the price moves more than this before it is mined.</span>
      <div>
        <button v-for="b in slipOptions" :key="b" type="button" class="btn sm" :class="{ primary: prefs.slippageBps === b }" @click="setSlippage(b)">{{ b / 100 }}%</button>
        <input v-model="slipText" class="st-slip-in" type="text" inputmode="decimal" placeholder="Custom %" aria-label="Custom slippage in percent" @change="customSlip">
      </div>
      <span v-if="prefs.slippageBps > 500" class="st-slip-warn" data-test="slip-warn">Above 5%: another trader can push the price against you by up to {{ prefs.slippageBps / 100 }}% and your swap still goes through.</span>
    </div>

    <button class="btn primary st-go" type="button" :disabled="!!busy || !action.ok" data-test="swap-go" @click="go">{{ busy || action.label }}</button>
    <p v-if="msg" class="st-msg" data-test="swap-msg">{{ msg }} <a v-if="txHash" :href="explorerHref(`/tx/${txHash}`)" target="_blank" rel="noopener">View transaction ↗</a></p>

    <TokenPicker v-if="picking" :exclude="picking === 'from' ? toT : fromT" @pick="pick" @close="picking = ''" />
  </div>
</template>

<style scoped>
.st { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; }
.st-side { display: grid; grid-template-columns: 1fr 1fr; margin-bottom: 14px; border: 1px solid var(--border); border-radius: 12px; padding: 3px; background: var(--surface-2); }
.st-side button { height: 38px; border: 0; border-radius: 9px; background: none; color: var(--text-2); font: 600 14px var(--font); cursor: pointer; }
.st-side button.on { background: var(--surface); color: var(--text); box-shadow: var(--shadow-sm); }
.st-side button.on:not(.sell) { color: var(--ok); }
.st-side button.on.sell { color: var(--bad); }
.st-leg { padding: 16px 18px 18px; border: 1px solid var(--border); border-radius: 16px; background: var(--bg); }
.st-leg:focus-within { border-color: var(--border-strong); }
.st-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 12.5px; color: var(--text-3); font-weight: 600; }
.st-bal { display: inline-flex; gap: 6px; align-items: baseline; font-weight: 500; }
.st-bal b { color: var(--text-2); font-weight: 500; }
.st-in { display: flex; align-items: center; gap: 12px; margin-top: 8px; }
.st-in input { flex: 1; min-width: 0; border: 0; background: none; outline: none; padding: 0; color: var(--text); font: 600 34px/1.15 var(--display); letter-spacing: -0.04em; font-variant-numeric: tabular-nums; }
.st-in input::placeholder { color: var(--text-3); opacity: .5; }
.st-tok { display: inline-flex; align-items: center; gap: 8px; flex: none; height: 42px; padding: 0 12px 0 8px; border-radius: 21px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; }
.st-tok b { font: 600 15px var(--font); }
.st-tok:hover { border-color: var(--border-strong); }
.st-tok.fixed { cursor: default; }
.st-tok.empty { padding-left: 14px; }
.st-mid { display: grid; place-items: center; height: 10px; position: relative; z-index: 1; }
.st-flip { width: 38px; height: 38px; display: grid; place-items: center; border-radius: 12px; border: 4px solid var(--surface); background: var(--surface-2); color: var(--text-2); cursor: pointer; }
.st-flip:hover { color: var(--text); background: var(--border); }
.st-facts { margin: 16px 2px 0; display: grid; gap: 8px; font-size: 13px; }
.st-facts div { display: flex; justify-content: space-between; gap: 16px; }
.st-facts dt { color: var(--text-3); }
.st-facts dd { margin: 0; text-align: right; color: var(--text); font-variant-numeric: tabular-nums; }
.st-facts dd small { color: var(--text-3); }
.st-facts dd.warn { color: var(--warn); }
.st-facts dd.bad { color: var(--bad); font-weight: 600; }
.st-link { border: 0; background: none; padding: 0; color: var(--brand); font: 600 12.5px var(--font); cursor: pointer; }
.st-link.plain { color: var(--text); font-weight: 500; font-size: 13px; text-decoration: underline dotted; text-underline-offset: 3px; }
.st-slip { display: grid; gap: 10px; margin-top: 12px; padding: 12px 14px; border-radius: 12px; background: var(--surface-2); font-size: 12.5px; color: var(--text-2); }
.st-slip div { display: flex; gap: 8px; flex-wrap: wrap; }
.st-slip-warn { color: var(--warn); font-weight: 600; }
.st-slip-in { width: 96px; height: 30px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font: 500 12.5px var(--font); }
.st-warn { margin: 12px 2px 0; padding: 10px 12px; border-radius: 10px; background: var(--warn-soft); color: var(--text-2); font-size: 12.5px; line-height: 1.5; }
.st-warn b { color: var(--warn); }
.st-warn a { color: var(--brand); }
.st-go { width: 100%; height: 52px; margin-top: 18px; border-radius: 14px; font-size: 15px; justify-content: center; }
.st-go[disabled] { cursor: not-allowed; }
.st-msg { margin: 12px 2px 0; font-size: 13px; color: var(--text-2); }
.st-msg a { color: var(--brand); font-weight: 600; }
@media (max-width: 520px) {
  .st-leg { padding: 14px 14px 16px; }
  .st-in input { font-size: 28px; }
}
</style>
