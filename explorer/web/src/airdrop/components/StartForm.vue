<script setup>
// One address and one button: to join (on to the human check) or to see its points. The same form on the overview and on "Your points".
import { onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { wallet, hasWallet, connect, walletError } from '../../lib/wallet.js';
import { codeOf, isAddress, joinHash } from '../../lib/airdrop-plan.js';
import { canJoin, look, open, s, wake } from '../state.js';

const router = useRouter();
const typed = ref(''), code = ref(s.invite), ask = ref(!!s.invite), msg = ref('');
async function go() {
  msg.value = '';
  const a = typed.value.trim(), c = code.value.trim();
  if (canJoin.value && c && !codeOf(c)) { msg.value = 'This is not an invitation code. Check it, or leave it empty.'; return; }
  try {
    const r = await look(a);
    if (r.joined) router.push('/points');
    else if (canJoin.value) location.assign(`/join${joinHash(a, codeOf(c))}`); // a full page load on purpose: net.js wholeLoad
    else msg.value = 'This address has not joined.';
  } catch (e) { msg.value = e.message; }
}
async function useWallet() {
  try { await connect(); if (wallet.account) typed.value = wallet.account; } catch (e) { msg.value = walletError(e); }
}
watch(() => wallet.account, (a) => {
  if (!a || s.row || typed.value || s.forgot) return;
  typed.value = a;
  if (open.value && isAddress(a)) look(a).catch(() => {});
}, { immediate: true });
onMounted(wake);
</script>

<template>
  <form class="sf" novalidate data-test="ad-join" @submit.prevent="go">
    <div class="sf-row">
      <label class="sf-in"><span class="sf-sr">Your address</span><input v-model="typed" class="mono" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Your address, 0x…" data-test="ad-address"></label>
      <button class="btn primary" type="submit" :disabled="s.busy || s.loading" data-test="ad-go">{{ s.busy ? 'One moment…' : canJoin || s.loading ? 'Join' : 'Show points' }}</button>
    </div>
    <label v-if="canJoin && ask" class="sf-in sf-code"><span>Invitation code</span><input v-model="code" class="mono" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" data-test="ad-code"></label>
    <p v-if="msg" class="sf-msg" role="alert" data-test="ad-msg">{{ msg }}</p>
    <p class="sf-more">
      <span>{{ canJoin || s.loading ? 'No signature, no e-mail, no fee.' : 'Nothing is signed.' }}</span>
      <button v-if="hasWallet() && (!wallet.account || (s.forgot && !typed))" class="pg-link" type="button" @click="useWallet">Use my wallet</button>
      <button v-if="canJoin && !ask" class="pg-link" type="button" data-test="ad-has-code" @click="ask = true">I have an invitation code</button>
    </p>
  </form>
</template>

<style scoped>
.sf { display: grid; gap: 12px; max-width: 520px; }
.sf-row { display: flex; gap: 8px; padding: 6px; border: 1px solid var(--hair-2); border-radius: 999px; background: rgba(2, 14, 13, .45); }
.sf-row:focus-within { border-color: var(--t2); }
.sf-in { flex: 1; min-width: 0; }
.sf-in input { width: 100%; height: 48px; padding: 0 8px 0 18px; border: 0; background: none; color: var(--t1); font-size: 16px; outline: none; }
.sf-in input::placeholder { color: var(--t3); }
.sf-row .btn { flex: none; height: 48px; padding: 0 26px; border-radius: 999px; font-size: var(--fs-body); }
.sf-code { display: flex; align-items: center; gap: 14px; padding: 0 6px 0 18px; border: 1px solid var(--hair-2); border-radius: 999px; color: var(--t3); font-size: var(--fs-small); }
.sf-msg { margin: 0; padding-left: 18px; color: #ffb9b2; }
.sf-more { display: flex; flex-wrap: wrap; gap: 2px 18px; align-items: center; margin: 0; padding-left: 18px; color: var(--t3); font-size: var(--fs-small); }
.sf-more .pg-link { margin: 0; min-height: 40px; }
.sf-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
@media (max-width: 480px) { .sf-in input { padding-left: 14px; font-size: 14px; } .sf-row .btn { padding: 0 20px; } }
</style>
