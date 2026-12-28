<script setup>
// The wallet control in the app host's header: "Connect wallet" before, the account menu after.
// Connecting here is the same front door as the panel on the home page (lib/appgate.js).
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from './Icon.vue';
import { wallet, wallets, hasWallet, addOrSwitch, walletError } from '../lib/wallet.js';
import { connectAndGo, leave } from '../lib/appgate.js';
import { toast, chainName, copy, isTestnet } from '../lib/store.js';
import { needsWallet, explorerHref, onAppHost } from '../lib/net.js';
import { avatarStyle, short } from '../lib/format.js';
import { focusBack } from '../lib/keep-focus.js';

const route = useRoute();
const router = useRouter();
const open = ref(false);
const pick = ref(false);
const busy = ref(false);
const root = ref(null);
// The app host has a front door (the panel on its home page); the DEX host has none: the choice opens here.
const door = onAppHost();

async function onConnect(uuid) {
  // Several wallets: the choice opens right here, under the button, on every host. (Sending the visitor to the panel
  // on the home page instead looked like a button that did nothing when that panel was already on screen.)
  if (!uuid && wallets.length > 1) {
    pick.value = !pick.value;
    return;
  }
  if (!uuid && !hasWallet()) {
    toast('No browser wallet found. Install OysBio Wallet or another EVM wallet, then reload.');
    // the app host's home page explains it in its panel
    if (door) {
      if (route.name !== 'home') await router.push('/');
      const p = document.querySelector('[data-test=gate]');
      if (p) p.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    }
    return;
  }
  pick.value = false;
  busy.value = true;
  try {
    const went = await connectAndGo(router, uuid || (wallets[0] && wallets[0].uuid));
    if (!went) toast('Wallet connected');
  } catch (e) {
    toast(walletError(e));
  } finally {
    busy.value = false;
  }
}
async function onLeave() {
  open.value = false;
  await leave();
  toast('Disconnected');
  if (door && needsWallet(route.name)) router.push('/');
}
async function onAddNetwork() {
  open.value = false;
  try {
    const r = await addOrSwitch();
    toast(r === 'added' ? `${chainName()} added to your wallet` : `Your wallet is now on ${chainName()}`);
  } catch (e) {
    toast(walletError(e));
  }
}
const outside = (e) => {
  if (root.value && !root.value.contains(e.target)) open.value = pick.value = false;
};
const onEsc = (e) => {
  if (e.key !== 'Escape' || !(open.value || pick.value)) return;
  open.value = pick.value = false;
  focusBack(root.value && root.value.querySelector('button'));
};
onMounted(() => { document.addEventListener('click', outside); document.addEventListener('keydown', onEsc); });
onBeforeUnmount(() => { document.removeEventListener('click', outside); document.removeEventListener('keydown', onEsc); });
</script>

<template>
  <div ref="root" class="wallet">
    <button v-if="!wallet.account" class="btn ink aw-connect" type="button" :disabled="busy" :aria-expanded="pick" data-test="nav-connect" @click="onConnect()">
      <Icon name="wallet" class="aw-ico" /><span class="aw-full">{{ busy ? 'Check your wallet…' : 'Connect wallet' }}</span><span class="aw-short">{{ busy ? 'Check wallet…' : 'Connect' }}</span>
    </button>
    <template v-else>
      <button class="btn aw-acct" :class="{ open }" type="button" :aria-expanded="open" aria-haspopup="menu" :title="wallet.account" data-test="nav-account" @click="open = !open">
        <span class="aw-av" aria-hidden="true"><span class="av" :style="avatarStyle(wallet.account)" /><i /></span>
        <span class="aw-txt"><small>Connected</small><b>{{ short(wallet.account, 6, 4) }}</b></span>
        <Icon name="chevD" class="aw-chev" />
      </button>
      <div v-if="open" class="pop aw-pop" role="menu">
        <div class="aw-head">
          <span class="aw-av lg" aria-hidden="true"><span class="av" :style="avatarStyle(wallet.account)" /><i /></span>
          <div class="aw-id">
            <small>Connected · {{ isTestnet() ? 'Testnet' : 'Mainnet' }}</small>
            <b>{{ short(wallet.account, 8, 6) }}</b>
            <span class="mono">{{ wallet.account }}</span>
          </div>
          <button class="aw-copy" type="button" title="Copy address" aria-label="Copy address" @click="copy(wallet.account)"><Icon name="copy" /></button>
        </div>
        <slot name="links" />
        <a role="menuitem" :href="explorerHref(`/address/${wallet.account}`)"><Icon name="user" />View on the explorer</a>
        <button role="menuitem" type="button" @click="onAddNetwork"><Icon name="layers" />Add {{ chainName() }} to wallet</button>
        <button role="menuitem" type="button" class="aw-out" data-test="nav-disconnect" @click="onLeave"><Icon name="logout" />Disconnect</button>
      </div>
    </template>
    <div v-if="pick && !wallet.account" class="pop aw-pop aw-pick" role="menu" data-test="nav-pick">
      <small class="aw-pick-h">Choose a wallet</small>
      <button v-for="w in wallets" :key="w.uuid" role="menuitem" type="button" @click="onConnect(w.uuid)"><img v-if="w.icon" :src="w.icon" alt="" width="22" height="22">{{ w.name }}</button>
      <small class="aw-pick-note">Connecting shares your address with this page. It does not sign anything or cost a fee.</small>
    </div>
  </div>
