<script setup>
// The sign-in panel of the explorer: which wallet, what it is asked for, how far it is, and what to do when the wallet says no.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { wallet, wallets, hasWallet, signIn, signPanel, walletError } from '../lib/wallet.js';
import { TWINS, walletTwins } from '../lib/wallet-twins.js';
import { toast } from '../lib/store.js';

const STORE = 'https://chromewebstore.google.com/detail/oysbio-wallet/ehlhmoebnkcbjifpooeaalihnacjoodc';
const step = ref(''); // '', connect, again, sign
const using = ref(null);
const msg = ref('');
const box = ref(null);
let run = 0, before = null, late = 0;
const slow = ref(false); // the wallet has not answered for a while: say where its request waits
watch(step, (s) => { clearTimeout(late); slow.value = false; if (s) late = setTimeout(() => { slow.value = true; }, 6000); });

// a browser with a wallet that does not announce itself: one entry without a name
const list = computed(() => (wallets.length ? wallets : hasWallet() ? [{ uuid: '', name: 'Browser wallet', icon: '' }] : []));
const name = computed(() => (using.value ? using.value.name : 'your wallet'));
const host = location.host;

async function go(w) {
  const me = ++run;
  using.value = w;
  msg.value = '';
  try {
    await signIn({ uuid: w.uuid, onStep: (s) => { if (me === run) step.value = s; } });
    if (me !== run) return;
    close();
    toast('Signed in');
  } catch (e) {
    if (me !== run) return;
    step.value = '';
    msg.value = walletError(e);
    if (e && e.code === 4100 && (await walletTwins()) && me === run) msg.value = TWINS; // a copy that answered late
  }
}
function back() {
  run++;
  step.value = msg.value = '';
  using.value = null;
  wallet.busy = false;
}
function close() {
  signPanel.open = false;
}
watch(() => signPanel.open, async (open) => {
  if (!open) {
    document.documentElement.style.overflow = '';
    if (before) before.focus({ preventScroll: true });
    return;
  }
  back();
  before = document.activeElement;
  document.documentElement.style.overflow = 'hidden';
  await nextTick();
  const b = box.value && (box.value.querySelector('.si-w') || box.value.querySelector('.si-x'));
  if (b) b.focus({ preventScroll: true });
});
const onKey = (e) => {
  if (!signPanel.open) return;
  if (e.key === 'Escape') return close();
  if (e.key !== 'Tab' || !box.value) return;
  const f = [...box.value.querySelectorAll('button, a')].filter((x) => !x.disabled), a = document.activeElement;
  if (!f.length) return;
  if (e.shiftKey && (a === f[0] || !box.value.contains(a))) { e.preventDefault(); f[f.length - 1].focus(); }
  else if (!e.shiftKey && (a === f[f.length - 1] || !box.value.contains(a))) { e.preventDefault(); f[0].focus(); }
};
onMounted(() => document.addEventListener('keydown', onKey));
onBeforeUnmount(() => { clearTimeout(late); document.removeEventListener('keydown', onKey); document.documentElement.style.overflow = ''; });
</script>

