<script setup>
// Swap: any two tokens at the pool price, through up to three pools. The markets beside the ticket set the pair.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SwapTicket from '../components/SwapTicket.vue';
import TokenIcon from '../components/TokenIcon.vue';
import DexClosed from '../components/DexClosed.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { dex, NATIVE, loadDex, loadAccount, showToken, pairLabel, num, money, percent, feeText } from '../lib/dex.js';
import { wallet, restoreAccount } from '../lib/wallet.js';
import { isTestnet } from '../lib/store.js';
import { short } from '../lib/format.js';
import { explorerHref } from '../lib/net.js';

const route = useRoute();
const router = useRouter();
const from = ref(NATIVE);
const to = ref('');

// ?from=&to= take a symbol or an address
function resolve(v) {
  if (!v || !dex.info || !dex.info.enabled) return '';
  const s = String(v).toLowerCase();
  const t = dex.info.tokens.find((x) => x.address === s || x.symbol.toLowerCase() === s);
  return t ? t.address : '';
}
function fromQuery() {
  const f = resolve(route.query.from), t = resolve(route.query.to);
  if (f) from.value = f;
  if (t) to.value = t;
  if (!to.value && dex.info && dex.info.enabled && dex.info.pairs.length) {
    const p = dex.info.pairs[0];
    to.value = p.quote === dex.info.woys ? p.base : p.quote;
  }
}
function onPair(f, t) {
  from.value = f;
  to.value = t;
  const sym = (a) => (showToken(a) || {}).symbol || a;
  router.replace({ query: { from: sym(f), to: sym(t) } });
}
const markets = computed(() => (dex.info && dex.info.enabled ? dex.info.pairs.filter((p) => !p.empty).sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0)) : []));
// a market row opens the ticket on "pay with the quote, get the base"
const openMarket = (p) => onPair(p.quote === dex.info.woys ? NATIVE : p.quote, p.base === dex.info.woys ? NATIVE : p.base);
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
  <div>
    <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Swap']" title="Swap" sub="Trade one token for another straight from your wallet, at the price in the pools. Each pool takes 0.30%: most of it goes to the people who provide the liquidity." />
    <div class="wrap pg-wrap">
      <Loading v-if="!dex.info && !dex.error" />
      <ErrorState v-else-if="dex.error" :message="dex.error" />
      <DexClosed v-else-if="!dex.info.enabled" what="Swap" page="swap" />
      <template v-else>
        <p v-if="isTestnet()" class="dx-test"><b>Testnet.</b> The tokens here are test assets with no value; prices are set by the test pools, not by any market.</p>
        <div class="sw">
          <section class="card sw-ticket"><SwapTicket :from="from" :to="to" @pair="onPair" /></section>
          <aside class="sw-mk" aria-labelledby="mk-h">
            <div class="sw-mh"><h2 id="mk-h">Markets</h2><span>{{ markets.length }} pools</span></div>
            <p v-if="!markets.length" class="dx-empty" data-test="no-pools">No pools yet. A pool starts with its first deposit: <RouterLink to="/liquidity">add liquidity</RouterLink> for two tokens and they can be swapped here.</p>
            <table v-else class="dx-table">
              <thead><tr><th>Pool</th><th class="r">Price</th><th class="r">24h</th><th class="r hide-s">Liquidity</th></tr></thead>
              <tbody>
                <tr v-for="p in markets" :key="p.address" class="dx-row" tabindex="0" :data-pool="pairLabel(p)" @click="openMarket(p)" @keydown.enter="openMarket(p)">
                  <td><span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(p.base)" :size="22" /><TokenIcon :token="showToken(p.quote)" :size="22" /></span><b>{{ pairLabel(p) }}</b></span></td>
                  <td class="r mono">{{ num(p.price) }}</td>
                  <td class="r mono" :class="p.change24h > 0 ? 'up' : p.change24h < 0 ? 'down' : ''">{{ p.change24h == null ? '—' : (p.change24h > 0 ? '+' : '') + percent(p.change24h) }}</td>
                  <td class="r mono hide-s">{{ money(p.liquidityUsd, valueUnit) }}</td>
                </tr>
              </tbody>
            </table>
            <p class="dx-foot">{{ dex.info.name || 'OysBio DeFi' }} · fee {{ feeText() }} · Router <a class="mono" :href="explorerHref(`/address/${dex.info.router}`)">{{ short(dex.info.router, 6, 4) }}</a> · Factory <a class="mono" :href="explorerHref(`/address/${dex.info.factory}`)">{{ short(dex.info.factory, 6, 4) }}</a> · Uniswap V2 code (GPL-3.0), verified on the explorer</p>
          </aside>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sw { display: grid; grid-template-columns: minmax(0, 480px) minmax(0, 1fr); gap: 28px 40px; align-items: start; }
.sw-ticket { padding: 18px; border-radius: 22px; }
.sw-mh { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--border-strong); }
.sw-mh h2 { margin: 0; font: 600 20px/1.2 var(--display); letter-spacing: -0.02em; }
.sw-mh span { color: var(--text-3); font-size: 13px; }
@media (max-width: 960px) {
  .sw { grid-template-columns: minmax(0, 1fr); }
  .sw-ticket { max-width: 560px; width: 100%; justify-self: center; }
}
@media (max-width: 520px) {
  .sw-ticket { padding: 12px; border-radius: 18px; }
}
</style>
