<script setup>
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import Icon from './Icon.vue';
import { api } from '../lib/api.js';
import { toast } from '../lib/store.js';

defineProps({ id: { type: String, default: 'q' } });
const router = useRouter();
const q = ref('');
const input = ref(null);

async function submit() {
  const v = q.value.trim();
  if (!v) return;
  try {
    const r = await api('/search?q=' + encodeURIComponent(v));
    q.value = '';
    input.value && input.value.blur();
    router.push(`/${r.type}/${r.id}`);
  } catch (e) {
    toast(e.message);
  }
}
defineExpose({ focus: () => input.value && input.value.focus() });
</script>

<template>
  <form class="search" role="search" data-search @submit.prevent="submit">
    <Icon name="search" />
    <input :id="id" ref="input" v-model="q" placeholder="Search by address, ENS name, tx hash, block or token symbol" aria-label="Search" autocomplete="off">
    <kbd>/</kbd>
    <button type="submit">Search</button>
  </form>
</template>
