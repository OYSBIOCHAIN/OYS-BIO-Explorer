<script setup>
// Swap: any two tokens at the pool price, through up to three pools. The markets beside the ticket set the pair.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SwapTicket from '../components/SwapTicket.vue';
import TokenIcon from '../components/TokenIcon.vue';
import DexClosed from '../components/DexClosed.vue';
import DexFault from '../components/DexFault.vue';
import PoolTake from '../components/PoolTake.vue';
import PairLine from '../components/PairLine.vue';
import { PageHead, Loading } from '../components/Ui.js';
import '../styles/dexdesk.css';
import { dex, NATIVE, loadDex, loadAccount, showToken, symbolOf, pairLabel, num, money, percent, lpFee, prefs, isTrustedPool, quoteRoute, decimalsOf, fromUnits } from '../lib/dex.js';
import { wallet, restoreAccount } from '../lib/wallet.js';
import { isTestnet } from '../lib/store.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { explorerHref } from '../lib/net.js';

const route = useRoute();
const router = useRouter();
const from = ref(NATIVE);
const to = ref('');

// ?from=&to= take a symbol or an address
function resolve(v) {
  if (!v || !dex.info || !dex.info.enabled) return '';
  const s = String(v).toLowerCase();
  const t = dex.info.tokens.find((x) => x.address === s) || dex.info.tokens.find((x) => (x.native || x.listed) && x.symbol.toLowerCase() === s);
  return t ? t.address : '';
}
function fromQuery() {
  const f = resolve(route.query.from), t = resolve(route.query.to);
  if (f) from.value = f;
  if (t) to.value = t;
  if (to.value === from.value) to.value = ''; // never one token on both sides
  // the default "get" token comes only from a pool of listed tokens; without one the ticket says "Choose"
  const pays = (x) => x === native(from.value) || native(x) === native(from.value);
  const good = !to.value && dex.info && dex.info.enabled ? dex.info.pairs.filter((x) => !x.empty && isTrustedPool(x)) : [];
  const p = good.find((x) => pays(x.base) || pays(x.quote)) || good[0];
  if (p) {
    const first = p.quote === dex.info.woys ? p.base : p.quote;
    to.value = native(pays(first) ? (first === p.base ? p.quote : p.base) : first);
  }
}
function onPair(f, t) {
  from.value = f;
  to.value = t;
  // the address, not the symbol: two tokens may have one name. The symbol only for a token of the OysBio list.
  const sym = (a) => { const t = showToken(a); return t && (t.native || t.listed) ? t.symbol : a; };
  router.replace({ query: { from: sym(f), to: sym(t) } });
}
const markets = computed(() => (dex.info && dex.info.enabled ? dex.info.pairs.filter((p) => !p.empty).sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0)) : []));
// a market row opens the ticket on "pay with the quote, get the base"
const openMarket = (p) => onPair(p.quote === dex.info.woys ? NATIVE : p.quote, p.base === dex.info.woys ? NATIVE : p.base);
const deepest = computed(() => Math.max(...markets.value.map((p) => p.liquidityUsd || 0), 1));
const native = (a) => (a === dex.info.woys ? NATIVE : a);
const isOn = (p) => { const s = [native(p.base), native(p.quote)]; return s.includes(native(from.value)) && s.includes(native(to.value)); };
const valueUnit = computed(() => (isTestnet() ? 'tUSD' : '$'));
// the picture beside the ticket: the price along the way one whole token would take now
const way = computed((old) => {
  const q = dex.info && dex.info.enabled && from.value && to.value ? quoteRoute(from.value, to.value, 10n ** BigInt(decimalsOf(from.value))) : null;
  const p = q && !q.wrap ? q.path : [];
  return old && old.join() === p.join() ? old : p;
});
const reserveOf = (p, a) => num(fromUnits(a === p.token0 ? p.reserve0 : p.reserve1, a === p.token0 ? p.token0Decimals : p.token1Decimals), 2);
const all = ref(false);

