<script setup>
// OysBio Chat (app.oys.bio/chat, 21 December 2026): messages locked on this device for one receiver and kept on OysBio
// Chain for good (contracts/src/OysBioChat.sol). Two ways: a public message (plain text anyone can read, to any address, even
// without opening Chat) and a private one (locked for the receiver and the sender: through the relay the chain shows neither
// side; with coins it goes from the wallet and shows both addresses, never the text; to an address without a chat key it
// waits, locked for the sender, until they have one). The chat keys come from one signature of a fixed text and stay in this
// tab; the server never sees a key or a text (lib/chat-client.js).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { parseEther, formatEther, isAddress } from 'viem';
import Icon from '../components/Icon.vue';
import { PageHead, Loading } from '../components/Ui.js';
import { wallet, restoreAccount, connect, hasWallet, walletError } from '../lib/wallet.js';
import { explorerHref } from '../lib/net.js';
import { isTestnet } from '../lib/store.js';
import { short } from '../lib/format.js';
import * as chat from '../lib/chat-client.js';
import { MAX_TEXT, textBytes } from '../lib/chat-crypto.js';

const route = useRoute();
const meta = ref(null);
const metaErr = ref('');
const keys = ref(null);
const stage = ref('closed'); // closed | opening | publish | rekey | ready
const ask = ref('');
const err = ref('');
const msgs = ref(new Map());
const cursor = ref({});
const loaded = ref(false);
const older = ref(false);
const sel = ref(null);
const draftTo = ref('');
const toErr = ref('');
const text = ref('');
const mode = ref('private'); // public | private
// a public message without opening Chat (no key, no signature): from the first screen
const quickTo = ref('');
const quickText = ref('');
const quickBusy = ref('');
const quickErr = ref('');
const quickOk = ref(null);
const pay = ref('');
const replyTo = ref(null);
const sending = ref('');
const sendErr = ref('');
const sentOk = ref(null);
const peer = ref({ address: null, key: undefined });

// Saved contacts: a name for an address, kept in this browser only and apart for every wallet. Never written to the chain and
// never sent anywhere; another browser or device has its own list. (The messages themselves are on the chain.)
const contactsKey = () => `oys_chat_contacts:${String(wallet.account || '').toLowerCase()}`;
const MAX_CONTACTS = 500;
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 40);
function readContacts() {
  try {
    if (!wallet.account) return {};
    const o = JSON.parse(localStorage.getItem(contactsKey()) || '{}');
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    return Object.fromEntries(Object.entries(o).filter(([a, n]) => /^0x[0-9a-f]{40}$/.test(a) && cleanName(n)).slice(0, MAX_CONTACTS).map(([a, n]) => [a, cleanName(n)]));
  } catch {
    return {};
  }
}
const contacts = ref(readContacts());
watch(() => wallet.account, () => { contacts.value = readContacts(); });
const nameOf = (a) => (a ? contacts.value[String(a).toLowerCase()] || '' : '');
const contactList = computed(() => Object.entries(contacts.value).map(([address, name]) => ({ address, name })).sort((x, y) => x.name.localeCompare(y.name)));
const naming = ref(false);
const nameDraft = ref('');
const nameErr = ref('');
function saveContact(a, n) {
  const k = String(a).toLowerCase();
  const v = cleanName(n);
  const next = { ...contacts.value };
  if (v) next[k] = v;
  else delete next[k];
  if (Object.keys(next).length > MAX_CONTACTS) return `At most ${MAX_CONTACTS} saved contacts.`;
  if (v && Object.entries(next).some(([x, m]) => x !== k && m.toLowerCase() === v.toLowerCase())) return 'Another address has this name already.';
  contacts.value = next;
  if (!wallet.account) return 'Connect your wallet first.';
  try { localStorage.setItem(contactsKey(), JSON.stringify(next)); } catch { return 'This browser does not keep data for this site: the name is gone when the page closes.'; }
  return '';
}
function editName() {
  nameErr.value = '';
  nameDraft.value = nameOf(sel.value);
  naming.value = true;
  nextTick(() => { const el = document.getElementById('ct-name'); if (el) el.focus(); });
}
function doneName(save) {
  if (save) {
    nameErr.value = saveContact(sel.value, nameDraft.value);
    if (nameErr.value) return;
  }
  naming.value = false;
}
const threadEl = ref(null);
const symbol = computed(() => (isTestnet() ? 'tOYS' : 'OYS'));
const me = computed(() => (wallet.account ? wallet.account.toLowerCase() : ''));
const enc = new TextEncoder();
// a locked message counts its text as it stands in the JSON inside (quotes and line breaks twice); a public one as written
const bytes = computed(() => (mode.value === 'public' ? enc.encode(text.value).length : textBytes(text.value)));
// a waiting message that was handed over is shown once: as the copy the receiver got
const delivered = computed(() => chat.deliveredIds([...msgs.value.values()], me.value));
const list = computed(() => [...msgs.value.values()].filter((m) => !(m.kind === 'waiting' && delivered.value.has(m.id))));
const convs = computed(() => chat.conversations(list.value, me.value));
const thread = computed(() => (sel.value ? list.value.filter((m) => (m.from === me.value ? m.to : m.from) === sel.value).sort((a, b) => a.block - b.block || (a.log || 0) - (b.log || 0) || a.at - b.at) : []));
const byId = computed(() => new Map(list.value.map((m) => [m.id, m])));
const moreLeft = computed(() => cursor.value.in !== 0 || cursor.value.out !== 0 || cursor.value.sealed !== 0);
// busy: the relay said so at the last send (its hourly limit); for ten minutes private messages go from the wallet instead
const relayBusy = ref(false);
let busyTimer;
const relayReady = computed(() => !relayBusy.value && !!(meta.value && meta.value.relay && meta.value.relay.ready));
const payWei = computed(() => {
  const v = String(pay.value || '').trim();
  if (!v) return 0n;
  if (!/^\d+(\.\d{1,18})?$/.test(v)) return null;
  try { return parseEther(v); } catch { return null; }
});
const withCoins = computed(() => typeof payWei.value === 'bigint' && payWei.value > 0n);
// public: plain text on the chain that anyone can read, to any address
const asPublic = computed(() => mode.value === 'public');
// private to an address without a chat key: locked for its sender first, handed over when they have one (chat-client.js, deliverWaiting)
const asWaiting = computed(() => mode.value === 'private' && peer.value.key === null);
// private with coins, or while the relay is away: locked for both and sent from the wallet (the chain shows both addresses)
const viaWallet = computed(() => mode.value === 'private' && typeof peer.value.key === 'string' && (withCoins.value || !relayReady.value));
const privateBlock = computed(() => {
  if (mode.value !== 'private') return '';
  if (asWaiting.value && withCoins.value) return `${symbol.value} can go with a private message once they have opened OysBio Chat. Send it public, or without ${symbol.value}.`;
  if (asWaiting.value && !relayReady.value) return relayBusy.value ? 'The relay is busy right now. Try again in a few minutes.' : (meta.value && meta.value.relay && meta.value.relay.reason) || 'The relay is not available right now.';
  return '';
});
const canSend = computed(() => stage.value === 'ready' && !!sel.value && text.value.trim().length > 0 && bytes.value <= MAX_TEXT && !sending.value && payWei.value !== null
  && (asPublic.value || ((typeof peer.value.key === 'string' || peer.value.key === null) && !privateBlock.value)));

