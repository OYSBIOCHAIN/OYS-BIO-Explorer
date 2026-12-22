<script setup>
// One wallet list for every Connect button (audit OYS-255): connect() opens this when several wallets are installed and
// none was chosen yet. The list is reactive, so a wallet that announces itself late appears while the box is open.
import { ref, watch, nextTick, onBeforeUnmount } from 'vue';
import { wallets, chooser, answerChooser } from '../lib/wallet.js';

// Esc closes the box wherever the focus is; the first wallet gets the focus when it opens, Tab stays inside the box, and the
// focus goes back to where it was when it closes.
const box = ref(null);
let before = null;
const onKey = (e) => {
  if (e.key === 'Escape') { e.preventDefault(); answerChooser(null); return; }
  if (e.key !== 'Tab' || !box.value) return;
  const f = [...box.value.querySelectorAll('button')];
  if (!f.length) return;
  const i = f.indexOf(document.activeElement);
  if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
  else if (!e.shiftKey && (i === -1 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
};
watch(() => chooser.open, async (open) => {
  if (open) {
    before = document.activeElement;
    window.addEventListener('keydown', onKey);
    await nextTick();
    const b = box.value && box.value.querySelector('button');
    if (b) b.focus();
  } else {
    window.removeEventListener('keydown', onKey);
    if (before && before.focus) before.focus();
    before = null;
  }
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div v-if="chooser.open" class="wc-back" role="dialog" aria-modal="true" aria-label="Choose a wallet" data-test="wallet-chooser" @click.self="answerChooser(null)">
    <div ref="box" class="wc-box">
      <b>Choose a wallet</b>
      <button v-for="w in wallets" :key="w.uuid" type="button" class="wc-w" data-test="wallet-option" @click="answerChooser(w.uuid)">
        <img v-if="w.icon" :src="w.icon" alt="" width="24" height="24">{{ w.name }}
      </button>
      <button type="button" class="wc-x" @click="answerChooser(null)">Cancel</button>
    </div>
  </div>
</template>

<style scoped>
.wc-back { position: fixed; inset: 0; z-index: 2000; display: grid; place-items: center; background: rgba(5, 20, 18, .6); }
.wc-box { display: grid; gap: 8px; min-width: min(320px, 90vw); padding: 18px; border-radius: 16px; background: var(--surface, #fff); color: var(--text, #111); border: 1px solid var(--border, #ddd); }
.wc-w, .wc-x { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border, #ddd); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.wc-x { justify-content: center; opacity: .7; }
</style>
