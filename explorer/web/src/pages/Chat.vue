<script setup>
// OysBio Chat (app.oys.bio/chat): messages locked on this device for one receiver and kept on OysBio Chain for good
// (contracts/src/OysBioChat.sol). Two ways: a public message (plain text anyone can read, to any address, even without opening
// Chat) and a private one (locked for the receiver and the sender: through the relay the chain shows neither side; with coins it
// goes from the wallet and shows both addresses, never the text; to an address without a chat key it waits, locked for the
// sender, until they have one). The chat keys come from one signature of a fixed text and stay in this tab; the server never sees
// a key or a text (lib/chat-client.js).
// Around it a full chat app: pinned, archived and muted chats, read marks, search and filters, menus, replies, an info panel, and
// messages on their way drawn with their true state (sending, on the chain, not sent). All of that is kept in this browser only
// (lib/chat-view.js), never on the chain.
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
import * as cv from '../lib/chat-view.js';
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
// control, bidi and zero-width characters out, the same set as group names
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, 40);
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
// the warnings of a typed name (another held name that looks almost the same and points elsewhere, or a holder that changed in
// the last 90 days; chat.resolveChatName -> warn). Shown in the conversation header; a public message or a group change to such a
// name goes out only on a second press, after the warning was shown.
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
// name ("yourname"), which only counts when the chain gives its address. -> the address in lower case, or a plain-language error.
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

