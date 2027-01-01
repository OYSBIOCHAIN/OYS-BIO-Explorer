<script setup>
import { PageHead } from '../../components/Ui.js';
</script>

<template>
  <PageHead art="lost" title="This page is not part" quiet="of the airdrop" sub="The address may be mistyped.">
    <template #after><p class="head-actions"><RouterLink class="btn primary" to="/">Back to the overview</RouterLink></p></template>
  </PageHead>
</template>
