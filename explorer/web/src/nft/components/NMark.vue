<script setup>
// What is known about a collection's contract, in the words used everywhere on the market.
// The official OysBio Names collection of this network (its contract from /api/names of the network, never a fixed
// address) carries its own mark, so a copy with the same name and verified source is told apart.
import { isNamesContract } from '../lib.js';

defineProps({ c: { type: Object, required: true }, short: Boolean });
</script>

<template>
  <span v-if="isNamesContract(c.address)" class="badge b-ok" data-test="n-official-names" title="The OysBio Names contract of this network: wallet names, sold and bought like any NFT">{{ short ? 'Official' : 'Official OysBio Names' }}</span>
  <span v-else-if="c.studio" class="badge b-ok">{{ short ? 'Studio' : 'Made with OysBio Studio' }}</span>
  <span v-else-if="c.verified" class="badge b-ok">{{ short ? 'Verified' : 'Source verified' }}</span>
  <span v-else class="badge b-warn" title="Anyone can deploy a contract with any name. Check the address before you buy.">Unverified contract</span>
</template>
