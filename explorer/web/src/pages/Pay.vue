<script setup>
// Payment request (27 December 2026): the receiver and an amount become a QR code
// and an EIP-681 link that Pay in OysBio Wallet reads. All of it happens in this page: no server call, no signature, no fee.
import { computed, onMounted, ref, watch } from 'vue';
import Icon from '../components/Icon.vue';
import PayCode from '../components/PayCode.vue';
import { PageHead } from '../components/Ui.js';
import { store, chainName, isTestnet, sym, copy } from '../lib/store.js';
import { wallet, connect, hasWallet, walletError } from '../lib/wallet.js';
import { oysNames, oysGrace, wantName } from '../lib/oys-names.js';
import { receiver, amount, plain, coinRequest } from '../lib/pay-link.js';
import { qrDrawing } from '../lib/qr-mark.js';

const to = ref('');
const sum = ref('');
const typed = ref(false); // the visitor changed the receiver, so a wallet that connects later does not overwrite it
const msg = ref('');
const code = ref(null);

const S = computed(() => sym());
const chainId = computed(() => (store.stats ? store.stats.network.chainId : 0));
const who = computed(() => receiver(to.value));
const much = computed(() => amount(sum.value));
const link = computed(() => (who.value.address && much.value.wei && chainId.value ? coinRequest(who.value.address, chainId.value, much.value.wei) : ''));
const shown = computed(() => (much.value.wei ? plain(much.value.wei) : ''));
const nice = computed(() => { const [a, b] = shown.value.split('.'); return a ? a.replace(/\B(?=(\d{3})+$)/g, ',') + (b ? '.' + b : '') : ''; });
const name = computed(() => { const a = (who.value.address || '').toLowerCase(); return a && !oysGrace[a] ? oysNames[a] || '' : ''; });
const short = computed(() => (who.value.address ? [who.value.address.slice(0, 8), who.value.address.slice(8, 34), who.value.address.slice(34)] : null));

function fill() { if (wallet.account && !typed.value) to.value = receiver(wallet.account).address || ''; }
onMounted(fill);
watch(() => wallet.account, fill);
watch(who, (w) => { if (w.address) wantName(w.address); }, { immediate: true });

function mine() { typed.value = false; fill(); }
async function onConnect() {
  msg.value = '';
  try { await connect(); typed.value = false; fill(); } catch (e) { msg.value = walletError(e); }
}
// The code as a picture of 1,080 points, with the amount and the receiver under it, so it can be sent or printed.
function save() {
  if (!link.value) return;
  const q = qrDrawing(link.value), W = 1080, H = 1300, side = 960, k = side / q.size;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
  x.save(); x.translate(60, 50); x.scale(k, k); x.fillStyle = q.ink; x.fill(new Path2D(q.path));
  if (q.mark) {
    const [, tx, ty, s] = /translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)/.exec(q.mark.at).map(Number);
    x.translate(tx, ty); x.scale(s, s); x.fillStyle = q.mark.forest; x.fill(new Path2D(q.mark.rings)); x.fillStyle = q.mark.teal; x.fill(new Path2D(q.mark.diamond));
  }
  x.restore();
  const font = getComputedStyle(document.body).fontFamily;
  x.fillStyle = '#072e2b'; x.textAlign = 'center';
  const big = `${nice.value} ${S.value}`;
  let px = 76; do { x.font = `500 ${px}px ${font}`; px -= 4; } while (px > 24 && x.measureText(big).width > side);
  x.fillText(big, W / 2, 1120);
  x.fillStyle = '#3e5650'; x.font = `400 33px ${font}`; x.fillText(`${name.value ? 'to ' + name.value + ' ' : ''}on ${chainName()}${name.value ? '' : ', to'}`, W / 2, 1178);
  x.font = '400 30px monospace'; x.fillText(who.value.address, W / 2, 1232);
  c.toBlob((b) => {
    if (!b) return;
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `pay-${shown.value}-${S.value}.png`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }, 'image/png');
}
</script>