<template>
  <Transition name="si">
    <div v-if="signPanel.open" class="si" @click.self="close">
      <section ref="box" class="si-box iv" role="dialog" aria-modal="true" aria-labelledby="si-h" data-test="sign-panel">
        <button type="button" class="si-x" aria-label="Close" @click="close"><Icon name="x" /></button>

        <template v-if="step">
          <h2 id="si-h">Open {{ name }}</h2>
          <p class="si-lead">{{ step === 'again' ? 'It asks whether this site may use your account. Allow it, and the text to sign follows.' : 'Two short requests wait for you there.' }}</p>
          <ol class="si-steps" aria-live="polite">
            <li :class="step === 'sign' ? 'done' : 'now'"><i><Icon v-if="step === 'sign'" name="check" /></i><span><b>Share your address</b><small>{{ step === 'sign' ? 'Done' : 'Choose the account to sign in with' }}</small></span></li>
            <li :class="{ now: step === 'sign' }"><i /><span><b>Sign the text</b><small>It names {{ host }}. No transaction, no fee.</small></span></li>
          </ol>
          <p v-if="slow" class="si-slow" role="status" data-test="sign-slow"><b>No window on your screen?</b> Click the icon of {{ name }} at the top right of your browser. The request waits there.</p>
          <button type="button" class="si-alt" data-test="sign-back" @click="back">Use another wallet</button>
        </template>

        <template v-else>
          <Spot k="wallet" />
          <h2 id="si-h">Connect a wallet</h2>
          <p class="si-lead">Sign in with your wallet. It shares your address and signs a short text. Nothing is sent and there is no fee.</p>
          <div v-if="msg" class="si-msg" role="alert" data-test="sign-msg">
            <b>{{ name }} did not sign in.</b>
            <p>{{ msg }}</p>
          </div>
          <div v-if="list.length" class="si-list">
            <button v-for="(w, i) in list" :key="w.uuid" type="button" class="si-w" :class="{ first: i === 0 }" data-test="sign-wallet" @click="go(w)">
              <img v-if="w.icon" :src="w.icon" alt="" width="34" height="34"><span v-else class="si-ico"><Icon name="wallet" /></span>
              <span><b>{{ w.name }}</b><small>{{ msg && using && using.uuid === w.uuid ? 'Try again' : w.rdns === 'bio.oys.wallet' ? 'Recommended' : 'Detected in this browser' }}</small></span><Icon name="arrowRight" />
            </button>
          </div>
          <div v-else class="si-none">
            <p><b>No wallet in this browser.</b> Add one, then reload this page. On a phone, open {{ host }} in the browser of your wallet app.</p>
            <a class="btn primary" :href="STORE" target="_blank" rel="noopener">Get OysBio Wallet</a>
            <a class="btn" href="https://metamask.io/download" target="_blank" rel="noopener">Get MetaMask</a>
          </div>
          <p class="si-foot">You need this only to publish the source code of a contract. Everything else on the explorer works without signing in.</p>
        </template>
      </section>
    </div>
  </Transition>
</template>

