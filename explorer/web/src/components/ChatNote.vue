<script setup>
// A private message with a private transfer (Shielded.vue, after a send to one wallet): sealed by OysBio Chat and put on the
// chain by its relay, so the chain shows neither the sender nor the receiver. Only the receiver and the sender can open it,
// in app.oys.bio/chat. The transfer itself is done before this; the message is optional and separate.
import { computed, ref } from 'vue';
import { wallet, walletError } from '../lib/wallet.js';
import { appHref } from '../lib/net.js';
import * as chat from '../lib/chat-client.js';
import { MAX_TEXT, textBytes } from '../lib/chat-crypto.js';

const props = defineProps({ to: { type: String, required: true }, amount: { type: String, default: '' }, symbol: { type: String, default: 'OYS' } });
const text = ref('');
const busy = ref('');
const err = ref('');
const sent = ref(null);
const needsChat = ref(false);
const bytes = computed(() => textBytes(text.value));
let keys = null;
let keysOf = ''; // the account they belong to

async function send() {
  err.value = '';
  needsChat.value = false;
  const me = String(wallet.account || '').toLowerCase();
  if (!me || !text.value.trim() || bytes.value > MAX_TEXT) return;
  try {
    const info = await chat.info();
    if (!info.available) throw new Error(info.reason);
    if (!info.relay || !info.relay.ready) throw new Error((info.relay && info.relay.reason) || 'The chat relay is not available right now.');
    const mine = await chat.keyOf(me, { fresh: true });
    // the receiver checks the signature against the sender's published key: without one the message would show as unsigned
    if (!mine.key) { needsChat.value = true; return; }
    const peer = await chat.keyOf(props.to, { fresh: true });
    if (!peer.key) throw new Error('The receiver has not opened OysBio Chat yet, so a message cannot be locked for them.');
    if (!keys || keysOf !== me) {
      busy.value = 'Sign the fixed text of OysBio Chat in your wallet…';
      const r = await chat.openKeys(me, { published: mine.key, current: () => wallet.account });
      if (r.matches === false) throw new Error('This wallet gives another chat key than the one it published. Open OysBio Chat to publish the new one.');
      keys = r.keys;
      keysOf = me;
    }
    sent.value = await chat.sendSealed({ keys, from: me, to: props.to.toLowerCase(), text: text.value, kind: 'private-transfer', x: props.amount ? { amount: props.amount, symbol: props.symbol } : null, onStep: (s) => { busy.value = s === 'relay' ? 'Handing the sealed message to the relay…' : 'Waiting for the block…'; } });
    text.value = '';
  } catch (e) {
    err.value = e.code === 'loose' || e.code === 'moved' || e.code === 'relay' || e.code === 'nokey' || e.status || !e.code ? e.message : walletError(e);
  } finally {
    busy.value = '';
  }
}
</script>

<template>
  <div class="cn" data-test="sh-chat-note">
    <p v-if="sent" class="cn-ok" role="status" data-test="sh-chat-sent">Message sealed on the chain in block {{ sent.block.toLocaleString('en-US') }}. The receiver reads it in OysBio Chat.</p>
    <template v-else>
      <label for="cn-text">Add a private message for the receiver <span>(optional)</span></label>
      <textarea id="cn-text" v-model="text" rows="2" placeholder="Only the receiver and you can open it" :disabled="!!busy" data-test="sh-chat-text"></textarea>
      <div class="cn-row">
        <button type="button" class="btn sm" :disabled="!!busy || !text.trim() || bytes > MAX_TEXT" data-test="sh-chat-send" @click="send">{{ busy ? 'Sending…' : 'Send message' }}</button>
        <span v-if="busy" class="cn-busy">{{ busy }}</span>
        <span v-else class="cn-busy">Sealed by OysBio Chat: the chain shows neither you nor the receiver.</span>
      </div>
      <p v-if="needsChat" class="cn-err" role="alert">Open <a :href="appHref('/chat')">OysBio Chat</a> once and publish your chat key first, so the receiver can see the message is yours.</p>
      <p v-if="err" class="cn-err" role="alert">{{ err }}</p>
    </template>
  </div>
</template>

<style scoped>
.cn { display: grid; gap: 8px; margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border); text-align: left; }
.cn label { font: 600 var(--fs-small) var(--font); }
.cn label span { color: var(--text-3); font-weight: 500; }
.cn textarea { width: 100%; resize: vertical; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font: var(--fs-body)/var(--lh-body) var(--font); }
.cn-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.cn-busy { color: var(--text-3); font-size: var(--fs-small); }
.cn-ok { margin: 0; color: var(--ok); font-size: var(--fs-small); font-weight: 600; }
.cn-err { margin: 0; color: var(--bad); font-size: var(--fs-small); line-height: var(--lh-small); }
</style>