<template>
  <div>
    <PageHead art="pay" :crumbs="['Payments']" title="Ask for an amount." quiet="Get paid by QR code."
      :sub="`A payment request in ${S} on ${chainName()}. It is made in this page and sent nowhere: you show the code or send the link, and the payer approves it in the wallet.`" />
    <div class="wrap desk pg-wrap">
      <div class="pg-deal py">
        <form class="card iv pg-act" aria-label="Payment request" @submit.prevent>
          <h2>What should they pay?</h2>
          <label class="field py-sum"><span>Amount in <i class="sy">{{ S }}</i></span>
            <input v-model="sum" inputmode="decimal" autocomplete="off" spellcheck="false" maxlength="32" placeholder="0" :aria-invalid="!!much.error" aria-describedby="py-e1" data-test="pay-amount"></label>
          <p v-if="much.error" id="py-e1" class="pg-small t-bad" role="status">{{ much.error }}</p>
          <label class="field"><span>Paid to</span>
            <input v-model="to" class="mono" autocomplete="off" spellcheck="false" maxlength="64" placeholder="0x…" :aria-invalid="!!who.error" aria-describedby="py-e2" data-test="pay-to" @input="typed = true"></label>
          <p v-if="who.error" id="py-e2" class="pg-small t-bad" role="status">{{ who.error }}</p>
          <p v-else-if="name" class="pg-small">This is the wallet of <b>{{ name }}</b>.</p>
          <p v-if="!wallet.account && hasWallet()" class="pg-small"><button type="button" class="py-tl" data-test="pay-connect" @click="onConnect">Use my wallet's address</button></p>
          <p v-else-if="wallet.account && typed && (who.address || '').toLowerCase() !== wallet.account.toLowerCase()" class="pg-small"><button type="button" class="py-tl" @click="mine">Use my wallet's address</button></p>
          <p v-if="msg" class="pg-small t-bad">{{ msg }}</p>
          <p v-if="isTestnet()" class="pg-small">Testnet coins have no value. Use this to try it out.</p>
          <dl class="py-facts">
            <div><dt>Network</dt><dd>{{ chainName() }}<template v-if="chainId">, chain ID {{ chainId }}</template></dd></div>
            <div><dt>Goes to</dt><dd>That address directly. OysBio never holds it</dd></div>
            <div><dt>Costs</dt><dd>Nothing for you. The payer pays the network fee</dd></div>
          </dl>
          <RouterLink class="py-tl" to="/docs/payments">How payments work</RouterLink>
        </form>

        <section class="card py-out" aria-label="The request" aria-live="polite">
          <template v-if="link">
            <PayCode ref="code" :text="link" :label="`QR code: pay ${nice} ${S}`" data-test="pay-qr" />
            <p class="py-big">{{ nice }} <em>{{ S }}</em></p>
            <p class="py-adr mono" data-test="pay-address"><b>{{ short[0] }}</b>{{ short[1] }}<b>{{ short[2] }}</b></p>
            <div class="py-do">
              <button type="button" class="btn primary" data-test="pay-copy" @click="copy(link)"><Icon name="copy" />Copy payment link</button>
              <button type="button" class="btn" data-test="pay-save" @click="save"><Icon name="download" />Save picture</button>
            </div>
            <p class="pg-small">Scan it with Pay in OysBio Wallet, or paste the link there.</p>
          </template>
          <div v-else class="py-none">
            <svg viewBox="0 0 29 29" aria-hidden="true"><path d="M1 8V3a2 2 0 0 1 2-2h5M21 1h5a2 2 0 0 1 2 2v5M28 21v5a2 2 0 0 1-2 2h-5M8 28H3a2 2 0 0 1-2-2v-5" /></svg>
            <b>Your code appears here</b><span>Type an amount and the address that gets paid.</span>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.py { align-items: stretch; }
.py-sum input { height: 78px !important; font: 500 var(--fs-h2)/1 var(--display) !important; letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; }
.py-tl { justify-self: start; align-self: flex-start; min-height: 28px; padding: 0 0 2px; border: 0; border-bottom: 1px solid var(--link); background: none; color: var(--t1); font: 500 var(--fs-small)/var(--lh-small) var(--font); cursor: pointer; }
.py-tl:hover { border-bottom-color: var(--t1); }
.py-facts { margin: auto 0 0; }
.py-facts > div { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 16px; padding: 13px 0; border-top: 1px solid var(--hair); font-size: var(--fs-small); line-height: var(--lh-small); }
.py-facts dt { color: var(--t3); }
.py-facts dd { margin: 0; color: var(--t1); }
.py-out { display: grid; justify-items: center; align-content: center; gap: 14px; min-height: 480px; padding: 32px 28px; text-align: center; }
.py-out :deep(.pc) { width: min(272px, 100%); }
.py-big { margin: 6px 0 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; color: var(--t1); }
.py-big em { font: 500 var(--fs-body) var(--mono); font-style: normal; letter-spacing: 0; color: var(--t3); }
.py-adr { margin: 0; max-width: 100%; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); overflow-wrap: anywhere; }
.py-adr b { white-space: nowrap; font-weight: 600; color: var(--t1); }
.py-do { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
.py-do .btn { height: 46px; padding: 0 20px; }
.py-none { display: grid; justify-items: center; gap: 6px; max-width: 19em; color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); }
.py-none b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }
.py-none svg { width: 128px; margin-bottom: 14px; fill: none; stroke: var(--mint); stroke-width: .5; stroke-linecap: round; opacity: .7; }
@media (max-width: 640px) { .py-out { min-height: 0; padding: 28px 18px; } .py-do, .py-do .btn { width: 100%; justify-content: center; } }
/* the colour of what is wrong or right wins over the quiet one of .pg-small */
.pg-small:is(.t-bad, .t-bad.t-bad) { color: var(--bad); }

</style>
