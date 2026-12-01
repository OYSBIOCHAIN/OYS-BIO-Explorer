<script setup>
// Shown on a DEX page where its contracts are not deployed (the mainnet until the audit): what is missing and where
// it can be tried today.
import { computed } from 'vue';
import { net } from '../lib/net.js';

const props = defineProps({ what: { type: String, default: 'The DEX' }, page: { type: String, default: 'swap' }, reason: { type: String, default: '' } });
const testnet = computed(() => net.list.find((n) => n.testnet && n.key !== net.key) || null);
const href = computed(() => (testnet.value ? `${testnet.value.path}/${props.page}` : ''));
</script>

<template>
  <section class="dc" data-test="dex-closed">
    <h2>{{ what }} is not open on this network yet.</h2>
    <p>{{ reason || 'Its contracts come to the mainnet after an independent security audit. Until then it runs on the testnet, with test coins that have no value.' }}</p>
    <a v-if="href" class="btn primary" :href="href">Open it on the testnet</a>
  </section>
</template>

<style scoped>
.dc { display: grid; gap: 12px; justify-items: start; max-width: 640px; padding: 40px 0 56px; border-top: 1px solid var(--border-strong); }
.dc h2 { margin: 0; font: 600 28px/1.15 var(--display); letter-spacing: -0.03em; }
.dc p { margin: 0; color: var(--text-2); font-size: 15px; line-height: 1.6; }
.dc .btn { margin-top: 8px; }
</style>
