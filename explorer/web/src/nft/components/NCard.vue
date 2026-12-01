<script setup>
// One NFT in a grid: the picture, its name and rarity, the price when it is for sale (or "Not listed"), its last sale,
// and a Buy button for a listed NFT that is not the visitor's own.
import { computed } from 'vue';
import NImg from './NImg.vue';
import { img, itemName, price, isMe } from '../lib.js';

const props = defineProps({
  item: { type: Object, required: true },
  collection: { type: String, default: '' },
  colName: { type: String, default: '' },
  coin: { type: String, default: 'OYS' },
  busy: { type: Boolean, default: false },
  showCollection: Boolean,
});
defineEmits(['buy']);
const c = computed(() => props.item.collection || props.collection);
const name = computed(() => itemName({ ...props.item, collection: c.value }, props.colName));
const listing = computed(() => props.item.listing || (props.item.priceWei ? props.item : null));
const mine = computed(() => isMe(listing.value ? listing.value.seller : props.item.owner));
</script>

<template>
  <article class="n-card" :class="{ listed: !!listing }" :data-item="`${c}:${item.tokenId}`">
    <RouterLink class="n-card-link" :to="`/item/${c}/${item.tokenId}`" :aria-label="name">
      <NImg class="n-card-img" :src="img(c, item.tokenId)" :label="`#${item.tokenId}`" :seed="c" :alt="name" />
      <span class="n-card-cap">
        <small v-if="showCollection" class="n-card-col">{{ colName || item.name }}</small>
        <b class="n-card-name">{{ name }}</b>
        <span class="n-card-price">
          <template v-if="listing"><b class="mono">{{ price(listing.price) }}</b> {{ coin }}</template>
          <span v-else class="n-muted">Not listed</span>
          <em v-if="item.rank" class="n-rank" :title="`Rarity rank ${item.rank}: from how rare its traits are in this collection`">Rank {{ item.rank }}</em>
        </span>
        <small v-if="item.lastSale" class="n-card-last">Last sale <span class="mono">{{ price(item.lastSale.price) }}</span> {{ coin }}</small>
        <small v-else-if="mine" class="n-card-last n-you">Yours</small>
      </span>
    </RouterLink>
    <button v-if="listing && !mine" class="n-card-buy" type="button" :disabled="busy" data-test="n-buy" @click="$emit('buy', { ...listing, collection: c, tokenId: item.tokenId, name })">{{ busy ? 'Check your wallet…' : 'Buy now' }}</button>
  </article>
</template>
