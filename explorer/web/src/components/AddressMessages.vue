<script setup>
// The Messages tab of an address: every OysBio Chat message to and from it, as anybody sees it on the chain. Public ones show
// their text; locked ones only that they exist. The sender or the receiver of a locked message reads it here after one
// signature of the fixed text of OysBio Chat (the keys stay in this tab; the server never sees a key or a text). The owner of
// the address also finds the private messages (sealed, no address on the chain) that are theirs. A public message is written
// here at once from the connected wallet, without chat keys (lib/chat-crypto.js, publicMessage); a private one is locked in this
// tab for the receiver and the sender and goes through the relay, so the chain names neither (one signature opens the chat
// keys; an address without a chat key gets it once it has one: chat-client.js, sendWaiting).
import { computed, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import Addr from './Addr.vue';
import { Loading, EmptyState } from './Ui.js';
import { wallet, connect, walletError } from '../lib/wallet.js';
import { appHref } from '../lib/net.js';
import { units, utc } from '../lib/format.js';
import { sym } from '../lib/store.js';
import * as chat from '../lib/chat-client.js';
import { MAX_TEXT, textBytes } from '../lib/chat-crypto.js';

const props = defineProps({ address: { type: String, required: true } });
const target = computed(() => props.address.toLowerCase());
const me = computed(() => String(wallet.account || '').toLowerCase());
const meta = ref(null);
const list = ref(null);
const cursor = ref({});
const keysMatch = ref(true); // false: this wallet now gives another chat key than the one it published
const sealedNext = ref(undefined); // block to read sealed messages before (undefined: newest; 0: done)
const loadErr = ref('');
const older = ref(false);
const text = ref('');
const busy = ref('');
const err = ref('');
const sent = ref(null);
const keys = ref(null); // chat keys of the connected wallet, after it signed; never stored
const keyBusy = ref('');
const keyMsg = ref('');
const mode = ref('public'); // public | private
const peerKey = ref(undefined); // the receiver's chat key: undefined while unknown, null when it has none
const bytes = computed(() => (mode.value === 'public' ? new TextEncoder().encode(text.value).length : textBytes(text.value)));
const needsChat = ref(false);
// a waiting message that was handed over shows once: its copy for the receiver stands for it
const shown = computed(() => {
  const l = list.value || [];
  const done = me.value ? chat.deliveredIds(l, me.value) : new Set();
  return done.size ? l.filter((m) => !(m.kind === 'waiting' && done.has(m.id))) : l;
});
const own = computed(() => !!me.value && me.value === target.value);
const moreLeft = computed(() => cursor.value.in !== 0 || cursor.value.out !== 0 || (own.value && !!keys.value && sealedNext.value !== 0));
const relayReady = computed(() => !!(meta.value && meta.value.relay && meta.value.relay.ready));
const canSend = computed(() => !!me.value && !!meta.value && meta.value.available && text.value.trim().length > 0 && bytes.value <= MAX_TEXT && !busy.value
  && (mode.value === 'public' || relayReady.value));
// the connected wallet may open what is locked for it: on its own page, or where it wrote or got a locked message
const canOpen = computed(() => !!me.value && !keys.value && !!list.value && (own.value || list.value.some((m) => !m.public && (m.from === me.value || m.to === me.value))));
const side = (m) => (m.from === target.value && m.to === target.value ? 'Self' : m.to === target.value ? 'In' : 'Out');
const other = (m) => (m.to === target.value ? m.from : m.to);
const WARN = {
  unsigned: 'The signature inside does not fit the key this sender published. Do not trust who it says it is from.',
  copied: 'Copied: the account that put it on the chain is not the one named inside.',
  network: 'Copied from another network: it was written there and posted here again.',
};

// one row per place on the chain; an opened message that is on the chain more than once (anyone can post a copy again) is shown
// once, where it first appeared
function merge(add) {
  const all = new Map((list.value || []).map((m) => [`${m.tx}:${m.log}`, m]));
  for (const m of add) all.set(`${m.tx}:${m.log}`, m);
  const rows = [...all.values()];
  const opened = chat.mergeCopies(new Map(), rows.filter((m) => m.opened && m.id));
  const keep = new Set([...opened.values()].map((m) => `${m.tx}:${m.log}`));
  list.value = rows.filter((m) => !(m.opened && m.id) || keep.has(`${m.tx}:${m.log}`))
    .map((m) => (m.opened && m.id ? opened.get(m.id) : m))
    .sort((x, y) => y.block - x.block || y.log - x.log);
}

async function load(more = false) {
  loadErr.value = '';
  try {
    if (!meta.value) meta.value = await chat.info();
    if (!meta.value.available) { list.value = []; return; }
    const [who, k] = [me.value, keys.value];
    const p = await chat.readOpenPage(target.value, more ? cursor.value : {});
    const add = k ? await chat.openLocked(p.messages, who, k) : p.messages;
    if (k && me.value !== who) return; // opened for another account than the one the page shows now
    if (!more) list.value = [];
    merge(add);
    cursor.value = p.cursor;
    if (own.value && k && sealedNext.value !== 0 && (more || sealedNext.value === undefined)) {
      const s = await chat.readSealed(who, k, sealedNext.value);
      if (me.value !== who) return;
      merge(s.messages);
      sealedNext.value = s.next;
    }
  } catch (e) {
    loadErr.value = e.message || 'The messages cannot be read now.';
    if (list.value === null) list.value = [];
  }
}

async function loadMore() {
  older.value = true;
  try { await load(true); } finally { older.value = false; }
}

async function doConnect() {
  err.value = '';
  try { await connect(); } catch (e) { err.value = walletError(e); }
}

// the chat keys of the connected wallet, opened with one signature (two the first time on a new key); null when it has none
async function ensureKeys() {
  if (keys.value) return keys.value;
  const who = me.value;
  const pub = await chat.keyOf(who, { fresh: true });
  if (!pub.key) return null;
  try {
    return await openWith(pub.key, who);
  } finally {
    keyBusy.value = '';
  }
}
async function openWith(published, who) {
  const r = await chat.openKeys(who, { published, current: () => me.value, onAsk: (n, of) => { keyBusy.value = of > 1 ? `Sign the fixed text of OysBio Chat in your wallet (${n} of ${of})…` : 'Sign the fixed text of OysBio Chat in your wallet…'; } });
  keys.value = r.keys;
  keysMatch.value = r.matches !== false;
  if (r.matches === false) keyMsg.value = 'This wallet now gives another chat key than the one it published: messages locked for the published key stay closed. Open OysBio Chat to publish the new one.';
  return r.keys;
}

async function openMine() {
  keyMsg.value = '';
  const who = me.value;
  const moved = () => me.value !== who;
  try {
    const pub = await chat.keyOf(who, { fresh: true });
    if (!pub.key) { keyMsg.value = 'This wallet has not opened OysBio Chat, so nothing was locked for it yet.'; return; }
    const k = keys.value || (await openWith(pub.key, who));
    keyBusy.value = 'Opening…';
    const opened = await chat.openLocked(list.value || [], who, k);
    if (moved()) return;
    list.value = [];
    merge(opened);
    if (own.value) {
      // every page of the sealed messages, so a waiting message is always seen, however many others are on the chain
      sealedNext.value = undefined;
      for (let i = 0; i < 2000 && sealedNext.value !== 0; i++) {
        const s = await chat.readSealed(who, k, sealedNext.value);
        if (moved()) return;
        merge(s.messages);
        if (s.next === sealedNext.value) break;
        sealedNext.value = s.next;
      }
      if (relayReady.value) chat.deliverWaiting(list.value, who, k).catch(() => {});
    }
  } catch (e) {
    keyMsg.value = e.code === 'loose' || e.code === 'moved' ? e.message : walletError(e);
  } finally {
    keyBusy.value = '';
  }
}

async function send() {
  if (!canSend.value) return;
  const who = me.value; // the account at the click writes and pays, or nothing is sent
  err.value = '';
  sent.value = null;
  needsChat.value = false;
  const step = (s) => { busy.value = s === 'wallet' ? 'Confirm the transaction in your wallet…' : s === 'relay' ? 'Handing the locked message to the relay…' : 'Waiting for the block…'; };
  try {
    if (mode.value === 'private') {
      busy.value = 'Opening your chat keys…';
      // the receiver checks the signature inside against the sender's published key: without one it would show as unsigned
      const k = await ensureKeys();
      if (!k) { needsChat.value = true; busy.value = ''; return; }
      if (!keysMatch.value) { busy.value = ''; err.value = 'This wallet now gives another chat key than the one it published, so the receiver could not check your message. Open OysBio Chat and publish the new key first. Nothing was sent.'; return; }
      const peer = await chat.keyOf(target.value, { fresh: true });
      peerKey.value = peer.key || null;
      sent.value = peer.key
        ? await chat.sendSealed({ keys: k, from: who, to: target.value, text: text.value, onStep: step })
        : { ...(await chat.sendWaiting({ keys: k, from: who, to: target.value, text: text.value, onStep: step })), waiting: true };
      sent.value.private = true;
    } else {
      sent.value = await chat.sendPublic({ chat: meta.value.address, from: who, to: target.value, text: text.value, onStep: step });
    }
    text.value = '';
    busy.value = '';
    await load();
  } catch (e) {
    busy.value = '';
    err.value = ['tx', 'relay', 'nokey', 'loose', 'moved'].includes(e.code) || e.status ? e.message : walletError(e);
  }
}
watch(mode, () => { err.value = ''; needsChat.value = false; if (mode.value === 'private' && peerKey.value === undefined) chat.keyOf(target.value).then((k) => { peerKey.value = k.key || null; }).catch(() => {}); });

function reset() {
  list.value = null;
  cursor.value = {};
  sealedNext.value = undefined;
  sent.value = null;
  load();
}
onMounted(() => load());
watch(target, () => { keys.value = null; reset(); });
// another account in the wallet: what the last one opened is locked again
watch(me, () => { if (keys.value) { keys.value = null; keyMsg.value = ''; reset(); } });
</script>

<template>
  <div class="am" data-test="addr-messages">
    <EmptyState v-if="meta && !meta.available" title="Chat is not open on this network" :sub="meta.reason || 'OysBio Chat is not available here yet.'" />
    <template v-else>
      <form class="am-write" @submit.prevent="send">
        <div class="am-top">
          <label for="am-text">{{ mode === 'private' ? 'Private message to this address' : 'Public message to this address' }}</label>
          <div class="am-seg" role="radiogroup" aria-label="How to send">
            <button type="button" role="radio" :aria-checked="mode === 'public'" :class="{ on: mode === 'public' }" data-test="addr-msg-public" @click="mode = 'public'">Public</button>
            <button type="button" role="radio" :aria-checked="mode === 'private'" :class="{ on: mode === 'private' }" data-test="addr-msg-private" @click="mode = 'private'"><Icon name="lock" /> Private</button>
          </div>
        </div>
        <textarea id="am-text" v-model="text" rows="3" :placeholder="mode === 'private' ? 'Only you and this address can read it' : 'Anyone can read it on the chain, for good'" :disabled="!!busy" data-test="addr-msg-text"></textarea>
        <div class="am-row">
          <button v-if="!me" type="button" class="btn primary sm" data-test="addr-msg-connect" @click="doConnect"><Icon name="chat" /> Connect wallet to send</button>
          <button v-else class="btn primary sm" type="submit" :disabled="!canSend" data-test="addr-msg-send"><Icon name="send" /> {{ busy ? 'Sending…' : mode === 'private' ? 'Send privately' : 'Send public message' }}</button>
          <span class="am-count" :class="{ over: bytes > MAX_TEXT }">{{ bytes.toLocaleString('en-US') }} / {{ MAX_TEXT.toLocaleString('en-US') }}</span>
          <span v-if="busy" class="am-busy" role="status">{{ busy }}</span>
          <span v-else-if="sent" class="am-ok" role="status" data-test="addr-msg-sent">{{ sent.waiting ? `Locked for you in block ${sent.block.toLocaleString('en-US')}; handed to them once they open OysBio Chat.` : sent.private ? `Sealed on the chain in block ${sent.block.toLocaleString('en-US')}. They read it in OysBio Chat or here.` : `On the chain in block ${sent.block.toLocaleString('en-US')}.` }}</span>
        </div>
        <p v-if="mode === 'public'" class="am-how">Sent from your wallet as plain text: the chain shows your address, this one and the text. You pay the network fee.</p>
        <p v-else-if="!relayReady" class="am-how">{{ (meta && meta.relay && meta.relay.reason) || 'The chat relay is not available right now.' }}</p>
        <p v-else class="am-how">Locked in this tab for this address and for you, then put on the chain by the relay: the chain shows neither you nor them, and nobody else can read it. Free. <template v-if="peerKey === null">This address has not opened OysBio Chat yet: the message is locked for you now and handed to them the first time you open your messages after they have opened Chat.</template></p>
        <p v-if="needsChat" class="am-err" role="alert">Open <a :href="appHref('/chat')">OysBio Chat</a> once and publish your chat key first, so the receiver can see the message is yours.</p>
        <p v-if="err" class="am-err" role="alert">{{ err }}</p>
      </form>

      <div v-if="canOpen || keyBusy || keyMsg || keys" class="am-keys">
        <button v-if="canOpen" type="button" class="btn sm" :disabled="!!keyBusy" data-test="addr-msg-open" @click="openMine"><Icon name="lock" /> {{ keyBusy ? 'Opening…' : 'Read my locked messages' }}</button>
        <span v-if="keyBusy" class="am-busy" role="status">{{ keyBusy }}</span>
        <span v-else-if="keys" class="am-ok" role="status" data-test="addr-msg-opened">Opened with your wallet, in this tab only. They lock again when you leave or change accounts.</span>
        <span v-else-if="canOpen" class="am-busy">One signature of the fixed text of OysBio Chat; nothing is sent and no fee is paid.</span>
        <p v-if="keyMsg" class="am-err" role="alert">{{ keyMsg }}</p>
      </div>

      <p class="am-caution" role="note">Anyone can write a public message to any address, and nobody checks them. Never follow a link or an instruction in a message you did not expect.</p>

      <Loading v-if="list === null" />
      <EmptyState v-else-if="loadErr && !list.length" title="Messages cannot be read now" :sub="loadErr" />
      <EmptyState v-else-if="!list.length" title="No messages yet" sub="Messages to and from this address appear here: public ones with their text, locked ones without." />
      <ul v-else class="am-list" data-test="addr-msgs">
        <li v-for="m in shown" :key="m.tx + ':' + m.log" class="am-msg" :class="{ locked: !m.public && !m.opened, warn: m.opened && m.check !== 'ok' }" data-test="addr-msg">
          <div class="am-who">
            <span class="badge" :class="side(m) === 'In' ? 'b-ok' : 'b-neutral'">{{ side(m) }}</span>
            <Addr :address="other(m)" />
          </div>
          <p v-if="m.public || m.opened" class="am-text">{{ m.text }}</p>
          <p v-else class="am-locked"><Icon name="lock" /> Locked: only the sender and the receiver can read it.</p>
          <p v-if="m.opened && m.check !== 'ok' && WARN[m.check]" class="am-err" role="note">{{ WARN[m.check] }}</p>
          <p v-if="m.opened && m.again" class="am-again" role="note">Posted again later; shown where it first appeared.</p>
          <footer>
            <RouterLink :to="'/tx/' + m.tx">Block {{ m.block.toLocaleString('en-US') }}</RouterLink>
            <span v-if="m.public || m.opened" :title="'The time the sender\'s device gave'">{{ utc(m.at) }}</span>
            <span v-if="m.public" class="am-tag" title="Written as plain text: anyone can read it on the chain">Public</span>
            <span v-else-if="m.kind === 'waiting'" class="am-tag" data-test="addr-msg-waiting"><Icon name="lock" /> Private, waiting for them to open Chat</span>
            <span v-else-if="m.sealed" class="am-tag"><Icon name="lock" /> Private, opened with your wallet</span>
            <span v-else-if="m.opened" class="am-tag"><Icon name="lock" /> Locked, opened with your wallet</span>
            <span v-if="m.value && m.value !== '0'" class="am-pay">{{ units(m.value, 18, 6) }} {{ sym() }} sent with it</span>
          </footer>
        </li>
      </ul>
      <button v-if="list && list.length && moreLeft" class="btn sm am-older" type="button" :disabled="older" @click="loadMore()">{{ older ? 'Reading…' : 'Read older messages' }}</button>
    </template>
  </div>
</template>

<style scoped>
.am { display: grid; gap: 14px; padding: 18px 24px 22px; }
.am-write { display: grid; gap: 8px; }
.am-write label { font: 600 var(--fs-small) var(--font); }
.am-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.am-seg { display: inline-flex; padding: 3px; border-radius: 999px; border: 1px solid var(--border-strong, var(--line)); }
.am-seg button { display: inline-flex; align-items: center; gap: 5px; min-height: 32px; padding: 4px 14px; border: 0; border-radius: 999px; background: none; color: var(--t2, var(--text)); font: 600 var(--fs-small) var(--font); cursor: pointer; }
.am-seg button.on { background: var(--surface-2, rgba(255, 255, 255, .08)); color: var(--text); }
.am-seg :deep(.icon) { width: 12px; height: 12px; }
.am-write textarea { width: 100%; resize: vertical; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border-strong, var(--line)); background: var(--surface, transparent); color: var(--text); font: var(--fs-body)/var(--lh-body) var(--font); }
.am-row, .am-keys { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.am-row .btn :deep(.icon), .am-keys .btn :deep(.icon) { width: 14px; height: 14px; }
.am-keys .am-err { flex-basis: 100%; }
.am-count { margin-left: auto; font: var(--fs-mono) var(--mono, monospace); color: var(--t3, var(--muted)); }
.am-count.over { color: var(--bad); }
.am-busy { color: var(--t3, var(--muted)); font-size: var(--fs-small); }
.am-ok { color: var(--ok); font-size: var(--fs-small); font-weight: 600; }
.am-how, .am-caution { margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3, var(--muted)); }
.am-caution { padding: 10px 12px; border-radius: 10px; background: var(--warn-soft, rgba(255, 196, 0, .08)); color: var(--text); }
.am-err { margin: 0; color: var(--bad); font-size: var(--fs-small); line-height: var(--lh-small); }
.am-again { margin: 0; color: var(--text-3); font-size: var(--fs-small); }
.am-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.am-msg { display: grid; gap: 6px; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--hair, var(--line)); }
.am-msg.locked { opacity: .85; }
.am-who { display: flex; align-items: center; gap: 8px; min-width: 0; }
/* stacked combining marks stay inside the message box */
.am-text { margin: -3px 0; padding: 3px 0; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--fs-small); line-height: var(--lh-small); }
.am-locked { margin: 0; display: flex; align-items: center; gap: 6px; font-size: var(--fs-small); color: var(--t3, var(--muted)); }
.am-locked :deep(.icon), .am-tag :deep(.icon) { width: 12px; height: 12px; }
.am-msg footer { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; font-size: var(--fs-small); color: var(--t3, var(--muted)); }
.am-tag { display: inline-flex; align-items: center; gap: 4px; }
.am-pay { color: var(--ok); }
.am-older { justify-self: start; }
@media (max-width: 640px) { .am { padding: 14px 14px 18px; } }
</style>