const timeText = (s) => {
  const d = new Date(s * 1000);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};
const preview = (m) => (m.from === me.value ? 'You: ' : '') + (m.text.length > 70 ? m.text.slice(0, 70) + '…' : m.text);
const paid = (m) => (m.value && m.value !== '0' ? formatEther(BigInt(m.value)) : null);
// the amount a private-transfer note names (the sender's word only), or null when it is missing or not a plain amount
const noted = (m) => {
  const x = m.kind === 'private-transfer' && m.x && typeof m.x === 'object' ? m.x : null;
  if (!x || !/^\d{1,30}(\.\d{1,18})?$/.test(String(x.amount)) || !/^[A-Za-z]{1,10}$/.test(String(x.symbol))) return null;
  return `${x.amount} ${x.symbol}`;
};
const WARN = {
  unsigned: 'The signature inside does not fit the key this sender published. Do not trust who it says it is from.',
  copied: 'Copied: the account that put it on the chain is not the one named inside.',
  network: 'Copied from another network: it was written there and posted here again.',
};

async function loadMeta() {
  try {
    meta.value = await chat.info();
    metaErr.value = '';
  } catch (e) {
    metaErr.value = e.message;
  }
}

// per id one copy: a later copy of a message (anyone can post one again) never moves or hides it (chat-crypto.js, mergeCopies)
function merge(found) {
  msgs.value = chat.mergeCopies(new Map(msgs.value), found);
}

async function openChat() {
  err.value = '';
  if (!wallet.account) {
    try { await connect(); } catch (e) { err.value = walletError(e); return; }
  }
  stage.value = 'opening';
  try {
    const mine = await chat.keyOf(me.value, { fresh: true });
    const r = await chat.openKeys(me.value, { published: mine.key, onAsk: (n, of) => { ask.value = of > 1 ? `Sign the fixed text in your wallet (${n} of ${of})…` : 'Sign the fixed text in your wallet…'; } });
    keys.value = r.keys;
    ask.value = '';
    if (!mine.key) stage.value = 'publish';
    else if (r.matches === false) stage.value = 'rekey';
    else await ready();
  } catch (e) {
    ask.value = '';
    stage.value = 'closed';
    err.value = e.code === 'loose' ? e.message : walletError(e);
  }
}

