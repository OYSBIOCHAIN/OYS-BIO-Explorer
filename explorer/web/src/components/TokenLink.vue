<script setup>
import { computed } from 'vue';
import { short, tokenAvatar } from '../lib/format.js';

const props = defineProps({ token: { type: Object, required: true }, large: Boolean, noLink: Boolean });
const address = computed(() => props.token.token || props.token.address);
const av = computed(() => tokenAvatar(props.token));
const name = computed(() => props.token.symbol || props.token.name || short(address.value, 8, 6));
</script>

<template>
  <img v-if="large && token.logo" class="tok-av lg tok-img" :src="token.logo" alt="" decoding="async">
  <span v-else-if="large" class="tok-av lg" aria-hidden="true" :style="av.style">{{ av.text }}</span>
  <span v-else class="addr">
    <img v-if="token.logo" class="tok-av tok-img" :src="token.logo" alt="" loading="lazy" decoding="async">
    <span v-else class="tok-av" aria-hidden="true" :style="av.style">{{ av.text }}</span>
    <span v-if="noLink">{{ name }}</span>
    <RouterLink v-else :to="`/token/${address}`">{{ name }}</RouterLink>
  </span>
</template>
