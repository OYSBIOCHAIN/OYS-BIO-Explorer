<script setup>
// The exchange's server did not answer: in the place of the ticket, what happened and the same request again. The page
// also asks by itself every few seconds, so it opens as soon as the server is back.
import { ref } from 'vue';

const props = defineProps({ message: { type: String, default: '' }, read: { type: Function, required: true } });
const busy = ref(false);
async function again() {
  busy.value = true;
  try { await props.read(); } finally { busy.value = false; }
}
</script>

<template>
  <section class="card iv pg-act dx-ticket dq-fault" role="alert" data-test="dex-fault">
    <h2>The exchange did not answer</h2>
    <p>{{ message || 'The connection was interrupted.' }}</p>
    <p>Prices come from its server, so nothing can be swapped or added here until it answers. Your coins stay in your wallet.</p>
    <button class="btn primary pg-cta" type="button" :disabled="busy" @click="again">{{ busy ? 'Trying…' : 'Try again' }}</button>
  </section>
</template>
