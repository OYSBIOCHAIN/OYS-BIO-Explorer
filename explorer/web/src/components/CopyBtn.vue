<script setup>
import Icon from './Icon.vue';
import { copy } from '../lib/store.js';

defineProps({ text: { type: String, required: true }, label: { type: String, default: 'Copy' } });
</script>

<template>
  <button class="copy" type="button" :title="label" :aria-label="label" @click="copy(text)"><Icon name="copy" /></button>
</template>
