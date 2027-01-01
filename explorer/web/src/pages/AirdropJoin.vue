<script setup>
// The human check of the airdrop, and nothing else: to join (POST /api/tasks/join) and once a month (POST /api/tasks/check). It runs a
// script of Cloudflare, so this page has a security policy of its own, offers no wallet, and is opened and left with a full page load
// (router.js, net.js wholeLoad). Address and invitation come from the airdrop page in the part of the link after #.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { PageHead, NO_ANSWER } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { tasksApi } from '../lib/net.js';
import { codeOf, isAddress, readJoinHash } from '../lib/airdrop-plan.js';
import { drawCheck } from '../lib/turnstile.js';

const given = readJoinHash(useRoute().hash);
const address = ref(given.address);
const invite = ref(given.invite);
const info = ref(null);
const who = ref(null); // what the server knows of this address
const error = ref(''); // the page cannot work at all
const msg = ref('');
const token = ref('');
const trouble = ref(false);
const busy = ref(false);
const done = ref('');
const box = ref(null), end = ref(null);
let check = null;
const back = '/points';

const monthly = computed(() => !!(who.value && who.value.joined));
const fine = computed(() => monthly.value && !who.value.checks.needed);
// joining can be over while the check of the last month is still possible for seven days
const usable = computed(() => !!(info.value && info.value.enabled && info.value.join.siteKey && (info.value.join.open || (monthly.value && !fine.value))));
const words = (e) => (NO_ANSWER.test(e.message) ? 'The server did not answer. This is usually over in a moment.' : e.message);

let asked = 0;
async function look() {
  const a = address.value.trim(), n = ++asked;
  who.value = null;
  if (!isAddress(a)) return;
  try { const r = await api(`/tasks/${a}`, tasksApi()); if (n === asked) who.value = r; } catch { /* the answer to the form says it */ }
}
async function draw() {
  trouble.value = false;
  await nextTick();
  if (!box.value || check) return;
  try {
    check = await drawCheck(box.value, { siteKey: info.value.join.siteKey, onToken: (t) => { token.value = t; if (t) trouble.value = false; }, onTrouble: () => (trouble.value = true) });
  } catch { trouble.value = true; }
}
async function load() {
  error.value = '';
  try {
    info.value = await api('/tasks', tasksApi());
    await look();
    if (usable.value && !fine.value) draw();
  } catch (e) { error.value = words(e); }
}
watch(address, () => { msg.value = ''; look(); });
watch(fine, (f) => { if (f) { if (check) check.remove(); check = null; token.value = ''; } else if (usable.value && !done.value) draw(); });

async function send() {
  msg.value = '';
  const a = address.value.trim(), code = invite.value.trim();
  if (!isAddress(a)) { msg.value = 'Paste a whole address: 0x and 40 characters.'; return; }
  if (!monthly.value && code && !codeOf(code)) { msg.value = 'This is not an invitation code. Check it, or leave it empty.'; return; }
  if (!token.value) { msg.value = 'The human check is not done yet.'; return; }
  busy.value = true;
  try {
    const what = monthly.value ? 'check' : 'join';
    const r = await post(`/tasks/${what}`, { address: a, token: token.value, ...(what === 'join' && code ? { invite: codeOf(code) } : {}) }, tasksApi());
    try { localStorage.setItem('oys-airdrop', a); } catch { /* the airdrop page asks for the address again */ }
    if (what === 'check' && r.needed) { // the month before was open too: this one comes next
      await look();
      msg.value = 'The month before is confirmed. One more check, for this month.';
      if (check) check.again();
      return;
    }
    if (check) check.remove();
    check = null;
    done.value = what;
    await nextTick();
    if (end.value) end.value.focus();
  } catch (e) {
    msg.value = words(e);
    if (check) check.again(); // a token works once
  } finally { busy.value = false; }
}
function again() {
  if (check) check.remove();
  check = null;
  draw();
}
onMounted(load);
onBeforeUnmount(() => { if (check) check.remove(); });
</script>