// ---- the list and the thread as the user arranges them (lib/chat-view.js): pins, archive, mute, read marks, hidden chats
// and messages. Kept in this browser only, apart for every wallet; the messages stay on the chain whatever is hidden here.
const store = () => { try { return localStorage; } catch { return null; } };
const view = ref(cv.readView(store(), wallet.account));
const viewNote = ref('');
function setView(next) {
  view.value = next;
  if (!cv.saveView(store(), wallet.account, next)) viewNote.value = 'This browser does not keep data for this site: pins, read marks and hidden chats last for this visit only.';
}
const query = ref('');
const filter = ref('all'); // all | unread | private | public
const inArchive = ref(false);
const newOpen = ref(false);
const info = ref(false); // the info panel of the open one-to-one chat (a group uses gMembers)
const toast = ref(null);
let toastTimer;
function say(t, undo = null) {
  toast.value = { text: t, undo };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.value = null; }, undo ? 6000 : 3500);
}
async function copyText(s, done = 'Copied.') {
  try {
    await navigator.clipboard.writeText(s);
    say(done);
  } catch {
    say('This browser did not allow copying here. Select the text by hand.');
  }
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
const gReplyTo = ref(null);
const followDraft = ref('');
// a group link in the address of the page (?group=): read only when the user says so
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
  gReplyTo.value = null;
  toBottom();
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
      // the link is kept only for a group that its admin made public; a private group I am in shows by its invite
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
// a group message is drawn in the thread at once, with its true state; the relay's answer read back shows it as written
async function sendGroup() {
  const G = group.value;
  if (!G || !gText.value.trim() || gBytes.value > MAX_TEXT || gBusy.value) return;
  gErr.value = '';
  gOk.value = '';
  const job = { lid: ++jobs, kind: 'group', g: G.g, text: gText.value, re: gReplyTo.value ? gReplyTo.value.id : null, at: Math.floor(Date.now() / 1000), state: 'sending', tx: null, block: null, err: '' };
  gText.value = '';
  gReplyTo.value = null;
  pending.value = [...pending.value, job];
  toBottom();
  await runGroupJob(job);
}
async function runGroupJob(job) {
  patchJob(job.lid, { state: 'sending', err: '' });
  gErr.value = '';
  gBusy.value = 'Locking the message on this device…';
  try {
    await chat.sendGroupText({ keys: keys.value, me: me.value, g: job.g, text: job.text, re: job.re, onStep: gStep });
    dropJob(job.lid);
    bumpGroups();
    toBottom();
  } catch (e) {
    patchJob(job.lid, { state: 'failed', err: groupError(e) });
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
      // two changes made at once; one new key for the winning list less everyone either change removed
      await chat.rekeyGroup({ keys: keys.value, me: me.value, g: G.g, onStep: gStep });
      gOk.value = 'The group has one new key again.';
    } else {
      await chat.leaveGroup({ keys: keys.value, me: me.value, g: G.g, onStep: gStep });
      // leaving is a word to the admin; the key changes only when the admin removes them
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
// the same where the words stand without their warning: a quote, a reply, copied text
const saidBy = (m) => senderOf(m) + (m.check === 'ok' ? '' : ' (sender not proved)');
const gPreview = (G) => (G.conflict ? 'The members were changed twice at once' : G.unfinished ? 'The last change of members did not finish' : G.last ? `${senderOf(G.last)}: ${G.last.text.length > 60 ? G.last.text.slice(0, 60) + '…' : G.last.text}` : G.out ? 'You are no longer a member' : 'No messages yet');
const threadEl = ref(null);
const symbol = computed(() => (isTestnet() ? 'tOYS' : 'OYS'));
const netName = computed(() => (isTestnet() ? 'OysBio Testnet' : 'OysBio Mainnet'));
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
const fullTime = (s) => new Date(s * 1000).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const preview = (m) => (m.check !== 'ok' ? 'Message with an unproved sender' : (m.from === me.value ? 'You: ' : '') + (m.text.length > 70 ? m.text.slice(0, 70) + '…' : m.text));
const paid = (m) => (m.value && m.value !== '0' ? formatEther(BigInt(m.value)) : null);
// the amount a private-transfer note names (the sender's word only), or null when it is missing or not a plain amount
const noted = (m) => {
  const x = m.kind === 'private-transfer' && m.x && typeof m.x === 'object' ? m.x : null;
  if (!x || !/^\d{1,30}(\.\d{1,18})?$/.test(String(x.amount)) || !/^[A-Za-z]{1,10}$/.test(String(x.symbol))) return null;
  return `${x.amount} ${x.symbol}`;
};
// look only: avatars, short times, day breaks, folded group forms; no data is read or sent here
const gNewOpen = ref(false);
const gFollowOpen = ref(false);
const avatarTone = (a) => `av${cv.toneOf(a)}`;
const nameTone = (a) => `t${cv.toneOf(a)}`;
const initials = (name, addr) => {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (w.length) return ((w[0][0] || '') + (w[1] ? w[1][0] : w[0][1] || '')).toUpperCase();
  return String(addr || '').slice(2, 4).toUpperCase();
};
const clock = (s) => new Date(s * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const shortTime = (s) => {
  const d = new Date(s * 1000);
  const t = new Date();
  if (t.toDateString() === d.toDateString()) return clock(s);
  const y = new Date(t);
  y.setDate(t.getDate() - 1);
  if (y.toDateString() === d.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
const WARN = {
  unsigned: 'The signature inside does not fit the key this sender published. Do not trust who it says it is from.',
  copied: 'Copied: the account that put it on the chain is not the one named inside.',
  network: 'Copied from another network: it was written there and posted here again.',
};
// what each kind of message promises, in the words of the gate and the composer
const KIND = {
  public: { tag: 'Public', icon: 'globe', says: 'Plain text from a wallet: anyone can read it on the chain, with both addresses, for good.' },
  private: { tag: 'Private', icon: 'lock', says: 'Locked on the sender’s device for the two of you. The relay put it on the chain with others: the chain shows neither address.' },
  locked: { tag: 'Locked', icon: 'lock', says: 'Locked on the sender’s device for the two of you, and sent from a wallet: the chain shows both addresses, never the text.' },
  waiting: { tag: 'Waiting for them to open Chat', icon: 'hourglass', says: 'Locked for its sender only until the receiver opens OysBio Chat; then it is handed to them, locked for both.' },
  note: { tag: 'Private transfer note', icon: 'shield', says: 'The note of a private transfer. The amount in it is the sender’s own word: a private transfer cannot be looked up on the explorer.' },
  gpriv: { tag: 'Group key', icon: 'lock', says: 'Locked with the group key: only members can read it. The relay put it on the chain: the chain shows no member.' },
  gpub: { tag: 'Public group', icon: 'globe', says: 'A public group: anyone with the group link can read it. Only members can write.' },
};

// ---- the rows of the list: chats and groups, sorted and filtered as the user arranged them ----
const byPeer = computed(() => {
  const out = new Map();
  for (const m of list.value) {
    const a = m.from === me.value ? m.to : m.from;
    const l = out.get(a);
    if (l) l.push(m);
    else out.set(a, [m]);
  }
  return out;
});
const chatRows = computed(() => convs.value.map((c) => {
  const id = cv.dmId(c.address);
  const all = byPeer.value.get(c.address) || [];
  return { id, address: c.address, last: c.last, unread: cv.unreadCount(view.value, id, all.filter((m) => m.check === 'ok'), me.value), priv: all.some((m) => !m.public), pub: all.some((m) => m.public), hay: `${whoOf(c.address)} ${c.address} ${all.map((m) => m.text || '').join(' ')}` };
}));
const groupTop = (G) => {
  const b = Number.isFinite(G.lastBlock) ? G.lastBlock : G.last && Number.isFinite(G.last.block) ? G.last.block : 0;
  return { block: b, log: (G.last && G.last.log) || 0 };
};
const groupRows = computed(() => groupList.value.map((G) => {
  const id = cv.groupChatId(G.g);
  return { id, G, last: groupTop(G), unread: cv.unreadCount(view.value, id, G.messages, me.value), priv: !G.pub, pub: !!G.pub, hay: `${G.name} ${G.messages.map((m) => m.text || '').join(' ')}` };
}));
const shownChats = computed(() => cv.sortChats(cv.filterChats(chatRows.value, view.value, { filter: filter.value, query: query.value, archived: inArchive.value }), view.value));
const shownGroups = computed(() => cv.sortChats(cv.filterChats(groupRows.value, view.value, { filter: filter.value, query: query.value, archived: inArchive.value }), view.value));
const tabRows = computed(() => (tab.value === 'groups' ? groupRows.value : chatRows.value));
const archivedRows = computed(() => cv.filterChats(tabRows.value, view.value, { archived: true }));
const archivedUnread = computed(() => archivedRows.value.filter((r) => r.unread > 0 || cv.isMarkedUnread(view.value, r.id)).length);
const hiddenCount = computed(() => tabRows.value.filter((r) => cv.isHidden(view.value, r.id, r.last ? r.last.block : 0)).length);
const unreadDm = computed(() => cv.unreadChats(chatRows.value, view.value));
const unreadGroups = computed(() => cv.unreadChats(groupRows.value, view.value));
const isUnread = (r) => r.unread > 0 || cv.isMarkedUnread(view.value, r.id);
const pinned = (id) => cv.isPinned(view.value, id);
const muted = (id) => cv.isMuted(view.value, id);
const archived = (id) => cv.isArchived(view.value, id);
// typed into the search: an address or a name with no chat yet can start one from there
const searchStarts = computed(() => {
  const q = query.value.trim();
  return tab.value === 'chats' && !inArchive.value && !shownChats.value.length && (isAddress(q) || !!chat.chatName(q)) ? q : '';
});
function startFromSearch() {
  draftTo.value = searchStarts.value;
  query.value = '';
  newOpen.value = true;
  startNew();
}
const chatFormOpen = computed(() => newOpen.value || !convs.value.length || !!toErr.value);
function toggleNew() {
  if (tab.value === 'groups') { gNewOpen.value = !gNewOpen.value; gFollowOpen.value = false; return; }
  newOpen.value = !newOpen.value;
  if (newOpen.value) nextTick(() => { const el = document.getElementById('ct-to'); if (el) el.focus(); });
}
watch(tab, () => { inArchive.value = false; });

// ---- the open chat: hidden messages, read marks, the jump to the newest message ----
const hid = computed(() => new Set(view.value.hideMsg));
const shownThread = computed(() => thread.value.filter((m) => !hid.value.has(m.id)));
const shownGroupThread = computed(() => (group.value ? group.value.messages.filter((m) => !hid.value.has(m.id)) : []));
const threadDays = computed(() => cv.byDay(shownThread.value));
const groupDays = computed(() => cv.byDay(shownGroupThread.value));
const gById = computed(() => new Map(group.value ? group.value.messages.map((m) => [m.id, m]) : []));
const hiddenHere = computed(() => (group.value ? group.value.messages.length - shownGroupThread.value.length : thread.value.length - shownThread.value.length));
const openId = computed(() => (gsel.value ? cv.groupChatId(gsel.value) : sel.value ? cv.dmId(sel.value) : null));
const openTop = computed(() => (group.value ? group.value.messages : thread.value).reduce((b, m) => Math.max(b, Number(m.block) || 0), 0));
const atBottom = ref(true);
const newBelow = ref(0);
function onScroll(e) {
  const el = e.target;
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  if (atBottom.value) newBelow.value = 0;
}
// at once when a conversation opens or a message arrives; smoothly only from the jump button (and never with reduced motion)
const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
function toBottom(e) {
  const smooth = !!(e && e.type === 'click') && !calm();
  nextTick(() => {
    const el = gsel.value ? gThreadEl.value : threadEl.value;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    atBottom.value = true;
    newBelow.value = 0;
  });
}
function markOpenRead() {
  if (!openId.value || document.hidden || !atBottom.value) return;
  const next = cv.markRead(view.value, openId.value, openTop.value);
  if (next !== view.value) setView(next);
}
watch([openId, openTop, atBottom], markOpenRead);
const onVisible = () => { if (!document.hidden) markOpenRead(); };
// the newest message stays in view when the thread's box changes size (a note above it, a taller composer, the phone keyboard)
let sizer = null;
const stick = () => { const el = gsel.value ? gThreadEl.value : threadEl.value; if (el && atBottom.value) el.scrollTop = el.scrollHeight; };
watch([threadEl, gThreadEl], ([a, b]) => {
  if (typeof ResizeObserver !== 'function') return;
  if (!sizer) sizer = new ResizeObserver(stick);
  sizer.disconnect();
  for (const el of [a, b]) if (el) sizer.observe(el);
});
const flash = ref('');
function jumpTo(id) {
  const el = document.querySelector(`[data-mid="${CSS.escape(id)}"]`);
  if (!el) { say('That message is not loaded, or it is hidden on this device.'); return; }
  el.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
  flash.value = id;
  setTimeout(() => { if (flash.value === id) flash.value = ''; }, 1600);
}

// ---- messages on their way: drawn in the thread at once with their true state; the chain's copy replaces them ----
const pending = ref([]);
let jobs = 0;
const patchJob = (lid, p) => { pending.value = pending.value.map((j) => (j.lid === lid ? { ...j, ...p } : j)); };
const dropJob = (lid) => { pending.value = pending.value.filter((j) => j.lid !== lid); };
const pendingDm = computed(() => (sel.value ? cv.settled(pending.value.filter((j) => j.kind === 'dm' && j.to === sel.value), thread.value) : []));
const pendingGroup = computed(() => (gsel.value ? pending.value.filter((j) => j.kind === 'group' && j.g === gsel.value) : []));
const jobKind = (j) => (j.kind === 'group' ? (group.value && group.value.pub ? 'gpub' : 'gpriv') : j.mode === 'public' ? 'public' : j.key === null ? 'waiting' : j.wei > 0n || !relayReady.value ? 'locked' : 'private');
function editJob(j) {
  dropJob(j.lid);
  if (j.kind === 'group') {
    gText.value = j.text;
    gReplyTo.value = (j.re && gById.value.get(j.re)) || null;
    nextTick(() => focusComposer('group'));
    return;
  }
  text.value = j.text;
  mode.value = j.mode;
  pay.value = j.wei > 0n ? formatEther(j.wei) : '';
  replyTo.value = (j.re && byId.value.get(j.re)) || null;
  sendErr.value = '';
  nextTick(() => focusComposer('dm'));
}
function retryJob(j) {
  if (j.kind === 'group') { if (!gBusy.value) runGroupJob(j); return; }
  if (!sending.value) runJob(j);
}
function focusComposer(where) {
  const el = document.querySelector(where === 'group' ? '[data-test=group-text]' : '[data-test=chat-text]');
  if (el) el.focus();
}

// ---- selecting messages: copy or hide several at once ----
const selecting = ref(false);
const picked = ref([]);
const openMsgs = computed(() => (group.value ? group.value.messages : thread.value));
const pickedMsgs = computed(() => openMsgs.value.filter((m) => picked.value.includes(m.id)));
function startSelect(m) {
  selecting.value = true;
  picked.value = m ? [m.id] : [];
}
function endSelect() {
  selecting.value = false;
  picked.value = [];
}
function togglePick(m) {
  picked.value = picked.value.includes(m.id) ? picked.value.filter((x) => x !== m.id) : [...picked.value, m.id];
}
function copyPicked() {
  copyText(cv.selectionText(pickedMsgs.value, saidBy), `${pickedMsgs.value.length} message${pickedMsgs.value.length === 1 ? '' : 's'} copied.`);
  endSelect();
}
function hideMsgs(ids) {
  setView(cv.hideMessages(view.value, ids));
  say(`${ids.length === 1 ? 'Message' : `${ids.length} messages`} hidden on this device only. ${ids.length === 1 ? 'It stays' : 'They stay'} on the chain.`, () => setView(cv.showMessages(view.value, ids)));
}
function hidePicked() {
  hideMsgs(picked.value);
  endSelect();
}
function showHiddenHere() {
  setView(cv.showMessages(view.value, openMsgs.value.map((m) => m.id)));
}

// ---- chat actions: pin, archive, mute, read marks, hide (this browser only) ----
function togglePin(id) {
  const r = cv.setPin(view.value, id, !pinned(id));
  if (r.err) { say(r.err); return; }
  setView(r.view);
}
function toggleArchive(id) {
  const on = !archived(id);
  setView(cv.setArchived(view.value, id, on));
  if (on) say('Chat archived. It stays in Archived, also when new messages come.', () => setView(cv.setArchived(view.value, id, false)));
}
function toggleMute(id) {
  setView(cv.setMuted(view.value, id, !muted(id)));
}
const rowOf = (id) => [...chatRows.value, ...groupRows.value].find((r) => r.id === id) || null;
function markReadRow(r) {
  setView(cv.markRead(view.value, r.id, r.last ? r.last.block : 0));
}
function markUnreadId(id) {
  setView(cv.markUnread(view.value, id));
  // the open chat would count as read again at once: it closes
  if (openId.value === id) { sel.value = null; gsel.value = null; }
}
function markAllRead() {
  let v = view.value;
  for (const r of tabRows.value) if (isUnread(r)) v = cv.markRead(v, r.id, r.last ? r.last.block : 0);
  setView(v);
}
function hideRow(r) {
  const wasPinned = pinned(r.id);
  setView(cv.hideChat(view.value, r.id, r.last ? r.last.block : 0));
  if (openId.value === r.id) { sel.value = null; gsel.value = null; }
  say('Chat hidden on this device only. Its messages stay on the chain, and a new message brings it back.', () => {
    let v = cv.showChat(view.value, r.id);
    if (wasPinned) v = cv.setPin(v, r.id, true).view;
    setView(v);
  });
}
function showHidden() {
  setView(cv.showChats(view.value, tab.value === 'groups' ? 'g' : 'a'));
}
function openRow(r) {
  if (Date.now() - menuAt < 700) return; // the tap that ended a long press
  if (r.G) pickGroup(r.G.g);
  else pick(r.address);
}
function openInfo(r) {
  if (r.G) { if (gsel.value !== r.G.g) pickGroup(r.G.g); gMembers.value = true; return; }
  if (sel.value !== r.address) pick(r.address);
  nextTick(() => { info.value = true; });
}

// ---- menus: one at a time, on a long press, a right click or the ⋮ button; a sheet from the foot on phones ----
const menu = ref(null);
const menuEl = ref(null);
const menuPos = ref({ left: '0px', top: '0px' });
let menuAt = 0;
let menuBack = null;
function openMenu(e, title, items, anchor) {
  const sheet = window.matchMedia('(max-width: 600px)').matches;
  const el = anchor || (e && e.currentTarget) || null;
  const point = e && e.clientX > 0 && !anchor ? { x: e.clientX, y: e.clientY } : null;
  const r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, right: 0, top: 0, bottom: 0 };
  menuBack = document.activeElement;
  menu.value = { title, items: items.filter(Boolean), sheet };
  menuAt = Date.now();
  menuPos.value = { left: '-9999px', top: '0px' };
  nextTick(() => {
    const m = menuEl.value;
    if (!m) return;
    if (!sheet) {
      const w = m.offsetWidth;
      const h = m.offsetHeight;
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      let left = point ? point.x : r.right - w;
      let top = point ? point.y : r.bottom + 6;
      if (top + h > vh - 8) top = point ? point.y - h : r.top - h - 6;
      left = Math.max(8, Math.min(left, vw - w - 8));
      top = Math.max(8, Math.min(top, vh - h - 8));
      menuPos.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
    }
    const first = m.querySelector('.ct-mi');
    if (first) first.focus({ preventScroll: true });
  });
}
function closeMenu(refocus = true) {
  if (!menu.value) return;
  menu.value = null;
  if (refocus && menuBack && document.contains(menuBack)) menuBack.focus({ preventScroll: true });
  menuBack = null;
}
function pickItem(it) {
  closeMenu(true);
  it.act();
}
function menuKey(e) {
  const items = [...(menuEl.value ? menuEl.value.querySelectorAll('.ct-mi') : [])];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); return; }
  if (e.key === 'Tab') { e.preventDefault(); closeMenu(true); return; }
  const to = e.key === 'ArrowDown' ? (i + 1) % items.length : e.key === 'ArrowUp' ? (i - 1 + items.length) % items.length : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
  if (to >= 0 && items[to]) { e.preventDefault(); items[to].focus(); }
}
// a long press with a finger (480 ms, without moving): the same menu as a right click
let pressTimer = 0;
let pressAt = null;
function press(e, open) {
  if (e.pointerType !== 'touch') return;
  clearTimeout(pressTimer);
  pressAt = { x: e.clientX, y: e.clientY };
  const at = { clientX: e.clientX, clientY: e.clientY, currentTarget: e.currentTarget };
  pressTimer = setTimeout(() => { pressTimer = 0; if (!menu.value) open(at); }, 480);
}
function unpress(e) {
  if (!pressTimer) return;
  if (e && e.type === 'pointermove' && pressAt && Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) < 10) return;
  clearTimeout(pressTimer);
  pressTimer = 0;
}
function onCtx(e, open) {
  if (e.target.closest && e.target.closest('a')) return; // a link keeps the browser's own menu
  e.preventDefault();
  if (menu.value || Date.now() - menuAt < 700) return;
  open(e);
}
function onMsgCtx(e, open) {
  if (String(window.getSelection ? window.getSelection() : '')) return; // selected text keeps the browser's own menu (copy)
  onCtx(e, open);
}
function rowMenu(e, r, anchor) {
  const id = r.id;
  openMenu(e, r.G ? r.G.name : whoOf(r.address) || short(r.address, 6, 4), [
    { label: pinned(id) ? 'Unpin' : 'Pin to top', icon: 'pin', act: () => togglePin(id) },
    { label: archived(id) ? 'Unarchive' : 'Archive', icon: 'archive', act: () => toggleArchive(id) },
    { label: muted(id) ? 'Unmute' : 'Mute', icon: muted(id) ? 'bell' : 'bellOff', act: () => toggleMute(id) },
    isUnread(r) ? { label: 'Mark as read', icon: 'checks', act: () => markReadRow(r) } : { label: 'Mark as unread', icon: 'eye', act: () => markUnreadId(id) },
    { label: r.G ? 'Group info' : 'Contact info', icon: 'info', act: () => openInfo(r) },
    { label: 'Hide from this device', icon: 'eyeOff', bad: true, act: () => hideRow(r) },
  ], anchor);
}
function sideMenu(e) {
  const g = tab.value === 'groups';
  openMenu(e, g ? 'Groups' : 'Chats', [
    { label: g ? 'New group' : 'New chat', icon: 'plus', act: () => { if (g) { gNewOpen.value = true; gFollowOpen.value = false; } else toggleNew(); } },
    g ? { label: 'Open a group by link', icon: 'globe', act: () => { gFollowOpen.value = true; gNewOpen.value = false; } } : null,
    archivedRows.value.length && !inArchive.value ? { label: `Archived (${archivedRows.value.length})`, icon: 'archive', act: () => { inArchive.value = true; } } : null,
    tabRows.value.some(isUnread) ? { label: 'Mark all as read', icon: 'checks', act: markAllRead } : null,
    hiddenCount.value ? { label: `Show hidden ${g ? 'groups' : 'chats'} (${hiddenCount.value})`, icon: 'eye', act: showHidden } : null,
  ], e.currentTarget);
}
function headMenu(e) {
  const id = openId.value;
  const G = group.value;
  const r = rowOf(id) || { id, address: sel.value, G, last: { block: openTop.value, log: 0 } };
  openMenu(e, G ? G.name : whoOf(sel.value) || short(sel.value, 6, 4), [
    { label: G ? 'Group info' : 'Contact info', icon: 'info', act: () => { if (G) gMembers.value = true; else info.value = true; } },
    { label: 'Select messages', icon: 'check', act: () => startSelect(null) },
    { label: pinned(id) ? 'Unpin' : 'Pin to top', icon: 'pin', act: () => togglePin(id) },
    { label: muted(id) ? 'Unmute' : 'Mute', icon: muted(id) ? 'bell' : 'bellOff', act: () => toggleMute(id) },
    { label: archived(id) ? 'Unarchive' : 'Archive', icon: 'archive', act: () => toggleArchive(id) },
    { label: 'Mark as unread', icon: 'eye', act: () => markUnreadId(id) },
    G && G.pub ? { label: 'Copy group link', icon: 'copy', act: () => copyText(`${location.origin}${location.pathname}?group=${chat.groupLink(G)}`, 'Group link copied.') } : null,
    !G ? { label: 'Open in explorer', icon: 'external', href: explorerHref('/address/' + sel.value) } : null,
    { label: 'Hide from this device', icon: 'eyeOff', bad: true, act: () => hideRow(r) },
  ], e.currentTarget);
}
function msgMenu(e, m, where, anchor) {
  const canReply = where === 'group' ? !!(group.value && group.value.canWrite) : true;
  openMenu(e, 'Message', [
    canReply ? { label: 'Reply', icon: 'reply', act: () => reply(m, where) } : null,
    { label: 'Copy text', icon: 'copy', act: () => copyText(m.text) },
    { label: 'Message info', icon: 'info', act: () => { msgInfo.value = { m, where }; } },
    { label: 'Select messages', icon: 'check', act: () => startSelect(m) },
    { label: 'Hide from this device', icon: 'eyeOff', bad: true, act: () => hideMsgs([m.id]) },
  ], anchor);
}
function reply(m, where) {
  if (where === 'group') gReplyTo.value = m;
  else replyTo.value = m;
  nextTick(() => focusComposer(where));
}
function onMsgClick(m) {
  if (selecting.value) togglePick(m);
}
function onMsgKey(e, m, where) {
  if (e.target !== e.currentTarget) return;
  if (selecting.value) { e.preventDefault(); togglePick(m); return; }
  e.preventDefault();
  msgMenu(e, m, where, e.currentTarget);
}

// ---- message info: what the chain holds about one message ----
const msgInfo = ref(null);
const infoKind = computed(() => {
  const x = msgInfo.value;
  if (!x) return null;
  return KIND[x.where === 'group' ? (group.value && group.value.pub ? 'gpub' : 'gpriv') : cv.kindOf(x.m)];
});
const infoClose = ref(null);
watch(msgInfo, (v) => { if (v) nextTick(() => { if (infoClose.value) infoClose.value.focus(); }); });

// ---- the state of this browser, the wallet and the network ----
const online = ref(typeof navigator === 'undefined' || navigator.onLine !== false);
const setOnline = () => { online.value = navigator.onLine !== false; if (online.value) refresh(); };
const wrongNet = computed(() => !!(wallet.chainId && meta.value && meta.value.chainId && Number(wallet.chainId) !== Number(meta.value.chainId)));
const locked = computed(() => wallet.unlocked === false);
const relayState = computed(() => (relayReady.value ? { k: 'on', t: 'Relay ready' } : relayBusy.value ? { k: 'busy', t: 'Relay busy' } : { k: 'off', t: 'Relay away' }));
function onKey(e) {
  if (e.key !== 'Escape' || menu.value) return;
  if (msgInfo.value) { msgInfo.value = null; return; }
  if (selecting.value) { endSelect(); return; }
  if (info.value) { info.value = false; return; }
  if (gMembers.value && gsel.value) gMembers.value = false;
}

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
  const who = me.value; // another account by the time the wallet has answered: the watch below has closed the chat
  try {
    const mine = await chat.keyOf(who, { fresh: true });
    const r = await chat.openKeys(who, { published: mine.key, current: () => me.value, onAsk: (n, of) => { ask.value = of > 1 ? `Sign the fixed text in your wallet (${n} of ${of})…` : 'Sign the fixed text in your wallet…'; } });
    keys.value = r.keys;
    ask.value = '';
    if (!mine.key) stage.value = 'publish';
    else if (r.matches === false) stage.value = 'rekey';
    else await ready();
  } catch (e) {
    ask.value = '';
    stage.value = 'closed';
    err.value = e.code === 'loose' || e.code === 'moved' ? e.message : walletError(e);
  }
}

async function sendQuick() {
  const from = me.value; // the account at the click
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
    quickOk.value = await chat.sendPublic({ chat: meta.value.address, from: from || me.value, to, text: quickText.value,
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
    await chat.publishKey(meta.value.address, keys.value, (s) => { ask.value = s === 'wallet' ? 'Confirm the transaction in your wallet…' : 'Waiting for the next block…'; }, me.value);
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
  pending.value = [];
  chat.resetGroups();
  for (const l of readFollows()) { try { chat.followGroup(me.value, l); } catch { /* a broken link is skipped */ } }
  const linked = String(route.query.group || '').toLowerCase();
  linkAsk.value = /^0x[0-9a-f]{40}-[0-9a-f]{32}$/.test(linked) && !readFollows().includes(linked) ? linked : '';
  bumpGroups();
  await loadMore(true);
  loaded.value = true;
  // the first look on this device: what is on the chain by now counts as read (lib/chat-view.js setBase)
  if (!view.value.base) setView(cv.setBase(view.value, Math.max(list.value.reduce((b, m) => Math.max(b, m.block || 0), 0), Number(meta.value && meta.value.block) || 0)));
  const to = await linkedTo();
  if (g !== gen) return;
  if (to) pick(to);
  else if (!sel.value && shownChats.value.length && window.matchMedia('(min-width: 860px)').matches) pick(shownChats.value[0].address);
  // the rest of the history in the background, every page to the first one: however many messages others put on the chain,
  // nothing older is skipped and every waiting message is seen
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
  if (stage.value !== 'ready' || document.hidden || sending.value || !online.value) return;
  const top = list.value.reduce((b, m) => Math.max(b, m.block), 0);
  const fresh = await chat.readNew(me.value, keys.value, top - 1).catch(() => []);
  const before = msgs.value.size;
  const was = thread.value.length;
  merge(fresh);
  if (msgs.value.size !== before) {
    const grew = thread.value.length - was;
    if (atBottom.value) scrollDown();
    else if (grew > 0) newBelow.value += grew;
  }
  pending.value = cv.settled(pending.value, [...msgs.value.values()]);
  const gWas = group.value ? group.value.messages.length : 0;
  const gv = chat.groupsVersion();
  await chat.groupCatchUp(me.value).catch(() => 0);
  bumpGroups();
  if (gv !== chat.groupsVersion() && gThreadEl.value) {
    const grew = (group.value ? group.value.messages.length : 0) - gWas;
    if (atBottom.value) toBottom();
    else if (grew > 0) newBelow.value += grew;
  }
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
    newOpen.value = false;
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
// another chat opened: its own panel, selection and place in the thread
watch([sel, gsel], () => { info.value = false; msgInfo.value = null; endSelect(); atBottom.value = true; newBelow.value = 0; });
function scrollDown() {
  nextTick(() => { if (threadEl.value) threadEl.value.scrollTop = threadEl.value.scrollHeight; atBottom.value = true; newBelow.value = 0; });
}

// a message is drawn in the thread at once and goes out from there: sending, on the chain (with its block), or not sent (retry)
async function send() {
  if (!canSend.value) return;
  sendErr.value = '';
  sentOk.value = null;
  const job = { lid: ++jobs, kind: 'dm', to: sel.value, text: text.value, re: replyTo.value ? replyTo.value.id : null, mode: mode.value, wei: payWei.value || 0n, key: peer.value.key,
    at: Math.floor(Date.now() / 1000), state: 'sending', tx: null, block: null, err: '' };
  text.value = '';
  pay.value = '';
  replyTo.value = null;
  pending.value = [...pending.value, job];
  scrollDown();
  await runJob(job);
}
async function runJob(job) {
  sendErr.value = '';
  sentOk.value = null;
  patchJob(job.lid, { state: 'sending', err: '' });
  const { to, text: body, re } = job;
  const value = job.wei || 0n;
  const pub = job.mode === 'public';
  const waiting = !pub && job.key === null;
  const fromWallet = !pub && typeof job.key === 'string' && (value > 0n || !relayReady.value);
  const step = (s) => { sending.value = s === 'wallet' ? 'Confirm the transaction in your wallet…' : s === 'relay' ? 'Handing the sealed message to the relay…' : 'Waiting for the block…'; };
  sending.value = pub || fromWallet ? 'Opening your wallet…' : 'Locking the message on this device…';
  try {
    const r = pub ? await chat.sendPublic({ chat: meta.value.address, from: me.value, to, text: body, re, value, onStep: step })
      : waiting ? await chat.sendWaiting({ keys: keys.value, from: me.value, to, text: body, re, onStep: step })
      : fromWallet ? await chat.sendMessage({ chat: meta.value.address, keys: keys.value, from: me.value, to, text: body, re, value, onStep: step })
      : await chat.sendSealed({ keys: keys.value, from: me.value, to, text: body, re, onStep: step });
    patchJob(job.lid, { state: 'sent', tx: r.hash || null, block: r.block });
    sentOk.value = r;
    sending.value = '';
    await refresh();
    scrollDown();
  } catch (e) {
    sending.value = '';
    let why;
    if (e.code === 'busy') {
      relayBusy.value = true;
      clearTimeout(busyTimer);
      busyTimer = setTimeout(() => { relayBusy.value = false; }, 10 * 60e3);
      why = waiting ? 'The relay is busy right now. Try again in a few minutes.' : 'The relay is busy right now. Press Retry to send it from your wallet: the chain then shows both addresses, never the text. You pay the network fee.';
    } else why = ['tx', 'relay', 'nokey'].includes(e.code) ? e.message : e.status ? e.message : walletError(e);
    patchJob(job.lid, { state: 'failed', err: why, unsure: !!e.unsure });
    if (sel.value === to) sendErr.value = why;
  }
}

let timer;
onMounted(async () => {
  document.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', setOnline);
  window.addEventListener('offline', setOnline);
  await restoreAccount().catch(() => {});
  await loadMeta();
  const to = String(route.query.to || '').trim();
  if (isAddress(to) || chat.chatName(to)) { draftTo.value = to; quickTo.value = to; }
  if (route.query.group) tab.value = 'groups';
  timer = setInterval(refresh, 15000);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  clearTimeout(busyTimer);
  clearTimeout(toastTimer);
  clearTimeout(pressTimer);
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('online', setOnline);
  window.removeEventListener('offline', setOnline);
  if (sizer) sizer.disconnect();
  gen++;
});
// another account in the wallet: its keys are other keys; close the chat of the old one
watch(() => wallet.account, () => {
  gen++;
  keys.value = null;
  stage.value = 'closed';
  msgs.value = new Map();
  sel.value = null;
  gsel.value = null;
  pending.value = [];
  view.value = cv.readView(store(), wallet.account);
  chat.resetGroups();
  bumpGroups();
});
</script>
<template>
  <div class="ct-page" :class="{ 'ct-ready': stage === 'ready' && meta && meta.available }">
    <PageHead :art="stage === 'ready' ? '' : 'chat'" :class="{ 'ct-compact': stage === 'ready' }" :crumbs="['Chat']" title="Chat" quiet="written into the chain." :sub="stage === 'ready' ? '' : 'Messages locked on your device and kept on OysBio Chain for good. Private ones only you and the receiver can read; public ones anyone can.'" />
    <div class="wrap desk pg-wrap ct">
      <div v-if="metaErr && !meta" class="notice err" role="alert" data-test="page-error"><b>Could not read this just now.</b> {{ metaErr }} Try again in a moment.</div>
      <Loading v-else-if="!meta" />

      <section v-else-if="!meta.available" class="card pg-na" data-test="chat-off"><Spot k="lock" />
        <div><h3>Chat is not on this network yet</h3><p>{{ meta.reason }}</p></div>
      </section>

      <!-- the gate: open (sign once), publish the key, or a public message without a key -->
      <section v-else-if="stage !== 'ready'" class="card ct-open" data-test="chat-gate">
        <div class="ct-open-l">
          <p class="ct-kick"><i></i>OysBio Chat · {{ netName }}</p>
          <h2 v-if="stage === 'publish'">Publish your chat key</h2>
          <h2 v-else-if="stage === 'rekey'">Your wallet gives a new chat key</h2>
          <h2 v-else>Open your chat</h2>
          <p v-if="stage === 'publish'">One transaction puts your public chat key on the chain, so others can write to you. It costs only the network fee. Your secret key never leaves this page.</p>
          <p v-else-if="stage === 'rekey'">The key from this signature is not the one this address published, so earlier messages will not open with it. Publish this key to read and receive new messages, or come back with the wallet you used before.</p>
          <p v-else>Your wallet signs a fixed text, once, the first time twice. The signature makes your chat keys on this device. It costs nothing and sends no transaction.</p>
          <p v-if="!hasWallet()" class="ct-state-note" role="note" data-test="chat-nowallet"><Icon name="wallet" /><span>No wallet was found in this browser. Add the OysBio Wallet extension (or another wallet), then reload this page.</span></p>
          <p v-else-if="locked" class="ct-state-note" role="note" data-test="chat-locked"><Icon name="lock" /><span>Your wallet is locked. Unlock it, then open your chat.</span></p>
          <p v-else-if="wrongNet" class="ct-state-note" role="note" data-test="chat-wrongnet"><Icon name="alert" /><span>Your wallet is on another network. Opening Chat needs no switch; a transaction asks your wallet to move to {{ netName }}.</span></p>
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
            <div class="ct-demo-row"><span class="ct-av xs av2">AN</span><div class="ct-demo-b them"><span>Are we still on for 4?</span><small>16:02</small></div></div>
            <div class="ct-demo-b mine"><span>Yes. Same place.</span><small><Icon name="lock" /> Private · <Icon name="cube" /> on the chain</small></div>
            <div class="ct-demo-b pub"><span>Shipping notes are up for everyone.</span><small><Icon name="globe" /> Public</small></div>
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
        <div v-if="!online || wrongNet || locked || viewNote" class="ct-strip" role="status" data-test="chat-strip">
          <span v-if="!online"><Icon name="alert" /> You are offline. New messages load again when the connection is back.</span>
          <span v-else-if="locked"><Icon name="lock" /> Your wallet is locked. Reading goes on; unlock it to send from your wallet.</span>
          <span v-if="wrongNet"><Icon name="alert" /> Your wallet is on another network. Sending from it asks to switch to {{ netName }}.</span>
          <span v-if="viewNote"><Icon name="info" /> {{ viewNote }}</span>
        </div>

        <aside class="ct-side" aria-label="Conversations">
          <div class="ct-side-top">
            <div class="ct-tabs" role="tablist" aria-label="Chats or groups">
              <button type="button" role="tab" :aria-selected="tab === 'chats'" :class="{ on: tab === 'chats' }" data-test="chat-tab-chats" @click="tab = 'chats'">Chats<small v-if="unreadDm" class="hot" :aria-label="unreadDm + ' unread'">{{ unreadDm }}</small><small v-else-if="convs.length">{{ convs.length }}</small></button>
              <button type="button" role="tab" :aria-selected="tab === 'groups'" :class="{ on: tab === 'groups' }" data-test="chat-tab-groups" @click="tab = 'groups'">Groups<small v-if="unreadGroups" class="hot" :aria-label="unreadGroups + ' unread'">{{ unreadGroups }}</small><small v-else-if="groupList.length">{{ groupList.length }}</small></button>
            </div>
            <button type="button" class="ct-ib" :class="{ on: tab === 'groups' ? gNewOpen : chatFormOpen }" :aria-label="tab === 'groups' ? 'New group' : 'New chat'" :title="tab === 'groups' ? 'New group' : 'New chat'" :aria-expanded="tab === 'groups' ? gNewOpen : chatFormOpen" data-test="chat-new" @click="toggleNew"><Icon :name="tab === 'groups' ? 'plus' : 'pen'" /></button>
            <button type="button" class="ct-ib" aria-label="More" title="More" aria-haspopup="menu" data-test="chat-side-menu" @click="sideMenu($event)"><Icon name="more" /></button>
          </div>
          <div class="ct-find">
            <label class="ct-search-box">
              <Icon name="search" />
              <span class="ct-sr">Search {{ tab === 'groups' ? 'groups' : 'chats' }}</span>
              <input v-model="query" type="search" :placeholder="tab === 'groups' ? 'Search groups' : 'Search names, addresses, messages'" autocomplete="off" spellcheck="false" data-test="chat-search" @keydown.esc.stop="query = ''" />
              <button v-if="query" type="button" class="ct-clear" aria-label="Clear the search" @click="query = ''"><Icon name="x" /></button>
            </label>
            <div class="ct-chips" role="group" aria-label="Show">
              <button v-for="f in cv.FILTERS" :key="f" type="button" :aria-pressed="filter === f" :class="{ on: filter === f }" :data-test="'chat-filter-' + f" @click="filter = f">{{ f === 'all' ? 'All' : f === 'unread' ? 'Unread' : f === 'private' ? 'Private' : 'Public' }}<small v-if="f === 'unread' && (tab === 'groups' ? unreadGroups : unreadDm)">{{ tab === 'groups' ? unreadGroups : unreadDm }}</small></button>
            </div>
          </div>

          <div v-if="inArchive" class="ct-archhead">
            <button type="button" class="ct-ib" aria-label="Back to the list" @click="inArchive = false"><Icon name="chevL" /></button>
            <b>Archived</b>
            <span>Archived chats stay here when new messages come.</span>
          </div>
          <button v-else-if="archivedRows.length && loaded" type="button" class="ct-archrow" data-test="chat-archived" @click="inArchive = true">
            <span class="ct-archic" aria-hidden="true"><Icon name="archive" /></span>
            <span class="ct-archt">Archived</span>
            <small :class="{ hot: archivedUnread }">{{ archivedUnread || archivedRows.length }}</small>
          </button>

          <div class="ct-scroll">
            <template v-if="tab === 'groups'">
              <form v-if="gNewOpen || !groupList.length" class="ct-new ct-gnew" data-test="group-new" @submit.prevent="createGroup">
                <label for="ct-gname">New group</label>
                <input id="ct-gname" v-model="gForm.name" maxlength="40" placeholder="Group name" autocomplete="off" :disabled="!!gBusy" data-test="group-name" />
                <div class="ct-seg" role="radiogroup" aria-label="Who can read it">
                  <button type="button" role="radio" :aria-checked="!gForm.pub" :class="{ on: !gForm.pub }" data-test="group-private" @click="gForm.pub = false"><Icon name="lock" /> Private</button>
                  <button type="button" role="radio" :aria-checked="gForm.pub" :class="{ on: gForm.pub }" data-test="group-public" @click="gForm.pub = true"><Icon name="globe" /> Public</button>
                </div>
                <p class="ct-how">{{ gForm.pub ? 'Anyone with the group link can read it. Only the members you add can write.' : 'Only the members can read it. Every change of members gives it a new key: new members read from then on, removed ones no more.' }}</p>
                <textarea v-model="gForm.members" rows="3" class="mono" :placeholder="gForm.pub ? 'Members who may write: 0x…, OysBio names or saved names, one per line (you may add them later)' : 'Members: 0x…, OysBio names or saved names, one per line (up to 99)'" spellcheck="false" :disabled="!!gBusy" aria-label="Members" data-test="group-members"></textarea>
                <div class="ct-act">
                  <button class="btn primary" type="submit" :disabled="!!gBusy || !gForm.name.trim() || (!gForm.pub && !gForm.members.trim())" data-test="group-create">Create group</button>
                  <button v-if="!gFollowOpen" type="button" class="ct-linkbtn" @click="gFollowOpen = true; gNewOpen = false"><Icon name="globe" /> Open a group by link</button>
                </div>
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
              <p v-else-if="!shownGroups.length" class="ct-empty" data-test="chat-nomatch">{{ inArchive ? 'No archived groups.' : query ? 'No group matches the search.' : 'No groups here.' }}</p>
              <ul v-else class="ct-list" data-test="group-list">
                <li v-for="r in shownGroups" :key="r.id" :class="{ on: r.G.g === gsel }" @contextmenu="onCtx($event, (e) => rowMenu(e, r))" @pointerdown="press($event, (e) => rowMenu(e, r))" @pointerup="unpress" @pointercancel="unpress" @pointermove="unpress">
                  <button type="button" class="ct-rowb" :aria-current="r.G.g === gsel ? 'true' : null" @click="openRow(r)">
                    <span class="ct-av sq" :class="avatarTone(r.G.g)" aria-hidden="true">{{ initials(r.G.name, r.G.g) }}</span>
                    <span class="ct-li">
                      <span class="ct-li-top">
                        <span class="ct-who">{{ r.G.name }}</span>
                        <Icon :name="r.G.pub ? 'globe' : 'lock'" class="ct-kindic" :title="r.G.pub ? 'Public group' : 'Private group'" />
                        <time v-if="r.G.last" class="ct-time" :class="{ hot: isUnread(r) && !muted(r.id) }">{{ shortTime(r.G.last.at) }}</time>
                      </span>
                      <span class="ct-li-bot">
                        <span class="ct-prev">{{ gPreview(r.G) }}</span>
                        <span class="ct-marks">
                          <Icon v-if="!inArchive && archived(r.id)" name="archive" class="ct-mk" title="Archived" />
                          <Icon v-if="muted(r.id)" name="bellOff" class="ct-mk" title="Muted" />
                          <Icon v-if="pinned(r.id)" name="pin" class="ct-mk" title="Pinned" />
                          <span v-if="muted(r.id) || pinned(r.id) || (!inArchive && archived(r.id))" class="ct-sr">{{ [!inArchive && archived(r.id) ? "Archived" : "", muted(r.id) ? "Muted" : "", pinned(r.id) ? "Pinned" : ""].filter(Boolean).join(", ") }}</span>
                          <b v-if="r.unread" class="ct-badge" :class="{ mute: muted(r.id) }">{{ r.unread > 99 ? '99+' : r.unread }}<span class="ct-sr"> unread</span></b>
                          <b v-else-if="isUnread(r)" class="ct-badge dot" :class="{ mute: muted(r.id) }"><span class="ct-sr">Marked unread</span></b>
                        </span>
                      </span>
                    </span>
                  </button>
                  <button type="button" class="ct-rowmore" :aria-label="'Options for ' + r.G.name" aria-haspopup="menu" @click="rowMenu($event, r, $event.currentTarget)"><Icon name="more" /></button>
                </li>
              </ul>
            </template>

            <template v-else>
              <form v-if="chatFormOpen" class="ct-new" @submit.prevent="startNew">
                <label for="ct-to">New chat</label>
                <div class="ct-row ct-search">
                  <input id="ct-to" v-model="draftTo" class="mono" placeholder="New chat: address, OysBio name or contact" list="ct-contacts" autocomplete="off" spellcheck="false" data-test="chat-to" />
                  <datalist id="ct-contacts"><option v-for="c in contactList" :key="c.address" :value="c.name">{{ short(c.address, 8, 6) }}</option></datalist>
                  <button class="btn" type="submit" :disabled="toBusy" data-test="chat-start"><Icon name="pen" /> {{ toBusy ? 'Checking…' : 'Write' }}</button>
                </div>
                <p v-if="toErr" class="ct-err" role="alert">{{ toErr }}</p>
                <div v-if="contactList.length" class="ct-contacts" aria-label="Saved contacts" data-test="chat-contacts">
                  <button v-for="c in contactList" :key="c.address" type="button" :class="{ on: c.address === sel }" :title="c.address" @click="pick(c.address); newOpen = false"><i class="ct-av xs" :class="avatarTone(c.address)" aria-hidden="true">{{ initials(c.name, c.address) }}</i>{{ c.name }}</button>
                </div>
              </form>
              <Loading v-if="!loaded" />
              <div v-else-if="!convs.length" class="ct-empty ct-empty-box" data-test="chat-empty"><Icon name="chat" /><p>No messages yet. Write to an address to start.</p></div>
              <div v-else-if="!shownChats.length" class="ct-empty ct-empty-box" data-test="chat-nomatch">
                <Icon :name="inArchive ? 'archive' : 'search'" />
                <p>{{ inArchive ? 'No archived chats.' : query ? 'No chat matches the search.' : filter === 'unread' ? 'No unread chats.' : 'No chats here.' }}</p>
                <button v-if="searchStarts" type="button" class="btn sm" data-test="chat-search-start" @click="startFromSearch"><Icon name="pen" /> Write to {{ searchStarts.length > 24 ? short(searchStarts, 8, 6) : searchStarts }}</button>
              </div>
              <ul v-else class="ct-list" data-test="chat-list">
                <li v-for="r in shownChats" :key="r.id" :class="{ on: r.address === sel }" @contextmenu="onCtx($event, (e) => rowMenu(e, r))" @pointerdown="press($event, (e) => rowMenu(e, r))" @pointerup="unpress" @pointercancel="unpress" @pointermove="unpress">
                  <button type="button" class="ct-rowb" :aria-current="r.address === sel ? 'true' : null" @click="openRow(r)">
                    <span class="ct-av" :class="avatarTone(r.address)" aria-hidden="true">{{ initials(whoOf(r.address), r.address) }}</span>
                    <span class="ct-li">
                      <span class="ct-li-top">
                        <span class="ct-who" :class="{ mono: !whoOf(r.address) }">{{ whoOf(r.address) || short(r.address, 6, 4) }}</span>
                        <time class="ct-time" :class="{ hot: isUnread(r) && !muted(r.id) }" :title="'Block ' + r.last.block.toLocaleString('en-US')">{{ shortTime(r.last.at) }}</time>
                      </span>
                      <span class="ct-li-bot">
                        <span class="ct-prev"><Icon v-if="hid.has(r.last.id)" name="eyeOff" class="ct-prev-ic" /><Icon v-else-if="r.last.public" name="globe" class="ct-prev-ic" /><Icon v-else-if="r.last.kind === 'waiting'" name="hourglass" class="ct-prev-ic" /><Icon v-else name="lock" class="ct-prev-ic lock" />{{ hid.has(r.last.id) ? 'Message hidden on this device' : preview(r.last) }}</span>
                        <span class="ct-marks">
                          <Icon v-if="!inArchive && archived(r.id)" name="archive" class="ct-mk" title="Archived" />
                          <Icon v-if="muted(r.id)" name="bellOff" class="ct-mk" title="Muted" />
                          <Icon v-if="pinned(r.id)" name="pin" class="ct-mk" title="Pinned" />
                          <span v-if="muted(r.id) || pinned(r.id) || (!inArchive && archived(r.id))" class="ct-sr">{{ [!inArchive && archived(r.id) ? "Archived" : "", muted(r.id) ? "Muted" : "", pinned(r.id) ? "Pinned" : ""].filter(Boolean).join(", ") }}</span>
                          <b v-if="r.unread" class="ct-badge" :class="{ mute: muted(r.id) }">{{ r.unread > 99 ? '99+' : r.unread }}<span class="ct-sr"> unread</span></b>
                          <b v-else-if="isUnread(r)" class="ct-badge dot" :class="{ mute: muted(r.id) }"><span class="ct-sr">Marked unread</span></b>
                        </span>
                      </span>
                    </span>
                  </button>
                  <button type="button" class="ct-rowmore" :aria-label="'Options for ' + (whoOf(r.address) || short(r.address, 6, 4))" aria-haspopup="menu" @click="rowMenu($event, r, $event.currentTarget)"><Icon name="more" /></button>
                </li>
              </ul>
              <button v-if="loaded && moreLeft" class="btn sm ct-older" type="button" :disabled="older" data-test="chat-older" @click="loadMore()">{{ older ? 'Reading…' : 'Read older messages' }}</button>
            </template>
          </div>

          <footer class="ct-sfoot">
            <span class="ct-relay" :class="relayState.k" :title="relayState.k === 'on' ? 'Private messages go through the relay: free, and the chain shows neither side' : 'Private messages go from your wallet for now: the chain shows both addresses, never the text'"><i></i>{{ relayState.t }}</span>
            <span>{{ netName }}</span>
          </footer>
        </aside>

        <div class="ct-main">
          <!-- a group -->
          <template v-if="group">
            <div class="ct-conv">
              <div v-if="selecting" class="ct-selbar" role="toolbar" aria-label="Selected messages" data-test="chat-selbar">
                <button type="button" class="ct-ib" aria-label="Stop selecting" @click="endSelect"><Icon name="x" /></button>
                <b>{{ picked.length }} selected</b>
                <button type="button" class="btn sm" :disabled="!picked.length" @click="copyPicked"><Icon name="copy" /> Copy</button>
                <button type="button" class="btn sm" :disabled="!picked.length" @click="hidePicked"><Icon name="eyeOff" /> Hide</button>
              </div>
              <header v-show="!selecting" class="ct-head">
                <button class="ct-ib ct-back" type="button" aria-label="Back to groups" @click="gsel = null"><Icon name="chevL" /></button>
                <button type="button" class="ct-avbtn" aria-label="Group info" @click="gMembers = true"><span class="ct-av sq md" :class="avatarTone(group.g)" aria-hidden="true">{{ initials(group.name, group.g) }}</span></button>
                <div class="ct-head-t">
                  <b class="ct-name" data-test="group-title">{{ group.name }}<Icon v-if="muted(openId)" name="bellOff" class="ct-mk" title="Muted" /></b>
                  <span class="ct-state"><Icon :name="group.pub ? 'globe' : 'lock'" /><span class="ct-one">{{ group.pub ? 'Public group' : 'Private group' }}<span class="ct-lbl">{{ group.pub ? ': anyone with the link can read it' : ': members only' }}</span><template v-if="group.roster"> · {{ group.roster.length }} member{{ group.roster.length === 1 ? '' : 's' }}</template></span></span>
                </div>
                <button class="btn sm ct-save" type="button" :aria-expanded="gMembers" :class="{ on: gMembers }" data-test="group-members-toggle" @click="gMembers = !gMembers"><Icon name="users" /> <span class="ct-lbl">Members</span></button>
                <button type="button" class="ct-ib" aria-label="Group options" aria-haspopup="menu" data-test="chat-head-menu" @click="headMenu($event)"><Icon name="more" /></button>
              </header>
              <div class="ct-tw">
                <div ref="gThreadEl" class="ct-thread" :class="{ picking: selecting }" data-test="group-thread" aria-live="polite" @scroll.passive="onScroll">
                  <div v-if="!group.messages.length && !pendingGroup.length" class="ct-empty ct-empty-box ct-bubbleish"><Icon name="users" /><p>No messages in this group yet.</p><span>{{ group.pub ? 'Anyone with the link can read what is written here.' : 'Only members can read what is written here.' }}</span></div>
                  <section v-for="d in groupDays" :key="d.day" class="ct-dayset">
                    <p class="ct-day"><span>{{ d.label }}</span></p>
                    <div v-for="(m, i) in d.items" :key="m.id" class="ct-line" :class="{ mine: m.from === me, run: cv.sameRun(d.items, i), flash: flash === m.id, picked: picked.includes(m.id) }" :data-mid="m.id" @click="onMsgClick(m)">
                      <span v-if="selecting" class="ct-pickbox" aria-hidden="true"><Icon v-if="picked.includes(m.id)" name="check" /></span>
                      <span v-if="m.from !== me" class="ct-av xs" :class="[avatarTone(m.from), { ghost: cv.sameRun(d.items, i) }]" aria-hidden="true">{{ initials(whoOf(m.from), m.from) }}</span>
                      <article class="ct-msg" :class="{ mine: m.from === me, warn: m.check !== 'ok' || m.stranger, gpub: group.pub }" tabindex="0" :aria-label="senderOf(m) + ', ' + clock(m.at)" data-test="group-msg"
                        @contextmenu="onMsgCtx($event, (e) => msgMenu(e, m, 'group'))" @pointerdown="press($event, (e) => msgMenu(e, m, 'group'))" @pointerup="unpress" @pointercancel="unpress" @pointermove="unpress" @keydown.enter="onMsgKey($event, m, 'group')">
                        <p v-if="m.from !== me && !cv.sameRun(d.items, i)" class="ct-from" :class="[nameTone(m.from), { mono: !whoOf(m.from) }]">{{ senderOf(m) }}</p>
                        <button v-if="m.re && gById.get(m.re)" type="button" class="ct-quote" @click.stop="jumpTo(m.re)"><b :class="nameTone(gById.get(m.re).from)">{{ saidBy(gById.get(m.re)) }}</b><span>{{ gById.get(m.re).text.slice(0, 120) }}</span></button>
                        <p class="ct-text">{{ m.text }}</p>
                        <p v-if="m.check !== 'ok'" class="ct-warn" role="note">{{ WARN[m.check] || WARN.unsigned }}</p>
                        <p v-else-if="m.stranger" class="ct-warn" role="note">Not on the member list.</p>
                        <p v-if="m.late" class="ct-warn" role="note" data-test="group-late">{{ m.from === me ? 'Sent with the old key, after the members changed: members removed in that change could read it, and the others see it only when it came soon after the change.' : 'Sent with the old key, just after the members changed.' }}</p>
                        <footer>
                          <a v-if="m.tx" class="ct-blk" :href="explorerHref('/tx/' + m.tx)" target="_blank" rel="noopener" :title="'On the chain in block ' + m.block.toLocaleString('en-US')"><Icon name="cube" />{{ m.block.toLocaleString('en-US') }}</a>
                          <time :title="timeText(m.at)">{{ clock(m.at) }}</time>
                          <Icon v-if="m.from === me && m.tx" name="check" class="ct-onchain" title="On the chain" />
                        </footer>
                      </article>
                      <span class="ct-acts">
                        <button v-if="group.canWrite" type="button" class="ct-ib sm" :aria-label="'Reply to: ' + m.text.slice(0, 40)" @click.stop="reply(m, 'group')"><Icon name="reply" /></button>
                        <button type="button" class="ct-ib sm" aria-label="Message options" aria-haspopup="menu" @click.stop="msgMenu($event, m, 'group', $event.currentTarget)"><Icon name="more" /></button>
                      </span>
                    </div>
                  </section>
                  <div v-for="j in pendingGroup" :key="'p' + j.lid" class="ct-line mine" data-test="chat-pending">
                    <article class="ct-msg mine" :class="{ failed: j.state === 'failed', going: j.state === 'sending' }">
                      <p v-if="j.re && gById.get(j.re)" class="ct-quote"><b>{{ saidBy(gById.get(j.re)) }}</b><span>{{ gById.get(j.re).text.slice(0, 120) }}</span></p>
                      <p class="ct-text">{{ j.text }}</p>
                      <footer>
                        <template v-if="j.state === 'sending'"><Icon name="clock" class="ct-going" /><span>{{ gBusy || 'Sending…' }}</span></template>
                        <template v-else><Icon name="alert" /><span class="ct-bad">Not sent</span></template>
                      </footer>
                      <div v-if="j.state === 'failed'" class="ct-jobacts">
                        <button type="button" class="btn sm" :disabled="!!gBusy" @click="retryJob(j)">Retry</button>
                        <button type="button" class="btn sm" @click="editJob(j)">Edit</button>
                        <button type="button" class="btn sm" @click="dropJob(j.lid)">Remove</button>
                      </div>
                    </article>
                  </div>
                  <p v-if="group.hidden" class="ct-again ct-center">{{ group.hidden }} message{{ group.hidden === 1 ? '' : 's' }} not shown: from non-members{{ group.pub ? ' or without a valid signature' : '' }}.</p>
                  <p v-if="hiddenHere" class="ct-again ct-center">{{ hiddenHere }} hidden on this device. <button type="button" class="ct-linkbtn" @click="showHiddenHere">Show them</button></p>
                </div>
                <button v-if="!atBottom" type="button" class="ct-jump" :aria-label="newBelow ? newBelow + ' new messages: go to the newest' : 'Go to the newest message'" data-test="chat-jump" @click="toBottom"><Icon name="arrowDown" /><b v-if="newBelow">{{ newBelow }}</b></button>
              </div>
              <form v-if="group.canWrite" class="ct-compose" @submit.prevent="sendGroup">
                <div class="ct-box-in">
                  <div v-if="gReplyTo" class="ct-replying"><span>Replying to <b :class="nameTone(gReplyTo.from)">{{ saidBy(gReplyTo) }}</b> <q>{{ gReplyTo.text.slice(0, 60) }}</q></span> <button type="button" aria-label="Cancel reply" @click="gReplyTo = null"><Icon name="x" /></button></div>
                  <textarea v-model="gText" rows="2" :placeholder="group.pub ? 'Write to the group (anyone with the link can read it)' : 'Write to the group (only members can read it)'" aria-label="Group message" data-test="group-text" @keydown.enter.ctrl.prevent="sendGroup" @keydown.enter.meta.prevent="sendGroup"></textarea>
                  <div class="ct-bar">
                    <span class="ct-chip" :class="group.pub ? 'pub' : 'priv'"><Icon :name="group.pub ? 'globe' : 'lock'" /> {{ group.pub ? 'Public group' : 'Group key' }}</span>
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
            </div>

            <!-- the group's info panel: who is in it, the link, the changes of members -->
            <aside v-if="gMembers" class="ct-drawer" aria-label="Group info" data-test="group-info">
              <header class="ct-dh">
                <button type="button" class="ct-ib" aria-label="Close group info" @click="gMembers = false"><Icon name="x" /></button>
                <b>Group info</b>
              </header>
              <div class="ct-db">
                <div class="ct-id">
                  <span class="ct-av sq lg" :class="avatarTone(group.g)" aria-hidden="true">{{ initials(group.name, group.g) }}</span>
                  <b class="ct-id-n">{{ group.name }}</b>
                  <span class="ct-id-sub"><Icon :name="group.pub ? 'globe' : 'lock'" /> {{ group.pub ? 'Public group: anyone with the link can read it' : 'Private group: members only' }}</span>
                  <span v-if="group.roster" class="ct-id-sub">{{ group.roster.length }} member{{ group.roster.length === 1 ? '' : 's' }} · {{ group.isAdmin ? 'you are the admin' : group.out ? 'you are not a member' : group.member ? 'you are a member' : 'you read it' }}</span>
                </div>
                <div class="ct-toggles">
                  <button type="button" class="ct-tg" :aria-pressed="pinned(openId)" @click="togglePin(openId)"><Icon name="pin" /><span>Pin to top</span><i class="ct-sw" aria-hidden="true"></i></button>
                  <button type="button" class="ct-tg" :aria-pressed="muted(openId)" @click="toggleMute(openId)"><Icon name="bellOff" /><span>Mute</span><i class="ct-sw" aria-hidden="true"></i></button>
                  <button type="button" class="ct-tg" :aria-pressed="archived(openId)" @click="toggleArchive(openId)"><Icon name="archive" /><span>Archive</span><i class="ct-sw" aria-hidden="true"></i></button>
                </div>
                <div class="ct-gpanel" data-test="group-panel">
                  <p v-if="group.pub" class="ct-glink"><span>Link</span> <code class="mono">{{ chat.groupLink(group) }}</code> <button type="button" class="btn sm" @click="copyLink"><Icon :name="copied ? 'check' : 'copy'" /> {{ copied ? 'Copied' : 'Copy link' }}</button></p>
                  <p v-if="!group.roster" class="ct-how">The member list has not been read yet.</p>
                  <p v-if="group.unfinished" class="ct-err ct-box" role="alert" data-test="group-unfinished">The last change of members did not finish: its new key has no member list on the chain yet, so no key is handed out. Make the change again (remove or add them once more); it starts a newer key from the last whole list.</p>
                  <div v-if="group.conflict && group.isAdmin" class="ct-err ct-box" role="alert" data-test="group-fork">
                    <p>The members were changed in two windows or devices at once, so the group has two new keys. Nobody can write until you give it one new key. It goes to {{ group.fixRoster.length }} member{{ group.fixRoster.length === 1 ? '' : 's' }}: everyone that either change removed stays out, and anyone only one change added must be added again.</p>
                    <button type="button" class="btn sm" :disabled="!!gBusy" data-test="group-rekey" @click="changeMembers('rekey')">Give the group a new key</button>
                  </div>
                  <p v-else-if="group.conflict" class="ct-how" data-test="group-fork-wait">The admin changed the members in two places at once. You can write again once the admin gives the group a new key.</p>
                  <p v-if="group.isAdmin && group.left.length" class="ct-how" data-test="group-left-note">{{ group.left.length === 1 ? 'A member has' : 'Members have' }} left: remove them{{ group.pub ? ' to take them from the list.' : ' to change the key. Until then they still hold it and could read the group.' }}</p>
                  <h4 v-if="group.roster" class="ct-dsub">Members</h4>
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
                  <p v-if="gBusy" class="ct-ask" role="status"><i class="ct-spin" aria-hidden="true"></i>{{ gBusy }}</p>
                  <p v-if="gErr" class="ct-err" role="alert">{{ gErr }}</p>
                  <div class="ct-act">
                    <template v-if="!group.isAdmin && group.member">
                      <button v-if="gConfirm !== 'leave'" type="button" class="btn sm" :disabled="!!gBusy" @click="gConfirm = 'leave'">Leave group</button>
                      <button v-else type="button" class="btn sm" :disabled="!!gBusy" data-test="group-leave" @click="changeMembers('leave')">Leave: yes</button>
                    </template>
                    <button v-if="group.follow && !group.member && !group.isAdmin" type="button" class="btn sm" @click="unfollow">Stop reading</button>
                  </div>
                </div>
                <button type="button" class="ct-danger" @click="hideRow(rowOf(openId) || { id: openId, last: { block: openTop, log: 0 } })"><Icon name="eyeOff" /> Hide from this device</button>
                <p class="ct-how">Pins, mutes, the archive and hidden chats are kept in this browser only. The messages stay on the chain.</p>
              </div>
            </aside>
          </template>

          <!-- nothing chosen (wide screens) -->
          <div v-else-if="!sel" class="ct-pick">
            <span class="ct-pick-ic" aria-hidden="true"><Icon :name="tab === 'groups' ? 'users' : 'chat'" /></span>
            <b>{{ tab === 'groups' ? 'Choose a group, or create one.' : 'Choose a conversation, or write to a new address.' }}</b>
            <span>Private messages are locked on this device before they leave.</span>
            <button type="button" class="btn" @click="toggleNew"><Icon :name="tab === 'groups' ? 'plus' : 'pen'" /> {{ tab === 'groups' ? 'New group' : 'New chat' }}</button>
          </div>

          <!-- one to one -->
          <template v-else>
            <div class="ct-conv">
              <div v-if="selecting" class="ct-selbar" role="toolbar" aria-label="Selected messages" data-test="chat-selbar">
                <button type="button" class="ct-ib" aria-label="Stop selecting" @click="endSelect"><Icon name="x" /></button>
                <b>{{ picked.length }} selected</b>
                <button type="button" class="btn sm" :disabled="!picked.length" @click="copyPicked"><Icon name="copy" /> Copy</button>
                <button type="button" class="btn sm" :disabled="!picked.length" @click="hidePicked"><Icon name="eyeOff" /> Hide</button>
              </div>
              <header v-show="!selecting" class="ct-head">
                <button class="ct-ib ct-back" type="button" aria-label="Back to conversations" @click="sel = null"><Icon name="chevL" /></button>
                <button type="button" class="ct-avbtn" aria-label="Contact info" @click="info = true"><span class="ct-av md" :class="avatarTone(sel)" aria-hidden="true">{{ initials(whoOf(sel), sel) }}</span></button>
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
                    <Icon v-if="muted(openId)" name="bellOff" class="ct-mk" title="Muted" />
                  </span>
                  <p v-for="w in warnOf(sel)" :key="w" class="ct-warn" role="note" data-test="chat-name-warn">{{ w }}</p>
                </div>
                <button v-if="!naming" class="btn sm ct-save" type="button" :title="'Kept in this browser only'" data-test="chat-name-edit" @click="editName"><Icon name="pen" /> <span class="ct-lbl">{{ nameOf(sel) ? 'Rename' : 'Save contact' }}</span></button>
                <button type="button" class="ct-ib" aria-label="Chat options" aria-haspopup="menu" data-test="chat-head-menu" @click="headMenu($event)"><Icon name="more" /></button>
              </header>

              <div class="ct-tw">
                <div ref="threadEl" class="ct-thread" :class="{ picking: selecting }" data-test="chat-thread" aria-live="polite" @scroll.passive="onScroll">
                  <div v-if="!thread.length && !pendingDm.length" class="ct-empty ct-empty-box ct-bubbleish"><Icon name="chat" /><p>No messages with this address yet.</p><span>{{ peer.key === null ? 'They have not opened OysBio Chat yet: a private message waits, locked, until they do.' : 'Say hello. Private messages are locked on this device before they leave.' }}</span></div>
                  <section v-for="d in threadDays" :key="d.day" class="ct-dayset">
                    <p class="ct-day"><span>{{ d.label }}</span></p>
                    <div v-for="(m, i) in d.items" :key="m.id" class="ct-line" :class="{ mine: m.from === me, run: cv.sameRun(d.items, i), flash: flash === m.id, picked: picked.includes(m.id) }" :data-mid="m.id" @click="onMsgClick(m)">
                      <span v-if="selecting" class="ct-pickbox" aria-hidden="true"><Icon v-if="picked.includes(m.id)" name="check" /></span>
                      <article class="ct-msg" :class="['k-' + cv.kindOf(m), { mine: m.from === me, warn: m.check !== 'ok', open: m.public }]" tabindex="0" :aria-label="senderOf(m) + ', ' + clock(m.at) + ', ' + KIND[cv.kindOf(m)].tag" data-test="chat-msg"
                        @contextmenu="onMsgCtx($event, (e) => msgMenu(e, m, 'dm'))" @pointerdown="press($event, (e) => msgMenu(e, m, 'dm'))" @pointerup="unpress" @pointercancel="unpress" @pointermove="unpress" @keydown.enter="onMsgKey($event, m, 'dm')">
                        <button v-if="m.re && byId.get(m.re)" type="button" class="ct-quote" @click.stop="jumpTo(m.re)"><b>{{ saidBy(byId.get(m.re)) }}</b><span>{{ byId.get(m.re).text.slice(0, 120) }}</span></button>
                        <p v-if="paid(m)" class="ct-paid"><Icon name="coins" /> {{ paid(m) }} {{ symbol }} sent with it</p>
                        <p v-if="noted(m)" class="ct-paid note" title="The amount is the sender's own note: a private transfer cannot be looked up on the explorer."><Icon name="shield" /> {{ noted(m) }}, by the sender's note</p>
                        <p class="ct-text">{{ m.text }}</p>
                        <p v-if="m.check !== 'ok'" class="ct-warn" role="note">{{ WARN[m.check] }}</p>
                        <p v-if="m.again" class="ct-again" role="note" title="Anyone can post a copy of a message on the chain again; the copy is shown where the message first appeared">Posted again later; shown where it first appeared.</p>
                        <footer>
                          <span class="ct-tag" :class="'k-' + cv.kindOf(m)" :title="KIND[cv.kindOf(m)].says"><Icon :name="KIND[cv.kindOf(m)].icon" /> {{ KIND[cv.kindOf(m)].tag }}</span>
                          <a class="ct-blk" :href="explorerHref('/tx/' + m.tx)" target="_blank" rel="noopener" :title="'On the chain in block ' + m.block.toLocaleString('en-US')"><Icon name="cube" />{{ m.block.toLocaleString('en-US') }}</a>
                          <time :title="timeText(m.at)">{{ clock(m.at) }}</time>
                          <Icon v-if="m.from === me" name="check" class="ct-onchain" title="On the chain" />
                        </footer>
                      </article>
                      <span class="ct-acts">
                        <button type="button" class="ct-ib sm ct-reply" :aria-label="'Reply to: ' + m.text.slice(0, 40)" @click.stop="reply(m, 'dm')"><Icon name="reply" /></button>
                        <button type="button" class="ct-ib sm" aria-label="Message options" aria-haspopup="menu" @click.stop="msgMenu($event, m, 'dm', $event.currentTarget)"><Icon name="more" /></button>
                      </span>
                    </div>
                  </section>
                  <div v-for="j in pendingDm" :key="'p' + j.lid" class="ct-line mine" data-test="chat-pending">
                    <article class="ct-msg mine" :class="['k-' + jobKind(j), { failed: j.state === 'failed', going: j.state === 'sending', open: j.mode === 'public' }]">
                      <p v-if="j.re && byId.get(j.re)" class="ct-quote"><b>{{ saidBy(byId.get(j.re)) }}</b><span>{{ byId.get(j.re).text.slice(0, 120) }}</span></p>
                      <p v-if="j.wei" class="ct-paid"><Icon name="coins" /> {{ formatEther(j.wei) }} {{ symbol }} with it</p>
                      <p class="ct-text">{{ j.text }}</p>
                      <footer>
                        <span class="ct-tag" :class="'k-' + jobKind(j)"><Icon :name="KIND[jobKind(j)].icon" /> {{ KIND[jobKind(j)].tag }}</span>
                        <template v-if="j.state === 'sending'"><Icon name="clock" class="ct-going" /><span>{{ sending || 'Sending…' }}</span></template>
                        <template v-else-if="j.state === 'sent'"><a v-if="j.tx" class="ct-blk" :href="explorerHref('/tx/' + j.tx)" target="_blank" rel="noopener" :title="'On the chain in block ' + Number(j.block).toLocaleString('en-US')"><Icon name="cube" />{{ Number(j.block).toLocaleString('en-US') }}</a><Icon name="check" class="ct-onchain" title="On the chain" /></template>
                        <template v-else><Icon name="alert" /><span class="ct-bad">{{ j.unsure ? 'Not confirmed yet' : 'Not sent' }}</span></template>
                      </footer>
                      <div v-if="j.state === 'failed'" class="ct-jobacts">
                        <button v-if="!j.unsure" type="button" class="btn sm" :disabled="!!sending" data-test="chat-retry" @click="retryJob(j)">Retry</button>
                        <button type="button" class="btn sm" @click="editJob(j)">Edit</button>
                        <button type="button" class="btn sm" @click="dropJob(j.lid)">Remove</button>
                      </div>
                    </article>
                  </div>
                  <p v-if="hiddenHere" class="ct-again ct-center">{{ hiddenHere }} hidden on this device. <button type="button" class="ct-linkbtn" @click="showHiddenHere">Show them</button></p>
                </div>
                <button v-if="!atBottom" type="button" class="ct-jump" :aria-label="newBelow ? newBelow + ' new messages: go to the newest' : 'Go to the newest message'" data-test="chat-jump" @click="toBottom"><Icon name="arrowDown" /><b v-if="newBelow">{{ newBelow }}</b></button>
              </div>

              <form class="ct-compose" @submit.prevent="send">
                <p v-if="peer.key === null" class="ct-nokey" data-test="chat-nokey">{{ mode === 'public'
                  ? 'This address has not opened OysBio Chat yet. A public message reaches it now, as plain text that anyone can read on the chain, for good.'
                  : 'This address has not opened OysBio Chat yet. A private message is locked for you now and handed to them through the relay, free, the first time you open your messages after they have opened Chat. Only you and they can read it.' }}</p>
                <div class="ct-box-in" :class="{ pub: asPublic }">
                  <div v-if="replyTo" class="ct-replying"><span>Replying to <b>{{ saidBy(replyTo) }}</b> <q>{{ replyTo.text.slice(0, 60) }}</q></span> <button type="button" aria-label="Cancel reply" @click="replyTo = null"><Icon name="x" /></button></div>
                  <textarea v-model="text" rows="2" :placeholder="asPublic ? 'Write a public message (anyone can read it)' : 'Write a private message (only you and they can read it)'" aria-label="Message" data-test="chat-text" @keydown.enter.ctrl.prevent="send" @keydown.enter.meta.prevent="send"></textarea>
                  <div class="ct-bar">
                    <div class="ct-seg" role="radiogroup" aria-label="How to send">
                      <button type="button" role="radio" :aria-checked="mode === 'private'" :class="{ on: mode === 'private' }" data-test="chat-mode-private" @click="mode = 'private'"><Icon name="lock" /> Private</button>
                      <button type="button" role="radio" :aria-checked="mode === 'public'" :class="{ on: mode === 'public', pub: mode === 'public' }" data-test="chat-mode-normal" @click="mode = 'public'"><Icon name="globe" /> Public</button>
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
            </div>

            <!-- the contact's info panel -->
            <aside v-if="info" class="ct-drawer" aria-label="Contact info" data-test="chat-info">
              <header class="ct-dh">
                <button type="button" class="ct-ib" aria-label="Close contact info" @click="info = false"><Icon name="x" /></button>
                <b>Contact info</b>
              </header>
              <div class="ct-db">
                <div class="ct-id">
                  <span class="ct-av lg" :class="avatarTone(sel)" aria-hidden="true">{{ initials(whoOf(sel), sel) }}</span>
                  <b class="ct-id-n" :class="{ mono: !whoOf(sel) }">{{ whoOf(sel) || short(sel, 6, 4) }}</b>
                  <span v-if="oysOf(sel)" class="ct-id-sub" title="Checked on the chain">OysBio name: {{ oysOf(sel) }}</span>
                  <span v-if="peer.key === undefined" class="ct-state">Looking for their chat key…</span>
                  <span v-else-if="peer.key" class="ct-state ok"><i></i>Chat key published: private messages reach them</span>
                  <span v-else class="ct-state wait"><i></i>No chat key yet: private messages wait until they open Chat</span>
                </div>
                <div class="ct-field">
                  <span class="ct-fl">Address</span>
                  <code class="mono">{{ sel }}</code>
                  <div class="ct-fa">
                    <button type="button" class="btn sm" @click="copyText(sel, 'Address copied.')"><Icon name="copy" /> Copy</button>
                    <a class="btn sm" :href="explorerHref('/address/' + sel)" target="_blank" rel="noopener"><Icon name="external" /> Open in explorer</a>
                    <button type="button" class="btn sm" @click="info = false; editName()"><Icon name="pen" /> {{ nameOf(sel) ? 'Rename' : 'Save contact' }}</button>
                  </div>
                </div>
                <div class="ct-toggles">
                  <button type="button" class="ct-tg" :aria-pressed="pinned(openId)" @click="togglePin(openId)"><Icon name="pin" /><span>Pin to top</span><i class="ct-sw" aria-hidden="true"></i></button>
                  <button type="button" class="ct-tg" :aria-pressed="muted(openId)" @click="toggleMute(openId)"><Icon name="bellOff" /><span>Mute</span><i class="ct-sw" aria-hidden="true"></i></button>
                  <button type="button" class="ct-tg" :aria-pressed="archived(openId)" @click="toggleArchive(openId)"><Icon name="archive" /><span>Archive</span><i class="ct-sw" aria-hidden="true"></i></button>
                </div>
                <dl class="ct-dl">
                  <div><dt>Messages read here</dt><dd>{{ thread.length.toLocaleString('en-US') }}</dd></div>
                  <div><dt>Private</dt><dd>{{ thread.filter((m) => !m.public).length.toLocaleString('en-US') }}</dd></div>
                  <div><dt>Public</dt><dd>{{ thread.filter((m) => m.public).length.toLocaleString('en-US') }}</dd></div>
                </dl>
                <button type="button" class="ct-danger" @click="hideRow(rowOf(openId) || { id: openId, last: { block: openTop, log: 0 } })"><Icon name="eyeOff" /> Hide from this device</button>
                <p class="ct-how">The name, pins, mutes, the archive and hidden chats are kept in this browser only. The messages stay on the chain.</p>
              </div>
            </aside>
          </template>
        </div>
      </section>
    </div>

    <!-- one menu at a time: next to the pointer, or a sheet from the foot on phones -->
    <Teleport to="body">
      <div v-if="menu" class="ct-veil" :class="{ sheet: menu.sheet }" @click="closeMenu(true)" @contextmenu.prevent="closeMenu(true)"></div>
      <div v-if="menu" ref="menuEl" class="ct-menu" :class="{ sheet: menu.sheet }" role="menu" :aria-label="menu.title" :style="menu.sheet ? null : menuPos" data-test="chat-menu" @keydown="menuKey">
        <p v-if="menu.sheet" class="ct-menu-h"><i aria-hidden="true"></i>{{ menu.title }}</p>
        <template v-for="(it, i) in menu.items" :key="i">
          <a v-if="it.href" role="menuitem" class="ct-mi" :href="it.href" target="_blank" rel="noopener" @click="closeMenu(false)"><Icon :name="it.icon" /><span>{{ it.label }}</span></a>
          <button v-else type="button" role="menuitem" class="ct-mi" :class="{ bad: it.bad }" @click="pickItem(it)"><Icon :name="it.icon" /><span>{{ it.label }}</span></button>
        </template>
      </div>

      <div v-if="msgInfo" class="ct-veil dim" @click="msgInfo = null"></div>
      <div v-if="msgInfo" class="ct-dialog" role="dialog" aria-modal="true" aria-labelledby="ct-mi-h" data-test="chat-msg-info" @keydown.esc.stop="msgInfo = null">
        <header><b id="ct-mi-h">Message info</b><button ref="infoClose" type="button" class="ct-ib" aria-label="Close message info" @click="msgInfo = null"><Icon name="x" /></button></header>
        <blockquote class="ct-mi-text">{{ msgInfo.m.text }}</blockquote>
        <p class="ct-mi-kind"><Icon :name="infoKind.icon" /><span><b>{{ infoKind.tag }}.</b> {{ infoKind.says }}</span></p>
        <dl class="ct-dl">
          <div><dt>From</dt><dd><span v-if="whoOf(msgInfo.m.from) || msgInfo.m.from === me">{{ senderOf(msgInfo.m) }} · </span><span class="mono">{{ short(msgInfo.m.from, 8, 6) }}</span></dd></div>
          <div v-if="msgInfo.where !== 'group'"><dt>To</dt><dd><span v-if="whoOf(msgInfo.m.to) || msgInfo.m.to === me">{{ msgInfo.m.to === me ? 'You' : whoOf(msgInfo.m.to) }} · </span><span class="mono">{{ short(msgInfo.m.to, 8, 6) }}</span></dd></div>
          <div v-else><dt>Group</dt><dd>{{ group ? group.name : '' }}</dd></div>
          <div><dt>Time</dt><dd>{{ fullTime(msgInfo.m.at) }}</dd></div>
          <div v-if="Number.isFinite(msgInfo.m.block)"><dt>Block</dt><dd><a v-if="msgInfo.m.tx" :href="explorerHref('/tx/' + msgInfo.m.tx)" target="_blank" rel="noopener">{{ msgInfo.m.block.toLocaleString('en-US') }}</a><span v-else>{{ msgInfo.m.block.toLocaleString('en-US') }}</span></dd></div>
          <div v-if="msgInfo.m.tx"><dt>Transaction</dt><dd><a class="mono" :href="explorerHref('/tx/' + msgInfo.m.tx)" target="_blank" rel="noopener">{{ short(msgInfo.m.tx, 10, 8) }}</a></dd></div>
          <div v-if="paid(msgInfo.m)"><dt>Sent with it</dt><dd>{{ paid(msgInfo.m) }} {{ symbol }}</dd></div>
          <div><dt>Signature</dt><dd :class="{ 'ct-bad': msgInfo.m.check !== 'ok' }">{{ msgInfo.m.check === 'ok' ? 'Fits the key this sender published' : WARN[msgInfo.m.check] || WARN.unsigned }}</dd></div>
        </dl>
        <p class="ct-how">Nobody can change or delete a message on the chain. Hiding it changes only what this browser shows.</p>
      </div>

      <div v-if="toast" class="ct-toast" role="status" data-test="chat-toast">
        <span>{{ toast.text }}</span>
        <button v-if="toast.undo" type="button" @click="toast.undo(); toast = null">Undo</button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* the gate */
.ct-open { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr); gap: 40px; padding: 40px; }
.ct-kick { display: flex; align-items: center; gap: 8px; margin: 0 0 16px; color: var(--text-3); font: 600 var(--fs-label) var(--font); letter-spacing: var(--ls-label); text-transform: uppercase; }
.ct-kick i { width: 6px; height: 6px; border-radius: 50%; background: var(--lime, var(--brand)); }
.ct-open h2 { margin: 0 0 12px; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); text-wrap: balance; }
.ct-open-l > p { margin: 0; max-width: 50ch; color: var(--text-2); font-size: var(--fs-body); line-height: var(--lh-body); }
.ct-open-l > p.ct-state-note { display: flex; gap: 10px; align-items: flex-start; margin-top: 18px; padding: 12px 14px; border-radius: 16px; border: 1px solid color-mix(in srgb, var(--warn) 30%, transparent); background: var(--warn-soft); color: var(--text); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-state-note :deep(.icon) { flex: none; width: 16px; height: 16px; margin-top: 2px; color: var(--warn); }
.ct-act { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 16px; margin-top: 24px; }
.ct-big { height: 48px; padding: 0 24px; font-size: var(--fs-body); }
.ct-big :deep(.icon) { width: 16px; height: 16px; }
.ct-quick { display: grid; gap: 10px; margin-top: 32px; padding: 22px; border-radius: 22px; border: 1px solid var(--border); background: var(--surface-2); }
.ct-quick h3 { margin: 0; font: 600 var(--fs-body) var(--font); }
.ct-quick > p { margin: 0 0 4px; max-width: 54ch; color: var(--text-2); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-quick input, .ct-quick textarea { width: 100%; padding: 11px 14px; border-radius: 14px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--text); font: var(--fs-body)/var(--lh-body) var(--font); }
.ct-quick input { font-family: var(--mono); font-size: var(--fs-small); }
.ct-quick textarea { resize: vertical; min-height: 76px; }
.ct-quick .ct-act { margin-top: 4px; }
.ct-open-r { display: grid; gap: 22px; align-content: start; }
.ct-demo { position: relative; display: grid; gap: 10px; padding: 26px 22px 22px; border-radius: 24px; border: 1px solid var(--border); overflow: hidden; background-color: var(--ct-thread); background-image: var(--ct-motif); background-size: 100% 100%, 64px 64px, 64px 64px, 64px 64px; }
.ct-demo-row { display: flex; align-items: flex-end; gap: 8px; }
.ct-demo-b { justify-self: start; display: grid; gap: 4px; max-width: 80%; padding: 9px 13px 7px; border-radius: 18px 18px 18px 6px; background: var(--ct-them); border: 1px solid var(--ct-them-line); font-size: var(--fs-small); }
.ct-demo-b.mine { justify-self: end; border-radius: 18px 18px 6px 18px; background: var(--ct-mine); border-color: var(--ct-mine-line); }
.ct-demo-b.pub { background: var(--ct-pub); border: 1px dashed var(--ct-pub-line); }
.ct-demo-b small { display: inline-flex; align-items: center; gap: 4px; justify-self: end; color: var(--text-3); font: 500 var(--fs-mono) var(--mono); }
.ct-demo-b small :deep(.icon) { width: 11px; height: 11px; }
.ct-demo-seal { display: inline-flex; align-items: center; gap: 8px; justify-self: center; margin-top: 6px; padding: 6px 12px; border-radius: 999px; border: 1px dashed var(--border-strong); background: var(--surface); color: var(--text-3); font: 500 var(--fs-mono) var(--mono); }
.ct-demo-seal :deep(.icon) { width: 12px; height: 12px; color: var(--lime, var(--brand)); }
.ct-facts { display: grid; margin: 0; align-content: start; }
.ct-facts > div { padding: 14px 0; border-top: 1px solid var(--border); }
.ct-facts > div:last-child { border-bottom: 1px solid var(--border); }
.ct-facts dt { font: 600 var(--fs-small) var(--font); margin-bottom: 4px; }
.ct-facts dd { margin: 0; color: var(--text-2); font-size: var(--fs-small); line-height: var(--lh-small); }

/* colours of the chat: light by default, the night look of the wallet below */
.ct-page {
  --ct-mine: color-mix(in srgb, #0b6b5d 13%, var(--surface));
  --ct-mine-line: color-mix(in srgb, #0b6b5d 26%, transparent);
  --ct-them: var(--surface);
  --ct-them-line: var(--border);
  --ct-pub: #fbf4e2;
  --ct-pub-line: #cfae69;
  --ct-thread: color-mix(in srgb, var(--bg) 80%, #e7efe4);
  --ct-ring: rgba(11, 107, 93, .07);
  --ct-blk: rgba(11, 107, 93, .05);
  --ct-glow: rgba(11, 107, 93, .06);
  --ct-hot: #2f7d32;
  --ct-badge: #1f6f4a;
  --ct-badge-ink: #ffffff;
  --ct-side: color-mix(in srgb, var(--surface-2) 70%, transparent);
  --ct-motif:
    radial-gradient(86% 44% at 50% -10%, var(--ct-glow), color-mix(in srgb, var(--ct-glow) 85%, transparent) 25%, color-mix(in srgb, var(--ct-glow) 50%, transparent) 50%, color-mix(in srgb, var(--ct-glow) 15%, transparent) 75%, transparent),
    radial-gradient(circle at 14px 16px, transparent 5.5px, var(--ct-ring) 5.6px 6.6px, transparent 6.7px),
    radial-gradient(circle at 23px 16px, transparent 5.5px, var(--ct-ring) 5.6px 6.6px, transparent 6.7px),
    conic-gradient(from 0deg at 46px 46px, transparent 75%, var(--ct-blk) 0) 0 0 / 64px 64px;
}
html.night .ct-page {
  --ct-mine: rgba(24, 128, 118, .45);
  --ct-mine-line: rgba(169, 233, 201, .2);
  --ct-them: rgba(232, 246, 236, .075);
  --ct-them-line: rgba(232, 246, 236, .09);
  --ct-pub: rgba(185, 148, 74, .15);
  --ct-pub-line: rgba(240, 217, 163, .38);
  --ct-thread: rgba(2, 16, 14, .34);
  --ct-ring: rgba(232, 246, 236, .038);
  --ct-blk: rgba(169, 233, 201, .03);
  --ct-glow: rgba(169, 233, 201, .06);
  --ct-hot: #b9f055;
  --ct-badge: #b9f055;
  --ct-badge-ink: #072521;
  --ct-side: rgba(2, 16, 14, .18);
}

/* shared bits */
.ct-sr { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.ct-ask { display: inline-flex; align-items: center; gap: 8px; margin: 0; color: var(--text-2); font-size: var(--fs-small); }
.ct-spin { flex: none; width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--border-strong); border-top-color: var(--lime, var(--brand)); animation: ct-spin .8s linear infinite; }
@keyframes ct-spin { to { transform: rotate(360deg); } }
.ct-ok { margin: 0; color: var(--ok); font-size: var(--fs-small); font-weight: 600; }
.ct-err { margin: 12px 0 0; color: var(--bad); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-bad { color: var(--bad); }
.ct-box { padding: 10px 14px; border-radius: 14px; background: var(--bad-soft); }
.ct-box p { margin: 0 0 10px; }
.ct-how { margin: 0; color: var(--text-3); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-how.block { color: var(--warn); }
input:focus-visible, textarea:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }
button:focus-visible, a:focus-visible, .ct-msg:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
.ct-linkbtn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 2px; border: 0; background: none; color: var(--brand); font: 600 var(--fs-small) var(--font); cursor: pointer; }
.ct-linkbtn :deep(.icon) { width: 13px; height: 13px; }
.ct-linkbtn:hover { text-decoration: underline; }

/* round icon buttons, as in the wallet */
.ct-ib { flex: none; display: inline-grid; place-items: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--text-2); cursor: pointer; transition: background .15s, color .15s; }
.ct-ib:hover, .ct-ib.on { background: var(--chip-on); color: var(--text); }
.ct-ib :deep(.icon) { width: 18px; height: 18px; }
.ct-ib.sm { width: 30px; height: 30px; }
.ct-ib.sm :deep(.icon) { width: 15px; height: 15px; }

/* avatars: a tone from the address, the initials of the saved name (or two characters of the address) */
.ct-av { flex: none; display: inline-grid; place-items: center; width: 46px; height: 46px; border-radius: 50%; font: 600 14px/1 var(--font); letter-spacing: .03em; color: #f3f7ee; font-style: normal; text-shadow: 0 1px 1px rgba(0, 0, 0, .22); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .14), inset 0 -8px 14px rgba(0, 0, 0, .12); }
.ct-av.sq { border-radius: 15px; }
.ct-av.md { width: 40px; height: 40px; font-size:var(--fs-label); }
.ct-av.lg { width: 88px; height: 88px; font-size: 26px; }
.ct-av.sq.lg { border-radius: 28px; }
.ct-av.xs { width: 26px; height: 26px; font-size: 9.5px; }
.ct-av.sq.xs { border-radius: 8px; }
.ct-av.ghost { visibility: hidden; }
.av0 { background: linear-gradient(150deg, #17857a, #0b5450); }
.av1 { background: linear-gradient(150deg, #4f8446, #2f5629); }
.av2 { background: linear-gradient(150deg, #3f7789, #284f5e); }
.av3 { background: linear-gradient(150deg, #9a7936, #634a1c); }
.av4 { background: linear-gradient(150deg, #6c8963, #42583d); }
.av5 { background: linear-gradient(150deg, #9a604a, #6b3f2e); }
/* sender names in groups: the same six tones, light enough to read */
.t0 { color: #0d6e64; } .t1 { color: #3d6e35; } .t2 { color: #2f6476; } .t3 { color: #82621f; } .t4 { color: #4f6b48; } .t5 { color: #8a4c34; }
html.night .t0 { color: #7fd6c9; } html.night .t1 { color: #a9d59b; } html.night .t2 { color: #9cc9da; }
html.night .t3 { color: #e3c37f; } html.night .t4 { color: #bcd3b4; } html.night .t5 { color: #e5a98f; }

/* the messenger */
.ct-app { position: relative; display: grid; grid-template-columns: 360px minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: clamp(560px, calc(100dvh - 200px), 940px); overflow: hidden; padding: 0; }
.ct-strip { grid-row: 1; grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 4px 18px; padding: 9px 18px; border-bottom: 1px solid color-mix(in srgb, var(--warn) 30%, transparent); background: var(--warn-soft); color: var(--text); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-strip span { display: inline-flex; align-items: center; gap: 7px; }
.ct-strip :deep(.icon) { width: 14px; height: 14px; flex: none; color: var(--warn); }
.ct-side { grid-row: 2; grid-column: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; border-right: 1px solid var(--border); background: var(--ct-side); }
.ct-side-top { display: flex; align-items: center; gap: 4px; padding: 14px 12px 6px 14px; }
.ct-tabs { flex: 1; display: flex; padding: 4px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); }
.ct-tabs button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 34px; border: 0; border-radius: 999px; background: none; color: var(--text-2); font: 600 var(--fs-small) var(--font); cursor: pointer; transition: background .2s, color .2s; }
.ct-tabs button:hover { color: var(--text); }
.ct-tabs button.on { background: var(--chip-on); color: var(--chip-on-fg); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .06); }
.ct-tabs small { min-width: 20px; padding: 1px 6px; border-radius: 999px; background: var(--surface-2); color: var(--text-3); font: 600 var(--fs-label)/var(--lh-label) var(--mono); }
.ct-tabs small.hot, .ct-chips small, .ct-archrow small.hot { background: var(--ct-badge); color: var(--ct-badge-ink); }
.ct-find { display: grid; gap: 10px; padding: 6px 14px 8px; }
.ct-search-box { display: flex; align-items: center; gap: 8px; height: 40px; padding: 0 6px 0 14px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text-3); cursor: text; transition: border-color .15s; }
.ct-search-box:focus-within { border-color: color-mix(in srgb, var(--brand) 55%, transparent); }
.ct-search-box > :deep(.icon) { width: 15px; height: 15px; flex: none; }
.ct-search-box input { flex: 1; min-width: 0; height: 36px; padding: 0; border: 0; background: none; color: var(--text); font: var(--fs-body) var(--font); }
.ct-search-box input:focus-visible { outline: 0; }
.ct-search-box input::-webkit-search-cancel-button { display: none; }
.ct-clear { display: grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: 50%; background: none; color: var(--text-3); cursor: pointer; }
.ct-clear:hover { background: var(--chip-on); color: var(--text); }
.ct-clear :deep(.icon) { width: 13px; height: 13px; }
.ct-chips { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; }
.ct-chips::-webkit-scrollbar { display: none; }
.ct-chips button { flex: none; display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 13px; border-radius: 999px; border: 1px solid var(--border); background: none; color: var(--text-2); font: 600 var(--fs-small) var(--font); cursor: pointer; transition: background .15s, color .15s, border-color .15s; }
.ct-chips button:hover { color: var(--text); border-color: var(--border-strong); }
.ct-chips button.on { background: var(--chip-on); border-color: transparent; color: var(--chip-on-fg); }
.ct-chips small { min-width: 18px; padding: 0 5px; border-radius: 999px; font: 600 var(--fs-label)/var(--lh-label) var(--mono); text-align: center; }
.ct-archrow { display: flex; align-items: center; gap: 14px; margin: 0 8px; padding: 8px 12px 8px 18px; border: 0; border-radius: 16px; background: none; color: var(--text); text-align: left; cursor: pointer; }
.ct-archrow:hover { background: var(--surface-2); }
.ct-archic { display: grid; place-items: center; width: 28px; height: 28px; color: var(--brand); }
.ct-archic :deep(.icon) { width: 18px; height: 18px; }
.ct-archt { flex: 1; font: 600 var(--fs-small) var(--font); }
.ct-archrow small { min-width: 20px; padding: 1px 6px; border-radius: 999px; color: var(--text-3); font: 600 var(--fs-mono)/var(--lh-mono) var(--mono); text-align: center; }
.ct-archhead { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 0 8px; padding: 2px 14px 8px 8px; }
.ct-archhead b { font: 600 var(--fs-body) var(--font); }
.ct-archhead span { grid-column: 2; color: var(--text-3); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.ct-new { padding: 8px 14px 12px; }
/* the saved contacts show as chips below, so the browser's own list arrow would only cover the text */
.ct-new input::-webkit-calendar-picker-indicator { display: none !important; }
.ct-new input:placeholder-shown { font-family: var(--font); }
.ct-new label { display: block; margin-bottom: 8px; color: var(--text-3); font: 600 var(--fs-label) var(--font); letter-spacing: var(--ls-label); text-transform: uppercase; }
.ct-row { display: flex; gap: 8px; }
.ct-row input { flex: 1; min-width: 0; height: 40px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--text); font-size: var(--fs-body); }
.ct-row .btn { height: 40px; flex: none; }
.ct-row .btn :deep(.icon) { width: 14px; height: 14px; }
.ct-contacts { display: flex; gap: 6px; margin: 12px -14px 0; padding: 0 14px 2px; overflow-x: auto; scrollbar-width: none; }
.ct-contacts::-webkit-scrollbar { display: none; }
.ct-contacts button { flex: none; display: inline-flex; align-items: center; gap: 7px; height: 34px; padding: 0 12px 0 5px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); font: 500 var(--fs-small) var(--font); cursor: pointer; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-contacts button:hover, .ct-contacts button.on { border-color: var(--border-strong); background: var(--chip-on); }
.ct-list { list-style: none; margin: 0; padding: 2px 8px 8px; }
.ct-list li { position: relative; display: flex; align-items: center; border-radius: 18px; transition: background .15s; }
.ct-list li:hover { background: var(--surface-2); }
.ct-list li.on { background: var(--chip-on); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .05); }
.ct-rowb { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; padding: 10px 6px 10px 10px; border: 0; border-radius: 18px; background: none; color: var(--text); text-align: left; cursor: pointer; -webkit-touch-callout: none; }
.ct-rowmore { flex: none; display: grid; place-items: center; width: 30px; height: 30px; margin-right: 6px; border: 0; border-radius: 50%; background: none; color: var(--text-3); cursor: pointer; opacity: 0; transition: opacity .15s, background .15s; }
.ct-list li:hover .ct-rowmore, .ct-list li:focus-within .ct-rowmore, .ct-rowmore[aria-expanded='true'] { opacity: 1; }
.ct-rowmore:hover { background: var(--chip-on); color: var(--text); }
.ct-rowmore :deep(.icon) { width: 16px; height: 16px; }
.ct-li { display: grid; gap: 4px; min-width: 0; flex: 1; }
.ct-li-top, .ct-li-bot { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ct-who { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-small); font-weight: 600; }
.ct-who.mono { font: 500 var(--fs-mono) var(--mono); }
.ct-li-top .ct-time { margin-left: auto; }
.ct-kindic { width: 12px !important; height: 12px !important; flex: none; color: var(--text-3); }
.ct-time { flex: none; color: var(--text-3); font: 500 var(--fs-mono) var(--mono); }
.ct-time.hot { color: var(--ct-hot); font-weight: 600; }
.ct-prev { flex: 1; min-width: 0; color: var(--text-2); font-size: var(--fs-small); line-height: var(--lh-small); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-prev :deep(.icon.ct-prev-ic) { width: 12px; height: 12px; margin: -2px 5px 0 0; vertical-align: middle; color: var(--text-3); }
.ct-prev :deep(.icon.ct-prev-ic.lock) { color: var(--brand); }
.ct-marks { flex: none; display: inline-flex; align-items: center; gap: 6px; }
.ct-mk { width: 13px !important; height: 13px !important; flex: none; color: var(--text-3); }
.ct-name .ct-mk { margin-left: 8px; vertical-align: -1px; }
.ct-badge { display: inline-grid; place-items: center; min-width: 21px; height: 21px; padding: 0 6px; border-radius: 999px; background: var(--ct-badge); color: var(--ct-badge-ink); font: 600 var(--fs-mono)/1 var(--mono); }
.ct-badge.dot { min-width: 12px; width: 12px; height: 12px; padding: 0; }
.ct-badge.mute { background: var(--text-3); color: var(--bg); }
.ct-empty { margin: 0; padding: 24px 18px; color: var(--text-3); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-empty-box { display: grid; justify-items: center; gap: 10px; margin: auto; padding: 40px 24px; text-align: center; }
.ct-empty-box :deep(.icon) { width: 22px; height: 22px; color: var(--text-3); }
.ct-empty-box p { margin: 0; max-width: 30ch; }
.ct-bubbleish { align-self: center; margin: auto; max-width: 340px; padding: 26px 26px 24px; border-radius: 24px; border: 1px solid var(--border); background: var(--surface); }
.ct-bubbleish p { color: var(--text); font-weight: 600; }
.ct-bubbleish span { color: var(--text-3); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-older { margin: 4px 16px 16px; justify-content: center; }
.ct-sfoot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 18px 12px; border-top: 1px solid var(--border); color: var(--text-3); font: 500 var(--fs-mono) var(--mono); }
.ct-relay { display: inline-flex; align-items: center; gap: 7px; }
.ct-relay i { width: 7px; height: 7px; border-radius: 50%; background: var(--text-3); }
.ct-relay.on i { background: var(--lime, var(--ok)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--lime, var(--ok)) 18%, transparent); }
.ct-relay.busy i, .ct-relay.off i { background: var(--warn); }

/* groups: the forms fold out */
.ct-gnew { display: grid; gap: 10px; margin: 4px 14px 8px; padding: 16px; border-radius: 20px; border: 1px solid var(--border); background: var(--surface-2); }
.ct-gnew label, .ct-follow label { margin-bottom: 0; }
.ct-follow label { margin-bottom: 8px; }
.ct-gnew input, .ct-gnew textarea, .ct-gadd textarea { width: 100%; padding: 9px 12px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--text); font-size: var(--fs-body); }
.ct-gnew textarea, .ct-gadd textarea { resize: vertical; min-height: 64px; font-family: var(--mono); font-size: var(--fs-small); }
.ct-gnew .ct-seg { justify-self: start; }
.ct-gnew .ct-act { margin-top: 2px; }
.ct-pad { margin: 0; padding: 10px 16px 0; }
.ct-ask-card { margin: 8px 14px 0; padding: 14px 16px; border-radius: 18px; border: 1px solid var(--border-strong); background: var(--surface-2); }
.ct-ask-card .ct-act { margin-top: 10px; }

/* the open conversation */
.ct-main { grid-row: 2; grid-column: 2; position: relative; display: flex; min-width: 0; min-height: 0; }
.ct-conv { position: relative; flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.ct-head { display: flex; align-items: center; gap: 10px; min-height: 68px; padding: 10px 14px 10px 18px; border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--surface-2) 50%, transparent); }
.ct-avbtn { flex: none; padding: 0; border: 0; border-radius: 50%; background: none; cursor: pointer; }
.ct-avbtn:has(.sq) { border-radius: 15px; }
.ct-head-t { display: grid; gap: 2px; min-width: 0; flex: 1; }
.ct-head-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; min-width: 0; }
.ct-head a { color: var(--text-2); font-size: var(--fs-small); text-decoration: none; }
.ct-head-t > .ct-head-sub:first-child a { color: var(--text); font-size: var(--fs-small); font-weight: 600; }
.ct-head a:hover { color: var(--brand); }
.ct-name { font-size: var(--fs-body); font-weight: 600; letter-spacing: var(--ls-body); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-state { display: inline-flex; align-items: center; gap: 6px; color: var(--text-3); font-size: var(--fs-label); min-width: 0; }
.ct-state :deep(.icon) { width: 12px; height: 12px; flex: none; }
.ct-one { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-state i { width: 6px; height: 6px; border-radius: 50%; background: var(--text-3); flex: none; }
.ct-state.ok { color: var(--text-2); }
.ct-state.ok i { background: var(--lime, var(--ok)); }
.ct-state.wait i { background: var(--warn); }
.ct-save { margin-left: auto; flex-shrink: 0; border-radius: 999px; }
.ct-save.on { background: var(--chip-on); }
.ct-save :deep(.icon) { width: 13px; height: 13px; }
.ct-namef { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.ct-namef input { flex: 1 1 180px; min-width: 0; height: 34px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--text); font-size: var(--fs-body); }
.ct-back { display: none; }
.ct-selbar { display: flex; align-items: center; gap: 10px; min-height: 68px; padding: 10px 14px; border-bottom: 1px solid var(--border); background: var(--chip-on); }
.ct-selbar b { flex: 1; font: 600 var(--fs-body) var(--font); }
.ct-selbar .btn { border-radius: 999px; }
.ct-selbar .btn :deep(.icon) { width: 13px; height: 13px; }

/* the thread: chain links and blocks, very faint, behind the bubbles */
/* the rings stay behind the thread (on the wrapper, which does not scroll), so the thread itself scrolls on the compositor */
.ct-tw { position: relative; flex: 1; min-height: 0; display: flex;
  background-color: var(--ct-thread); background-image: var(--ct-motif); background-size: 100% 100%, 64px 64px, 64px 64px, 64px 64px; background-repeat: no-repeat, repeat, repeat, repeat; }
.ct-thread { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 3px; padding: 10px 24px 18px; overflow-y: auto; overscroll-behavior: contain; }
.ct-dayset { display: flex; flex-direction: column; gap: 3px; }
.ct-day { display: flex; justify-content: center; margin: 12px 0 8px; pointer-events: none; }
.ct-day span { padding: 5px 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); color: var(--text-2); font: 600 var(--fs-label) var(--font); letter-spacing: 0; box-shadow: 0 2px 8px rgba(0, 0, 0, .12); }
.ct-line { position: relative; display: flex; align-items: flex-end; gap: 8px; max-width: min(78%, 620px); margin-top: 8px; border-radius: 20px; transition: background .3s; }
.ct-line.run { margin-top: 0; }
.ct-line.mine { align-self: flex-end; flex-direction: row-reverse; }
.ct-line.flash .ct-msg { box-shadow: 0 0 0 3px color-mix(in srgb, var(--lime, var(--brand)) 45%, transparent); }
.ct-msg { position: relative; min-width: 0; max-width: 100%; padding: 8px 12px 6px; border-radius: 18px 18px 18px 6px; background: var(--ct-them); border: 1px solid var(--ct-them-line); box-shadow: 0 1px 1px rgba(0, 0, 0, .1); cursor: default; }
.ct-line.run:not(.mine) .ct-msg { border-top-left-radius: 8px; }
.ct-msg.mine { border-radius: 18px 18px 6px 18px; background: var(--ct-mine); border-color: var(--ct-mine-line); }
.ct-line.run.mine .ct-msg { border-top-right-radius: 8px; }
.ct-msg.open { background: var(--ct-pub); border: 1px dashed var(--ct-pub-line); }
.ct-msg.k-waiting { border-style: dashed; border-color: color-mix(in srgb, var(--warn) 45%, transparent); }
.ct-msg.warn { border-color: color-mix(in srgb, var(--bad) 55%, transparent); }
.ct-msg.going { opacity: .82; }
.ct-msg.failed { border: 1px solid color-mix(in srgb, var(--bad) 60%, transparent); background: color-mix(in srgb, var(--bad) 8%, var(--surface)); }
/* stacked combining marks stay inside the bubble (they could cover the next message and the warnings under it); 3px of room
   above and below for accents */
.ct-text { margin: -3px 0; padding: 3px 0; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--fs-body); line-height: var(--lh-body); }
.ct-from { margin: 0 0 2px; font: 600 var(--fs-small) var(--font); }
.ct-from.mono { font-family: var(--mono); font-weight: 500; font-size: var(--fs-mono); }
.ct-quote { display: grid; gap: 1px; width: 100%; margin: 2px 0 6px; padding: 6px 10px; border: 0; border-left: 3px solid var(--brand); border-radius: 8px; background: color-mix(in srgb, var(--text) 6%, transparent); color: var(--text-2); font: var(--fs-small)/var(--lh-small) var(--font); text-align: left; cursor: pointer; }
p.ct-quote { cursor: default; }
.ct-quote b { color: var(--brand); font-size: var(--fs-small); }
.ct-quote span { overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; white-space: pre-wrap; overflow-wrap: anywhere; }
.ct-paid { display: flex; align-items: center; gap: 6px; margin: 0 0 6px; color: var(--ok); font: 600 var(--fs-small) var(--font); }
.ct-paid.note { color: var(--text-2); font-weight: 500; }
.ct-paid :deep(.icon) { width: 14px; height: 14px; flex: none; }
.ct-warn { margin: 8px 0 0; color: var(--bad); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-msg footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 2px 8px; margin-top: 4px; color: var(--text-3); font: 500 var(--fs-label) var(--mono); }
.ct-msg footer :deep(.icon) { width: 11px; height: 11px; }
.ct-msg footer a { color: inherit; text-decoration: none; }
.ct-msg footer a:hover { color: var(--brand); }
.ct-blk { display: inline-flex; align-items: center; gap: 3px; padding: 6px 0; margin: -6px 0; }
.ct-onchain { color: var(--brand); }
html.night .ct-onchain { color: var(--lime, var(--brand)); }
.ct-going { animation: ct-pulse 1.4s ease-in-out infinite; }
@keyframes ct-pulse { 50% { opacity: .35; } }
.ct-tag { display: inline-flex; align-items: center; gap: 4px; margin-right: auto; padding: 1px 7px 1px 5px; border-radius: 999px; background: color-mix(in srgb, var(--text) 6%, transparent); color: var(--text-2); font: 600 var(--fs-label) var(--font); letter-spacing: 0; }
.ct-tag.k-public { background: color-mix(in srgb, #b9944a 20%, transparent); color: #7a5a17; }
.ct-tag.k-private { background: color-mix(in srgb, #0b6b5d 14%, transparent); color: #0b5c50; }
.ct-tag.k-waiting { background: var(--warn-soft); color: var(--warn); }
html.night .ct-tag.k-public { color: #f0d9a3; }
html.night .ct-tag.k-private { background: rgba(169, 233, 201, .12); color: #a9e9c9; }
html.night .ct-tag.k-locked { background: rgba(232, 246, 236, .08); color: #d3f5e3; }
.ct-again { margin: 4px 0 0; color: var(--text-3); font-size: var(--fs-small); }
.ct-center { align-self: center; text-align: center; }
.ct-jobacts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.ct-jobacts .btn { border-radius: 999px; }
/* the actions of one message: on hover or focus with a mouse; a long press (or the keyboard's menu key) on touch */
.ct-acts { flex: none; align-self: center; display: none; gap: 2px; }
@media (hover: hover) {
  .ct-line:hover .ct-acts, .ct-line:focus-within .ct-acts { display: inline-flex; }
}
.ct-thread.picking .ct-acts { display: none !important; }
.ct-thread.picking .ct-line { cursor: pointer; }
.ct-line.picked { background: color-mix(in srgb, var(--brand) 12%, transparent); }
.ct-pickbox { flex: none; align-self: center; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; border: 2px solid var(--border-strong); color: var(--ct-badge-ink); }
.ct-line.picked .ct-pickbox { border-color: var(--ct-badge); background: var(--ct-badge); }
.ct-pickbox :deep(.icon) { width: 13px; height: 13px; }
.ct-gmem .ct-reply { padding: 8px 6px; border: 0; background: none; color: var(--text-3); font: 600 var(--fs-small) var(--font); cursor: pointer; }
.ct-gmem .ct-reply:hover { color: var(--brand); }
@media (hover: none) {
  .ct-msg, .ct-rowb { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
  .ct-rowmore { opacity: .7; }
}
.ct-jump { position: absolute; right: 18px; bottom: 14px; z-index: 3; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); box-shadow: 0 6px 18px rgba(0, 0, 0, .22); cursor: pointer; }
.ct-jump :deep(.icon) { width: 18px; height: 18px; }
.ct-jump b { position: absolute; top: -7px; right: -5px; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 999px; background: var(--ct-badge); color: var(--ct-badge-ink); font: 600 var(--fs-label)/20px var(--mono); text-align: center; }

.ct-pick { grid-row: 2; display: grid; place-content: center; justify-items: center; gap: 10px; width: 100%; padding: 32px; text-align: center; color: var(--text-3); font-size: var(--fs-small);
  background-color: var(--ct-thread); background-image: var(--ct-motif); background-size: 100% 100%, 64px 64px, 64px 64px, 64px 64px; background-repeat: no-repeat, repeat, repeat, repeat; }
.ct-pick b { color: var(--text); font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); max-width: 22ch; }
.ct-pick .btn { margin-top: 8px; border-radius: 999px; }
.ct-pick .btn :deep(.icon) { width: 14px; height: 14px; }
.ct-pick-ic { display: grid; place-items: center; width: 64px; height: 64px; margin-bottom: 6px; border-radius: 22px; border: 1px solid var(--border-strong); background: var(--surface); }
.ct-pick-ic :deep(.icon) { width: 24px; height: 24px; color: var(--brand); }

/* the info panel: beside the chat on wide screens, over it on smaller ones */
.ct-drawer { flex: none; display: flex; flex-direction: column; width: 360px; min-height: 0; border-left: 1px solid var(--border); background: var(--surface); }
.ct-dh { display: flex; align-items: center; gap: 10px; min-height: 68px; padding: 10px 14px; border-bottom: 1px solid var(--border); }
.ct-dh b { font: 600 var(--fs-body) var(--font); }
.ct-db { flex: 1; min-height: 0; overflow-y: auto; display: grid; grid-auto-rows: max-content; align-content: start; gap: 16px; padding: 22px 20px 26px; }
.ct-id { display: grid; justify-items: center; gap: 6px; padding-bottom: 6px; text-align: center; }
.ct-id .ct-av { margin-bottom: 8px; }
.ct-id-n { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); overflow-wrap: anywhere; }
.ct-id-n.mono { font: 500 var(--fs-body) var(--mono); }
.ct-id-sub { display: inline-flex; align-items: center; gap: 6px; color: var(--text-2); font-size: var(--fs-small); }
.ct-id-sub :deep(.icon) { width: 13px; height: 13px; }
.ct-field { display: grid; gap: 8px; padding: 14px; border-radius: 18px; background: var(--surface-2); }
.ct-fl, .ct-dsub { margin: 0; color: var(--text-3); font: 600 var(--fs-label) var(--font); letter-spacing: var(--ls-label); text-transform: uppercase; }
.ct-field code { overflow-wrap: anywhere; font-size: var(--fs-mono); line-height: var(--lh-mono); color: var(--text); }
.ct-fa { display: flex; flex-wrap: wrap; gap: 6px; }
.ct-fa .btn { border-radius: 999px; text-decoration: none; }
.ct-fa .btn :deep(.icon) { width: 13px; height: 13px; }
.ct-toggles { display: grid; border-radius: 18px; background: var(--surface-2); overflow: hidden; }
.ct-tg { display: flex; align-items: center; gap: 12px; min-height: 48px; padding: 0 16px; border: 0; border-bottom: 1px solid var(--border); background: none; color: var(--text); font: 500 var(--fs-small) var(--font); text-align: left; cursor: pointer; }
.ct-tg:last-child { border-bottom: 0; }
.ct-tg:hover { background: var(--chip-on); }
.ct-tg > :deep(.icon) { width: 16px; height: 16px; color: var(--text-2); flex: none; }
.ct-tg span { flex: 1; }
.ct-sw { position: relative; flex: none; width: 36px; height: 20px; border-radius: 999px; background: var(--border-strong); transition: background .2s; }
.ct-sw::after { content: ''; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--surface); box-shadow: 0 1px 2px rgba(0, 0, 0, .25); transition: transform .2s; }
.ct-tg[aria-pressed='true'] .ct-sw { background: var(--brand); }
html.night .ct-tg[aria-pressed='true'] .ct-sw { background: var(--lime, var(--brand)); }
.ct-tg[aria-pressed='true'] .ct-sw::after { transform: translateX(16px); }
html.night .ct-sw::after { background: #f3f7ee; }
.ct-dl { display: grid; margin: 0; }
.ct-dl > div { display: flex; justify-content: space-between; gap: 16px; padding: 10px 2px; border-bottom: 1px solid var(--border); font-size: var(--fs-small); }
.ct-dl > div:last-child { border-bottom: 0; }
.ct-dl dt { color: var(--text-3); }
.ct-dl dd { margin: 0; text-align: right; overflow-wrap: anywhere; }
.ct-dl a { color: var(--brand); text-decoration: none; }
.ct-dl a:hover { text-decoration: underline; }
.ct-danger { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 44px; border: 1px solid color-mix(in srgb, var(--bad) 35%, transparent); border-radius: 999px; background: none; color: var(--bad); font: 600 var(--fs-small) var(--font); cursor: pointer; }
.ct-danger:hover { background: var(--bad-soft); }
.ct-danger :deep(.icon) { width: 15px; height: 15px; }

/* group members (inside the info panel) */
.ct-gpanel { display: grid; gap: 12px; }
.ct-glink { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; color: var(--text-3); font-size: var(--fs-label); text-transform: uppercase; letter-spacing: var(--ls-label); }
.ct-glink code { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; padding: 6px 10px; border-radius: 10px; background: var(--bg); font-size: var(--fs-mono); color: var(--text); text-transform: none; letter-spacing: 0; }
.ct-glink .btn { text-transform: none; letter-spacing: 0; border-radius: 999px; }
.ct-gmem { list-style: none; display: grid; gap: 2px; margin: 0; padding: 0; }
.ct-gmem li { display: flex; align-items: center; gap: 10px; min-height: 40px; font-size: var(--fs-small); }
.ct-gmem-n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-gmem-n.mono { font-family: var(--mono); font-size: var(--fs-mono); }
.ct-gmem small { flex: none; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--text-3); font: 600 var(--fs-label) var(--font); text-transform: uppercase; letter-spacing: var(--ls-label); }
.ct-gmem small.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 40%, transparent); }
.ct-gmem .ct-reply, .ct-gmem .btn { margin: 0 0 0 auto; }
.ct-gadd { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: end; }
.ct-gpanel .ct-act { margin-top: 0; }
.ct-gpanel .ct-act:empty { display: none; }

/* the composer: stays at the foot of the conversation */
.ct-compose { display: grid; gap: 8px; padding: 10px 18px 14px; border-top: 1px solid var(--border); background: color-mix(in srgb, var(--surface-2) 50%, transparent); }
.ct-ro { padding-block: 16px; }
.ct-box-in { display: grid; border-radius: 24px; border: 1px solid var(--border-strong); background: var(--bg); transition: border-color .2s, box-shadow .2s; }
.ct-box-in:focus-within { border-color: color-mix(in srgb, var(--brand) 60%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 14%, transparent); }
.ct-box-in.pub { border-style: dashed; border-color: var(--ct-pub-line); }
.ct-box-in textarea { width: 100%; min-height: 52px; max-height: 200px; resize: none; padding: 13px 16px 4px; border: 0; background: none; color: var(--text); font: var(--fs-body)/var(--lh-body) var(--font); field-sizing: content; }
.ct-box-in textarea:focus-visible { outline: 0; }
.ct-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 6px 8px 8px 10px; }
.ct-chip { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 999px; background: var(--surface-2); color: var(--text-2); font: 600 var(--fs-label) var(--font); }
.ct-chip.pub { background: var(--ct-pub); }
.ct-chip :deep(.icon) { width: 13px; height: 13px; }
.ct-send { margin-left: 0; height: 40px; padding: 0 18px; border-radius: 999px; }
.ct-send :deep(.icon) { width: 15px; height: 15px; }
.ct-nokey { margin: 0; padding: 10px 14px; border-radius: 14px; border: 1px solid color-mix(in srgb, var(--warn) 30%, transparent); background: var(--warn-soft); color: var(--text); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-replying { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 8px 8px 0; padding: 6px 6px 6px 12px; border-radius: 14px; border-left: 3px solid var(--brand); background: var(--surface-2); color: var(--text-2); font-size: var(--fs-small); }
.ct-replying span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-replying b { color: var(--brand); }
.ct-replying q { color: var(--text); }
.ct-replying button { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border: 0; border-radius: 50%; background: none; color: var(--text-3); cursor: pointer; }
.ct-replying button:hover { background: var(--chip-on); color: var(--text); }
.ct-replying :deep(.icon) { width: 14px; height: 14px; }
.ct-seg { display: inline-flex; padding: 3px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); }
.ct-seg button { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border: 0; border-radius: 999px; background: none; color: var(--text-2); font: 600 var(--fs-small) var(--font); cursor: pointer; }
.ct-seg button.on { background: var(--chip-on); color: var(--chip-on-fg); }
.ct-seg button.on.pub { background: var(--ct-pub); }
.ct-seg :deep(.icon) { width: 13px; height: 13px; }
.ct-pay { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text-3); cursor: text; }
.ct-pay:focus-within { border-color: var(--border-strong); }
.ct-pay :deep(.icon) { width: 14px; height: 14px; flex: none; }
.ct-pay input { width: 64px; height: 30px; padding: 0; border: 0; background: none; color: var(--text); font: var(--fs-small) var(--mono); }
.ct-pay input:focus-visible { outline: 0; }
.ct-pay em { font: 500 var(--fs-mono) var(--mono); font-style: normal; }
.ct-count { margin-left: auto; color: var(--text-3); font: 500 var(--fs-mono) var(--mono); }
.ct-count.over { color: var(--bad); }
.ct-compose > .ct-how { padding: 0 6px; }
.ct-compose > .ct-ask, .ct-compose > .ct-ok, .ct-compose > .ct-err { margin: 0; padding: 0 6px; }

/* menus, the message info and the short notes: on top of the page */
.ct-veil { position: fixed; inset: 0; z-index: 90; background: transparent; }
.ct-veil.sheet, .ct-veil.dim { background: rgba(2, 12, 11, .46); }
.ct-menu { position: fixed; z-index: 91; min-width: 220px; max-width: min(300px, calc(100vw - 16px)); padding: 6px; border-radius: 18px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); box-shadow: 0 18px 48px rgba(0, 0, 0, .28), 0 2px 6px rgba(0, 0, 0, .12); }
.ct-menu.sheet { left: 0; right: 0; bottom: 0; top: auto; max-width: none; padding: 6px 10px calc(14px + env(safe-area-inset-bottom)); border-radius: 26px 26px 0 0; border-bottom: 0; }
.ct-menu-h { display: grid; justify-items: center; gap: 10px; margin: 0; padding: 4px 12px 10px; color: var(--text-3); font: 600 var(--fs-small) var(--font); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-menu-h i { width: 40px; height: 4px; border-radius: 999px; background: var(--border-strong); }
.ct-mi { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 40px; padding: 0 12px; border: 0; border-radius: 12px; background: none; color: var(--text); font: 500 var(--fs-small) var(--font); text-align: left; text-decoration: none; cursor: pointer; }
.ct-menu.sheet .ct-mi { min-height: 48px; font-size: var(--fs-body); }
.ct-mi:hover, .ct-mi:focus-visible { background: var(--chip-on); outline: 0; }
.ct-mi :deep(.icon) { width: 17px; height: 17px; flex: none; color: var(--text-2); }
.ct-mi.bad, .ct-mi.bad :deep(.icon) { color: var(--bad); }
.ct-dialog { position: fixed; z-index: 92; left: 50%; top: 50%; transform: translate(-50%, -50%); display: grid; gap: 14px; width: min(440px, calc(100vw - 24px)); max-height: calc(100dvh - 32px); overflow-y: auto; padding: 18px 20px 20px; border-radius: 26px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); box-shadow: 0 24px 64px rgba(0, 0, 0, .35); }
.ct-dialog header { display: flex; align-items: center; justify-content: space-between; }
.ct-dialog header b { font: 600 var(--fs-body) var(--font); }
.ct-mi-text { margin: 0; max-height: 160px; overflow-y: auto; padding: 10px 14px; border-radius: 14px; border-left: 3px solid var(--brand); background: var(--surface-2); white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-mi-kind { display: flex; gap: 10px; margin: 0; color: var(--text-2); font-size: var(--fs-small); line-height: var(--lh-small); }
.ct-mi-kind :deep(.icon) { flex: none; width: 16px; height: 16px; margin-top: 2px; color: var(--brand); }
.ct-mi-kind b { color: var(--text); }
.ct-toast { position: fixed; z-index: 93; left: 50%; bottom: calc(20px + env(safe-area-inset-bottom)); transform: translateX(-50%); display: flex; align-items: center; gap: 14px; max-width: min(560px, calc(100vw - 24px)); padding: 10px 10px 10px 18px; border-radius: 999px; background: #072e2b; color: #f3f7ee; font-size: var(--fs-small); line-height: var(--lh-small); box-shadow: 0 12px 32px rgba(0, 0, 0, .3); }
.ct-toast button { flex: none; height: 32px; padding: 0 14px; border: 0; border-radius: 999px; background: #b9f055; color: #072521; font: 600 var(--fs-small) var(--font); cursor: pointer; }
html.night .ct-toast { background: #f3f7ee; color: #072e2b; }
html.night .ct-menu, html.night .ct-dialog { background: #0c2c28; border-color: rgba(232, 246, 236, .16); }

/* the head of the page shrinks once the chat is open: the conversation gets the screen */
.page-head.ct-compact { padding-block: 10px 14px; }
.page-head.ct-compact :deep(h1) { margin-top: 8px; font-size: var(--fs-h2); }
.ct-row input::placeholder { font-family: var(--font); letter-spacing: 0; }

@media (prefers-reduced-motion: reduce) {
  .ct-spin, .ct-going { animation: none; }
}

/* the info panel over the chat on medium screens */
@media (max-width: 1180px) {
  .ct-drawer { position: absolute; inset: 0 0 0 auto; z-index: 5; width: min(380px, 100%); box-shadow: -18px 0 40px rgba(0, 0, 0, .25); }
}

/* phones and narrow windows */
@media (max-width: 860px) {
  .ct-open { grid-template-columns: 1fr; padding: 24px 20px; gap: 28px; }
  .ct-app { grid-template-columns: 1fr; height: calc(100dvh - 140px); min-height: 520px; }
  .ct-side { grid-column: 1; border-right: 0; }
  .ct-main { grid-column: 1; }
  .ct-app.ct-in .ct-side { display: none; }
  .ct-app:not(.ct-in) .ct-main { display: none; }
  .ct-back { display: inline-grid; width: 40px; height: 40px; margin-left: -6px; }
  .ct-head { gap: 8px; min-height: 62px; padding: 8px 8px 8px 12px; }
  .ct-av { width: 48px; height: 48px; }
  .ct-av.md { width: 38px; height: 38px; font-size:var(--fs-label); }
  .ct-thread { padding: 8px 10px 14px; }
  .ct-line { max-width: 88%; }
  .ct-compose { padding: 8px 8px 10px; }
  .ct-lbl { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .ct-save { width: 40px; height: 40px; padding: 0; justify-content: center; }
  .ct-ib { width: 40px; height: 40px; }
  .ct-count { margin-left: 0; }
  .ct-send { margin-left: auto; }
  .page-head.ct-compact { padding-block: 10px 10px; }
  .page-head.ct-compact :deep(h1) { font-size: var(--fs-h3); }
  .page-head.ct-compact :deep(h1 em) { display: none; }
  .ct-tabs button { height: 40px; }
  .ct-chips button { height: 40px; padding: 0 15px; }
  .ct-contacts button { height: 40px; }
  .ct-rowmore { width: 40px; height: 40px; margin-right: 2px; }
  .ct-archrow { min-height: 48px; }
  .ct-clear { width: 40px; height: 40px; }
  .ct-search-box { height: 44px; }
  .ct-gpanel .btn.sm, .ct-gadd .btn, .ct-fa .btn, .ct-jobacts .btn, .ct-selbar .btn { min-height: 40px; }
  .ct-gmem .ct-reply { min-height: 40px; }
  .ct-linkbtn { min-height: 40px; }
  .ct-drawer { width: 100%; box-shadow: none; }
  .ct-sfoot { padding: 8px 16px 10px; }
  .ct-blk { padding: 12px 0; margin: -12px 0; }
}
@media (max-width: 480px) {
  .ct-send > span { display: none; }
  .ct-send { width: 44px; height: 44px; padding: 0; justify-content: center; }
  .ct-strip { padding: 8px 12px; font-size: var(--fs-small); }
}
</style>
