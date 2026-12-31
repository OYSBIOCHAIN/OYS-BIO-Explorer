<script setup>
// Token approvals, like the approval checkers of other explorers: what an address lets
// contracts spend (ERC-20 allowances, and "all items" approvals of NFT and multi-token contracts), what is allowed right now, and
// a Revoke button for each one that sends approve(spender, 0) or setApprovalForAll(spender, false) from the connected wallet. Any
// address can be checked without a wallet; only its owner can revoke.
// Data: GET /api/address/<address>/approvals (every Approval and ApprovalForAll event since block 0, read at the head).
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { formatUnits } from 'viem';
import Icon from '../components/Icon.vue';
import { PageHead, Loading } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, sendTransaction, waitForReceipt, walletError } from '../lib/wallet.js';
import { mustSucceed } from '../lib/tx-outcome.js';
import { explorerHref } from '../lib/net.js';
import { chainName } from '../lib/store.js';
import { short } from '../lib/format.js';

const route = useRoute();
const router = useRouter();
const RE = /^0x[0-9a-fA-F]{40}$/;
const typed = ref(String(route.query.address || ''));
const who = computed(() => (RE.test(String(route.query.address || '')) ? String(route.query.address).toLowerCase() : wallet.account));
const data = ref(null);
const error = ref('');
const busy = ref(false);
const showAll = ref(false);
const pending = ref({}); // key -> 'sending' | 'waiting'
const done = ref({}); // key -> { hash, block } of the revoke
const msg = ref('');

const keyOf = (a) => `${a.kind}:${a.token}:${a.spender}`;
// ended on this page, and not approved again since
const ended = (a) => { const d = done.value[keyOf(a)]; return d && !(a.active && a.lastBlock > d.block) ? d : null; };
const mine = computed(() => !!wallet.account && !!who.value && wallet.account === who.value);
const list = computed(() => (data.value ? data.value.approvals : []));
const active = computed(() => list.value.filter((a) => a.active));
const shown = computed(() => (showAll.value ? list.value : active.value));
// an unlimited approval to anything without an official OysBio label is worth a look, verified or not: a contract chooses its own
// name when it is verified
const risky = (a) => a.active && (a.unlimited || a.kind === 'all') && !a.spenderName;
const counts = computed(() => ({ active: active.value.length, unlimited: active.value.filter((a) => a.unlimited || a.kind === 'all').length, risky: active.value.filter(risky).length }));

function allowanceText(a) {
  if (a.active == null) return 'Not readable';
  if (a.kind === 'all') return a.approved ? 'All items' : 'Revoked';
  if (!a.active) return 'Revoked';
  if (a.unlimited) return 'Unlimited';
  const d = a.tokenDecimals ?? 18;
  const v = Number(formatUnits(BigInt(a.allowance), d));
  return `${v.toLocaleString('en-US', { maximumFractionDigits: v >= 1 ? 4 : 8 })} ${a.tokenSymbol || ''}`.trim();
}
const kindText = (a) => (a.kind === 'all' ? (a.tokenKind === 'ERC-1155' ? 'Multi-token' : 'NFT collection') : a.tokenKind === 'ERC-20' || !a.tokenKind ? 'Token' : a.tokenKind);