let t;
let placed = false; // the pair is chosen once, when the exchange first answers
async function read() {
  await loadDex();
  if (placed || !dex.info) return;
  placed = true;
  fromQuery();
  await loadAccount().catch(() => {});
}
onMounted(async () => {
  await restoreAccount().catch(() => {});
  await read();
  t = everySeen(read, 15000);
});
onBeforeUnmount(() => clearSeen(t));
watch(() => wallet.account, () => loadAccount().catch(() => {}));
</script>

<template>
<div class="dx dq">
    <div class="wrap desk pg-wrap dq-desk">
      <div class="dq-bench">
        <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Swap']" title="Swap" quiet="from your own wallet." sub="The decentralized exchange (DEX) of OysBio Chain: one token for another at the pool price, by the best route through up to three pools.">
          <template #after><p v-if="isTestnet()" class="dq-test"><b>Testnet.</b> The tokens here are test assets with no value; prices are set by the test pools, not by any market.</p></template>
        </PageHead>
        <template v-if="!dex.info && !dex.error">
          <section class="card iv pg-act dx-ticket dq-wait" aria-hidden="true"><i></i><i></i><i></i><i></i></section>
          <section class="card dq-pic"><Loading /></section>
        </template>
        <template v-else-if="dex.info && dex.info.enabled && !dex.error">
          <section class="card iv pg-act dx-ticket" aria-label="Swap"><SwapTicket :from="from" :to="to" @pair="onPair" /></section>
          <section class="card pg-win dq-pic" :aria-label="way.length ? 'Price of this pair' : 'How a pool sets its price'">
            <PairLine v-if="way.length" :path="way" />
            <template v-else>
              <p v-if="!markets.length" class="sw-none" data-test="no-pools"><b>No pools yet.</b> A pool starts with its first deposit: <RouterLink to="/liquidity">add liquidity</RouterLink> for two tokens and they can be swapped here. This is how it will set the price:</p>
              <p v-else class="sw-none"><b>How a pool sets its price.</b> Choose two tokens to see the price of their pool.</p>
              <PoolTake />
            </template>
          </section>
        </template>
        <template v-else-if="dex.error">
          <DexFault :message="dex.error" :read="read" />
          <section class="card pg-win dq-pic" aria-label="How a pool sets its price"><p class="dq-say"><b>How a pool sets its price.</b> Move the slider to see it on an example.</p><PoolTake /></section>
        </template>
      </div>
      <DexClosed v-if="dex.info && !dex.info.enabled" what="Swap" page="swap" />
      <template v-else-if="dex.info">
        <section v-if="markets.length" class="card pg-win dx-win" aria-labelledby="mk-h">
          <div class="card-h"><h2 id="mk-h">Markets</h2><span class="sub">{{ markets.length }} {{ markets.length === 1 ? 'pool' : 'pools' }}, deepest first</span></div>
          <div class="table-wrap"><table class="sw-mk">
            <thead><tr><th>Pool</th><th class="r">Price</th><th class="r">24h</th><th class="r hide-s">In the pool</th><th class="r">Liquidity</th></tr></thead>
            <tbody>
              <tr v-for="p in all ? markets : markets.slice(0, 10)" :key="p.address" class="dx-row" :class="{ on: isOn(p) }" tabindex="0" :data-pool="pairLabel(p)" @click="openMarket(p)" @keydown.enter="openMarket(p)">
                <td><span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(p.base)" :size="30" /><TokenIcon :token="showToken(p.quote)" :size="30" /></span><span class="dq-nm"><b>{{ pairLabel(p) }}</b><small v-if="!isTrustedPool(p)" class="dq-unl" data-test="pool-unlisted">not listed</small><small class="only-s">{{ money(p.liquidityUsd, valueUnit) }}<i> in the pool</i></small></span></span></td>
                <td class="r mono">{{ num(p.price) }}</td>
                <td class="r mono" :class="!p.trades24h ? 'faint' : p.change24h > 0 ? 'up' : p.change24h < 0 ? 'down' : 'faint'">{{ p.change24h == null || !p.trades24h ? '—' : (p.change24h > 0 ? '+' : '') + percent(p.change24h) }}</td>
                <td class="r hide-s"><span class="dq-in">{{ reserveOf(p, p.base) }} {{ symbolOf(p.base) }}</span><span class="dq-in">{{ reserveOf(p, p.quote) }} {{ symbolOf(p.quote) }}</span></td>
                <td class="r mono">{{ money(p.liquidityUsd, valueUnit) }}<span class="dx-depth" aria-hidden="true"><i :style="{ width: `${((p.liquidityUsd || 0) / deepest) * 100}%` }" /></span></td>
              </tr>
            </tbody>
          </table></div>
          <div v-if="markets.length > 10" class="card-f"><button type="button" class="dx-more" @click="all = !all">{{ all ? 'Show the 10 deepest' : `Show all ${markets.length}` }}</button></div>
        </section>
        <details class="card dq-how">
          <summary><b class="dq-h">How swaps work</b><span>0.30% fee, best route of 1 to 3 pools, nobody holds your coins</span></summary>
          <dl>
            <div><dt>Pool fee: 0.30%</dt><dd>{{ lpFee() === '0.25%' ? '0.25% to the liquidity providers, 0.05% to the OysBio FeeVault' : 'all of it to the liquidity providers' }}.</dd></div>
            <div><dt>Route: 1 to 3 pools</dt><dd>Every path is priced, the best one is used.</dd></div>
            <div><dt>Price limit: {{ prefs.slippageBps / 100 }}%</dt><dd>If the price moves more than this, nothing is swapped.</dd></div>
            <div><dt>Contracts</dt><dd><a :href="explorerHref(`/address/${dex.info.router}`)">Router</a> and <a :href="explorerHref(`/address/${dex.info.factory}`)">Factory</a>: Uniswap V2 code, verified on the explorer.</dd></div>
            <div class="sw-wide"><dt>Custody: none</dt><dd>Swaps run from your own wallet straight against the pool contracts; OysBio never holds your coins, and the 0.05% share goes to the FeeVault, which only the 48-hour Treasury timelock can move.</dd></div>
          </dl>
        </details>
      </template>
    </div>
  </div>