async function sendQuick() {
  quickErr.value = '';
  quickOk.value = null;
  const typed = quickTo.value.trim();
  const named = contactList.value.find((c) => c.name.toLowerCase() === typed.toLowerCase());
  const to = named ? named.address : typed;
  if (!isAddress(to)) { quickErr.value = 'Enter a wallet address (0x and 40 characters) or the name of a saved contact.'; return; }
  const n = new TextEncoder().encode(quickText.value).length;
  if (!quickText.value.trim()) { quickErr.value = 'Write the message first.'; return; }
  if (n > MAX_TEXT) { quickErr.value = `The message is ${n.toLocaleString('en-US')} bytes; the most is ${MAX_TEXT.toLocaleString('en-US')}.`; return; }
  if (!wallet.account) {
    try { await connect(); } catch (e) { quickErr.value = walletError(e); return; }
  }
  try {
    quickOk.value = await chat.sendPublic({ chat: meta.value.address, to: to.toLowerCase(), text: quickText.value,
      onStep: (s) => { quickBusy.value = s === 'wallet' ? 'Confirm the transaction in your wallet…' : 'Waiting for the block…'; } });
    quickText.value = '';
  } catch (e) {
    quickErr.value = e.code === 'tx' ? e.message : walletError(e);
  } finally {
    quickBusy.value = '';
  }
}

async function publish() {
  err.value = '';
  try {
    await chat.publishKey(meta.value.address, keys.value, (s) => { ask.value = s === 'wallet' ? 'Confirm the transaction in your wallet…' : 'Waiting for the next block…'; });
    ask.value = '';
    chat.keyOf(me.value, { fresh: true }).catch(() => {});
    await ready();
  } catch (e) {
    ask.value = '';
    err.value = e.code === 'tx' ? e.message : walletError(e);
  }
}

let gen = 0;
async function ready() {
  const g = ++gen;
  stage.value = 'ready';
  msgs.value = new Map();
  cursor.value = {};
  loaded.value = false;
  await loadMore(true);
  loaded.value = true;
  const to = String(route.query.to || '');
  if (isAddress(to)) pick(to.toLowerCase());
  else if (!sel.value && convs.value.length && window.matchMedia('(min-width: 860px)').matches) pick(convs.value[0].address);
  // the rest of the history in the background, every page to the first one: however many messages others put on the chain,
  // nothing older is skipped and every waiting message is seen (final audit 21 Dec 2026, M3)
  for (let i = 0; i < 2000 && moreLeft.value && g === gen && stage.value === 'ready'; i++) {
    const was = JSON.stringify(cursor.value);
    await loadMore();
    if (JSON.stringify(cursor.value) === was) break; // no answer: the button tries again
  }
  if (g === gen) deliver();
}

async function loadMore(first = false) {
  if (!keys.value) return;
  older.value = !first;
  try {
    const p = await chat.readPage(me.value, keys.value, first ? {} : cursor.value);
    merge(p.messages);
    cursor.value = p.cursor;
  } catch (e) {
    err.value = e.message;
  } finally {
    older.value = false;
  }
}

async function refresh() {
  if (stage.value !== 'ready' || document.hidden || sending.value) return;
  const top = list.value.reduce((b, m) => Math.max(b, m.block), 0);
  const fresh = await chat.readNew(me.value, keys.value, top - 1).catch(() => []);
  const before = msgs.value.size;
  merge(fresh);
  if (msgs.value.size !== before) scrollDown();
  deliver();
}

// waiting messages whose receiver opened Chat meanwhile: handed over through the relay, without asking (no fee, no signature)
let delivering = false;
async function deliver() {
  if (delivering || stage.value !== 'ready' || !relayReady.value || !keys.value) return;
  delivering = true;
  try { await chat.deliverWaiting([...msgs.value.values()], me.value, keys.value); } catch { /* the next look tries again */ } finally { delivering = false; }
}

async function pick(address) {
  sel.value = address;
  replyTo.value = null;
  sendErr.value = '';
  sentOk.value = null;
  peer.value = { address, key: undefined };
  scrollDown();
  try {
    const k = await chat.keyOf(address, { fresh: true });
    if (sel.value === address) peer.value = { address, key: k.key };
  } catch {
    if (sel.value === address) peer.value = { address, key: null };
  }
}
function startNew() {
  toErr.value = '';
  const typed = draftTo.value.trim();
  // a saved name stands for its address
  const named = contactList.value.find((c) => c.name.toLowerCase() === typed.toLowerCase());
  const a = named ? named.address : typed;
  if (!isAddress(a)) { toErr.value = 'Enter a wallet address (0x and 40 characters) or the name of a saved contact.'; return; }
  draftTo.value = '';
  pick(a.toLowerCase());
}
watch(sel, () => { naming.value = false; nameErr.value = ''; });
function scrollDown() {
  nextTick(() => { if (threadEl.value) threadEl.value.scrollTop = threadEl.value.scrollHeight; });
}