async function load(fresh = false) {
  error.value = '';
  if (!who.value) { data.value = null; return; }
  const addr = who.value;
  busy.value = true;
  try {
    const d = await api(`/address/${addr}/approvals${fresh ? '?fresh=1' : ''}`);
    if (who.value === addr) data.value = d;
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
function check() {
  const a = typed.value.trim();
  if (!RE.test(a)) { msg.value = 'Enter an address: 0x followed by 40 hex characters.'; return; }
  msg.value = '';
  router.replace({ query: { address: a.toLowerCase() } });
}
function mineOnly() {
  typed.value = '';
  router.replace({ query: {} });
}
async function onConnect() {
  msg.value = '';
  try { await connect(); } catch (e) { msg.value = walletError(e); }
}
const word = (a) => a.slice(2).toLowerCase().padStart(64, '0');
async function revoke(a) {
  const owner = who.value; // the approvals on the page are of this account, so only it can end them
  const k = keyOf(a);
  msg.value = '';
  pending.value = { ...pending.value, [k]: 'sending' };
  try {
    // approve(spender, 0) for a token; setApprovalForAll(spender, false) for a collection
    const data = a.kind === 'token' ? '0x095ea7b3' + word(a.spender) + '0'.repeat(64) : '0xa22cb465' + word(a.spender) + '0'.repeat(64);
    const hash = await sendTransaction({ to: a.token, data, expect: owner });
    pending.value = { ...pending.value, [k]: 'waiting' };
    // "Revoked" only for a confirmed transaction: until then the spender can still take the tokens
    const r = mustSucceed(await waitForReceipt(hash), 'The revoke transaction failed on the chain. Nothing changed.');
    done.value = { ...done.value, [k]: { hash, block: Number(r.blockNumber) } };
    await load(true);
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    const p = { ...pending.value };
    delete p[k];
    pending.value = p;
  }
}

onMounted(async () => {
  await restoreAccount().catch(() => {});
  await load();
});
watch(who, () => { data.value = null; done.value = {}; load(); });
</script>

<template>
  <div>
    <PageHead art="revoke" :crumbs="['Token approvals']" title="Token approvals." quiet="See them, take them back."
      sub="What an address lets contracts spend on its behalf, and a Revoke button for each. Check any address; only its owner can revoke." />
    <div class="wrap rv-wrap desk">
      <section class="card rv-top iv">
        <form class="rv-form" @submit.prevent="check">
          <label for="rv-addr">Address</label>
          <div class="rv-input">
            <input id="rv-addr" v-model="typed" class="mono" placeholder="0x… any address" autocomplete="off" spellcheck="false" data-test="rv-address" />
            <button class="btn" type="submit"><Icon name="search" />Check</button>
          </div>
        </form>
        <div class="rv-who">
          <template v-if="wallet.account">
            <span>Connected: <b class="mono">{{ short(wallet.account, 8, 6) }}</b></span>
            <button v-if="route.query.address && !mine" class="btn sm" type="button" @click="mineOnly">Show mine</button>
          </template>
          <button v-else-if="hasWallet()" class="btn primary" type="button" data-test="rv-connect" @click="onConnect"><Icon name="wallet" />Connect wallet to revoke</button>
        </div>
        <p v-if="msg" class="rv-msg" role="alert">{{ msg }}</p>
      </section>

      <section v-if="!who" class="card pg-na"><Spot k="wallet" />
        <div><h3>Check an address</h3><p>Connect your wallet to see and revoke your approvals, or enter any address above to see what it allows. Reading is free and signs nothing.</p>
          <p v-if="!hasWallet()" data-test="rv-no-wallet">No wallet was found in this browser. Open this page where your wallet is installed, or get <a href="https://chromewebstore.google.com/detail/oysbio-wallet/ehlhmoebnkcbjifpooeaalihnacjoodc" target="_blank" rel="noopener">OysBio Wallet</a>.</p></div>
      </section>
      <Loading v-else-if="!data && !error" />
      <div v-else-if="error && !data" class="notice err" role="alert" data-test="page-error"><b>Could not read this just now.</b> {{ error }} Try again in a moment.</div>

      <template v-else-if="data">
        <section class="rv-stats" data-test="rv-stats">
          <div><span>Active approvals</span><b data-test="rv-active">{{ counts.active }}</b></div>
          <div><span>Unlimited or all items</span><b>{{ counts.unlimited }}</b></div>
          <div :class="{ warn: counts.risky }"><span>Unlimited, to contracts without an OysBio label</span><b>{{ counts.risky }}</b></div>
        </section>
        <div v-if="!data.complete && data.cut" class="notice warn" data-test="rv-cut">This address has more approvals than this page lists. Tokens this explorer knows come first, at most 20 spenders per contract. Revoke some, then check again for the rest.</div>
        <div v-else-if="!data.complete" class="notice warn">Scanned up to block {{ data.scannedTo.toLocaleString('en-US') }} of {{ data.head.toLocaleString('en-US') }} (the first 500 pairs). Revoke some, then check again for the rest.</div>
        <div v-if="who && !mine && wallet.account" class="notice">You are looking at <span class="mono">{{ short(who, 8, 6) }}</span>. Only that address can revoke its approvals.</div>

        <section class="card">
          <div class="pg-h">
            <h2><Icon name="shield" />Approvals of <span class="mono">{{ short(who, 8, 6) }}</span></h2>
            <label class="rv-toggle"><input v-model="showAll" type="checkbox" data-test="rv-all" /> Show revoked too</label>
          </div>
          <p v-if="!shown.length" class="pg-empty" data-test="rv-none"><Spot k="empty" />{{ list.length ? 'No active approvals: nothing can spend for this address right now.' : 'This address has never approved a contract on ' + chainName() + '.' }}</p>
          <div v-else class="rv-table" role="table" data-test="rv-list">
            <div class="rv-row rv-head" role="row"><span role="columnheader">Asset</span><span role="columnheader">Approved spender</span><span role="columnheader">Allowed</span><span role="columnheader">Last changed</span><span role="columnheader"></span></div>
            <div v-for="a in shown" :key="keyOf(a)" class="rv-row" role="row" :class="{ off: !a.active }" :data-approval="keyOf(a)">
              <span role="cell" class="rv-asset">
                <a :href="explorerHref(`/token/${a.token}`)"><b>{{ a.tokenSymbol || short(a.token, 6, 4) }}</b></a>
                <small>{{ a.tokenName || kindText(a) }}<template v-if="a.tokenName"> · {{ kindText(a) }}</template></small>
              </span>
              <span role="cell" class="rv-spender">
                <a :href="explorerHref(`/address/${a.spender}`)" class="mono">{{ short(a.spender, 8, 6) }}</a>
                <small>
                  <b v-if="a.spenderName" class="rv-label">{{ a.spenderName }}</b>
                  <span v-else-if="a.spenderContract" class="rv-own" title="The name this contract gave itself when it was verified">calls itself {{ a.spenderContract }}</span>
                  <span v-if="a.spenderVerified" class="tag ok">Verified</span>
                  <span v-else class="tag">Unverified</span>
                  <span v-if="risky(a)" class="tag bad">Check this one</span>
                </small>
              </span>
              <span role="cell" class="rv-allow" :class="{ big: a.active && (a.unlimited || a.kind === 'all') }">{{ allowanceText(a) }}</span>
              <span role="cell" class="rv-when"><a :href="explorerHref(`/block/${a.lastBlock}`)">Block {{ a.lastBlock.toLocaleString('en-US') }}</a></span>
              <span role="cell" class="rv-act">
                <a v-if="ended(a)" :href="explorerHref(`/tx/${ended(a).hash}`)" class="rv-done">Revoked · view</a>
                <button v-else-if="a.active" class="btn sm" type="button" :disabled="!mine || !!pending[keyOf(a)]" :title="mine ? 'Send a transaction that sets this approval to zero' : 'Connect the wallet of this address to revoke'" data-test="rv-revoke" @click="revoke(a)">
                  {{ pending[keyOf(a)] === 'sending' ? 'Confirm in wallet…' : pending[keyOf(a)] === 'waiting' ? 'Revoking…' : 'Revoke' }}
                </button>
              </span>
            </div>
          </div>
          <div class="rv-foot">
            <button class="btn sm" type="button" :disabled="busy" @click="load(true)"><Icon name="activity" />{{ busy ? 'Reading…' : 'Check again' }}</button>
            <small>Read at block {{ data.head.toLocaleString('en-US') }}</small>
          </div>
        </section>

        <section class="card pg-help">
          <div>
            <h3>What an approval is</h3>
            <ul>
              <li>An app that swaps, lists or stakes your tokens first asks you to approve it: from then on that contract may move up to the allowed amount without asking again.</li>
              <li>"Unlimited" and "All items" mean the contract may move every token, or every item of the collection, you hold now or later.</li>
              <li>Revoking sets the approval to zero. It moves nothing and costs a small network fee.</li>
            </ul>
          </div>
          <div>
            <h3>Good to know</h3>
            <ul>
              <li>Revoke approvals you no longer use, and any to a contract you do not recognise.</li>
              <li>"Check this one" marks an unlimited approval, or one for all items, to a contract that has no official OysBio label. A verified source alone does not remove the mark.</li>
              <li>Approvals of a single NFT end when the NFT moves and are not listed.</li>
            </ul>
          </div>
          <p class="pg-foot">API <code>GET /api/address/&lt;address&gt;/approvals</code></p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.rv-wrap { display: grid; gap: 18px; }
.rv-top { display: grid; grid-template-columns: minmax(0, 1.6fr) auto; gap: 14px 24px; align-items: end; padding: 24px 26px; }
.rv-form { display: grid; gap: 8px; min-width: 0; }
.rv-form label { color: var(--text-3); font: 600 var(--fs-small) var(--font); }
.rv-input { display: flex; gap: 10px; min-width: 0; }
.rv-input input { flex: 1; min-width: 0; min-height: 44px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font-size: var(--fs-body); }
.rv-who { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: flex-end; color: var(--text-2); font-size: var(--fs-small); }
.rv-msg { grid-column: 1 / -1; margin: 0; color: var(--bad); font-size: var(--fs-small); }
.rv-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 359px) { .rv-input { flex-wrap: wrap; } .rv-input input { flex: 1 1 100%; } .rv-input .btn { flex: 1; justify-content: center; } }
.rv-stats > div { display: grid; gap: 4px; padding: 18px 20px; border-radius: 18px; background: var(--surface); border: 1px solid var(--border); }
.rv-stats span { color: var(--text-3); font: 600 var(--fs-small) var(--font); }
.rv-stats b { font: 600 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; }
.rv-stats .warn b { color: var(--bad); }
.rv-toggle { display: inline-flex; gap: 8px; align-items: center; color: var(--text-2); font-size: var(--fs-small); cursor: pointer; }
.rv-toggle input { width: 18px; height: 18px; margin: 0; accent-color: var(--ok); }
.rv-table { display: grid; }
.rv-row { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, .9fr) 150px; gap: 12px; align-items: center; padding: 14px 26px; border-top: 1px solid var(--border); font-size: var(--fs-small); }
.rv-row.off { opacity: .6; }
.rv-head { color: var(--text-3); font: 600 var(--fs-label) var(--font); letter-spacing: var(--ls-label); text-transform: uppercase; border-top: 0; padding-top: 4px; padding-bottom: 10px; }
.rv-asset, .rv-spender { display: grid; gap: 3px; min-width: 0; }
.rv-asset small, .rv-spender small { color: var(--text-3); font-size: var(--fs-small); display: flex; gap: 6px; flex-wrap: wrap; }
.rv-spender a { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-spender .rv-label { color: var(--text); font-weight: 600; }
.rv-spender .rv-own { overflow-wrap: anywhere; }
.rv-allow { font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.rv-allow.big { font-weight: 600; color: var(--warn, var(--bad)); }
.rv-when { color: var(--text-2); font-size: var(--fs-small); }
.rv-act { text-align: right; }
.rv-done { color: var(--ok); font-weight: 600; font-size: var(--fs-small); }
.tag { display: inline-block; padding: 1px 8px; border-radius: 999px; background: var(--surface-2); color: var(--text-2); font: 600 var(--fs-label) var(--font); }
.tag.ok { background: var(--ok-soft); color: var(--ok); }
.tag.bad { background: var(--bad-soft); color: var(--bad); }
.rv-foot { display: flex; align-items: center; gap: 12px; padding: 14px 26px 22px; border-top: 1px solid var(--border); color: var(--text-3); }
@media (max-width: 820px) {
  .rv-top { grid-template-columns: 1fr; }
  .rv-who { justify-content: flex-start; }
  .rv-stats { grid-template-columns: 1fr; }
  .rv-head { display: none; }
  .rv-row { grid-template-columns: minmax(0, 1fr) auto; padding: 14px 18px; }
  .rv-spender, .rv-when { grid-column: 1 / -1; }
  .rv-act { grid-column: 2; grid-row: 1; }
}
@media (min-width: 721px) and (max-width: 820px) {
  /* a tablet: the three figures side by side, and each approval on two lines instead of five */
  .rv-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .rv-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr) auto; padding: 14px 24px; }
  .rv-spender, .rv-when { grid-column: 2; }
  .rv-act { grid-column: 3; grid-row: 1; }
}
@media (max-width: 720px) {
  .btn.sm { height: 40px; padding: 0 15px; }
  .rv-toggle { min-height: 40px; }
  .rv-foot.rv-foot { padding: 14px 18px; }
  /* three figures, one line each: what is counted, then the number */
  .rv-stats.rv-stats > div { grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 14px; padding: 13px 18px; }
}
</style>
