<script setup>
import { onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import Icon from './Icon.vue';
import { api } from '../lib/api.js';
import { toast } from '../lib/store.js';

const props = defineProps({ id: { type: String, default: 'q' }, hint: { type: String, default: '' }, short: { type: String, default: '' } });
const router = useRouter();
const q = ref('');
const input = ref(null);
const LONG = props.hint || 'Search by address, OysBio name, ENS name, tx hash, block or token symbol';
// A shorter hint where the field is narrow (phones), so it is not cut off mid-word.
const narrow = typeof matchMedia === 'function' ? matchMedia('(max-width: 560px)') : null;
const shown = ref(props.short && narrow && narrow.matches ? props.short : LONG);
if (props.short && narrow) {
  const onChange = (e) => { shown.value = e.matches ? props.short : LONG; };
  narrow.addEventListener('change', onChange);
  onBeforeUnmount(() => narrow.removeEventListener('change', onChange));
}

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
    <input :id="id" ref="input" v-model="q" :placeholder="shown" aria-label="Search" autocomplete="off">
    <kbd>/</kbd>
    <button type="submit">Search</button>
  </form>
</template>
