<script setup>
// When the market's server does not answer: what happened, that nothing was sent, and the same request again.
defineProps({ message: { type: String, default: '' }, busy: Boolean });
defineEmits(['again']);
</script>

<template>
  <div class="n-fault" role="alert" data-test="n-fault">
    <p><b>The market did not answer</b>{{ message || 'The connection was interrupted.' }}</p>
    <button class="btn" type="button" :disabled="busy" @click="$emit('again')">{{ busy ? 'Trying…' : 'Try again' }}</button>
  </div>
</template>
