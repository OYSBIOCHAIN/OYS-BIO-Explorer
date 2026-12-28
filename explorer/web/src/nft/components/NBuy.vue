<script setup>
// Checkout for one NFT: what it is, what you pay, where the money goes; then one transaction from the wallet.
// An OysBio name (internal review IR-2, contract 1.5.0): its kind (Free or Bought) and expiry are read live from the
// chain (/api/names/kind, no cache), with the buyer's own free renewal date; a late or lost renewal, or a kind that cannot
// be read, needs a tick before the purchase; right before the purchase the kind is read again and nothing is sent if the
// name, its expiry or its holder changed. A bought name never becomes the buyer's primary name by itself.
// Contract 1.6.0: a free name renews free only for the wallet that registered it, so a buyer keeps a free name by paying
// the fee once (makePermanent) before it expires, or it runs out on its expiry date (/api/names/kind says
// buyer.renewal 'make-permanent', which needs a tick like a late or lost renewal; the wallet that registered the name gets
// the old in-time, late or lost answer).
// OYS-1172: the purchase names the listing shown here, and the market keeps the registration (mintBlock) of a listed name, so
// a name released and registered again after the page read it is never delivered in its place: the market refuses and nothing
// is bought. The listing must be for the mintBlock shown here, and the read right before the purchase compares it too.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import NImg from './NImg.vue';
import NMark from './NMark.vue';
import WalletNet from '../../components/WalletNet.vue';
import { img, idText, buy, marketError, collectionOf, exactPrice, loadCollections, nameOfToken, isNamesContract, loadNamesContract } from '../lib.js';
import { wallet, connect, walletError } from '../../lib/wallet.js';
import { explorerHref } from '../../lib/net.js';
import { short } from '../../lib/format.js';
import { api } from '../../lib/api.js';
import { useDialog } from '../dialog.js';

const props = defineProps({ item: { type: Object, required: true }, market: { type: String, required: true }, coin: { type: String, default: 'OYS' }, feeBps: { type: Number, default: 200 }, colName: { type: String, default: '' } });
const emit = defineEmits(['close', 'done']);
const step = ref('');
const err = ref('');
const tx = ref('');
const box = ref(null);
useDialog(box);
// the exact amount the transaction sends, every digit, not a rounded copy (DN5)
const pay = computed(() => (props.item.priceWei != null ? exactPrice(props.item.priceWei) : '—'));
// who made the contract: the verified mark and its address, since anyone can copy a collection's name (DN6)
const col = computed(() => collectionOf(props.item.collection) || { address: props.item.collection });

