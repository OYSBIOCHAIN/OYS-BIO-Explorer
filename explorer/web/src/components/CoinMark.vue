<script setup>
// The OysBio coin picture, shown next to amounts of the native coin (OYS, or tOYS on the testnet) so it reads
// like the token pictures beside ERC-20 amounts.
defineProps({ size: { type: Number, default: 18 } });
</script>

<template>
  <img class="coin-mark" src="/brand/oys-coin.svg" alt="" aria-hidden="true" :width="size" :height="size" :style="{ width: size + 'px', height: size + 'px' }">
</template>