async function send() {
  if (!canSend.value) return;
  sendErr.value = '';
  sentOk.value = null;
  const to = sel.value;
  const body = text.value;
  const re = replyTo.value ? replyTo.value.id : null;
  const step = (s) => { sending.value = s === 'wallet' ? 'Confirm the transaction in your wallet…' : s === 'relay' ? 'Handing the sealed message to the relay…' : 'Waiting for the block…'; };
  try {
    const r = asPublic.value ? await chat.sendPublic({ chat: meta.value.address, to, text: body, re, value: payWei.value || 0n, onStep: step })
      : asWaiting.value ? await chat.sendWaiting({ keys: keys.value, from: me.value, to, text: body, re, onStep: step })
      : viaWallet.value ? await chat.sendMessage({ chat: meta.value.address, keys: keys.value, from: me.value, to, text: body, re, value: payWei.value || 0n, onStep: step })
      : await chat.sendSealed({ keys: keys.value, from: me.value, to, text: body, re, onStep: step });
    text.value = '';
    pay.value = '';
    replyTo.value = null;
    sentOk.value = r;
    sending.value = '';
    await refresh();
    scrollDown();
  } catch (e) {
    sending.value = '';
    if (e.code === 'busy') {
      relayBusy.value = true;
      clearTimeout(busyTimer);
      busyTimer = setTimeout(() => { relayBusy.value = false; }, 10 * 60e3);
      sendErr.value = asWaiting.value ? 'The relay is busy right now. Try again in a few minutes.' : 'The relay is busy right now. Press Send again to send it from your wallet: the chain then shows both addresses, never the text. You pay the network fee.';
      return;
    }
    sendErr.value = ['tx', 'relay', 'nokey'].includes(e.code) ? e.message : e.status ? e.message : walletError(e);
  }
}

let timer;
onMounted(async () => {
  await restoreAccount().catch(() => {});
  await loadMeta();
  const to = String(route.query.to || '');
  if (isAddress(to)) { draftTo.value = to; quickTo.value = to; }
  timer = setInterval(refresh, 15000);
});
onBeforeUnmount(() => { clearInterval(timer); clearTimeout(busyTimer); gen++; });
// another account in the wallet: its keys are other keys; close the chat of the old one
watch(() => wallet.account, () => {
  gen++;
  keys.value = null;
  stage.value = 'closed';
  msgs.value = new Map();
  sel.value = null;
});
</script>