</template>

<style scoped>
.dq-unl { display: block; font-size: var(--fs-label); color: var(--warn); }
.sw-none { margin: 0; padding: 22px 28px 4px; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); text-wrap: pretty; }
.sw-none b { font-weight: 600; color: var(--t1); }
.sw-none a { border-bottom: 1px solid var(--link); color: var(--t1); }
.sw-wide { grid-column: 1 / -1; }
.sw-mk th:first-child { width: 27%; }
@media (max-width: 720px) {
  .sw-none { padding: 18px 18px 4px; }
  /* two lines a row: name and price, below them the depth and the day */
  .sw-mk, .sw-mk tbody { display: block; } .sw-mk thead { display: none; }
  .sw-mk tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 2px 12px; min-height: 68px; padding: 11px 8px; border-bottom: 1px solid var(--hair); }
  .sw-mk tr:last-child { border-bottom: 0; }
  html.night .dq .sw-mk td { height: auto; padding: 0 !important; border: 0; background: none; }
  .sw-mk td:nth-child(1) { grid-area: 1 / 1 / 3 / 2; } .sw-mk td:nth-child(2) { grid-area: 1 / 2; align-self: end; font-size: var(--fs-small) !important; } .sw-mk td:nth-child(3) { grid-area: 2 / 2; align-self: start; font-size: var(--fs-small) !important; }
  html.night .dq .sw-mk td:nth-child(5) { display: none; }
}
</style>