</template>

<style scoped>
.aw-short { display: none; }
.nav .btn.aw-acct { gap: 10px; padding: 0 12px 0 5px; }
.aw-av { position: relative; display: inline-grid; flex: none; }
.aw-av .av { width: 30px; height: 30px; border-radius: 50%; }
.aw-av i { position: absolute; right: -1px; bottom: -1px; width: 10px; height: 10px; border-radius: 50%; background: var(--nav-dot, var(--lime)); box-shadow: 0 0 0 2px var(--nav-ring, #0b3a36); }
.aw-txt { display: grid; line-height: 1.1; text-align: left; }
.aw-txt small { font: 500 var(--fs-small) var(--font); letter-spacing: var(--ls-body); color: var(--nav-fg-3); }
.aw-txt b { font: 600 var(--fs-mono) var(--mono); letter-spacing: 0; color: var(--nav-fg); }
.aw-chev { width: 15px; height: 15px; color: var(--nav-fg-3); transition: transform .15s; }
.aw-acct.open .aw-chev { transform: rotate(180deg); }
.aw-pop { min-width: 300px; }
.aw-head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 10px 10px 14px; margin-bottom: 6px; border-bottom: 1px solid var(--border); }
.aw-av.lg .av { width: 42px; height: 42px; }
.aw-av.lg i { width: 12px; height: 12px; background: var(--ok); box-shadow: 0 0 0 2px var(--surface); }
.aw-id { display: grid; gap: 2px; min-width: 0; }
.aw-id small { font-size: var(--fs-small); color: var(--text-3); }
.aw-id b { font: 600 var(--fs-body) var(--mono); letter-spacing: var(--ls-body); color: var(--text); }
.aw-id .mono { font-size: var(--fs-label); color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pop .aw-copy { width: 34px; height: 34px; padding: 0; justify-content: center; border-radius: 10px; border: 1px solid var(--border); }
.pop .aw-out { margin-top: 4px; border-top: 1px solid var(--border); border-radius: 0 0 12px 12px; color: var(--bad); }
.pop .aw-out .icon { color: var(--bad); }
.aw-pick { min-width: 260px; }
.aw-pick img { border-radius: 6px; }
.aw-pick-h { display: block; padding: 6px 10px 8px; font: 600 var(--fs-label) var(--font); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--text-3); }
.aw-pick-note { display: block; padding: 10px 10px 4px; margin-top: 4px; border-top: 1px solid var(--border); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--text-3); }
@media (max-width: 720px) {
  .aw-full { display: none; }
  .aw-short { display: inline; }
  .aw-txt { display: none; }
  .nav .btn.aw-acct { padding: 0 8px 0 5px; gap: 6px; }
  .nav .btn.aw-connect { padding: 0 14px; gap: 7px; }
  .aw-pop { min-width: min(300px, calc(100vw - 32px)); }
}
@media (max-width: 440px) {
  .aw-ico { display: none; }
}
</style>