<template>
  <div>
    <PageHead :crumbs="['Chat']" title="Chat" quiet="written into the chain." sub="Messages locked on your device for one receiver and kept on OysBio Chain for good. Only you and the person you write to can read them; a public note, for an address that has no chat yet, is open to all." />
    <div class="wrap desk pg-wrap ct">
      <div v-if="metaErr && !meta" class="notice err" role="alert" data-test="page-error"><b>Could not read this just now.</b> {{ metaErr }} Try again in a moment.</div>
      <Loading v-else-if="!meta" />

      <section v-else-if="!meta.available" class="card pg-na" data-test="chat-off">
        <Icon name="chat" />
        <div><h3>Chat is not on this network yet</h3><p>{{ meta.reason }}</p></div>
      </section>

      <section v-else-if="stage !== 'ready'" class="card ct-open" data-test="chat-gate">
        <div class="ct-open-l">
          <p class="ct-kick"><i></i>OysBio Chat</p>
          <h2 v-if="stage === 'publish'">Publish your chat key</h2>
          <h2 v-else-if="stage === 'rekey'">Your wallet gives a new chat key</h2>
          <h2 v-else>Open your chat</h2>
          <p v-if="stage === 'publish'">One transaction puts your public chat key on the chain, so others can write to you. It costs only the network fee. Your secret key never leaves this page.</p>
          <p v-else-if="stage === 'rekey'">The key from this signature is not the one this address published, so earlier messages will not open with it. Publish this key to read and receive new messages, or come back with the wallet you used before.</p>
          <p v-else>Your wallet signs a fixed text, once, the first time twice. The signature makes your chat keys on this device. It costs nothing and sends no transaction.</p>
          <div class="ct-act">
            <button v-if="stage === 'publish' || stage === 'rekey'" class="btn primary" type="button" :disabled="!!ask" data-test="chat-publish" @click="publish">{{ stage === 'rekey' ? 'Publish the new key' : 'Publish chat key' }}</button>
            <button v-else class="btn primary" type="button" :disabled="stage === 'opening' || !hasWallet()" data-test="chat-open" @click="openChat">{{ wallet.account ? 'Open chat' : 'Connect wallet' }}</button>
            <span v-if="ask" class="ct-ask" role="status">{{ ask }}</span>
          </div>
          <p v-if="err" class="ct-err" role="alert" data-test="chat-error">{{ err }}</p>
          <form v-if="stage === 'closed' || stage === 'publish'" class="ct-quick" data-test="chat-quick" @submit.prevent="sendQuick">
            <h3>Or send a public message now</h3>
            <p>No chat key and no signature: your wallet sends it as plain text that anyone can read on the chain, for good. You pay the network fee.</p>
            <input v-model="quickTo" list="ct-contacts" placeholder="0x… address" autocomplete="off" spellcheck="false" aria-label="To" :disabled="!!quickBusy" data-test="chat-quick-to" />
            <datalist id="ct-contacts"><option v-for="c in contactList" :key="c.address" :value="c.name">{{ short(c.address, 8, 6) }}</option></datalist>
            <textarea v-model="quickText" rows="3" placeholder="Anyone can read it" aria-label="Public message" :disabled="!!quickBusy" data-test="chat-quick-text"></textarea>
            <div class="ct-act">
              <button class="btn" type="submit" :disabled="!!quickBusy || !hasWallet()" data-test="chat-quick-send"><Icon name="send" /> {{ quickBusy ? 'Sending…' : 'Send public message' }}</button>
              <span v-if="quickBusy" class="ct-ask" role="status">{{ quickBusy }}</span>
              <span v-else-if="quickOk" class="ct-ok" role="status" data-test="chat-quick-sent">On the chain in block {{ quickOk.block.toLocaleString('en-US') }}.</span>
            </div>
            <p v-if="quickErr" class="ct-err" role="alert" data-test="chat-quick-error">{{ quickErr }}</p>
          </form>
        </div>
        <dl class="ct-facts">
          <div><dt>Locked on your device</dt><dd>Each message is locked for the receiver and for you before it leaves this page. The server and the chain carry only locked bytes.</dd></div>
          <div><dt>Written into the chain</dt><dd>Messages stay on OysBio Chain for good. Nobody, OysBio included, can change or delete one.</dd></div>
          <div><dt>Public or private</dt><dd>A public message is plain text that anyone can read. A private one only you and the receiver can read; through the relay the chain shows neither side.</dd></div>
          <div><dt>Two key exchanges</dt><dd>X25519 and ML-KEM-768 together: both have to be broken to read a message.</dd></div>
        </dl>
      </section>

      <section v-else class="card ct-app" :class="{ 'ct-in': !!sel }" data-test="chat-app">
        <aside class="ct-side" aria-label="Conversations">
          <form class="ct-new" @submit.prevent="startNew">
            <label for="ct-to">New message</label>
            <div class="ct-row">
              <input id="ct-to" v-model="draftTo" class="mono" placeholder="0x… or a saved name" list="ct-contacts" autocomplete="off" spellcheck="false" data-test="chat-to" />
              <datalist id="ct-contacts"><option v-for="c in contactList" :key="c.address" :value="c.name">{{ short(c.address, 8, 6) }}</option></datalist>
              <button class="btn" type="submit" data-test="chat-start">Write</button>
            </div>
            <p v-if="toErr" class="ct-err" role="alert">{{ toErr }}</p>
            <div v-if="contactList.length" class="ct-contacts" aria-label="Saved contacts" data-test="chat-contacts">
              <button v-for="c in contactList" :key="c.address" type="button" :class="{ on: c.address === sel }" :title="c.address" @click="pick(c.address)">{{ c.name }}</button>
            </div>
          </form>
          <Loading v-if="!loaded" />
          <p v-else-if="!convs.length" class="ct-empty" data-test="chat-empty">No messages yet. Write to an address to start.</p>
          <ul v-else class="ct-list" data-test="chat-list">
            <li v-for="c in convs" :key="c.address">
              <button type="button" :class="{ on: c.address === sel }" @click="pick(c.address)">
                <span class="ct-who" :class="{ mono: !nameOf(c.address) }">{{ nameOf(c.address) || short(c.address, 8, 6) }}<small v-if="nameOf(c.address)" class="mono">{{ short(c.address, 6, 4) }}</small></span>
                <span class="ct-prev">{{ preview(c.last) }}</span>
                <span class="ct-meta"><Icon v-if="c.sealed" name="lock" /> Block {{ c.last.block.toLocaleString('en-US') }}</span>
              </button>
            </li>
          </ul>
          <button v-if="loaded && moreLeft" class="btn sm ct-older" type="button" :disabled="older" data-test="chat-older" @click="loadMore()">{{ older ? 'Reading…' : 'Read older messages' }}</button>
        </aside>

        <div class="ct-main">
          <p v-if="!sel" class="ct-pick">Choose a conversation, or write to a new address.</p>
          <template v-else>
            <header class="ct-head">
              <button class="btn sm icon-only ct-back" type="button" aria-label="Back to conversations" @click="sel = null"><Icon name="chevL" /></button>
              <div>
                <form v-if="naming" class="ct-namef" @submit.prevent="doneName(true)">
                  <input id="ct-name" v-model="nameDraft" maxlength="40" placeholder="A name for this address (empty: remove)" autocomplete="off" aria-label="Contact name" data-test="chat-name-input" @keydown.esc="doneName(false)" />
                  <button class="btn sm primary" type="submit" data-test="chat-name-save">Save</button>
                  <button class="btn sm" type="button" @click="doneName(false)">Cancel</button>
                </form>
                <p v-if="nameErr" class="ct-err" role="alert">{{ nameErr }}</p>
                <b v-if="!naming && nameOf(sel)" class="ct-name" data-test="chat-name">{{ nameOf(sel) }}</b>
                <a class="mono" :href="explorerHref('/address/' + sel)" target="_blank" rel="noopener">{{ short(sel, 10, 8) }}</a>
                <span v-if="peer.key === undefined" class="ct-state">Looking for their chat key…</span>
                <span v-else-if="peer.key" class="ct-state ok">Chat key published</span>
                <span v-else class="ct-state">No chat key yet</span>
              </div>
              <button v-if="!naming" class="btn sm ct-save" type="button" :title="'Kept in this browser only'" data-test="chat-name-edit" @click="editName"><Icon name="pen" /> {{ nameOf(sel) ? 'Rename' : 'Save contact' }}</button>
            </header>

            <div ref="threadEl" class="ct-thread" data-test="chat-thread" aria-live="polite">
              <p v-if="!thread.length" class="ct-empty">No messages with this address yet.</p>
              <article v-for="m in thread" :key="m.id" class="ct-msg" :class="{ mine: m.from === me, warn: m.check !== 'ok' }" data-test="chat-msg">
                <p v-if="m.re && byId.get(m.re)" class="ct-quote">{{ byId.get(m.re).text.slice(0, 120) }}</p>
                <p class="ct-text">{{ m.text }}</p>
                <p v-if="m.check !== 'ok'" class="ct-warn" role="note">{{ WARN[m.check] }}</p>
                <p v-if="m.again" class="ct-again" role="note" title="Anyone can post a copy of a message on the chain again; the copy is shown where the message first appeared">Posted again later; shown where it first appeared.</p>
                <footer>
                  <span>{{ timeText(m.at) }}</span>
                  <a :href="explorerHref('/tx/' + m.tx)" target="_blank" rel="noopener">Block {{ m.block.toLocaleString('en-US') }}</a>
                  <span v-if="m.public" class="ct-tag" title="Written as plain text: anyone can read it on the chain">Public</span>
                  <span v-if="m.kind === 'waiting'" class="ct-tag" title="Locked for you only until they open OysBio Chat; then it is handed to them, locked for both of you">Waiting for them to open Chat</span>
                  <span v-if="m.sealed || m.kind === 'private-transfer'" class="ct-tag"><Icon v-if="m.sealed" name="lock" /> {{ m.kind === 'private-transfer' ? 'Private transfer note' : 'Private' }}</span>
                  <span v-if="noted(m)" class="ct-tag" title="The amount is the sender's own note: a private transfer cannot be looked up on the explorer.">{{ noted(m) }}, by the sender's note</span>
                  <span v-if="paid(m)" class="ct-tag pay">{{ paid(m) }} {{ symbol }} sent with it</span>
                  <button type="button" class="ct-reply" @click="replyTo = m">Reply</button>
                </footer>
              </article>
            </div>

            <form class="ct-compose" @submit.prevent="send">
              <p v-if="peer.key === null" class="ct-nokey" data-test="chat-nokey">{{ mode === 'public'
                ? 'This address has not opened OysBio Chat yet. A public message reaches it now, as plain text that anyone can read on the chain, for good.'
                : 'This address has not opened OysBio Chat yet. A private message is locked for you now and handed to them through the relay, free, the first time you open your messages after they have opened Chat. Only you and they can read it.' }}</p>
              <div v-if="replyTo" class="ct-replying">Replying to “{{ replyTo.text.slice(0, 60) }}” <button type="button" aria-label="Cancel reply" @click="replyTo = null"><Icon name="x" /></button></div>
              <textarea v-model="text" rows="3" :disabled="!!sending" :placeholder="asPublic ? 'Write a public message (anyone can read it)' : 'Write a private message (only you and they can read it)'" aria-label="Message" data-test="chat-text" @keydown.enter.ctrl.prevent="send" @keydown.enter.meta.prevent="send"></textarea>
              <div class="ct-opts">
                <div class="ct-seg" role="radiogroup" aria-label="How to send">
                  <button type="button" role="radio" :aria-checked="mode === 'public'" :class="{ on: mode === 'public' }" data-test="chat-mode-normal" @click="mode = 'public'">Public</button>
                  <button type="button" role="radio" :aria-checked="mode === 'private'" :class="{ on: mode === 'private' }" data-test="chat-mode-private" @click="mode = 'private'"><Icon name="lock" /> Private</button>
                </div>
                <label class="ct-pay">
                  <span>Send {{ symbol }} with it</span>
                  <input v-model="pay" inputmode="decimal" placeholder="0" autocomplete="off" data-test="chat-pay" />
                </label>
                <span class="ct-count" :class="{ over: bytes > MAX_TEXT }">{{ bytes.toLocaleString('en-US') }} / {{ MAX_TEXT.toLocaleString('en-US') }}</span>
              </div>
              <p class="ct-how">{{ asPublic ? 'A public message from your wallet: anyone can read the text on the chain, with your address and theirs. You pay the network fee.'
                : privateBlock ? privateBlock
                : asWaiting ? 'Locked on this device for you now; only you and they can read it. Free for you.'
                : viaWallet ? (withCoins ? `Locked on this device for them and for you, and sent from your wallet with the ${symbol}: the chain shows both addresses and the amount, never the text. You pay the network fee.` : `The relay is ${relayBusy ? 'busy' : 'away'}, so it goes from your wallet: locked for them and for you, the chain shows both addresses, never the text. You pay the network fee.`)
                : 'Locked on this device for them and for you. The relay puts it on the chain with others within seconds: the chain shows neither you nor them. Free for you.' }}</p>
              <div class="ct-act">
                <button class="btn primary" type="submit" :disabled="!canSend" data-test="chat-send"><Icon name="send" /> {{ sending ? 'Sending…' : asPublic ? (withCoins ? `Send public, with ${pay} ${symbol}` : 'Send public message') : asWaiting ? 'Send privately, hand over later' : withCoins ? `Send privately, with ${pay} ${symbol}` : 'Send privately' }}</button>
                <span v-if="sending" class="ct-ask" role="status">{{ sending }}</span>
                <span v-else-if="sentOk" class="ct-ok" role="status" data-test="chat-sent">On the chain in block {{ sentOk.block.toLocaleString('en-US') }}.</span>
              </div>
              <p v-if="payWei === null" class="ct-err" role="alert">Enter an amount like 1 or 0.5.</p>
              <p v-if="sendErr" class="ct-err" role="alert" data-test="chat-send-error">{{ sendErr }}</p>
            </form>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ct-open { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 32px; padding: 34px; }
