<script setup>
// The footer of the explorer, the app, the DEX and the NFT market. The links, words and addresses are in
// lib/footer-links.js, the look is in styles/footer.css; both are shared with the other OysBio sites. Every link stays on
// the network the visitor is on.
import { computed } from 'vue';
import BrandLogo from './BrandLogo.vue';
import { CHAIN, HOME, ICONS, NOTE, SITES, SLOGAN, footerGroups } from '../lib/footer-links.js';
import { net } from '../lib/net.js';
import { store, isTestnet, chainName } from '../lib/store.js';
import '../styles/footer.css';

const props = defineProps({ site: { type: String, required: true } }); // explorer | app | dex | nft | airdrop
const testnet = computed(() => isTestnet());
const groups = computed(() => footerGroups(props.site, { testnet: testnet.value }));
const chain = computed(() => CHAIN[testnet.value ? 'testnet' : 'mainnet']);
const chainId = computed(() => (store.stats ? store.stats.network.chainId : chain.value.id));
const sym = computed(() => (store.stats ? store.stats.network.symbol : chain.value.symbol));
// a page of this site opens without loading the site again
const base = location.origin + net.path;
const inside = (href) => (href.startsWith(base + '/') && (net.path || !href.startsWith(base + '/testnet/')) ? href.slice(base.length) : '');
const year = new Date().getFullYear();
</script>

<template>
  <footer class="of" :data-site="site">
    <div class="of-in">
      <div class="of-card">
        <div class="of-b">
          <a class="of-logo" :href="HOME" aria-label="OYS BIO CHAIN home"><BrandLogo :height="36" /></a>
          <p class="of-say"><span>{{ SITES[site].say[0] }}</span> <span>{{ SITES[site].say[1] }}</span></p>
          <div class="of-ic"><a v-for="[name, href, drawing] in ICONS" :key="name" :href="href" :aria-label="name"><svg viewBox="0 0 24 24" aria-hidden="true" v-html="drawing" /></a></div>
        </div>
        <div v-for="g in groups" :key="g.key" class="of-g">
          <h2>{{ g.label }}</h2>
          <ul>
            <li v-for="l in g.links" :key="l.key">
              <RouterLink v-if="inside(l.href)" :to="inside(l.href)" :data-test="`foot-${l.key}`">{{ l.name }}</RouterLink>
              <a v-else :href="l.href" :data-test="`foot-${l.key}`">{{ l.name }}</a>
            </li>
          </ul>
        </div>
      </div>
      <div class="of-end">
        <div class="of-fine">
          <slot name="note">
            <p v-if="testnet" class="of-note">{{ chainName() }} is the public test network of OysBio Chain. Its coin, {{ sym }}, has no value and the network may be reset.</p>
            <p v-else class="of-note">{{ NOTE.mainnet }}</p>
          </slot>
        </div>
        <p class="of-id"><span class="of-slogan">{{ SLOGAN }}</span> <span>© {{ year }} OysBio</span><i aria-hidden="true"> · </i><span>Chain ID {{ chainId }}{{ testnet ? ' · Testnet' : '' }}</span></p>
      </div>
    </div>
  </footer>
</template>