<template>
  <div>
    <PageHead :crumbs="['Human check']" title="One short check" quiet="that a person is here." />
    <div class="wrap desk desk-search">
      <section class="card iv aj" aria-label="Human check">
        <div v-if="done" ref="end" class="aj-end" tabindex="-1" data-test="aj-done">
          <Spot k="done" />
          <h2>{{ done === 'join' ? 'You have joined.' : 'This month is confirmed.' }}</h2>
          <p>{{ done === 'join' ? (info.started ? 'From now on, what you do on the Testnet counts.' : 'Points start on 1 February 2027. Until then there is nothing you have to do.') : 'Your days of this month count, the earlier ones too.' }}</p>
          <a class="btn primary pg-cta" :href="back">See your progress</a>
        </div>
        <div v-else-if="error" class="aj-end" role="alert" data-test="aj-down">
          <h2>The check cannot start</h2><p>{{ error }}</p>
          <button class="btn primary pg-cta" type="button" @click="load">Try again</button>
        </div>
        <div v-else-if="info && !usable && !(info.enabled && info.join.open)" class="aj-end" data-test="aj-closed">
          <h2>{{ info.over ? 'The season is over' : 'Joining is closed for the moment' }}</h2>
          <p>{{ info.over ? 'Points were counted until 31 May 2027.' : 'Please come back later. Nothing is lost: what counts is what you do after you joined.' }}</p>
          <a class="btn primary pg-cta" :href="back">Back to the airdrop</a>
        </div>
        <form v-else class="aj-form" novalidate @submit.prevent="send">
          <label class="field"><span>Your address</span><input v-model="address" class="mono" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="0x…" :disabled="busy" data-test="aj-address"></label>
          <template v-if="fine">
            <p class="aj-note" data-test="aj-fine">This address has joined, and its check of this month is done.</p>
            <a class="btn primary pg-cta" :href="back">See your progress</a>
          </template>
          <template v-else>
            <label v-if="!monthly" class="field"><span>Invitation code <i>if somebody invited you</i></span><input v-model="invite" class="mono" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" :disabled="busy" data-test="aj-invite"></label>
            <p v-else class="aj-note">This address has joined. The check is for this month.</p>
            <div class="aj-check">
              <div v-show="!trouble" ref="box" class="aj-box" data-test="aj-box"></div>
              <p v-if="!trouble && !token" class="aj-wait">The check by Cloudflare loads here.</p>
              <div v-if="trouble" class="aj-trouble" role="alert" data-test="aj-trouble"><p>The check by Cloudflare did not load. An ad blocker or a strict network can be the reason.</p><button class="btn" type="button" @click="again">Load it again</button></div>
            </div>
            <p v-if="msg" class="pg-msg" role="alert" data-test="aj-msg">{{ msg }}</p>
            <button class="btn primary pg-cta" type="submit" :disabled="busy || !token" data-test="aj-send">{{ busy ? 'One moment…' : monthly ? 'Confirm this month' : 'Join the airdrop' }}</button>
          </template>
          <p class="pg-small">Nothing is signed here. OysBio keeps the address, the day, and a mark that shows how many people joined from one network, not which network it was. No name and no e-mail.</p>
        </form>
      </section>
    </div>
  </div>
</template>

<style scoped>
.aj { padding: 30px; }
.aj-form { display: grid; gap: 18px; }
.aj .field > span { color: var(--t2); }
.aj .field i { margin-left: 6px; font-style: normal; font-weight: 400; color: var(--t3); }
.aj .field input { height: 52px; padding: 0 16px; border: 1px solid var(--border-strong); border-radius: 16px; background: #fff; color: var(--t1); font-size: 15px; }
.aj-note { margin: 0; color: var(--t2); }
.aj-check { position: relative; display: grid; align-items: center; min-height: 73px; }
.aj-check > * { grid-area: 1 / 1; }
.aj-box { position: relative; z-index: 1; min-height: 65px; }
.aj-wait { margin: 0; padding: 22px 16px; border: 1px dashed var(--border-strong); border-radius: 16px; color: var(--t3); font-size: var(--fs-small); }
.aj-box:not(:empty) + .aj-wait { visibility: hidden; }
.aj-trouble { display: flex; align-items: center; justify-content: space-between; gap: 12px 20px; flex-wrap: wrap; padding: 14px 16px; border-radius: 16px; background: var(--warn-soft); color: var(--warn); font-size: var(--fs-small); }
.aj-trouble p { flex: 1 1 260px; margin: 0; }
.aj-trouble .btn { height: 44px; }
.aj-end { display: grid; justify-items: center; gap: 12px; padding: 22px 0 10px; text-align: center; }
.aj .aj-end:focus, .aj .aj-end:focus-visible { outline: none !important; } /* focused so that it is read out; it is not a control */
.aj-end h2 { margin: 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); }
.aj-end p { margin: 0 0 10px; max-width: 44ch; color: var(--t2); }
.aj-end .pg-cta { max-width: 340px; }
@media (max-width: 720px) { .aj { padding: 22px 18px; } .aj .field input { padding: 0 12px; font-size: 13px; letter-spacing: -.02em; } }
</style>