.ct-kick { display: flex; align-items: center; gap: 8px; margin: 0 0 14px; color: var(--text-3); font: 600 11.5px var(--font); letter-spacing: .14em; text-transform: uppercase; }
.ct-kick i { width: 6px; height: 6px; border-radius: 50%; background: var(--brand); }
.ct-open h2 { margin: 0 0 10px; font: 500 30px/1.1 var(--display); letter-spacing: -.045em; text-wrap: balance; }
.ct-open-l > p { margin: 0; max-width: 52ch; color: var(--text-2); font-size: 15px; line-height: 1.6; }
.ct-act { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 16px; margin-top: 22px; }
.ct-quick { display: grid; gap: 10px; margin-top: 28px; padding-top: 22px; border-top: 1px solid var(--border); }
.ct-quick h3 { margin: 0; font: 600 15px var(--font); }
.ct-quick > p { margin: 0; max-width: 52ch; color: var(--text-2); font-size: 13.5px; line-height: 1.55; }
.ct-quick input, .ct-quick textarea { width: 100%; padding: 11px 13px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font: 14px/1.5 var(--font); }
.ct-quick input { font-family: var(--mono); font-size: 13px; }
.ct-quick textarea { resize: vertical; min-height: 72px; }
.ct-quick input:focus-visible, .ct-quick textarea:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }
.ct-quick .ct-act { margin-top: 2px; }
.ct-ask { color: var(--text-2); font-size: 13.5px; }
.ct-ok { color: var(--ok); font-size: 13.5px; font-weight: 600; }
.ct-err { margin: 12px 0 0; color: var(--bad); font-size: 13.5px; line-height: 1.5; }
.ct-facts { display: grid; margin: 0; align-content: start; }
.ct-facts > div { padding: 14px 0; border-top: 1px solid var(--border); }
.ct-facts > div:last-child { border-bottom: 1px solid var(--border); }
.ct-facts dt { font: 600 14px var(--font); margin-bottom: 4px; }
.ct-facts dd { margin: 0; color: var(--text-2); font-size: 13.5px; line-height: 1.55; }

