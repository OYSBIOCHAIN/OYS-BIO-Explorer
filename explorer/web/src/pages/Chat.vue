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
// OysBio names typed as a recipient during this visit and read on the chain (lib/chat-client.js resolveChatName): shown where
// there is no saved contact name, never stored
const typedNames = ref({});
const oysOf = (a) => (a ? typedNames.value[String(a).toLowerCase()] || '' : '');
// OYS-1158, 1159 (internal review round 6, NEW-services-02): the warnings of a typed name (another held name that looks almost the
// same and points elsewhere, or a holder that changed in the last 90 days; chat.resolveChatName -> warn). Shown in the conversation
// header; a public message or a group change to such a name goes out only on a second press, after the warning was shown.
const nameWarn = ref({});
const warnOf = (a) => (a ? nameWarn.value[String(a).toLowerCase()] || [] : []);
function noteName(r) {
  typedNames.value = { ...typedNames.value, [r.address]: r.name };
  nameWarn.value = { ...nameWarn.value, [r.address]: Array.isArray(r.warn) ? r.warn : [] };
}
const nameSure = ref('');
function warnedOnce(list) {
  const warned = [...new Set(list)].filter((a) => warnOf(a).length).sort();
  if (!warned.length) return '';
  const k = warned.join(',');
  if (nameSure.value === k) { nameSure.value = ''; return ''; }
  nameSure.value = k;
  return `${warned.flatMap(warnOf).join(' ')} Press again to go on.`;
}
const whoOf = (a) => nameOf(a) || oysOf(a);
const TO_HELP = 'Enter a wallet address (0x…), an OysBio name (5 to 10 letters or digits) or the name of a saved contact.';
// A recipient as typed: an address, the name of a saved contact (the user's own name for an address comes first), or an OysBio
// name ("arnod07"), which only counts when the chain gives its address. -> the address in lower case, or a plain-language error.
async function resolveTo(typed) {
  const t = String(typed || '').trim();
  if (isAddress(t)) return t.toLowerCase();
  const named = t && contactList.value.find((c) => c.name.toLowerCase() === t.toLowerCase());
  if (named) return named.address;
  if (!chat.chatName(t)) throw new Error(TO_HELP);
  const r = await chat.resolveChatName(t);
  noteName(r);
  return r.address;
}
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
  nameDraft.value = whoOf(sel.value);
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
// ---- groups (lib/chat-group.js): private (members only) or public (anyone with the link reads; members write) ----
const tab = ref('chats'); // chats | groups
const gsel = ref(null);
const gtick = ref(0);
const bumpGroups = () => { gtick.value = chat.groupsVersion(); };
const groupList = computed(() => { gtick.value; return stage.value === 'ready' ? chat.groups(me.value) : []; });
const group = computed(() => (gsel.value ? groupList.value.find((G) => G.g === gsel.value) || null : null));
const gForm = ref({ name: '', members: '', pub: false });
const gBusy = ref('');
const gErr = ref('');
const gOk = ref('');
const gText = ref('');
const gMembers = ref(false);
const gAdd = ref('');
const gConfirm = ref(''); // an address to remove, or 'leave'
const followDraft = ref('');
// a group link in the address of the page (?group=): read only when the user says so (review 22 Dec 2026, GC8)
const linkAsk = ref('');
const copied = ref(false);
const gThreadEl = ref(null);
const gBytes = computed(() => textBytes(gText.value));
// public groups read by their link: kept in this browser only, apart for every wallet (like contacts)
const followKey = () => `oys_chat_groups:${String(wallet.account || '').toLowerCase()}`;
function readFollows() {
  try {
    const a = JSON.parse(localStorage.getItem(followKey()) || '[]');
    return Array.isArray(a) ? a.filter((s) => typeof s === 'string' && /^0x[0-9a-f]{40}-[0-9a-f]{32}$/.test(s)).slice(0, 200) : [];
  } catch {
    return [];
  }
}
function saveFollows(list) {
  try { localStorage.setItem(followKey(), JSON.stringify(list)); } catch { /* kept for this visit only */ }
}
// addresses as typed: one per line or separated by commas or spaces; a saved name stands for its address, and an OysBio name
// for the address the chain gives it (checked one by one, so the list waits for every name first)
async function typedAddresses(s, onCheck = () => {}) {
  const out = [];
  for (const w of String(s || '').split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean)) {
    const named = contactList.value.find((c) => c.name.toLowerCase() === w.toLowerCase());
    if (named) { out.push(named.address); continue; }
    for (const p of w.split(/\s+/)) {
      if (isAddress(p)) { out.push(p.toLowerCase()); continue; }
      const one = contactList.value.find((c) => c.name.toLowerCase() === p.toLowerCase());
      if (one) { out.push(one.address); continue; }
      if (!chat.chatName(p)) throw new Error(`Not an address, an OysBio name or a saved name: ${p.slice(0, 50)}`);
      onCheck(p);
      const r = await chat.resolveChatName(p);
      noteName(r);
      out.push(r.address);
    }
  }
  return out;
}
const checkingName = (p) => { gBusy.value = `Checking the name ${String(p).trim().toLowerCase()} on the chain…`; };
const gStep = (s, p) => {
  gBusy.value = s === 'relay' ? (p && p.of > 1 ? `Handing ${p.of} sealed messages to the relay…` : 'Handing the sealed message to the relay…') : 'Waiting for the block…';
};
function groupError(e) {
  if (e.code === 'busy') return 'The relay is busy right now. Try again in a few minutes.';
  return e.code || e.status || e instanceof Error ? e.message : String(e);
}
function pickGroup(g) {
  gsel.value = g;
  sel.value = null;
  gErr.value = '';
  gOk.value = '';
  gMembers.value = false;
  gConfirm.value = '';
  nextTick(() => { if (gThreadEl.value) gThreadEl.value.scrollTop = gThreadEl.value.scrollHeight; });
}
async function createGroup() {
  gErr.value = '';
  gOk.value = '';
  if (!relayReady.value) { gErr.value = 'Groups go through the relay, and it is not available right now. Try again later.'; return; }
  try {
    const members = await typedAddresses(gForm.value.members, checkingName);
    const careful = warnedOnce(members);
    if (careful) { gErr.value = careful; return; }
    const r = await chat.createGroup({ keys: keys.value, me: me.value, name: gForm.value.name, members, pub: gForm.value.pub, onStep: gStep });
    gForm.value = { name: '', members: '', pub: false };
    bumpGroups();
    gNewOpen.value = false;
    pickGroup(r.g);
    gOk.value = r.waiting.length ? `Group made. ${r.waiting.length} member${r.waiting.length > 1 ? 's have' : ' has'} not opened OysBio Chat yet: they get the key when they do and you open your chat.` : 'Group made.';
  } catch (e) {
    gErr.value = groupError(e);
  } finally {
    gBusy.value = '';
  }
}
function followGroup() {
  gErr.value = '';
  linkAsk.value = '';
  const s = followDraft.value.trim().replace(/^.*[?&]group=/, '').replace(/[&#].*$/, '').toLowerCase();
  try {
    const g = chat.followGroup(me.value, s);
    followDraft.value = '';
    bumpGroups();
    gBusy.value = 'Reading the group…';
    chat.groupCatchUp(me.value).then(() => {
      bumpGroups();
      const G = groupList.value.find((x) => x.g === g);
      // the link is kept only for a group that its admin made public; a private group I am in shows by its invite (GC2)
      if (G && G.follow && !readFollows().includes(s)) saveFollows([...readFollows(), s]);
      if (G) { gFollowOpen.value = false; pickGroup(g); return; }
      gErr.value = 'No public group was found for this link.';
      saveFollows(readFollows().filter((x) => x !== s));
      chat.unfollowGroup(me.value, g);
      bumpGroups();
    }).catch((e) => { gErr.value = e.message; }).finally(() => { gBusy.value = ''; });
  } catch (e) {
    gErr.value = e.message;
  }
}
function askedLink(yes) {
  if (yes) { followDraft.value = linkAsk.value; followGroup(); } else linkAsk.value = '';
}
function unfollow() {
  const G = group.value;
  if (!G) return;
  saveFollows(readFollows().filter((s) => s !== chat.groupLink(G)));
  chat.unfollowGroup(me.value, G.g);
  gsel.value = null;
  bumpGroups();
}
async function sendGroup() {
  const G = group.value;
  if (!G || !gText.value.trim() || gBytes.value > MAX_TEXT || gBusy.value) return;
  gErr.value = '';
  gOk.value = '';
  try {
    await chat.sendGroupText({ keys: keys.value, me: me.value, g: G.g, text: gText.value, onStep: gStep });
    gText.value = '';
    bumpGroups();
    nextTick(() => { if (gThreadEl.value) gThreadEl.value.scrollTop = gThreadEl.value.scrollHeight; });
  } catch (e) {
    gErr.value = groupError(e);
  } finally {
    gBusy.value = '';
  }
}
async function changeMembers(kind, list) {
  const G = group.value;
  if (!G) return;
  gErr.value = '';
  gOk.value = '';
  gConfirm.value = '';
  try {
    if (kind === 'add') {
      const add = await typedAddresses(gAdd.value, checkingName);
      const careful = warnedOnce(add);
      if (careful) { gErr.value = careful; return; }
      const r = await chat.addMembers({ keys: keys.value, me: me.value, g: G.g, add, onStep: gStep });
      gAdd.value = '';
      gOk.value = r.waiting.length ? `Added. ${r.waiting.length} of them ha${r.waiting.length > 1 ? 've' : 's'} not opened OysBio Chat yet.` : 'Added.';
    } else if (kind === 'remove') {
      await chat.removeMembers({ keys: keys.value, me: me.value, g: G.g, remove: list, onStep: gStep });
      gOk.value = G.pub ? 'Removed: what they write is not shown any more.' : 'Removed: the group has a new key they do not get.';
    } else if (kind === 'rekey') {
      // GC11: two changes made at once; one new key for the winning list less everyone either change removed
      await chat.rekeyGroup({ keys: keys.value, me: me.value, g: G.g, onStep: gStep });
      gOk.value = 'The group has one new key again.';
    } else {
      await chat.leaveGroup({ keys: keys.value, me: me.value, g: G.g, onStep: gStep });
      // GC9: leaving is a word to the admin; the key changes only when the admin removes them
      gOk.value = G.pub ? 'You left the group. What you write is not shown any more once the admin removes you.' : 'You left the group. Until the admin removes you, you still hold its key and could read it; after that, a new key leaves you out.';
    }
    bumpGroups();
  } catch (e) {
    gErr.value = groupError(e);
  } finally {
    gBusy.value = '';
  }
}
async function copyLink() {
  const G = group.value;
  if (!G) return;
  try {
    await navigator.clipboard.writeText(`${location.origin}${location.pathname}?group=${chat.groupLink(G)}`);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 2000);
  } catch { /* the link is on the page to copy by hand */ }
}
const senderOf = (m) => (m.from === me.value ? 'You' : whoOf(m.from) || short(m.from, 6, 4));
const gPreview = (G) => (G.conflict ? 'The members were changed twice at once' : G.unfinished ? 'The last change of members did not finish' : G.last ? `${senderOf(G.last)}: ${G.last.text.length > 60 ? G.last.text.slice(0, 60) + '…' : G.last.text}` : G.out ? 'You are no longer a member' : 'No messages yet');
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
// ---- look only (23 Dec 2026): avatars, short times, day breaks, folded group forms; no data is read or sent here ----
const gNewOpen = ref(false);
const gFollowOpen = ref(false);
const avatarTone = (a) => {
  let h = 0;
  for (const ch of String(a || '').toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `av${h % 6}`;
};
const initials = (name, addr) => {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (w.length) return ((w[0][0] || '') + (w[1] ? w[1][0] : w[0][1] || '')).toUpperCase();
  return String(addr || '').slice(2, 4).toUpperCase();
};
const clock = (s) => new Date(s * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const shortTime = (s) => {
  const d = new Date(s * 1000);
  return new Date().toDateString() === d.toDateString() ? clock(s) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
const dayOf = (s) => new Date(s * 1000).toDateString();
const dayLabel = (s) => {
  const d = new Date(s * 1000);
  const t = new Date();
  if (d.toDateString() === t.toDateString()) return 'Today';
  const y = new Date(t);
  y.setDate(t.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) });
};
const newDay = (list, i) => i === 0 || dayOf(list[i].at) !== dayOf(list[i - 1].at);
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
  const n = new TextEncoder().encode(quickText.value).length;
  if (!typed) { quickErr.value = TO_HELP; return; }
  if (!quickText.value.trim()) { quickErr.value = 'Write the message first.'; return; }
  if (n > MAX_TEXT) { quickErr.value = `The message is ${n.toLocaleString('en-US')} bytes; the most is ${MAX_TEXT.toLocaleString('en-US')}.`; return; }
  let to;
  try {
    if (!isAddress(typed) && chat.chatName(typed) && !contactList.value.some((c) => c.name.toLowerCase() === typed.toLowerCase())) quickBusy.value = 'Checking the name on the chain…';
    to = await resolveTo(typed);
  } catch (e) {
    quickBusy.value = '';
    quickErr.value = e.message;
    return;
  }
  quickBusy.value = '';
  const careful = warnedOnce([to]);
  if (careful) { quickErr.value = careful; return; }
  // an OysBio name: the address it stands for is shown while the wallet asks, so it can be compared with the wallet's screen
  const via = oysOf(to) && oysOf(to) === typed.toLowerCase() ? ` to ${oysOf(to)} (${short(to, 6, 4)})` : '';
  if (!wallet.account) {
    try { await connect(); } catch (e) { quickErr.value = walletError(e); return; }
  }
  try {
    quickOk.value = await chat.sendPublic({ chat: meta.value.address, to, text: quickText.value,
      onStep: (s) => { quickBusy.value = s === 'wallet' ? `Confirm the transaction in your wallet${via}…` : 'Waiting for the block…'; } });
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
  chat.resetGroups();
  for (const l of readFollows()) { try { chat.followGroup(me.value, l); } catch { /* a broken link is skipped */ } }
  const linked = String(route.query.group || '').toLowerCase();
  linkAsk.value = /^0x[0-9a-f]{40}-[0-9a-f]{32}$/.test(linked) && !readFollows().includes(linked) ? linked : '';
  bumpGroups();
  await loadMore(true);
  loaded.value = true;
  const to = await linkedTo();
  if (g !== gen) return;
  if (to) pick(to);
  else if (!sel.value && convs.value.length && window.matchMedia('(min-width: 860px)').matches) pick(convs.value[0].address);
  // the rest of the history in the background, every page to the first one: however many messages others put on the chain,
  // nothing older is skipped and every waiting message is seen (final audit 21 Dec 2026, M3)
  for (let i = 0; i < 2000 && moreLeft.value && g === gen && stage.value === 'ready'; i++) {
    const was = JSON.stringify(cursor.value);
    await loadMore();
    if (JSON.stringify(cursor.value) === was) break; // no answer: the button tries again
  }
  if (g !== gen) return;
  // group keys learned on the way: the pages before them are read again for them
  await chat.groupCatchUp(me.value).catch(() => {});
  bumpGroups();
  if (g === gen) deliver();
}

async function loadMore(first = false) {
  if (!keys.value) return;
  older.value = !first;
  try {
    const p = await chat.readPage(me.value, keys.value, first ? {} : cursor.value);
    merge(p.messages);
    cursor.value = p.cursor;
    bumpGroups();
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
  const gv = chat.groupsVersion();
  await chat.groupCatchUp(me.value).catch(() => 0);
  bumpGroups();
  if (gv !== chat.groupsVersion() && gThreadEl.value) nextTick(() => { gThreadEl.value.scrollTop = gThreadEl.value.scrollHeight; });
  deliver();
}

// waiting messages whose receiver opened Chat meanwhile: handed over through the relay, without asking (no fee, no signature)
let delivering = false;
async function deliver() {
  if (delivering || stage.value !== 'ready' || !relayReady.value || !keys.value) return;
  delivering = true;
  try {
    await chat.deliverWaiting([...msgs.value.values()], me.value, keys.value);
    // group members who opened Chat since: the admin's app hands them the key
    if (await chat.deliverGroupWaiting(me.value, keys.value)) bumpGroups();
  } catch { /* the next look tries again */ } finally { delivering = false; }
}

async function pick(address) {
  sel.value = address;
  gsel.value = null;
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
// a new chat: an address, a saved contact or an OysBio name (read on the chain first)
const toBusy = ref(false);
async function startNew() {
  if (toBusy.value) return;
  toErr.value = '';
  toBusy.value = true;
  try {
    const a = await resolveTo(draftTo.value);
    draftTo.value = '';
    pick(a);
  } catch (e) {
    toErr.value = e.message;
  } finally {
    toBusy.value = false;
  }
}
// ?to= in the page's address: an address, or an OysBio name that the chain resolves (a saved contact name is not taken from a link)
async function linkedTo() {
  const to = String(route.query.to || '').trim();
  if (isAddress(to)) return to.toLowerCase();
  if (!chat.chatName(to)) return null;
  try {
    const r = await chat.resolveChatName(to);
    noteName(r);
    return r.address;
  } catch (e) {
    toErr.value = e.message;
    return null;
  }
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
  const to = String(route.query.to || '').trim();
  if (isAddress(to) || chat.chatName(to)) { draftTo.value = to; quickTo.value = to; }
  if (route.query.group) tab.value = 'groups';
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
  gsel.value = null;
  chat.resetGroups();
  bumpGroups();
});
</script>
<template>
  <div class="ct-page" :class="{ 'ct-ready': stage === 'ready' && meta && meta.available }">
    <PageHead :class="{ 'ct-compact': stage === 'ready' }" :crumbs="['Chat']" title="Chat" quiet="written into the chain." :sub="stage === 'ready' ? '' : 'Messages locked on your device and kept on OysBio Chain for good. Private ones only you and the receiver can read; public ones anyone can.'" />
    <div class="wrap desk pg-wrap ct">
      <div v-if="metaErr && !meta" class="notice err" role="alert" data-test="page-error"><b>Could not read this just now.</b> {{ metaErr }} Try again in a moment.</div>
      <Loading v-else-if="!meta" />

      <section v-else-if="!meta.available" class="card pg-na" data-test="chat-off">
        <Icon name="chat" />
        <div><h3>Chat is not on this network yet</h3><p>{{ meta.reason }}</p></div>
      </section>

      <!-- the gate: open (sign once), publish the key, or a public message without a key -->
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
            <button v-if="stage === 'publish' || stage === 'rekey'" class="btn primary ct-big" type="button" :disabled="!!ask" data-test="chat-publish" @click="publish">{{ stage === 'rekey' ? 'Publish the new key' : 'Publish chat key' }}</button>
            <button v-else class="btn primary ct-big" type="button" :disabled="stage === 'opening' || !hasWallet()" data-test="chat-open" @click="openChat"><Icon name="lock" /> {{ wallet.account ? (stage === 'opening' ? 'Opening…' : 'Open chat') : 'Connect wallet' }}</button>
            <span v-if="ask" class="ct-ask" role="status"><i class="ct-spin" aria-hidden="true"></i>{{ ask }}</span>
          </div>
          <p v-if="err" class="ct-err ct-box" role="alert" data-test="chat-error">{{ err }}</p>
          <form v-if="stage === 'closed' || stage === 'publish'" class="ct-quick" data-test="chat-quick" @submit.prevent="sendQuick">
            <h3>Or send a public message now</h3>
            <p>No chat key and no signature: your wallet sends it as plain text that anyone can read on the chain, for good. You pay the network fee.</p>
            <input v-model="quickTo" list="ct-contacts" placeholder="0x… address or OysBio name" autocomplete="off" spellcheck="false" aria-label="To" :disabled="!!quickBusy" data-test="chat-quick-to" />
            <datalist id="ct-contacts"><option v-for="c in contactList" :key="c.address" :value="c.name">{{ short(c.address, 8, 6) }}</option></datalist>
            <textarea v-model="quickText" rows="3" placeholder="Anyone can read it" aria-label="Public message" :disabled="!!quickBusy" data-test="chat-quick-text"></textarea>
            <div class="ct-act">
              <button class="btn" type="submit" :disabled="!!quickBusy || !hasWallet()" data-test="chat-quick-send"><Icon name="send" /> {{ quickBusy ? 'Sending…' : 'Send public message' }}</button>
              <span v-if="quickBusy" class="ct-ask" role="status"><i class="ct-spin" aria-hidden="true"></i>{{ quickBusy }}</span>
              <span v-else-if="quickOk" class="ct-ok" role="status" data-test="chat-quick-sent">On the chain in block {{ quickOk.block.toLocaleString('en-US') }}.</span>
            </div>
            <p v-if="quickErr" class="ct-err" role="alert" data-test="chat-quick-error">{{ quickErr }}</p>
          </form>
        </div>
        <div class="ct-open-r">
          <div class="ct-demo" aria-hidden="true">
            <div class="ct-demo-b them"><span>Are we still on for 4?</span></div>
            <div class="ct-demo-b mine"><span>Yes. Same place.</span><small><Icon name="lock" /> Private</small></div>
            <div class="ct-demo-seal"><Icon name="lock" /><span>Locked on this device before it leaves</span></div>
          </div>
          <dl class="ct-facts">
            <div><dt>Locked on your device</dt><dd>Each message is locked for the receiver and for you before it leaves this page. The server and the chain carry only locked bytes.</dd></div>
            <div><dt>Written into the chain</dt><dd>Messages stay on OysBio Chain for good. Nobody, OysBio included, can change or delete one.</dd></div>
            <div><dt>Public or private</dt><dd>A public message is plain text that anyone can read. A private one only you and the receiver can read; through the relay the chain shows neither side.</dd></div>
            <div><dt>Two key exchanges</dt><dd>X25519 and ML-KEM-768 together: both have to be broken to read a message.</dd></div>
          </dl>
        </div>
      </section>

      <!-- the messenger -->
      <section v-else class="card ct-app" :class="{ 'ct-in': !!sel || !!gsel }" data-test="chat-app">
        <aside class="ct-side" aria-label="Conversations">
          <div class="ct-side-top">
            <div class="ct-tabs" role="tablist" aria-label="Chats or groups">
              <button type="button" role="tab" :aria-selected="tab === 'chats'" :class="{ on: tab === 'chats' }" data-test="chat-tab-chats" @click="tab = 'chats'">Chats<small v-if="convs.length">{{ convs.length }}</small></button>
              <button type="button" role="tab" :aria-selected="tab === 'groups'" :class="{ on: tab === 'groups' }" data-test="chat-tab-groups" @click="tab = 'groups'">Groups<small v-if="groupList.length">{{ groupList.length }}</small></button>
            </div>
          </div>

          <template v-if="tab === 'groups'">
            <div class="ct-gtools">
              <button type="button" class="ct-tool" :class="{ on: gNewOpen || !groupList.length }" :aria-expanded="gNewOpen || !groupList.length" @click="gNewOpen = !gNewOpen; gFollowOpen = false"><span class="ct-plus" aria-hidden="true">+</span> New group</button>
              <button type="button" class="ct-tool" :class="{ on: gFollowOpen }" :aria-expanded="gFollowOpen" @click="gFollowOpen = !gFollowOpen; gNewOpen = false"><Icon name="globe" /> Open by link</button>
            </div>
            <form v-if="gNewOpen || !groupList.length" class="ct-new ct-gnew" data-test="group-new" @submit.prevent="createGroup">
              <label for="ct-gname">New group</label>
              <input id="ct-gname" v-model="gForm.name" maxlength="40" placeholder="Group name" autocomplete="off" :disabled="!!gBusy" data-test="group-name" />
              <div class="ct-seg" role="radiogroup" aria-label="Who can read it">
                <button type="button" role="radio" :aria-checked="!gForm.pub" :class="{ on: !gForm.pub }" data-test="group-private" @click="gForm.pub = false"><Icon name="lock" /> Private</button>
                <button type="button" role="radio" :aria-checked="gForm.pub" :class="{ on: gForm.pub }" data-test="group-public" @click="gForm.pub = true"><Icon name="globe" /> Public</button>
              </div>
              <p class="ct-how">{{ gForm.pub ? 'Anyone with the group link can read it. Only the members you add can write.' : 'Only the members can read it. Every change of members gives it a new key: new members read from then on, removed ones no more.' }}</p>
              <textarea v-model="gForm.members" rows="3" class="mono" :placeholder="gForm.pub ? 'Members who may write: 0x…, OysBio names or saved names, one per line (you may add them later)' : 'Members: 0x…, OysBio names or saved names, one per line (up to 99)'" spellcheck="false" :disabled="!!gBusy" aria-label="Members" data-test="group-members"></textarea>
              <button class="btn primary" type="submit" :disabled="!!gBusy || !gForm.name.trim() || (!gForm.pub && !gForm.members.trim())" data-test="group-create">Create group</button>
            </form>
            <form v-if="gFollowOpen" class="ct-new ct-follow" data-test="group-follow" @submit.prevent="followGroup">
              <label for="ct-glink">Read a public group</label>
              <div class="ct-row">
                <input id="ct-glink" v-model="followDraft" class="mono" placeholder="Group link" autocomplete="off" spellcheck="false" data-test="group-link" />
                <button class="btn" type="submit" :disabled="!followDraft.trim() || !!gBusy">Open</button>
              </div>
            </form>
            <div v-if="linkAsk" class="ct-follow ct-pad ct-ask-card" role="group" aria-label="Group link" data-test="group-link-ask">
              <p class="ct-how">This page was opened with a group link. Read that public group?</p>
              <div class="ct-act">
                <button type="button" class="btn sm primary" :disabled="!!gBusy" data-test="group-link-yes" @click="askedLink(true)">Read it</button>
                <button type="button" class="btn sm" @click="askedLink(false)">No</button>
              </div>
            </div>
            <p v-if="gBusy && !gsel" class="ct-ask ct-pad" role="status"><i class="ct-spin" aria-hidden="true"></i>{{ gBusy }}</p>
            <p v-if="gErr && !gsel" class="ct-err ct-pad" role="alert" data-test="group-error">{{ gErr }}</p>
            <Loading v-if="!loaded" />
            <p v-else-if="!groupList.length" class="ct-empty" data-test="group-empty">No groups yet. Create one, or open a public group by its link.</p>
            <ul v-else class="ct-list" data-test="group-list">
              <li v-for="G in groupList" :key="G.g">
                <button type="button" :class="{ on: G.g === gsel }" @click="pickGroup(G.g)">
                  <span class="ct-av sq" :class="avatarTone(G.g)" aria-hidden="true">{{ initials(G.name, G.g) }}</span>
                  <span class="ct-li">
                    <span class="ct-li-top">
                      <span class="ct-who">{{ G.name }}</span>
                      <time v-if="G.last" class="ct-time">{{ shortTime(G.last.at) }}</time>
                    </span>
                    <span class="ct-prev">{{ gPreview(G) }}</span>
                    <span class="ct-meta"><Icon :name="G.pub ? 'globe' : 'lock'" /> {{ G.pub ? 'Public' : 'Private' }}<template v-if="G.roster"> · {{ G.roster.length }} member{{ G.roster.length === 1 ? '' : 's' }}</template> · {{ G.isAdmin ? 'Admin' : G.out ? 'Not a member' : G.member ? 'Member' : 'Reading' }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </template>

          <template v-else>
            <form class="ct-new" @submit.prevent="startNew">
              <label for="ct-to" class="ct-sr">New message</label>
              <div class="ct-row ct-search">
                <input id="ct-to" v-model="draftTo" class="mono" placeholder="New chat: address, OysBio name or contact" list="ct-contacts" autocomplete="off" spellcheck="false" data-test="chat-to" />
                <datalist id="ct-contacts"><option v-for="c in contactList" :key="c.address" :value="c.name">{{ short(c.address, 8, 6) }}</option></datalist>
                <button class="btn" type="submit" :disabled="toBusy" data-test="chat-start"><Icon name="pen" /> {{ toBusy ? 'Checking…' : 'Write' }}</button>
              </div>
              <p v-if="toErr" class="ct-err" role="alert">{{ toErr }}</p>
              <div v-if="contactList.length" class="ct-contacts" aria-label="Saved contacts" data-test="chat-contacts">
                <button v-for="c in contactList" :key="c.address" type="button" :class="{ on: c.address === sel }" :title="c.address" @click="pick(c.address)"><i class="ct-av xs" :class="avatarTone(c.address)" aria-hidden="true">{{ initials(c.name, c.address) }}</i>{{ c.name }}</button>
              </div>
            </form>
            <Loading v-if="!loaded" />
            <div v-else-if="!convs.length" class="ct-empty ct-empty-box" data-test="chat-empty"><Icon name="chat" /><p>No messages yet. Write to an address to start.</p></div>
            <ul v-else class="ct-list" data-test="chat-list">
              <li v-for="c in convs" :key="c.address">
                <button type="button" :class="{ on: c.address === sel }" @click="pick(c.address)">
                  <span class="ct-av" :class="avatarTone(c.address)" aria-hidden="true">{{ initials(whoOf(c.address), c.address) }}</span>
                  <span class="ct-li">
                    <span class="ct-li-top">
                      <span class="ct-who" :class="{ mono: !whoOf(c.address) }">{{ whoOf(c.address) || short(c.address, 6, 4) }}</span>
                      <time class="ct-time" :title="'Block ' + c.last.block.toLocaleString('en-US')">{{ shortTime(c.last.at) }}</time>
                    </span>
                    <span class="ct-prev"><Icon v-if="c.last.sealed" name="lock" class="ct-prev-lock" />{{ preview(c.last) }}</span>
                  </span>
                </button>
              </li>
            </ul>
            <button v-if="loaded && moreLeft" class="btn sm ct-older" type="button" :disabled="older" data-test="chat-older" @click="loadMore()">{{ older ? 'Reading…' : 'Read older messages' }}</button>
          </template>
        </aside>

        <div class="ct-main">
          <!-- a group -->
          <template v-if="group">
            <header class="ct-head">
              <button class="btn sm icon-only ct-back" type="button" aria-label="Back to groups" @click="gsel = null"><Icon name="chevL" /></button>
              <span class="ct-av sq md" :class="avatarTone(group.g)" aria-hidden="true">{{ initials(group.name, group.g) }}</span>
              <div class="ct-head-t">
                <b class="ct-name" data-test="group-title">{{ group.name }}</b>
                <span class="ct-state"><Icon :name="group.pub ? 'globe' : 'lock'" /> {{ group.pub ? 'Public group' : 'Private group' }}<span class="ct-lbl">{{ group.pub ? ': anyone with the link can read it' : ': members only' }}</span><template v-if="group.roster"> · {{ group.roster.length }} member{{ group.roster.length === 1 ? '' : 's' }}</template></span>
              </div>
              <button class="btn sm ct-save" type="button" :aria-expanded="gMembers" :class="{ on: gMembers }" data-test="group-members-toggle" @click="gMembers = !gMembers"><Icon name="users" /> <span class="ct-lbl">Members</span></button>
            </header>
            <div v-if="gMembers" class="ct-gpanel" data-test="group-panel">
              <p v-if="group.pub" class="ct-glink"><span>Link</span> <code class="mono">{{ chat.groupLink(group) }}</code> <button type="button" class="btn sm" @click="copyLink"><Icon :name="copied ? 'check' : 'copy'" /> {{ copied ? 'Copied' : 'Copy link' }}</button></p>
              <p v-if="!group.roster" class="ct-how">The member list has not been read yet.</p>
              <p v-if="group.unfinished" class="ct-err ct-box" role="alert" data-test="group-unfinished">The last change of members did not finish: its new key has no member list on the chain yet, so no key is handed out. Make the change again (remove or add them once more); it starts a newer key from the last whole list.</p>
              <div v-if="group.conflict && group.isAdmin" class="ct-err ct-box" role="alert" data-test="group-fork">
                <p>The members were changed in two windows or devices at once, so the group has two new keys. Nobody can write until you give it one new key. It goes to {{ group.fixRoster.length }} member{{ group.fixRoster.length === 1 ? '' : 's' }}: everyone that either change removed stays out, and anyone only one change added must be added again.</p>
                <button type="button" class="btn sm" :disabled="!!gBusy" data-test="group-rekey" @click="changeMembers('rekey')">Give the group a new key</button>
              </div>
              <p v-else-if="group.conflict" class="ct-how" data-test="group-fork-wait">The admin changed the members in two places at once. You can write again once the admin gives the group a new key.</p>
              <p v-if="group.isAdmin && group.left.length" class="ct-how" data-test="group-left-note">{{ group.left.length === 1 ? 'A member has' : 'Members have' }} left: remove them{{ group.pub ? ' to take them from the list.' : ' to change the key. Until then they still hold it and could read the group.' }}</p>
              <ul v-if="group.roster" class="ct-gmem">
                <li v-for="a in group.roster" :key="a">
                  <span class="ct-av xs" :class="avatarTone(a)" aria-hidden="true">{{ initials(a === me ? 'You' : whoOf(a), a) }}</span>
                  <span class="ct-gmem-n" :class="{ mono: !whoOf(a) && a !== me }">{{ a === me ? 'You' : whoOf(a) || short(a, 8, 6) }}</span>
                  <small v-if="a === group.admin">admin</small>
                  <small v-if="group.waiting.includes(a)" title="Gets the key when they open OysBio Chat">waiting</small>
                  <small v-if="group.left.includes(a)" class="bad" :title="group.isAdmin ? 'Has left: remove them to change the key' : 'Has left'">{{ group.isAdmin ? 'left: remove them' : 'left' }}</small>
                  <template v-if="group.isAdmin && a !== group.admin">
                    <button v-if="gConfirm !== a" type="button" class="ct-reply" :disabled="!!gBusy" @click="gConfirm = a">Remove</button>
                    <button v-else type="button" class="btn sm" :disabled="!!gBusy" data-test="group-remove" @click="changeMembers('remove', [a])">{{ group.pub ? 'Remove' : 'Remove (new key)' }}</button>
                  </template>
                </li>
              </ul>
              <form v-if="group.isAdmin && group.roster" class="ct-gadd" @submit.prevent="changeMembers('add')">
                <textarea v-model="gAdd" rows="2" class="mono" placeholder="Add: 0x…, OysBio names or saved names, one per line" spellcheck="false" :disabled="!!gBusy" aria-label="Add members" data-test="group-add"></textarea>
                <button class="btn sm" type="submit" :disabled="!gAdd.trim() || !!gBusy">Add</button>
              </form>
              <p v-if="group.isAdmin && !group.pub" class="ct-how">Every change of members gives the group a new key: new members read from the moment they are added, not before; removed members do not get it.</p>
              <div class="ct-act">
                <template v-if="!group.isAdmin && group.member">
                  <button v-if="gConfirm !== 'leave'" type="button" class="btn sm" :disabled="!!gBusy" @click="gConfirm = 'leave'">Leave group</button>
                  <button v-else type="button" class="btn sm" :disabled="!!gBusy" data-test="group-leave" @click="changeMembers('leave')">Leave: yes</button>
                </template>
                <button v-if="group.follow && !group.member && !group.isAdmin" type="button" class="btn sm" @click="unfollow">Stop reading</button>
              </div>
            </div>
            <div ref="gThreadEl" class="ct-thread" data-test="group-thread" aria-live="polite">
              <div v-if="!group.messages.length" class="ct-empty ct-empty-box"><Icon name="users" /><p>No messages in this group yet.</p></div>
              <template v-for="(m, i) in group.messages" :key="m.id">
                <p v-if="newDay(group.messages, i)" class="ct-day"><span>{{ dayLabel(m.at) }}</span></p>
                <div class="ct-line" :class="{ mine: m.from === me }">
                  <span v-if="m.from !== me" class="ct-av xs" :class="avatarTone(m.from)" aria-hidden="true">{{ initials(whoOf(m.from), m.from) }}</span>
                  <article class="ct-msg" :class="{ mine: m.from === me, warn: m.check !== 'ok' || m.stranger }" data-test="group-msg">
                    <p v-if="m.from !== me" class="ct-from" :class="{ mono: !whoOf(m.from) }">{{ senderOf(m) }}</p>
                    <p class="ct-text">{{ m.text }}</p>
                    <p v-if="m.check !== 'ok'" class="ct-warn" role="note">{{ WARN[m.check] || WARN.unsigned }}</p>
                    <p v-else-if="m.stranger" class="ct-warn" role="note">Not on the member list.</p>
                    <p v-if="m.late" class="ct-warn" role="note" data-test="group-late">{{ m.from === me ? 'Sent with the old key, after the members changed: members removed in that change could read it, and the others see it only when it came soon after the change.' : 'Sent with the old key, just after the members changed.' }}</p>
                    <footer>
                      <Icon v-if="!group.pub" name="lock" />
                      <time :title="timeText(m.at)">{{ clock(m.at) }}</time>
                      <a v-if="m.tx" :href="explorerHref('/tx/' + m.tx)" target="_blank" rel="noopener">Block {{ m.block.toLocaleString('en-US') }}</a>
                    </footer>
                  </article>
                </div>
              </template>
              <p v-if="group.hidden" class="ct-again ct-center">{{ group.hidden }} message{{ group.hidden === 1 ? '' : 's' }} not shown: from non-members{{ group.pub ? ' or without a valid signature' : '' }}.</p>
            </div>
            <form v-if="group.canWrite" class="ct-compose" @submit.prevent="sendGroup">
              <div class="ct-box-in">
                <textarea v-model="gText" rows="2" :disabled="!!gBusy" :placeholder="group.pub ? 'Write to the group (anyone with the link can read it)' : 'Write to the group (only members can read it)'" aria-label="Group message" data-test="group-text" @keydown.enter.ctrl.prevent="sendGroup" @keydown.enter.meta.prevent="sendGroup"></textarea>
                <div class="ct-bar">
                  <span class="ct-chip"><Icon :name="group.pub ? 'globe' : 'lock'" /> {{ group.pub ? 'Public group' : 'Group key' }}</span>
                  <span class="ct-count" :class="{ over: gBytes > MAX_TEXT }">{{ gBytes.toLocaleString('en-US') }} / {{ MAX_TEXT.toLocaleString('en-US') }}</span>
                  <button class="btn primary ct-send" type="submit" :disabled="!gText.trim() || gBytes > MAX_TEXT || !!gBusy || !relayReady" data-test="group-send"><Icon name="send" /> <span>{{ gBusy ? 'Sending…' : 'Send to group' }}</span></button>
                </div>
              </div>
              <p class="ct-how">Locked on this device with the group key. The relay puts it on the chain with others: the chain shows no member. Free for you.</p>
              <p v-if="gBusy" class="ct-ask" role="status"><i class="ct-spin" aria-hidden="true"></i>{{ gBusy }}</p>
              <p v-else-if="gOk" class="ct-ok" role="status" data-test="group-ok">{{ gOk }}</p>
              <p v-if="!relayReady" class="ct-err">The relay is not available right now. Try again later.</p>
              <p v-if="gErr" class="ct-err" role="alert" data-test="group-send-error">{{ gErr }}</p>
            </form>
            <div v-else class="ct-compose ct-ro">
              <p class="ct-how" data-test="group-readonly">{{ group.conflict && group.member ? 'The admin changed the members in two places at once. You can write again once the admin gives the group a new key.' : group.leftSelf ? (group.pub ? 'You left this group.' : 'You left this group. Until the admin removes you, you still hold its key; after that, a new key leaves you out.') : group.out ? 'You are no longer a member of this group.' : 'You can read this public group. Only its members write.' }}</p>
              <span v-if="gBusy" class="ct-ask" role="status"><i class="ct-spin" aria-hidden="true"></i>{{ gBusy }}</span>
              <span v-else-if="gOk" class="ct-ok" role="status">{{ gOk }}</span>
              <p v-if="gErr" class="ct-err" role="alert">{{ gErr }}</p>
            </div>
          </template>

          <!-- nothing chosen (wide screens) -->
          <div v-else-if="!sel" class="ct-pick">
            <span class="ct-pick-ic" aria-hidden="true"><Icon :name="tab === 'groups' ? 'users' : 'chat'" /></span>
            <b>{{ tab === 'groups' ? 'Choose a group, or create one.' : 'Choose a conversation, or write to a new address.' }}</b>
            <span>Private messages are locked on this device before they leave.</span>
          </div>

          <!-- one to one -->
          <template v-else>
            <header class="ct-head">
              <button class="btn sm icon-only ct-back" type="button" aria-label="Back to conversations" @click="sel = null"><Icon name="chevL" /></button>
              <span class="ct-av md" :class="avatarTone(sel)" aria-hidden="true">{{ initials(whoOf(sel), sel) }}</span>
              <div class="ct-head-t">
                <form v-if="naming" class="ct-namef" @submit.prevent="doneName(true)">
                  <input id="ct-name" v-model="nameDraft" maxlength="40" placeholder="A name for this address (empty: remove)" autocomplete="off" aria-label="Contact name" data-test="chat-name-input" @keydown.esc="doneName(false)" />
                  <button class="btn sm primary" type="submit" data-test="chat-name-save">Save</button>
                  <button class="btn sm" type="button" @click="doneName(false)">Cancel</button>
                </form>
                <p v-if="nameErr" class="ct-err" role="alert">{{ nameErr }}</p>
                <b v-if="!naming && nameOf(sel)" class="ct-name" data-test="chat-name">{{ nameOf(sel) }}</b>
                <b v-else-if="!naming && oysOf(sel)" class="ct-name" title="OysBio name, checked on the chain" data-test="chat-oysname">{{ oysOf(sel) }}</b>
                <span class="ct-head-sub">
                  <a class="mono" :href="explorerHref('/address/' + sel)" target="_blank" rel="noopener">{{ short(sel, 8, 6) }}</a>
                  <span v-if="peer.key === undefined" class="ct-state">Looking for their chat key…</span>
                  <span v-else-if="peer.key" class="ct-state ok"><i></i>Chat key published</span>
                  <span v-else class="ct-state wait"><i></i>No chat key yet</span>
                </span>
                <p v-for="w in warnOf(sel)" :key="w" class="ct-warn" role="note" data-test="chat-name-warn">{{ w }}</p>
              </div>
              <button v-if="!naming" class="btn sm ct-save" type="button" :title="'Kept in this browser only'" data-test="chat-name-edit" @click="editName"><Icon name="pen" /> <span class="ct-lbl">{{ nameOf(sel) ? 'Rename' : 'Save contact' }}</span></button>
            </header>

            <div ref="threadEl" class="ct-thread" data-test="chat-thread" aria-live="polite">
              <div v-if="!thread.length" class="ct-empty ct-empty-box"><Icon name="chat" /><p>No messages with this address yet.</p></div>
              <template v-for="(m, i) in thread" :key="m.id">
                <p v-if="newDay(thread, i)" class="ct-day"><span>{{ dayLabel(m.at) }}</span></p>
                <div class="ct-line" :class="{ mine: m.from === me }">
                  <article class="ct-msg" :class="{ mine: m.from === me, warn: m.check !== 'ok', open: m.public }" data-test="chat-msg">
                    <p v-if="m.re && byId.get(m.re)" class="ct-quote">{{ byId.get(m.re).text.slice(0, 120) }}</p>
                    <p v-if="paid(m)" class="ct-paid"><Icon name="coins" /> {{ paid(m) }} {{ symbol }} sent with it</p>
                    <p v-if="noted(m)" class="ct-paid note" title="The amount is the sender's own note: a private transfer cannot be looked up on the explorer."><Icon name="shield" /> {{ noted(m) }}, by the sender's note</p>
                    <p class="ct-text">{{ m.text }}</p>
                    <p v-if="m.check !== 'ok'" class="ct-warn" role="note">{{ WARN[m.check] }}</p>
                    <p v-if="m.again" class="ct-again" role="note" title="Anyone can post a copy of a message on the chain again; the copy is shown where the message first appeared">Posted again later; shown where it first appeared.</p>
                    <footer>
                      <span v-if="m.public" class="ct-tag" title="Written as plain text: anyone can read it on the chain"><Icon name="globe" /> Public</span>
                      <span v-if="m.kind === 'waiting'" class="ct-tag wait" title="Locked for you only until they open OysBio Chat; then it is handed to them, locked for both of you"><Icon name="hourglass" /> Waiting for them to open Chat</span>
                      <span v-if="m.sealed || m.kind === 'private-transfer'" class="ct-tag"><Icon v-if="m.sealed" name="lock" /> {{ m.kind === 'private-transfer' ? 'Private transfer note' : 'Private' }}</span>
                      <a :href="explorerHref('/tx/' + m.tx)" target="_blank" rel="noopener" :title="'Block ' + m.block.toLocaleString('en-US')">Block {{ m.block.toLocaleString('en-US') }}</a>
                      <time :title="timeText(m.at)">{{ clock(m.at) }}</time>
                    </footer>
                  </article>
                  <button type="button" class="ct-reply" :aria-label="'Reply to: ' + m.text.slice(0, 40)" @click="replyTo = m">Reply</button>
                </div>
              </template>
            </div>

            <form class="ct-compose" @submit.prevent="send">
              <p v-if="peer.key === null" class="ct-nokey" data-test="chat-nokey">{{ mode === 'public'
                ? 'This address has not opened OysBio Chat yet. A public message reaches it now, as plain text that anyone can read on the chain, for good.'
                : 'This address has not opened OysBio Chat yet. A private message is locked for you now and handed to them through the relay, free, the first time you open your messages after they have opened Chat. Only you and they can read it.' }}</p>
              <div class="ct-box-in" :class="{ pub: asPublic }">
                <div v-if="replyTo" class="ct-replying"><span>Replying to <q>{{ replyTo.text.slice(0, 60) }}</q></span> <button type="button" aria-label="Cancel reply" @click="replyTo = null"><Icon name="x" /></button></div>
                <textarea v-model="text" rows="2" :disabled="!!sending" :placeholder="asPublic ? 'Write a public message (anyone can read it)' : 'Write a private message (only you and they can read it)'" aria-label="Message" data-test="chat-text" @keydown.enter.ctrl.prevent="send" @keydown.enter.meta.prevent="send"></textarea>
                <div class="ct-bar">
                  <div class="ct-seg" role="radiogroup" aria-label="How to send">
                    <button type="button" role="radio" :aria-checked="mode === 'private'" :class="{ on: mode === 'private' }" data-test="chat-mode-private" @click="mode = 'private'"><Icon name="lock" /> Private</button>
                    <button type="button" role="radio" :aria-checked="mode === 'public'" :class="{ on: mode === 'public' }" data-test="chat-mode-normal" @click="mode = 'public'"><Icon name="globe" /> Public</button>
                  </div>
                  <label class="ct-pay" :title="`Send ${symbol} with it`">
                    <span class="ct-sr">Send {{ symbol }} with it</span>
                    <Icon name="coins" />
                    <input v-model="pay" inputmode="decimal" placeholder="0" autocomplete="off" data-test="chat-pay" />
                    <em>{{ symbol }}</em>
                  </label>
                  <span class="ct-count" :class="{ over: bytes > MAX_TEXT }">{{ bytes.toLocaleString('en-US') }} / {{ MAX_TEXT.toLocaleString('en-US') }}</span>
                  <button class="btn primary ct-send" type="submit" :disabled="!canSend" data-test="chat-send"><Icon name="send" /> <span>{{ sending ? 'Sending…' : asPublic ? (withCoins ? `Send public, with ${pay} ${symbol}` : 'Send public message') : asWaiting ? 'Send privately, hand over later' : withCoins ? `Send privately, with ${pay} ${symbol}` : 'Send privately' }}</span></button>
                </div>
              </div>
              <p class="ct-how" :class="{ block: !!privateBlock }">{{ asPublic ? 'A public message from your wallet: anyone can read the text on the chain, with your address and theirs. You pay the network fee.'
                : privateBlock ? privateBlock
                : asWaiting ? 'Locked on this device for you now; only you and they can read it. Free for you.'
                : viaWallet ? (withCoins ? `Locked on this device for them and for you, and sent from your wallet with the ${symbol}: the chain shows both addresses and the amount, never the text. You pay the network fee.` : `The relay is ${relayBusy ? 'busy' : 'away'}, so it goes from your wallet: locked for them and for you, the chain shows both addresses, never the text. You pay the network fee.`)
                : 'Locked on this device for them and for you. The relay puts it on the chain with others within seconds: the chain shows neither you nor them. Free for you.' }}</p>
              <p v-if="sending" class="ct-ask" role="status"><i class="ct-spin" aria-hidden="true"></i>{{ sending }}</p>
              <p v-else-if="sentOk" class="ct-ok" role="status" data-test="chat-sent">On the chain in block {{ sentOk.block.toLocaleString('en-US') }}.</p>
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
/* ---------- the gate ---------- */
.ct-open { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr); gap: 40px; padding: 40px; }
.ct-kick { display: flex; align-items: center; gap: 8px; margin: 0 0 16px; color: var(--text-3); font: 600 11.5px var(--font); letter-spacing: .14em; text-transform: uppercase; }
.ct-kick i { width: 6px; height: 6px; border-radius: 50%; background: var(--lime, var(--brand)); }
.ct-open h2 { margin: 0 0 12px; font: 500 clamp(28px, 3vw, 38px)/1.06 var(--display); letter-spacing: -.05em; text-wrap: balance; }
.ct-open-l > p { margin: 0; max-width: 50ch; color: var(--text-2); font-size: 15.5px; line-height: 1.62; }
.ct-act { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 16px; margin-top: 24px; }
.ct-big { height: 48px; padding: 0 24px; font-size: 15px; }
.ct-big :deep(.icon) { width: 16px; height: 16px; }
.ct-quick { display: grid; gap: 10px; margin-top: 32px; padding: 22px; border-radius: 22px; border: 1px solid var(--border); background: var(--surface-2); }
.ct-quick h3 { margin: 0; font: 600 15px var(--font); }
.ct-quick > p { margin: 0 0 4px; max-width: 54ch; color: var(--text-2); font-size: 13.5px; line-height: 1.55; }
.ct-quick input, .ct-quick textarea { width: 100%; padding: 11px 14px; border-radius: 14px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--text); font: 14px/1.5 var(--font); }
.ct-quick input { font-family: var(--mono); font-size: 13px; }
.ct-quick textarea { resize: vertical; min-height: 76px; }
.ct-quick .ct-act { margin-top: 4px; }
.ct-open-r { display: grid; gap: 22px; align-content: start; }
.ct-demo { position: relative; display: grid; gap: 10px; padding: 26px 24px 22px; border-radius: 24px; border: 1px solid var(--border); background:
  radial-gradient(120% 90% at 85% 0%, color-mix(in srgb, var(--brand) 14%, transparent), transparent 60%), var(--surface-2); overflow: hidden; }
.ct-demo-b { justify-self: start; display: grid; gap: 4px; max-width: 78%; padding: 10px 14px; border-radius: 18px 18px 18px 6px; background: var(--surface); border: 1px solid var(--border); font-size: 14px; }
.ct-demo-b.mine { justify-self: end; border-radius: 18px 18px 6px 18px; background: color-mix(in srgb, var(--brand) 22%, var(--surface)); border-color: color-mix(in srgb, var(--brand) 30%, transparent); }
.ct-demo-b small { display: inline-flex; align-items: center; gap: 4px; justify-self: end; color: var(--text-3); font: 500 11px var(--mono); }
.ct-demo-b small :deep(.icon) { width: 11px; height: 11px; }
.ct-demo-seal { display: inline-flex; align-items: center; gap: 8px; justify-self: center; margin-top: 6px; padding: 6px 12px; border-radius: 999px; border: 1px dashed var(--border-strong); color: var(--text-3); font: 500 11.5px var(--mono); }
.ct-demo-seal :deep(.icon) { width: 12px; height: 12px; color: var(--lime, var(--brand)); }
.ct-facts { display: grid; margin: 0; align-content: start; }
.ct-facts > div { padding: 14px 0; border-top: 1px solid var(--border); }
.ct-facts > div:last-child { border-bottom: 1px solid var(--border); }
.ct-facts dt { font: 600 14px var(--font); margin-bottom: 4px; }
.ct-facts dd { margin: 0; color: var(--text-2); font-size: 13.5px; line-height: 1.55; }

/* ---------- shared bits ---------- */
.ct-sr { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.ct-ask { display: inline-flex; align-items: center; gap: 8px; margin: 0; color: var(--text-2); font-size: 13.5px; }
.ct-spin { flex: none; width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--border-strong); border-top-color: var(--lime, var(--brand)); animation: ct-spin .8s linear infinite; }
@keyframes ct-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .ct-spin { animation: none; } }
.ct-ok { margin: 0; color: var(--ok); font-size: 13.5px; font-weight: 600; }
.ct-err { margin: 12px 0 0; color: var(--bad); font-size: 13.5px; line-height: 1.5; }
.ct-box { padding: 10px 14px; border-radius: 14px; background: var(--bad-soft); }
.ct-box p { margin: 0 0 10px; }
.ct-how { margin: 0; color: var(--text-3); font-size: 12.5px; line-height: 1.5; }
.ct-how.block { color: var(--warn); }
input:focus-visible, textarea:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }

/* avatars: a tone from the address, the initials of the saved name (or two characters of the address) */
.ct-av { flex: none; display: inline-grid; place-items: center; width: 42px; height: 42px; border-radius: 50%; font: 600 13.5px/1 var(--font); letter-spacing: .02em; color: #072e2b; font-style: normal; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .18); }
.ct-av.sq { border-radius: 14px; }
.ct-av.md { width: 40px; height: 40px; }
.ct-av.xs { width: 24px; height: 24px; font-size: 9.5px; }
.ct-av.sq.xs { border-radius: 8px; }
.av0 { background: linear-gradient(145deg, #d3f5e3, #9fd9bd); }
.av1 { background: linear-gradient(145deg, #f0e3c2, #d9c08a); }
.av2 { background: linear-gradient(145deg, #bfe3dc, #7fbfb3); }
.av3 { background: linear-gradient(145deg, #e3ecd9, #b9c9b2); }
.av4 { background: linear-gradient(145deg, #cfe8b0, #a6cf78); }
.av5 { background: linear-gradient(145deg, #d6e2ec, #a9bccb); }

/* ---------- the messenger ---------- */
.ct-app { display: grid; grid-template-columns: 340px minmax(0, 1fr); height: clamp(540px, calc(100dvh - 222px), 900px); overflow: hidden; padding: 0; }
.ct-side { display: flex; flex-direction: column; min-width: 0; min-height: 0; border-right: 1px solid var(--border); background: color-mix(in srgb, var(--surface-2) 70%, transparent); }
.ct-side-top { padding: 16px 16px 4px; }
.ct-tabs { display: flex; padding: 4px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); }
.ct-tabs button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 36px; border: 0; border-radius: 999px; background: none; color: var(--text-2); font: 600 13.5px var(--font); cursor: pointer; transition: background .2s, color .2s; }
.ct-tabs button:hover { color: var(--text); }
.ct-tabs button.on { background: var(--chip-on); color: var(--chip-on-fg); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .06); }
.ct-tabs small { min-width: 20px; padding: 1px 6px; border-radius: 999px; background: var(--surface-2); color: var(--text-3); font: 600 10.5px/1.5 var(--mono); }
.ct-new { padding: 12px 16px; }
.ct-new label { display: block; margin-bottom: 8px; color: var(--text-3); font: 600 11px var(--font); letter-spacing: .12em; text-transform: uppercase; }
.ct-row { display: flex; gap: 8px; }
.ct-row input { flex: 1; min-width: 0; height: 40px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--text); font-size: 12.5px; }
.ct-row .btn { height: 40px; flex: none; }
.ct-row .btn :deep(.icon) { width: 14px; height: 14px; }
.ct-contacts { display: flex; gap: 6px; margin: 12px -16px 0; padding: 0 16px 2px; overflow-x: auto; scrollbar-width: none; }
.ct-contacts::-webkit-scrollbar { display: none; }
.ct-contacts button { flex: none; display: inline-flex; align-items: center; gap: 7px; height: 34px; padding: 0 12px 0 5px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); font: 500 12.5px var(--font); cursor: pointer; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-contacts button:hover, .ct-contacts button.on { border-color: var(--border-strong); background: var(--chip-on); }
.ct-list { list-style: none; margin: 0; padding: 4px 8px 8px; overflow-y: auto; flex: 1; min-height: 0; }
.ct-list button { display: flex; align-items: center; gap: 12px; width: 100%; padding: 11px 10px; border: 0; border-radius: 18px; background: none; color: var(--text); text-align: left; cursor: pointer; transition: background .15s; }
.ct-list button:hover { background: var(--surface-2); }
.ct-list button.on { background: var(--chip-on); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .05); }
.ct-li { display: grid; gap: 3px; min-width: 0; flex: 1; }
.ct-li-top { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.ct-who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 600; }
.ct-who.mono { font: 500 12.5px var(--mono); }
.ct-time { flex: none; color: var(--text-3); font: 500 11px var(--mono); }
.ct-prev { display: flex; align-items: center; gap: 5px; min-width: 0; color: var(--text-2); font-size: 13px; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-prev { display: block; }
.ct-prev :deep(.icon.ct-prev-lock) { width: 12px; height: 12px; margin: -2px 5px 0 0; vertical-align: middle; color: var(--brand); }
.ct-meta { display: flex; align-items: center; gap: 5px; color: var(--text-3); font: 500 11px var(--mono); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ct-meta :deep(.icon) { width: 12px; height: 12px; flex: none; }
.ct-empty { margin: 0; padding: 24px 18px; color: var(--text-3); font-size: 14px; line-height: 1.5; }
.ct-empty-box { display: grid; justify-items: center; gap: 10px; margin: auto; padding: 40px 24px; text-align: center; }
.ct-empty-box :deep(.icon) { width: 22px; height: 22px; color: var(--text-3); }
.ct-empty-box p { margin: 0; max-width: 28ch; }
.ct-older { margin: 4px 16px 16px; justify-content: center; }

/* groups: two quiet tools, the forms fold out */
.ct-gtools { display: flex; gap: 6px; padding: 12px 16px 4px; }
.ct-tool { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--border); background: none; color: var(--text-2); font: 600 12.5px var(--font); cursor: pointer; white-space: nowrap; }
.ct-tool:hover, .ct-tool.on { color: var(--text); border-color: var(--border-strong); background: var(--surface-2); }
.ct-tool :deep(.icon) { width: 13px; height: 13px; }
.ct-plus { font: 500 16px/1 var(--font); margin-top: -2px; }
.ct-gnew { display: grid; gap: 10px; margin: 8px 16px 4px; padding: 16px; border-radius: 20px; border: 1px solid var(--border); background: var(--surface-2); }
.ct-gnew label, .ct-follow label { margin-bottom: 0; }
.ct-follow label { margin-bottom: 8px; }
.ct-gnew input, .ct-gnew textarea, .ct-gadd textarea { width: 100%; padding: 9px 12px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--text); font-size: 13px; }
.ct-gnew textarea, .ct-gadd textarea { resize: vertical; min-height: 64px; font-family: var(--mono); font-size: 12.5px; }
.ct-gnew .ct-seg { justify-self: start; }
.ct-gnew .btn.primary { justify-self: start; }
.ct-pad { margin: 0; padding: 10px 16px 0; }
.ct-ask-card { margin: 8px 16px 0; padding: 14px 16px; border-radius: 18px; border: 1px solid var(--border-strong); background: var(--surface-2); }
.ct-ask-card .ct-act { margin-top: 10px; }

/* ---------- the open conversation ---------- */
.ct-main { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.ct-head { display: flex; align-items: center; gap: 12px; min-height: 72px; padding: 12px 22px; border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--surface-2) 40%, transparent); }
.ct-head-t { display: grid; gap: 2px; min-width: 0; flex: 1; }
.ct-head-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; min-width: 0; }
.ct-head a { color: var(--text-2); font-size: 12.5px; text-decoration: none; }
.ct-head a:only-child, .ct-head-t > .ct-head-sub:first-child a { color: var(--text); font-size: 13.5px; font-weight: 600; }
.ct-head a:hover { color: var(--brand); }
.ct-name { font-size: 16px; font-weight: 600; letter-spacing: -.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-state { display: inline-flex; align-items: center; gap: 6px; color: var(--text-3); font-size: 12px; min-width: 0; }
.ct-state :deep(.icon) { width: 12px; height: 12px; flex: none; }
.ct-state i { width: 6px; height: 6px; border-radius: 50%; background: var(--text-3); }
.ct-state.ok { color: var(--text-2); }
.ct-state.ok i { background: var(--lime, var(--ok)); }
.ct-state.wait i { background: var(--warn); }
.ct-save { margin-left: auto; flex-shrink: 0; }
.ct-save.on { background: var(--chip-on); }
.ct-save :deep(.icon) { width: 13px; height: 13px; }
.ct-namef { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.ct-namef input { flex: 1 1 180px; min-width: 0; height: 34px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--text); font-size: 13.5px; }
.ct-back { display: none; }

.ct-thread { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 6px; padding: 18px 24px 22px; overflow-y: auto; overscroll-behavior: contain; scroll-behavior: smooth;
  background-image: radial-gradient(circle at 1px 1px, var(--border) 1px, transparent 1.4px); background-size: 22px 22px; }
.ct-day { display: flex; justify-content: center; margin: 12px 0 8px; }
.ct-day span { padding: 4px 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); color: var(--text-3); font: 500 11px var(--mono); letter-spacing: .04em; text-transform: uppercase; }
.ct-line { display: flex; align-items: flex-end; gap: 8px; max-width: min(82%, 620px); }
.ct-line.mine { align-self: flex-end; flex-direction: row-reverse; }
.ct-msg { min-width: 0; padding: 10px 14px 8px; border-radius: 20px 20px 20px 6px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 1px 0 rgba(0, 0, 0, .12); }
.ct-msg.mine { border-radius: 20px 20px 6px 20px; background: color-mix(in srgb, var(--brand) 20%, var(--surface)); border-color: color-mix(in srgb, var(--brand) 28%, transparent); }
.ct-msg.open { border-style: dashed; }
.ct-msg.warn { border-color: color-mix(in srgb, var(--bad) 55%, transparent); }
.ct-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14.5px; line-height: 1.5; }
.ct-from { margin: 0 0 3px; color: var(--brand); font: 600 12px var(--font); }
.ct-from.mono { font-family: var(--mono); font-weight: 500; }
.ct-quote { margin: 0 0 8px; padding: 6px 10px; border-radius: 10px; border-left: 2px solid var(--brand); background: color-mix(in srgb, var(--text) 5%, transparent); color: var(--text-2); font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; }
.ct-paid { display: flex; align-items: center; gap: 6px; margin: 0 0 6px; color: var(--ok); font: 600 12.5px var(--font); }
.ct-paid.note { color: var(--text-2); font-weight: 500; }
.ct-paid :deep(.icon) { width: 14px; height: 14px; flex: none; }
.ct-warn { margin: 8px 0 0; color: var(--bad); font-size: 12.5px; line-height: 1.45; }
.ct-msg footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 2px 10px; margin-top: 6px; color: var(--text-3); font: 500 11px var(--mono); }
.ct-msg footer :deep(.icon) { width: 11px; height: 11px; }
.ct-msg footer a { color: inherit; text-decoration: none; padding: 8px 0; margin: -8px 0; }
.ct-msg footer a:hover { color: var(--brand); }
.ct-tag { display: inline-flex; align-items: center; gap: 4px; color: var(--text-2); }
.ct-tag.wait { color: var(--warn); }
.ct-again { margin: 4px 0 0; color: var(--text-3); font-size: 12px; }
.ct-center { align-self: center; text-align: center; }
.ct-reply { flex: none; align-self: center; padding: 8px 6px; border: 0; background: none; color: var(--text-3); font: 600 11.5px var(--font); cursor: pointer; opacity: 0; transition: opacity .15s, color .15s; }
.ct-line:hover .ct-reply, .ct-reply:focus-visible { opacity: 1; }
.ct-reply:hover { color: var(--brand); }
@media (hover: none) { .ct-reply { opacity: .8; } }

.ct-pick { display: grid; place-content: center; justify-items: center; gap: 10px; height: 100%; padding: 32px; text-align: center; color: var(--text-3); font-size: 13.5px;
  background-image: radial-gradient(circle at 1px 1px, var(--border) 1px, transparent 1.4px); background-size: 22px 22px; }
.ct-pick b { color: var(--text); font: 500 20px/1.25 var(--display); letter-spacing: -.03em; max-width: 22ch; }
.ct-pick-ic { display: grid; place-items: center; width: 56px; height: 56px; margin-bottom: 6px; border-radius: 18px; border: 1px solid var(--border-strong); background: var(--surface); }
.ct-pick-ic :deep(.icon) { width: 22px; height: 22px; color: var(--brand); }

/* group members */
.ct-gpanel { display: grid; gap: 12px; padding: 16px 22px; border-bottom: 1px solid var(--border); background: var(--surface-2); max-height: 44%; overflow-y: auto; }
.ct-glink { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; color: var(--text-3); font-size: 12px; text-transform: uppercase; letter-spacing: .1em; }
.ct-glink code { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; padding: 6px 10px; border-radius: 10px; background: var(--bg); font-size: 11.5px; color: var(--text); text-transform: none; letter-spacing: 0; }
.ct-glink .btn { text-transform: none; letter-spacing: 0; }
.ct-gmem { list-style: none; display: grid; gap: 2px; margin: 0; padding: 0; }
.ct-gmem li { display: flex; align-items: center; gap: 10px; min-height: 38px; font-size: 13px; }
.ct-gmem-n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-gmem-n.mono { font-family: var(--mono); font-size: 12px; }
.ct-gmem small { flex: none; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--text-3); font: 600 10px var(--font); text-transform: uppercase; letter-spacing: .08em; }
.ct-gmem small.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 40%, transparent); }
.ct-gmem .ct-reply { opacity: 1; }
.ct-gmem .ct-reply, .ct-gmem .btn { margin: 0 0 0 auto; }
.ct-gadd { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: end; }
.ct-gpanel .ct-act { margin-top: 0; }
.ct-gpanel .ct-act:empty { display: none; }

/* the composer: stays at the foot of the conversation */
.ct-compose { display: grid; gap: 8px; padding: 12px 20px 16px; border-top: 1px solid var(--border); background: color-mix(in srgb, var(--surface-2) 40%, transparent); }
.ct-ro { padding-block: 16px; }
.ct-box-in { display: grid; border-radius: 22px; border: 1px solid var(--border-strong); background: var(--bg); transition: border-color .2s, box-shadow .2s; }
.ct-box-in:focus-within { border-color: color-mix(in srgb, var(--brand) 60%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 14%, transparent); }
.ct-box-in.pub { border-style: dashed; }
.ct-box-in textarea { width: 100%; min-height: 56px; max-height: 200px; resize: none; padding: 14px 16px 6px; border: 0; background: none; color: var(--text); font: 14.5px/1.5 var(--font); field-sizing: content; }
.ct-box-in textarea:focus-visible { outline: 0; }
.ct-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 6px 8px 8px 10px; }
.ct-chip { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 999px; background: var(--surface-2); color: var(--text-2); font: 600 12px var(--font); }
.ct-chip :deep(.icon) { width: 13px; height: 13px; }
.ct-send { margin-left: 0; height: 40px; padding: 0 18px; border-radius: 999px; }
.ct-send :deep(.icon) { width: 15px; height: 15px; }
.ct-nokey { margin: 0; padding: 10px 14px; border-radius: 14px; border: 1px solid color-mix(in srgb, var(--warn) 30%, transparent); background: var(--warn-soft); color: var(--text); font-size: 13px; line-height: 1.5; }
.ct-replying { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 8px 8px 0; padding: 6px 6px 6px 12px; border-radius: 12px; border-left: 2px solid var(--brand); background: var(--surface-2); color: var(--text-2); font-size: 12.5px; }
.ct-replying span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-replying q { color: var(--text); }
.ct-replying button { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border: 0; border-radius: 50%; background: none; color: var(--text-3); cursor: pointer; }
.ct-replying button:hover { background: var(--chip-on); color: var(--text); }
.ct-replying :deep(.icon) { width: 14px; height: 14px; }
.ct-seg { display: inline-flex; padding: 3px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); }
.ct-seg button { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border: 0; border-radius: 999px; background: none; color: var(--text-2); font: 600 12.5px var(--font); cursor: pointer; }
.ct-seg button.on { background: var(--chip-on); color: var(--chip-on-fg); }
.ct-seg :deep(.icon) { width: 13px; height: 13px; }
.ct-pay { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text-3); cursor: text; }
.ct-pay:focus-within { border-color: var(--border-strong); }
.ct-pay :deep(.icon) { width: 14px; height: 14px; flex: none; }
.ct-pay input { width: 64px; height: 30px; padding: 0; border: 0; background: none; color: var(--text); font: 13px var(--mono); }
.ct-pay input:focus-visible { outline: 0; }
.ct-pay em { font: 500 11.5px var(--mono); font-style: normal; }
.ct-count { margin-left: auto; color: var(--text-3); font: 500 11.5px var(--mono); }
.ct-count.over { color: var(--bad); }
.ct-compose > .ct-how { padding: 0 6px; }
.ct-compose > .ct-ask, .ct-compose > .ct-ok, .ct-compose > .ct-err { margin: 0; padding: 0 6px; }