<style scoped>
.si { position: fixed; inset: 0; z-index: 95; display: grid; place-items: center; padding: 20px; background: rgba(2, 12, 11, .72); -webkit-backdrop-filter: blur(7px); backdrop-filter: blur(7px); overflow-y: auto; }
.si-box { position: relative; width: min(440px, 100%); padding: 34px 34px 28px; border-radius: 30px; }
.si-x { position: absolute; top: 20px; right: 20px; display: grid; place-items: center; width: 42px; height: 42px; border: 0; border-radius: 50%; background: #eef3e8; color: var(--t1); cursor: pointer; transition: background .2s; }
.si-x:hover { background: #dfe8d8; }
.si-x :deep(.icon) { width: 16px; height: 16px; }
.si h2 { margin: 0 52px 0 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); text-wrap: balance; }
.si-lead { margin: 13px 0 24px; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); text-wrap: pretty; }
.si-list { display: grid; gap: 8px; }
/* the same rows as the connect panel of the app's home page (AppHome.vue) */
.si-w { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; align-items: center; gap: 14px; width: 100%; min-height: 66px; padding: 12px 18px 12px 16px; border: 1px solid var(--border-strong); border-radius: 20px; background: #fff; color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: background .2s, border-color .2s; }
.si-w:hover { border-color: var(--t1); }
.si-w.first { border-color: transparent; background: #072e2b; color: #f3f7ee; }
.si-w.first:hover { background: #0c5f5a; }
.si-w img, .si-ico { width: 34px; height: 34px; border-radius: 10px; }
.si-ico { display: grid; place-items: center; background: rgba(12, 95, 90, .1); }
.si-w.first .si-ico { background: rgba(232, 246, 236, .12); }
.si-ico :deep(.icon) { width: 17px; height: 17px; }
.si-w > span:not(.si-ico) { display: grid; gap: 2px; min-width: 0; line-height: 1.25; }
.si-w b { overflow: hidden; font: 600 var(--fs-body)/var(--lh-body) var(--font); letter-spacing: var(--ls-body); text-overflow: ellipsis; white-space: nowrap; }
.si-w small { font-size: var(--fs-small); color: var(--t3); }
.si-w.first small { color: rgba(232, 246, 236, .66); }
.si-w > :deep(.icon) { width: 17px; height: 17px; transition: transform .2s; }
.si-w:hover > :deep(.icon) { transform: translateX(3px); }
.si-msg { margin: 0 0 16px; padding: 16px 18px; border-radius: 18px; background: #fbe9e5; font-size: var(--fs-small); line-height: var(--lh-small); color: #6d1d17; }
.si-msg b { font-weight: 600; }
.si-msg p { margin: 4px 0 0; }
.si-none { display: grid; gap: 8px; }
.si-none p { margin: 0 0 10px; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.si-none b { color: var(--t1); }
.si-none .btn { justify-content: center; height: 52px; }
.si-foot { margin: 22px 0 0; padding-top: 18px; border-top: 1px solid var(--hair); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); text-wrap: pretty; }
.si-steps { display: grid; margin: 0; padding: 0; list-style: none; }
.si-steps li { position: relative; display: grid; grid-template-columns: 26px minmax(0, 1fr); gap: 16px; padding-bottom: 24px; }
.si-steps li:last-child { padding-bottom: 0; }
.si-steps li:first-child::before { content: ""; position: absolute; left: 12px; top: 26px; bottom: 0; width: 2px; background: var(--border); }
.si-steps li.done:first-child::before { background: #0c5f5a; }
.si-steps i { display: grid; place-items: center; width: 26px; height: 26px; border: 2px solid var(--border-strong); border-radius: 50%; }
.si-steps .now i { border-color: #cfe0d2; border-top-color: #0c5f5a; animation: si-turn .9s linear infinite; }
.si-steps .done i { border-color: #0c5f5a; background: #0c5f5a; color: #fff; }
.si-steps i :deep(.icon) { width: 13px; height: 13px; stroke-width: 3; }
.si-steps span { display: grid; gap: 3px; padding-top: 2px; }
.si-steps b { font: 600 var(--fs-body)/var(--lh-body) var(--font); letter-spacing: var(--ls-body); }
.si-steps li:not(.now):not(.done) b { color: var(--t3); }
.si-steps small { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.si-slow { margin: 22px 0 0; padding: 14px 18px; border-radius: 18px; background: #eef3e8; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.si-slow b { display: block; font-weight: 600; color: var(--t1); }
.si-slow + .si-alt { margin-top: 14px; }
.si-alt { margin-top: 26px; width: 100%; height: 50px; border: 1px solid var(--border-strong); border-radius: 999px; background: none; color: var(--t1); font: 500 var(--fs-small) var(--font); cursor: pointer; transition: border-color .2s; }
.si-alt:hover { border-color: var(--t1); }
@keyframes si-turn { to { transform: rotate(360deg); } }
.si-enter-active, .si-leave-active { transition: opacity .2s; }
.si-enter-active .si-box, .si-leave-active .si-box { transition: transform .28s cubic-bezier(.2, .7, .2, 1); }
.si-enter-from, .si-leave-to { opacity: 0; }
.si-enter-from .si-box, .si-leave-to .si-box { transform: translateY(14px); }
@media (max-width: 560px) {
  .si { place-items: end stretch; padding: 12px; padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px)); }
  .si-box { width: 100%; padding: 28px 22px 22px; border-radius: 28px; }
  .si h2 { font-size: var(--fs-h2); }
}
@media (prefers-reduced-motion: reduce) { .si-steps .now i { animation: none; } .si-enter-active .si-box, .si-leave-active .si-box { transition: none; } }
</style>