.ct-app { display: grid; grid-template-columns: 320px minmax(0, 1fr); min-height: 620px; }
.ct-side { display: flex; flex-direction: column; min-width: 0; border-right: 1px solid var(--border); background: var(--surface-2); }
.ct-new { padding: 18px; border-bottom: 1px solid var(--border); }
.ct-new label { display: block; margin-bottom: 8px; color: var(--text-3); font: 600 11.5px var(--font); letter-spacing: .12em; text-transform: uppercase; }
.ct-row { display: flex; gap: 8px; }
.ct-row input { flex: 1; min-width: 0; height: 38px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font-size: 13px; }
.ct-list { list-style: none; margin: 0; padding: 6px; overflow-y: auto; flex: 1; }
.ct-list button { display: grid; gap: 3px; width: 100%; padding: 12px 12px; border: 0; border-radius: 12px; background: none; color: var(--text); text-align: left; cursor: pointer; }
.ct-list button:hover { background: var(--surface); }
.ct-list button.on { background: var(--surface); box-shadow: inset 3px 0 0 var(--brand), var(--shadow-sm); }
.ct-who { font-size: 13px; font-weight: 600; display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.ct-who small { color: var(--text-3); font-size: 11px; font-weight: 500; }
.ct-contacts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; max-height: 92px; overflow-y: auto; }
.ct-contacts button { min-height: 32px; padding: 4px 12px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font: 500 12.5px var(--font); cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-contacts button:hover, .ct-contacts button.on { border-color: var(--brand); }
.ct-name { font-size: 15px; }
.ct-save { margin-left: auto; flex-shrink: 0; }
.ct-save :deep(.icon) { width: 13px; height: 13px; }
.ct-namef { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.ct-namef input { flex: 1 1 180px; min-width: 0; height: 34px; padding: 0 10px; border-radius: 9px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font-size: 13.5px; }
.ct-prev { color: var(--text-2); font-size: 13px; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-meta { display: inline-flex; align-items: center; gap: 5px; color: var(--text-3); font: 500 11.5px var(--mono); }
.ct-meta :deep(.icon), .ct-tag :deep(.icon), .ct-seg :deep(.icon) { width: 13px; height: 13px; }
.ct-empty, .ct-pick { margin: 0; padding: 24px 18px; color: var(--text-3); font-size: 14px; line-height: 1.5; }
.ct-pick { display: grid; place-items: center; height: 100%; text-align: center; }
.ct-older { margin: 10px 18px 18px; justify-content: center; }

.ct-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.ct-head { display: flex; align-items: center; gap: 12px; padding: 16px 22px; border-bottom: 1px solid var(--border); }
.ct-head a { color: var(--text); font-weight: 600; font-size: 14px; text-decoration: none; }
.ct-head a:hover { color: var(--brand); }
.ct-head > div { display: grid; gap: 2px; min-width: 0; flex: 1; }
.ct-state { color: var(--text-3); font-size: 12.5px; }
.ct-state.ok { color: var(--ok); }
.ct-back { display: none; }
.ct-thread { flex: 1; display: flex; flex-direction: column; gap: 12px; padding: 22px; overflow-y: auto; max-height: 58vh; min-height: 260px; }
.ct-msg { align-self: flex-start; max-width: min(78%, 560px); padding: 12px 15px 10px; border-radius: 16px 16px 16px 6px; background: var(--surface-2); border: 1px solid var(--border); }
.ct-msg.mine { align-self: flex-end; border-radius: 16px 16px 6px 16px; background: var(--brand-soft); border-color: color-mix(in srgb, var(--brand) 22%, transparent); }
.ct-msg.warn { border-color: color-mix(in srgb, var(--bad) 45%, transparent); }
.ct-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14.5px; line-height: 1.5; }
.ct-quote { margin: 0 0 8px; padding: 4px 0 4px 10px; border-left: 2px solid var(--border-strong); color: var(--text-3); font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; }
.ct-warn { margin: 8px 0 0; color: var(--bad); font-size: 12.5px; line-height: 1.45; }
.ct-msg footer { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin-top: 8px; color: var(--text-3); font: 500 11.5px var(--mono); }
.ct-msg footer a { color: inherit; padding: 8px 0; margin: -8px 0; }
.ct-msg footer a:hover { color: var(--brand); }
.ct-tag { display: inline-flex; align-items: center; gap: 4px; color: var(--text-2); }
.ct-tag.pay { color: var(--ok); }
.ct-again { margin: 4px 0 0; color: var(--text-3); font-size: 12px; }
.ct-reply { margin: -10px -8px -10px auto; padding: 10px 8px; border: 0; background: none; color: var(--text-3); font: 600 11.5px var(--font); cursor: pointer; }
.ct-reply:hover { color: var(--brand); }

.ct-compose { display: grid; gap: 10px; padding: 16px 22px 20px; border-top: 1px solid var(--border); }
.ct-compose textarea { width: 100%; resize: vertical; min-height: 76px; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font: 14.5px/1.5 var(--font); }
.ct-compose textarea:focus-visible, .ct-row input:focus-visible, .ct-pay input:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }
.ct-nokey { margin: 0; padding: 10px 14px; border-radius: 10px; background: var(--warn-soft); color: var(--text); font-size: 13.5px; line-height: 1.5; }
.ct-replying { display: flex; align-items: center; justify-content: space-between; gap: 10px; color: var(--text-2); font-size: 13px; }
.ct-replying button { border: 0; background: none; color: var(--text-3); cursor: pointer; }
.ct-opts { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; }
.ct-seg { display: inline-flex; padding: 3px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--surface-2); }
.ct-seg button { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 14px; border: 0; border-radius: 999px; background: none; color: var(--text-2); font: 600 13px var(--font); cursor: pointer; }
.ct-seg button.on { background: var(--chip-on); color: var(--chip-on-fg); }
.ct-pay { display: inline-flex; align-items: center; gap: 8px; color: var(--text-2); font-size: 13px; }
.ct-pay input { width: 110px; height: 34px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font: 13px var(--mono); }
.ct-count { margin-left: auto; color: var(--text-3); font: 500 12px var(--mono); }
.ct-count.over { color: var(--bad); }
.ct-how { margin: 0; color: var(--text-3); font-size: 12.5px; line-height: 1.5; }
.ct-compose .ct-act { margin-top: 2px; }
.ct-compose .btn.primary :deep(.icon) { width: 15px; height: 15px; }

@media (max-width: 860px) {
  .ct-open { grid-template-columns: 1fr; padding: 24px; gap: 24px; }
  .ct-app { grid-template-columns: 1fr; min-height: 0; }
  .ct-side { border-right: 0; }
  .ct-app.ct-in .ct-side { display: none; }
  .ct-app:not(.ct-in) .ct-main { display: none; }
  .ct-back { display: inline-flex; width: 40px; height: 40px; }
  .ct-thread { max-height: 62vh; padding: 16px; }
  .ct-msg { max-width: 88%; }
  .ct-compose { padding: 14px 16px 18px; }
  .ct-count { margin-left: 0; }
}
</style>
