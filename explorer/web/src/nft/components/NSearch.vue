<script setup>
// The search panel of the market (the header's search button, Ctrl K or /): the same ivory bar as on the explorer, with
// the collections that match below it. Takes a collection's name, an address (collection or account), or "address #id".
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import Icon from '../../components/Icon.vue';
import NImg from './NImg.vue';
import { market, avatar, price, coin } from '../lib.js';

const emit = defineEmits(['close']);
const router = useRouter();
const q = ref('');
const input = ref(null);
const RE = /^(0x[0-9a-fA-F]{40})(?:\s*[#/ ]\s*(\d{1,78}))?$/;
const all = computed(() => [...(market.collections || [])].sort((x, y) => y.volume7d - x.volume7d || y.volume - x.volume || y.items - x.items));
const hits = computed(() => {
  const s = q.value.trim().toLowerCase();
  if (RE.test(q.value.trim())) return [];
  return all.value.filter((c) => !s || c.name.toLowerCase().includes(s) || c.symbol.toLowerCase().includes(s) || c.address.startsWith(s)).slice(0, 6);
});
function go() {
  const s = q.value.trim();
  if (!s) return;
  const m = s.match(RE);
  if (m) {
    const a = m[1].toLowerCase();
    if (m[2]) router.push(`/item/${a}/${m[2]}`);
    else if ((market.collections || []).some((c) => c.address === a)) router.push(`/collection/${a}`);
    else router.push(`/account/${a}`);
  } else if (hits.value.length === 1) router.push(`/collection/${hits.value[0].address}`);
  else router.push({ path: '/collections', query: { q: s } });
  emit('close');
}
onMounted(() => input.value && input.value.focus());
</script>

<template>
  <div class="skp" role="dialog" aria-modal="true" aria-label="Search the NFT market" data-test="search-panel" @click.self="emit('close')">
    <div class="skp-in">
      <form class="search" data-search role="search" @submit.prevent="go">
        <Icon name="search" />
        <input ref="input" v-model="q" type="search" placeholder="Collection or address" aria-label="Search the NFT market" autocomplete="off" spellcheck="false">
        <button type="submit">Search</button>
      </form>
      <ul v-if="hits.length" class="n-hits">
        <li v-for="c in hits" :key="c.address">
          <RouterLink :to="`/collection/${c.address}`" @click="emit('close')">
            <NImg class="n-av" :src="avatar(c)" :label="c.name.slice(0, 1)" :seed="c.address" />
            <b>{{ c.name }}</b>
            <small>{{ c.items }} {{ c.items === 1 ? 'item' : 'items' }}</small>
            <small class="mono">{{ c.floor ? `${price(c.floor)} ${coin()}` : 'Not listed' }}</small>
          </RouterLink>
        </li>
      </ul>
      <p v-else-if="q.trim() && market.collections && !RE.test(q.trim())" class="n-hits n-nohit" role="status">No collection has “{{ q.trim() }}” in its name.</p>
      <p class="skp-hint">A collection’s name, the address of a collection or a wallet, or one NFT as “address #id”. <kbd>Esc</kbd> closes.</p>
    </div>
  </div>
</template>
