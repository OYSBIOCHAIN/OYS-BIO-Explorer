<script setup>
// A collection as a card: its cover and, below, its name with two facts (the slot).
import NImg from './NImg.vue';
import NMark from './NMark.vue';
import { img, colImg } from '../lib.js';

defineProps({ c: { type: Object, required: true } });
</script>

<template>
  <RouterLink class="n-col" :to="`/collection/${c.address}`">
    <NImg class="n-col-img" :src="c.cover != null ? img(c.address, c.cover) : c.logo ? colImg(c.address) : ''" :label="c.symbol" :seed="c.address" />
    <span class="n-col-cap"><b>{{ c.name }}</b><NMark :c="c" short /><small><slot /></small></span>
  </RouterLink>
</template>
