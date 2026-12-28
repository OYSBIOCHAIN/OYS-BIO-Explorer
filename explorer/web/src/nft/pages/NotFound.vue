<script setup>
import { PageHead } from '../../components/Ui.js';
</script>

<template>
  <div>
    <PageHead art="lost" title="This page is not part" quiet="of the NFT market" sub="The search at the top finds a collection by name, an address, or one NFT as “address #id”.">
      <template #after><p class="head-actions"><RouterLink class="btn primary" to="/">Back to Discover</RouterLink></p></template>
    </PageHead>
  </div>
</template>
