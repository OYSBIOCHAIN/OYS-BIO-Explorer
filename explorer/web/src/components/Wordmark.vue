<script setup>
defineProps({ tone: { type: String, default: 'light' } });
</script>

<template>
  <span class="wm" :class="`wm-${tone}`" aria-label="OysBio" role="img">
    <span class="wm-oys" aria-hidden="true">Oys</span><span class="wm-bio" aria-hidden="true">B<span class="wm-i">ı<svg class="wm-arrow" viewBox="0 0 26 20" aria-hidden="true"><path d="M2 17.5 9 10l4.5 3.6L22 4.6" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" /><path d="M16.6 3.2 23.4 2.6 22.8 9.4Z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /></svg></span>o</span>
  </span>
</template>

<style scoped>
.wm { display: inline-flex; align-items: baseline; font: 400 1em/1 "Cal Sans", "Host Grotesk", system-ui, sans-serif; letter-spacing: -0.01em; white-space: nowrap; }
.wm.wm .wm-oys, .wm.wm .wm-bio, .wm.wm .wm-i { font-weight: 400; }
.wm.wm .wm-i { color: inherit; }
.wm.wm-light .wm-oys { color: #f2fcf0; }
.wm.wm-light .wm-bio { color: #7fd11b; }
.wm.wm-dark .wm-oys { color: #015d47; }
.wm.wm-dark .wm-bio { color: #65ae0e; }
.wm-i { position: relative; display: inline-block; }
.wm-arrow { position: absolute; left: 0; bottom: 0.56em; width: 0.8em; height: 0.62em; color: #2bc4a8; overflow: visible; }
.wm.wm-dark .wm-arrow { color: #019c9e; }
</style>
