<script setup>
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
          <span class="tk-n"><b>{{ sym() }}</b><small>Native coin of {{ chainName() }}: pays network fees, not an ERC-20 contract.</small></span>
          <RouterLink class="btn sm" to="/supply">Supply</RouterLink>
        </div>
      </section>
      <section class="card">
        <div v-if="d.tokens.length" class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Token</th><th>Standard</th><th>Contract</th><th class="r">Holders</th><th class="r">Transfers</th><th class="r">First block</th></tr></thead>
            <tbody>
              <tr v-for="(t, i) in d.tokens" :key="t.address">
                <td class="faint">{{ i + 1 }}</td>
                <td>
                  <span class="addr">
                    <img v-if="t.logo" class="tok-av tok-img" :src="t.logo" alt=""><span v-else class="tok-av" aria-hidden="true" :style="tokenAvatar(t).style">{{ tokenAvatar(t).text }}</span>
                    <RouterLink :to="`/token/${t.address}`"><b>{{ t.name || 'Unnamed token' }}</b></RouterLink>
                    <span class="faint">{{ t.symbol || '' }}</span>
                  </span>
                </td>
                <td><span class="badge" :class="t.kind === 'ERC-20' ? 'b-neutral' : 'b-brand'">{{ t.kind }}</span></td>
                <td><Addr :address="t.address" no-label /></td>
                <td class="r">{{ group(t.holders) }}</td>
                <td class="r">{{ group(t.transfers) }}</td>
                <td class="r"><BlockLink :n="t.firstBlock" /></td>
              </tr>
            </tbody>
          </table>
        </div>
        <EmptyState v-else title="No tokens yet" sub="Deploy an ERC-20, ERC-721 or ERC-1155 contract and it is listed after its first transfer." />
      </section>
    </div>
  </div>
</template>

<style scoped>
.tk-native { margin-bottom: 16px; }
.tk-native .card-b { display: flex; align-items: center; gap: 14px; }
.tk-n { display: grid; gap: 2px; flex: 1; min-width: 0; }
.tk-n b { font: 600 var(--fs-body) var(--display); }
.tk-n small { color: var(--text-2); font-size: var(--fs-small); }
</style>