/* the head of the page shrinks once the chat is open: the conversation gets the screen */
.page-head.ct-compact { padding-block: 10px 14px; }
.page-head.ct-compact :deep(h1) { margin-top: 8px; font-size: clamp(26px, 2.4vw, 32px); }
.ct-row input::placeholder { font-family: var(--font); letter-spacing: 0; }

/* ---------- phones and narrow windows ---------- */
@media (max-width: 860px) {
  .ct-open { grid-template-columns: 1fr; padding: 24px 20px; gap: 28px; }
  .ct-app { grid-template-columns: 1fr; height: calc(100dvh - 150px); min-height: 520px; }
  .ct-side { border-right: 0; }
  .ct-app.ct-in .ct-side { display: none; }
  .ct-app:not(.ct-in) .ct-main { display: none; }
  .ct-back { display: inline-flex; width: 40px; height: 40px; flex: none; margin-left: -6px; }
  .ct-head { gap: 10px; min-height: 64px; padding: 10px 14px; }
  .ct-av.md { width: 36px; height: 36px; font-size: 12.5px; }
  .ct-thread { padding: 14px 12px 16px; }
  .ct-line { max-width: 92%; }
  .ct-compose { padding: 10px 10px 12px; }
  .ct-lbl { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .ct-save { width: 40px; height: 40px; padding: 0; justify-content: center; }
  .ct-count { margin-left: 0; }
  .ct-send { margin-left: auto; }
  .page-head.ct-compact { padding-block: 10px 10px; }
  .page-head.ct-compact :deep(h1) { font-size: 24px; }
  .page-head.ct-compact :deep(h1 em) { display: none; }
  .ct-tabs button { height: 40px; }
  .ct-contacts button { height: 40px; }
  .ct-tool { height: 40px; }
  .ct-gpanel .btn.sm, .ct-gadd .btn { min-height: 40px; }
}
@media (max-width: 480px) {
  .ct-send > span { display: none; }
  .ct-send { width: 44px; height: 44px; padding: 0; justify-content: center; }
  .ct-gtools { flex-wrap: wrap; }
}
</style>
