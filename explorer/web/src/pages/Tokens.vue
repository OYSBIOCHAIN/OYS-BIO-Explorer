<script setup>
import { computed, ref, watch } from 'vue';
import Addr from '../components/Addr.vue';
import TokenLink from '../components/TokenLink.vue';
import CoinMark from '../components/CoinMark.vue';
import { BlockLink } from '../components/Links.js';
import { PageHead, EmptyState, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { chainName, sym } from '../lib/store.js';
import { group, tokenAvatar } from '../lib/format.js';

const { data: d, error } = useLoad(() => api('/tokens'));
// the list comes whole; fifty are shown at a time, and the field finds one by its name, symbol or contract
const STEP = 50;
const find = ref('');
const shown = ref(STEP);
const list = computed(() => (d.value ? d.value.tokens.map((t, i) => ({ ...t, n: i + 1 })) : []));
const found = computed(() => {
  const q = find.value.trim().toLowerCase();
  return q ? list.value.filter((t) => [t.name, t.symbol, t.address].some((x) => String(x || '').toLowerCase().includes(q))) : list.value;
});
watch(find, () => { shown.value = STEP; });
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!d" />
  <div v-else>
    <PageHead :crumbs="['Tokens']" title="Token tracker" :sub="`ERC-20, ERC-721 and ERC-1155 contracts on ${chainName()}, found from their transfer events.`" />
    <div class="wrap desk">
      <section class="card tk-native" data-test="native-coin">
        <div class="card-b">
          <CoinMark :size="40" />
          <span class="tk-n"><b>{{ sym() }}</b><small>Native coin of {{ chainName() }}: pays network fees, <span class="nw">not an ERC-20 contract.</span></small></span>
          <RouterLink class="btn sm" to="/supply">Supply</RouterLink>
        </div>
      </section>
      <section class="card">
        <div v-if="d.tokens.length > 10" class="tk-find">
          <input v-model="find" type="search" placeholder="Name or symbol" aria-label="Find a token by its name, symbol or contract" autocomplete="off" spellcheck="false">
          <span class="faint" aria-live="polite">{{ find.trim() ? `${group(found.length)} of ${group(d.tokens.length)}` : `${group(d.tokens.length)} tokens` }}</span>
        </div>
        <div v-if="found.length" class="table-wrap rows snug tkt">
          <table>
            <thead><tr><th>#</th><th>Token</th><th>Standard</th><th>Contract</th><th class="r">Holders</th><th class="r">Transfers</th><th class="r">First block</th></tr></thead>
            <tbody>
              <tr v-for="t in found.slice(0, shown)" :key="t.address">
                <td class="faint c-x">{{ t.n }}</td>
                <td class="c-l">
                  <span class="addr">
                    <img v-if="t.logo" class="tok-av tok-img" :src="t.logo" alt=""><span v-else class="tok-av" aria-hidden="true" :style="tokenAvatar(t).style">{{ tokenAvatar(t).text }}</span>
                    <RouterLink :to="`/token/${t.address}`"><b>{{ t.name || 'Unnamed token' }}</b></RouterLink>
                    <span class="faint" style="white-space:nowrap">{{ t.symbol || '' }}</span>
                  </span>
                </td>
                <td class="c-r"><span class="badge" :class="t.kind === 'ERC-20' ? 'b-neutral' : 'b-brand'">{{ t.kind }}</span></td>
                <td class="c-l"><Addr :address="t.address" no-label /></td>
                <td class="r c-r" data-l="Holders">{{ group(t.holders) }}</td>
                <td class="r c-r tk-t" data-l="Transfers">{{ group(t.transfers) }}</td>
                <td class="r c-l tk-f" data-l="First block"><BlockLink :n="t.firstBlock" /></td>
              </tr>
            </tbody>
          </table>
        </div>
        <EmptyState v-else-if="d.tokens.length" title="No token matches" sub="Check the spelling, or paste the address of its contract." />
        <EmptyState v-else title="No tokens yet" sub="Deploy an ERC-20, ERC-721 or ERC-1155 contract and it is listed after its first transfer." />
        <button v-if="found.length > shown" class="tk-more" type="button" @click="shown += STEP">Show {{ Math.min(STEP, found.length - shown) }} more</button>
      </section>
    </div>
  </div>
</template>

<style scoped>
.tk-native { margin-bottom: 16px; }
.nw { white-space: nowrap; }
.tk-native .card-b { display: flex; align-items: center; gap: 14px; }
.tk-n { display: grid; gap: 2px; flex: 1; min-width: 0; }
.tk-find { display: flex; align-items: center; gap: 16px; padding: 14px 24px; border-bottom: 1px solid var(--border); font-size: var(--fs-small); }
.tk-find input { flex: 1 1 auto; min-width: 0; max-width: 360px; height: 42px; padding: 0 14px; border: 1px solid var(--border-strong); border-radius: 12px; background: var(--surface-2); color: var(--text); font: 400 var(--fs-body) var(--font); }
.tk-find span { flex: none; margin-left: auto; }
.tk-more { display: block; width: 100%; min-height: 50px; border: 0; border-top: 1px solid var(--border); background: none; color: var(--text-2); font: 500 var(--fs-small) var(--font); cursor: pointer; transition: color .2s; }
.tk-more:hover { color: var(--text); }
@media (min-width: 721px) and (max-width: 900px) {
  /* the symbol under the name, so that every column is in view */
  .tkt td:nth-child(2) .addr { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0 10px; }
  .tkt td:nth-child(2) .addr > :first-child { grid-row: 1 / span 2; }
  html.night .tkt td:nth-child(2) .addr a { max-width: 19ch; white-space: normal; overflow-wrap: anywhere; }
}
@media (max-width: 720px) { .tk-find { gap: 12px; padding: 12px 18px; } .tk-find input { padding: 0 10px; } }
@media (max-width: 400px) {
  .tkt td:nth-child(2) .addr { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0 10px; }
  .tkt td:nth-child(2) .addr > :first-child { grid-row: 1 / span 2; }
}
@media (max-width: 400px) { .tk-native .card-b { flex-wrap: wrap; } .tk-n { flex-basis: calc(100% - 60px); } .nw { white-space: normal; } }
@media (min-width: 721px) and (max-width: 900px) { .tkt :is(th, td):first-child { display: none; } .tkt :is(th, td):nth-child(2) { padding-left: 24px !important; } .tkt td :deep(.addr a) { max-width: 20ch; } }
@media (max-width: 720px) { .tk-f { order: 1; } .tk-t { order: 2; } }
.tk-n b { font: 600 var(--fs-body) var(--display); }
.tk-n small { color: var(--text-2); font-size: var(--fs-small); }
</style>
