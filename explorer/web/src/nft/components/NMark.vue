<script setup>
// What is known about a collection's contract, in the words used everywhere on the market.
defineProps({ c: { type: Object, required: true }, short: Boolean });
</script>

<template>
  <span v-if="c.studio" class="badge b-ok">{{ short ? 'Studio' : 'Made with OysBio Studio' }}</span>
  <span v-else-if="c.verified" class="badge b-ok">{{ short ? 'Verified' : 'Source verified' }}</span>
  <span v-else class="badge b-warn" title="Anyone can deploy a contract with any name. Check the address before you buy.">Unverified contract</span>
</template>
