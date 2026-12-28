<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue';
import Icon from './Icon.vue';
import { wallet, signPanel, signOut, walletError, addOrSwitch } from '../lib/wallet.js';
import { toast, chainName, copy, isTestnet } from '../lib/store.js';
import { avatarStyle, short } from '../lib/format.js';

const open = ref(false);
const root = ref(null);

async function doSignOut() {
  open.value = false;
  try {
    await signOut();
    toast('Signed out');
  } catch (e) {
    toast(e.message);
  }
}
async function doAddNetwork() {
  open.value = false;
  try {
    const r = await addOrSwitch();
    toast(r === 'added' ? `${chainName()} added to your wallet` : `Your wallet is now on ${chainName()}`);
  } catch (e) {
    toast(walletError(e));
  }
}
const outside = (e) => {
  if (root.value && !root.value.contains(e.target)) open.value = false;
};
onMounted(() => document.addEventListener('click', outside));
onBeforeUnmount(() => document.removeEventListener('click', outside));
</script>

<template>
  <div ref="root" class="wallet">
    <!-- The same slot as the account below, with nobody in it yet. -->
    <button v-if="!wallet.session" class="btn signin" type="button" aria-haspopup="dialog" :aria-expanded="signPanel.open" aria-label="Sign in" data-test="nav-signin" @click="signPanel.open = true">
      <span class="signin-av" aria-hidden="true"><Icon name="user" /></span><span class="btn-text">Sign in</span>
    </button>
    <template v-else>
      <button class="btn acct" :class="{ open }" type="button" :aria-expanded="open" aria-haspopup="menu" :title="wallet.session" @click="open = !open">
        <span class="acct-av" aria-hidden="true"><span class="av" :style="avatarStyle(wallet.session)" /><i /></span>
        <span class="acct-txt btn-text"><small>Signed in</small><b>{{ short(wallet.session, 6, 4) }}</b></span>
        <Icon name="chevD" class="acct-chev" />
      </button>
      <div v-if="open" class="pop acct-pop" role="menu">
        <div class="acct-head">
          <span class="acct-av lg" aria-hidden="true"><span class="av" :style="avatarStyle(wallet.session)" /><i /></span>
          <div class="acct-id">
            <small>Signed in · {{ isTestnet() ? 'Testnet' : 'Mainnet' }}</small>
            <b>{{ short(wallet.session, 8, 6) }}</b>
            <span class="mono">{{ wallet.session }}</span>
          </div>
          <button class="acct-copy" type="button" title="Copy address" aria-label="Copy address" @click="copy(wallet.session)"><Icon name="copy" /></button>
        </div>
        <RouterLink role="menuitem" :to="`/address/${wallet.session}`" @click="open = false"><Icon name="user" />My address</RouterLink>
        <RouterLink role="menuitem" to="/multisend" @click="open = false"><Icon name="users" />Multi-Send</RouterLink>
        <RouterLink role="menuitem" to="/multisig" @click="open = false"><Icon name="shield" />Multisig</RouterLink>
        <RouterLink role="menuitem" to="/verify" @click="open = false"><Icon name="badgeCheck" />Verify a contract</RouterLink>
        <button role="menuitem" type="button" @click="doAddNetwork"><Icon name="layers" />Add {{ chainName() }} to wallet</button>
        <button role="menuitem" type="button" class="acct-out" @click="doSignOut"><Icon name="logout" />Sign out</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.nav .btn.signin { gap: 10px; height: 42px; padding: 0 18px 0 6px; border: 1px solid rgba(211, 245, 227, .3); border-radius: 999px; background: rgba(211, 245, 227, .09); color: #f3f7ee; font: 500 var(--fs-small) var(--font); box-shadow: none; transition: background .2s, border-color .2s; }
.nav .btn.signin:hover, .nav .btn.signin[aria-expanded="true"] { border-color: rgba(211, 245, 227, .6); background: rgba(211, 245, 227, .17); color: #fff; }
.signin-av { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: 50%; background: #d3f5e3; color: #072e2b; }
.signin-av :deep(.icon) { width: 16px; height: 16px; stroke-width: 2.1; }
.nav .btn.acct { gap: 10px; padding: 0 12px 0 5px; }
.acct-av { position: relative; display: inline-grid; flex: none; }
.acct-av .av { width: 30px; height: 30px; border-radius: 50%; box-shadow: 0 0 0 2px rgba(232, 246, 236, .22); }
.acct-av i { position: absolute; right: -1px; bottom: -1px; width: 10px; height: 10px; border-radius: 50%; background: var(--lime); box-shadow: 0 0 0 2px #0b3a36; }
.acct-txt { display: grid; line-height: 1.1; text-align: left; }
.acct-txt small { font: 500 var(--fs-small) var(--font); letter-spacing: var(--ls-body); color: var(--on-band-3); }
.acct-txt b { font: 600 var(--fs-mono) var(--mono); letter-spacing: 0; color: #ffffff; }
.acct-chev { width: 15px; height: 15px; color: var(--on-band-3); transition: transform .15s; }
.acct.open .acct-chev { transform: rotate(180deg); }
.acct-pop { min-width: 300px; }
.acct-head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 10px 10px 14px; margin-bottom: 6px; border-bottom: 1px solid var(--border); }
.acct-av.lg .av { width: 42px; height: 42px; box-shadow: 0 0 0 2px var(--surface-2); }
.acct-av.lg i { width: 12px; height: 12px; box-shadow: 0 0 0 2px var(--surface); background: var(--ok, #2bb39a); }
.acct-id { display: grid; gap: 2px; min-width: 0; }
.acct-id small { font-size: var(--fs-small); color: var(--text-3); }
.acct-id b { font: 600 var(--fs-body) var(--mono); letter-spacing: var(--ls-body); color: var(--text); }
.acct-id .mono { font-size: var(--fs-label); color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pop .acct-copy { width: 34px; height: 34px; padding: 0; justify-content: center; border-radius: 10px; border: 1px solid var(--border); }
.pop .acct-copy:hover { border-color: var(--border-strong); }
.pop .acct-out { margin-top: 4px; border-top: 1px solid var(--border); border-radius: 0 0 12px 12px; color: var(--bad); }
.pop .acct-out .icon { color: var(--bad); }
@media (max-width: 900px) {
  .nav .btn.signin { width: 42px; padding: 0; justify-content: center; border-color: transparent; background: none; }
  .nav .btn.signin .btn-text { display: none; }
  .signin-av { width: 36px; height: 36px; }
  .signin-av :deep(.icon) { width: 18px; height: 18px; }
}
@media (max-width: 520px) {
  .acct-txt { display: none; }
  .nav .btn.acct { padding: 0 8px 0 5px; gap: 6px; }
  .acct-pop { min-width: min(300px, calc(100vw - 32px)); }
}
</style>