const kind = ref(null); // the /names/kind answer, or { error }
const ack = ref(false);
// the names contract of this network, from its own /api/names (never a fixed address); the token ID is the name
const isName = computed(() => isNamesContract(props.item.collection));
const nameText = computed(() => (isName.value ? nameOfToken(props.item.tokenId) : ''));
const day = (t) => (t ? new Date(Number(t) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
// a tick is needed when the renewal would come too late, or when the kind could not be read
const risky = computed(() => isName.value && (!kind.value || !!kind.value.error || !kind.value.held || (kind.value.buyer && ['late', 'lost', 'make-permanent'].includes(kind.value.buyer.renewal))));
// what keeping a free name costs a wallet that did not register it (the server's fee; 1,000 when it does not say)
const keepFee = computed(() => `${Number((kind.value && kind.value.keepFee) || 1000).toLocaleString('en-US')} ${props.coin}`);
async function readKind() {
  const q = `/names/kind?name=${encodeURIComponent(nameText.value)}${wallet.account ? `&buyer=${wallet.account}` : ''}`;
  return api(q);
}
async function loadKind() {
  if (!nameText.value) return;
  try { kind.value = await readKind(); } catch (e) { kind.value = { error: e && e.status === 404 ? 'This server cannot read the kind of a name yet.' : 'The kind of this name could not be read right now.' }; }
}

async function go() {
  err.value = '';
  try {
    if (!wallet.account) await connect();
    // the checks of a name never fall away because the names contract was not known yet when Buy was pressed
    await loadNamesContract().catch(() => {});
    if (isName.value) {
      if (!kind.value || !kind.value.buyer || kind.value.buyer.address !== String(wallet.account).toLowerCase()) await loadKind();
      if (risky.value && !ack.value) { err.value = 'Read the note about this name and tick the box first.'; return; }
      // read again right before the purchase: nothing is sent if the name changed since the page showed it
      if (kind.value && !kind.value.error) {
        const now = await readKind();
        if (now.kind !== kind.value.kind || String(now.expiry) !== String(kind.value.expiry) || now.owner !== kind.value.owner || String(now.mintBlock) !== String(kind.value.mintBlock)) {
          kind.value = now;
          ack.value = false;
          err.value = 'This name changed since the page showed it (kind, expiry, holder or registration). Check it again; nothing was sent.';
          return;
        }
      }
    }
    // the mintBlock and kind the page showed: the listing must be for exactly that registration
    const expect = isName.value && kind.value && !kind.value.error && kind.value.held && kind.value.mintBlock != null ? { mintBlock: kind.value.mintBlock, permanent: !!kind.value.permanent } : null;
    tx.value = await buy(props.market, props.item, (s) => (step.value = s), expect);
    step.value = '';
    emit('done', tx.value);
  } catch (e) {
    step.value = '';
    err.value = e && e.code === 4001 ? walletError(e) : marketError(e);
  }
}
const onKey = (e) => { if (e.key === 'Escape' && !step.value) emit('close'); };
onMounted(() => {
  document.addEventListener('keydown', onKey);
  loadCollections().catch(() => {});
  loadNamesContract().then(() => { if (isName.value) loadKind(); }).catch(() => {});
  const b = box.value && box.value.querySelector('.pg-cta');
  if (b) b.focus();
});
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
</script>

<template>
<div class="n-modal" role="dialog" aria-modal="true" aria-labelledby="n-buy-h" @click.self="!step && emit('close')">
    <div ref="box" class="card iv pg-act n-modal-box" data-test="n-checkout">
      <header class="n-modal-h"><h2 id="n-buy-h">{{ tx ? 'It is yours' : 'Buy this NFT' }}</h2><button class="n-x" type="button" aria-label="Close" :disabled="!!step" @click="emit('close')">×</button></header>
      <div class="n-co-item">
        <NImg :src="img(item.collection, item.tokenId)" :label="`#${idText(item.tokenId)}`" :seed="item.collection" eager />
        <div><small>{{ colName }} <NMark :c="col" short /></small><b>{{ item.name }}</b><small>Contract <a class="mono" :href="explorerHref(`/address/${item.collection}`)" target="_blank" rel="noopener" data-test="n-co-contract">{{ short(item.collection, 6, 4) }}</a> · from <span class="mono">{{ short(item.seller, 6, 4) }}</span></small></div>
      </div>
      <dl class="pg-rows">
        <div><dt>You pay</dt><dd class="mono" data-test="n-co-pay">{{ pay }} {{ coin }}</dd></div>
        <div><dt>Network fee</dt><dd>Shown in your wallet</dd></div>
      </dl>
      <div v-if="isName && !tx" class="n-name-kind" data-test="n-name-kind">
        <dl class="pg-rows">
          <div><dt>Name</dt><dd class="mono">{{ nameText }}</dd></div>
          <div><dt>Kind</dt><dd data-test="n-name-kind-value">{{ kind && !kind.error ? (kind.kind || 'Not held') : '—' }}</dd></div>
          <div v-if="kind && kind.kind === 'Bought'"><dt>Expiry</dt><dd data-test="n-name-expiry">Never expires</dd></div>
          <template v-else-if="kind && kind.kind === 'Free'">
            <div><dt>Expiry</dt><dd data-test="n-name-expiry">{{ day(kind.expiry) }}<template v-if="kind.status === 'grace'"> (expired: in its grace period until {{ day(kind.graceEnds) }})</template></dd></div>
            <div v-if="kind.buyer && kind.buyer.renewal === 'make-permanent'"><dt>Free renewal</dt><dd data-test="n-name-renewal">Only for the wallet that registered it</dd></div>
            <div v-else-if="kind.buyer"><dt>Your free renewal</dt><dd data-test="n-name-renewal">{{ kind.buyer.freeRenewalFrom > kind.at ? `from ${day(kind.buyer.freeRenewalFrom)}` : 'open now' }}</dd></div>
          </template>
        </dl>
        <p v-if="kind && kind.error" class="n-err" data-test="n-name-unknown">{{ kind.error }} Its kind and expiry are not shown, so check the name on the Names page before you buy.</p>
        <p v-else-if="kind && !kind.held" class="n-err" data-test="n-name-gone">This name is not held any more. Do not buy it.</p>
        <p v-else-if="kind && kind.buyer && kind.buyer.renewal === 'make-permanent' && kind.status === 'grace'" class="n-err" data-test="n-name-keep">This free name has expired and is in its grace period: only the wallet that registered it can renew it, and nobody else can make it permanent any more. If you buy it, you lose it when the grace period ends on {{ day(kind.graceEnds) }}.</p>
        <p v-else-if="kind && kind.buyer && kind.buyer.renewal === 'make-permanent'" class="n-err" data-test="n-name-keep">A free name renews free only for the wallet that registered it. If you buy it, keep it by paying {{ keepFee }} once to make it permanent before {{ day(kind.expiry) }}; otherwise it runs out on that date.</p>
        <p v-else-if="kind && kind.buyer && kind.buyer.renewal === 'late'" class="n-err" data-test="n-name-late">Your wallet's free renewal opens only on {{ day(kind.buyer.renewOpensAt) }}, after this name expires on {{ day(kind.expiry) }}. It stops resolving in between, and you can renew it only in its grace period.</p>
        <p v-else-if="kind && kind.buyer && kind.buyer.renewal === 'lost'" class="n-err" data-test="n-name-lost">Your wallet's free renewal opens only on {{ day(kind.buyer.renewOpensAt) }}, after this name's grace period ends on {{ day(kind.graceEnds) }}. You would lose this name.</p>
        <p v-else-if="kind && kind.kind === 'Free' && !kind.buyer && kind.registrantOnly" class="pg-small" data-test="n-name-keep">A free name renews free only for the wallet that registered it. If you buy it, keep it by paying {{ keepFee }} once to make it permanent before {{ day(kind.expiry) }}; otherwise it runs out on that date.</p>
        <p v-else-if="kind && kind.kind === 'Free' && !kind.buyer" class="pg-small">Connect your wallet to see when you could renew this name for free.</p>
        <p v-if="kind && !kind.error && kind.held" class="pg-small" data-test="n-name-guard">If this name is released and registered again before your purchase goes through, nothing is bought and you keep your payment.</p>
        <p class="pg-small">A bought name does not become your primary name by itself: make it primary on the Names page if you want to.</p>
        <label v-if="risky" class="n-ack"><input v-model="ack" type="checkbox" data-test="n-name-ack"> I understand and still want to buy this name.</label>
      </div>
      <p v-if="!tx" class="pg-small">{{ feeBps / 100 }}% goes to the market, the creator’s royalty to the creator and the rest to the seller, in the same transaction as the NFT.</p>
      <p v-if="tx" class="n-ok-msg" data-test="n-bought">Bought. The NFT is in your wallet. <a :href="explorerHref(`/tx/${tx}`)" target="_blank" rel="noopener">View the transaction ↗</a></p>
      <p v-if="err" class="n-err" role="alert">{{ err }}</p>
      <WalletNet v-if="!tx" class="n-net" />
      <footer class="n-modal-f">
        <template v-if="tx"><RouterLink class="btn primary pg-cta" to="/account" @click="emit('close')">See your NFTs</RouterLink></template>
        <button v-else class="btn primary pg-cta" type="button" :disabled="!!step || (wallet.account && risky && !ack)" data-test="n-confirm-buy" @click="go">{{ step || (wallet.account ? `Buy for ${pay} ${coin}` : 'Connect wallet to buy') }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.n-name-kind { display: grid; gap: 12px; }
.n-name-kind > * { margin: 0; }
.n-ack { display: flex; gap: 12px; align-items: center; min-height: 44px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t1); cursor: pointer; }
.n-ack input { flex: none; width: 20px; height: 20px; margin: 0; accent-color: #0c5f5a; }
</style>
