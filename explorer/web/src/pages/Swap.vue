<script setup>
// Swap: any two tokens at the pool price, through up to three pools. The markets beside the ticket set the pair.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SwapTicket from '../components/SwapTicket.vue';
import TokenIcon from '../components/TokenIcon.vue';
import DexClosed from '../components/DexClosed.vue';
import PoolCurve from '../components/PoolCurve.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { dex, NATIVE, loadDex, loadAccount, showToken, pairLabel, num, money, percent, lpFee, prefs, isTrustedPool } from '../lib/dex.js';
import { wallet, restoreAccount } from '../lib/wallet.js';
import { isTestnet } from '../lib/store.js';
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
  // the default "get" token comes only from a pool of listed tokens (DN2); without one the ticket says "Choose"
  const p = !to.value && dex.info && dex.info.enabled ? dex.info.pairs.find((x) => !x.empty && isTrustedPool(x)) : null;
  if (p) to.value = p.quote === dex.info.woys ? p.base : p.quote;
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

let t;
onMounted(async () => {
  await restoreAccount().catch(() => {});
  await loadDex();
  fromQuery();
  await loadAccount().catch(() => {});
  t = setInterval(async () => { await loadDex(); }, 15000);
});
onBeforeUnmount(() => clearInterval(t));
watch(() => wallet.account, () => loadAccount().catch(() => {}));
</script>

<template>
<div class="dx">
    <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Swap']" title="Swap" quiet="from your own wallet." sub="The decentralized exchange (DEX) of OysBio Chain: one token for another at the pool price, by the best route through up to three pools." />
    <div class="wrap desk pg-wrap">
      <Loading v-if="!dex.info && !dex.error" />
      <ErrorState v-else-if="dex.error" :message="dex.error" />
      <DexClosed v-else-if="!dex.info.enabled" what="Swap" page="swap" />
      <template v-else>
        <div v-if="isTestnet()" class="notice warn"><b>Testnet.</b> The tokens here are test assets with no value; prices are set by the test pools, not by any market.</div>
        <div class="dx-deal">
          <section class="card iv pg-act dx-ticket" aria-label="Swap"><SwapTicket :from="from" :to="to" @pair="onPair" /></section>
          <section class="card pg-win dx-win" aria-labelledby="mk-h">
            <div class="card-h"><h2 id="mk-h">Markets</h2><span class="sub">{{ markets.length }} {{ markets.length === 1 ? 'pool' : 'pools' }}<template v-if="markets.length">, deepest first</template></span></div>
            <template v-if="!markets.length">
              <p class="sw-none" data-test="no-pools"><b>No pools yet.</b> A pool starts with its first deposit: <RouterLink to="/liquidity">add liquidity</RouterLink> for two tokens and they can be swapped here. This is how it will set the price:</p>
              <PoolCurve />
            </template>
            <div v-else class="table-wrap"><table class="sw-mk">
              <thead><tr><th>Pool</th><th class="r">Price</th><th class="r hide-xs">24h</th><th class="r hide-s">Liquidity</th></tr></thead>
              <tbody>
                <tr v-for="p in markets" :key="p.address" class="dx-row" :class="{ on: isOn(p) }" tabindex="0" :data-pool="pairLabel(p)" @click="openMarket(p)" @keydown.enter="openMarket(p)">
                  <td><span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(p.base)" :size="24" /><TokenIcon :token="showToken(p.quote)" :size="24" /></span><b>{{ pairLabel(p) }}</b></span></td>
                  <td class="r mono">{{ num(p.price) }}</td>
                  <td class="r mono hide-xs" :class="p.change24h > 0 ? 'up' : p.change24h < 0 ? 'down' : 'faint'">{{ p.change24h == null ? '—' : (p.change24h > 0 ? '+' : '') + percent(p.change24h) }}</td>
                  <td class="r mono hide-s">{{ money(p.liquidityUsd, valueUnit) }}<span class="dx-depth" aria-hidden="true"><i :style="{ width: `${((p.liquidityUsd || 0) / deepest) * 100}%` }" /></span></td>
                </tr>
              </tbody>
            </table></div>
          </section>
        </div>
        <div class="card pg-stats dx-stats">
          <div class="pg-stat"><span>Pool fee</span><b>0.30%</b><small>{{ lpFee() === '0.25%' ? '0.25% to the liquidity providers, 0.05% to the OysBio FeeVault' : 'all of it to the liquidity providers' }}</small></div>
          <div class="pg-stat"><span>Route</span><b>1 to 3 <i>pools</i></b><small>every path is priced, the best one is used</small></div>
          <div class="pg-stat"><span>Price limit</span><b>{{ prefs.slippageBps / 100 }}%</b><small>if the price moves more than this, nothing is swapped</small></div>
          <div class="pg-stat"><span>Contracts</span><b class="sw-c"><a :href="explorerHref(`/address/${dex.info.router}`)">Router</a> <a :href="explorerHref(`/address/${dex.info.factory}`)">Factory</a></b><small>Uniswap V2 code, verified on the explorer</small></div>
          <div class="pg-stat"><span>Custody</span><b>None</b><small>swaps run from your own wallet straight against the pool contracts; OysBio never holds your coins, and the 0.05% share goes to the FeeVault, which only the 48-hour Treasury timelock can move</small></div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sw-mk td { height: 58px; }
.sw-none { margin: 0; padding: 20px 24px 8px; font-size: 15px; line-height: 1.6; color: var(--t2); }
.sw-none b { font-weight: 600; color: var(--t1); }
.sw-none a { border-bottom: 1px solid var(--link); color: var(--t1); }
.sw-c { display: flex; flex-wrap: wrap; gap: 2px 14px; }
@media (max-width: 720px) { .sw-c { font-size: 20px !important; } }
</style>
