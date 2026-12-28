<script setup>
// The "Other networks" tab of an address: what the same address holds on the other chains the OysBio apps know (Ethereum,
// Base, Arbitrum, OP Mainnet, BNB Chain, Robinhood Chain), read live from their public RPCs through GET /api/portfolio, with
// a value in US dollars at the market price where there is one. Only the coin of each chain and the tokens of
// market-assets.json are read. Mainnet only: Testnet coins have no value.
import { computed, onMounted, ref, watch } from 'vue';
import { Loading, EmptyState } from './Ui.js';
import { api } from '../lib/api.js';
import { appHref } from '../lib/net.js';
import { toAmount, valueOf, money } from '../lib/portfolio-core.js';

const props = defineProps({ address: { type: String, required: true } });
const data = ref(null);
const err = ref('');
const USD = { code: 'usd', symbol: '$', decimals: 2 };
// where each chain shows an address (the public explorer of that chain)
const SCAN = {
  ethereum: 'https://etherscan.io/address/', base: 'https://basescan.org/address/', arbitrum: 'https://arbiscan.io/address/',
  optimism: 'https://optimistic.etherscan.io/address/', bsc: 'https://bscscan.com/address/',
};
const fmt = (n) => (n === 0 ? '0' : n < 0.000001 ? '< 0.000001' : n.toLocaleString('en-US', { maximumFractionDigits: n < 1 ? 6 : 4 }));

const chains = computed(() => (data.value ? data.value.chains.filter((c) => c.key !== 'oysbio').map((c) => {
  const assets = c.assets.map((a) => {
    const amount = toAmount(a.balance, a.decimals);
    return { ...a, amount, v: valueOf(amount, a.price, data.value.prices, 'usd') };
  }).sort((x, y) => (y.v ? y.v.value : -1) - (x.v ? x.v.value : -1));
  return { ...c, assets, total: assets.reduce((s, a) => s + (a.v ? a.v.value : 0), 0) };
}) : []));
const total = computed(() => chains.value.reduce((s, c) => s + c.total, 0));
const held = computed(() => chains.value.filter((c) => c.assets.length).length);

async function load() {
  data.value = null;
  err.value = '';
  try {
    data.value = await api(`/portfolio?address=${props.address.toLowerCase()}`);
  } catch (e) {
    err.value = e.message || 'The other networks cannot be read now.';
  }
}
onMounted(load);
watch(() => props.address, load);
</script>

<template>
  <div class="an" data-test="addr-networks">
    <EmptyState v-if="err" title="Other networks cannot be read now" :sub="err" />
    <Loading v-else-if="!data" />
    <template v-else>
      <div class="an-head">
        <div>
          <span class="an-label">On other networks</span>
          <b class="an-total" data-test="addr-networks-total">{{ money(total, USD) }}</b>
          <span class="an-sub">{{ held ? `on ${held} of ${chains.length} networks` : `nothing on the ${chains.length} networks read` }}</span>
        </div>
        <a class="btn sm" :href="appHref('/portfolio')">Open Portfolio</a>
      </div>
      <ul class="an-list">
        <li v-for="c in chains" :key="c.key" class="an-chain" :class="{ empty: !c.assets.length }" data-test="addr-network">
          <div class="an-name">
            <b>{{ c.name }}</b>
            <a v-if="SCAN[c.key]" :href="SCAN[c.key] + address" target="_blank" rel="noopener noreferrer" class="an-link">View there ↗</a>
          </div>
          <p v-if="!c.ok" class="an-err">{{ c.error || 'This network could not be read just now.' }}</p>
          <p v-else-if="!c.assets.length" class="an-none">Nothing held</p>
          <table v-else class="an-assets">
            <tbody>
              <tr v-for="a in c.assets" :key="a.symbol + (a.address || '')">
                <td><b>{{ a.symbol }}</b> <span class="faint">{{ a.kind === 'native' ? 'coin' : 'token' }}</span></td>
                <td class="r mono">{{ fmt(a.amount) }}</td>
                <td class="r">{{ a.v ? money(a.v.value, USD) : 'No price' }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="c.partial" class="an-none">Some tokens could not be read just now.</p>
        </li>
      </ul>
      <p class="an-foot">Read live from the public RPC of each network: their coin and the main stablecoins and tokens the OysBio apps use, not every token there is. Values in US dollars at prices by {{ data.prices.source }}<template v-if="data.prices.stale">, possibly out of date</template>.</p>
    </template>
  </div>
</template>

<style scoped>
.an { display: grid; gap: 14px; padding: 18px 24px 22px; }
.an-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; }
.an-head > div { display: grid; gap: 2px; }
.an-label { font: 600 var(--fs-label) var(--mono, monospace); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3, var(--muted)); }
.an-total { font-size: var(--fs-h3); line-height: var(--lh-h3); }
.an-sub, .an-none, .an-foot { color: var(--t3, var(--muted)); font-size: var(--fs-small); margin: 0; }
.an-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.an-chain { display: grid; gap: 8px; align-content: start; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--hair, var(--line)); }
.an-chain.empty { opacity: .8; }
.an-name { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.an-link { font-size: var(--fs-small); }
.an-err { margin: 0; color: var(--bad); font-size: var(--fs-small); }
.an-assets { width: 100%; border-collapse: collapse; font-size: var(--fs-small); }
.an-assets td { padding: 4px 0; }
.an-assets td + td { padding-left: 10px; }
.r { text-align: right; white-space: nowrap; }
@media (max-width: 640px) { .an { padding: 14px 14px 18px; } }
</style>
