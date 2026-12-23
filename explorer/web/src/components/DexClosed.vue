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
<section class="card dc" data-test="dex-closed">
    <h2>{{ what }} is not open on this network yet.</h2>
    <p>{{ reason || 'Its contracts are audited internally; external audit commissioned once funding is available. Until then it runs on the testnet, with test coins that have no value.' }}</p>
    <a v-if="href" class="btn primary" :href="href">Open it on the testnet</a>
  </section>
</template>

<style scoped>
.dc { display: grid; gap: 12px; justify-items: center; padding: 64px 30px 68px; text-align: center; }
.dc h2 { margin: 0; max-width: 20ch; font: 500 clamp(26px, 3vw, 34px)/1.14 var(--display); letter-spacing: -.04em; text-wrap: balance; }
.dc p { margin: 0; max-width: 56ch; color: var(--t2); font-size: 15px; line-height: 1.6; text-wrap: pretty; }
.dc .btn { height: 50px; margin-top: 12px; padding: 0 26px; border-radius: 999px; }
</style>
