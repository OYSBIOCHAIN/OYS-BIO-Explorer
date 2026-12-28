<script setup>
// One NFT in a grid: the picture with its plate below (name, price when it is for sale, rarity, last sale), and a Buy
// button for a listed NFT that is not the visitor's own.
import { computed } from 'vue';
import NImg from './NImg.vue';
import NMark from './NMark.vue';
import { img, itemName, idText, price, isMe, collectionOf } from '../lib.js';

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
// "Gallery test #12": a long name is shortened before its number, so two cards of one collection stay apart
const parts = computed(() => { const m = /^(.*\S)\s+(#\S+)$/.exec(name.value); return m ? [m[1], m[2]] : [name.value, '']; });
const listing = computed(() => props.item.listing || (props.item.priceWei ? props.item : null));
// beside the collection's name: its verified mark and short address, as names can be copied (DN6)
const colInfo = computed(() => collectionOf(c.value) || { address: c.value });
const mine = computed(() => isMe(listing.value ? listing.value.seller : props.item.owner));
</script>

<template>
  <article class="n-card" :class="{ listed: !!listing }" :data-item="`${c}:${item.tokenId}`">
    <RouterLink class="n-card-link" :to="`/item/${c}/${item.tokenId}`" :aria-label="name">
      <NImg class="n-card-img" :src="img(c, item.tokenId)" :label="`#${idText(item.tokenId)}`" :seed="c" :alt="name" />
      <span class="n-card-cap">
        <b class="n-card-name" :title="name"><span>{{ parts[0] }}</span><i v-if="parts[1]">&nbsp;{{ parts[1] }}</i></b>
        <small v-if="showCollection" class="n-card-col"><i v-if="!name.startsWith(colName || item.name)">{{ colName || item.name }}</i><NMark :c="colInfo" short /><span class="mono">{{ c.slice(0, 6) }}…{{ c.slice(-4) }}</span></small>
        <span class="n-card-price">
          <template v-if="listing"><b>{{ price(listing.price) }}</b> {{ coin }}</template>
          <span v-else>Not listed</span>
          <em v-if="item.rank" class="n-rank" :title="`Rarity rank ${item.rank}: from how rare its traits are in this collection`">Rank {{ item.rank }}</em>
        </span>
        <small v-if="item.lastSale" class="n-card-last">Last sale {{ price(item.lastSale.price) }} {{ coin }}</small>
        <small v-else-if="mine" class="n-card-last n-you">Yours</small>
      </span>
    </RouterLink>
    <button v-if="listing && !mine" class="btn primary n-card-buy" type="button" :disabled="busy" data-test="n-buy" @click="$emit('buy', { ...listing, collection: c, tokenId: item.tokenId, name })">{{ busy ? 'Check your wallet…' : 'Buy now' }}</button>
  </article>
</template>
