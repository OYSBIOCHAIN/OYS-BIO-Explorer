<script setup>
// Market: buy and sell ERC-721 NFTs for the native coin at a fixed price (OysBioNFTMarketV3). Listing is free and the NFT
// stays in the seller's wallet until it sells; the market is approved for that one NFT only.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { encodeFunctionData, decodeFunctionResult, parseAbi } from 'viem';
import DexClosed from '../components/DexClosed.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, sendTransaction, waitForReceipt, walletError } from '../lib/wallet.js';
import { mustSucceed } from '../lib/tx-outcome.js';
import { isTestnet, sym } from '../lib/store.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { ago, short } from '../lib/format.js';
import { explorerHref } from '../lib/net.js';
import { num } from '../lib/dex.js';
import { MKT, GAS, pinnedMarket, buy as buyItem, cancelEarlier, withdrawEarlier, isNamesContract, loadNamesContract, nameOfToken } from '../nft/lib.js';
import { nameShown, nameReady, nameStill } from '../nft/name-shown.js';
import { parseNftPrice } from '../lib/dex-guard.js';

const NFT = parseAbi(['function approve(address to, uint256 tokenId)', 'function getApproved(uint256 tokenId) view returns (address)']);

const info = ref(null);
const error = ref('');
const held = ref(null);
const tab = ref('buy');
const filter = ref('');
const media = reactive({});
const busy = ref('');
const msg = ref('');
const txHash = ref('');
const prices = reactive({});
const kinds = reactive({}); // per listed OysBio name: the /names/kind answer read for this buyer, { loading } or { error }
const acks = reactive({}); // per listed OysBio name: the buyer ticked the note
const S = computed(() => (info.value && info.value.symbol) || sym());
const key = (x) => `${x.collection}:${x.tokenId}`;

async function load() {
  try {
    info.value = await api('/market');
    error.value = '';
  } catch (e) {
    if (!info.value) error.value = e.message;
  }
  for (const l of info.value?.listings || []) loadMedia(l);
  loadKinds().catch(() => {});
}
// OysBio names for sale: the kind, expiry and renewal note of each, read for
// this buyer when the list loads, a tick for a risky one, and the name buy guard gets exactly the registration shown here
const isName = (l) => isNamesContract(l.collection) && !!nameOfToken(l.tokenId);
const me = () => String(wallet.account || '').toLowerCase();
const shown = (l) => nameShown(kinds[key(l)], S.value);
const readKind = (l) => api(`/names/kind?name=${encodeURIComponent(nameOfToken(l.tokenId))}${wallet.account ? `&buyer=${me()}` : ''}`);
async function loadKind(l) {
  const k = key(l);
  kinds[k] = { loading: true };
  acks[k] = false;
  try { kinds[k] = await readKind(l); } catch (e) { kinds[k] = { error: e && e.status === 404 ? 'This server cannot read the kind of a name yet.' : 'The kind of this name could not be read right now.' }; }
}
async function loadKinds() {
  await loadNamesContract().catch(() => {});
  const stale = (k) => !k || !!k.error || (!k.loading && !!wallet.account && (!k.buyer || k.buyer.address !== me()));
  const todo = (info.value?.listings || []).filter((l) => isName(l) && stale(kinds[key(l)])).slice(0, 40);
  for (let i = 0; i < todo.length; i += 4) await Promise.all(todo.slice(i, i + 4).map(loadKind));
}
// what the page showed for this buyer, read again right before the purchase; nothing is sent when it is missing, needs the
// tick, or changed in between
async function nameExpect(l) {
  await loadNamesContract().catch(() => {});
  if (!isName(l)) return null;
  const k = key(l);
  const ready = nameReady(kinds[k], !!acks[k], me());
  if (ready.reload) await loadKind(l);
  if (ready.refuse) throw new Error(ready.refuse);
  const now = await readKind(l).catch(() => null);
  const why = nameStill(kinds[k], now);
  if (why) {
    if (now && !now.error) { kinds[k] = now; acks[k] = false; }
    throw new Error(why);
  }
  return ready.expect;
}
async function loadHeld() {
  if (!wallet.account || !info.value || !info.value.enabled) { held.value = null; return; }
  const who = wallet.account;
  const h = await api(`/market/held/${who}`).catch(() => null);
  if (wallet.account !== who) return; // a late answer for the account before
  held.value = h;
  for (const n of held.value?.nfts || []) loadMedia(n);
}
async function loadMedia(x) {
  const k = key(x);
  if (media[k]) return;
  media[k] = { loading: true };
  try {
    const m = await api(`/nft/${x.collection}/${x.tokenId}`);
    media[k] = { image: m.image, name: m.name };
  } catch {
    media[k] = { image: null, name: null };
  }
}
const title = (x) => (media[key(x)] && media[key(x)].name) || `${x.name} #${x.tokenId}`;
const collections = computed(() => [...new Map((info.value?.listings || []).map((l) => [l.collection, l.name])).entries()]);
const listings = computed(() => (info.value?.listings || []).filter((l) => !filter.value || l.collection === filter.value));
const mine = (l) => wallet.account && l.seller === wallet.account;

let acting = null; // the account that pressed the button; another one in the wallet is refused
async function send(to, data, value, gas) {
  const h = await sendTransaction({ to, data, value, gas, expect: acting });
  mustSucceed(await waitForReceipt(h), 'The transaction failed on the chain. Only the network fee was paid.');
  txHash.value = h;
  return h;
}
async function run(label, fn) {
  msg.value = '';
  txHash.value = '';
  if (!wallet.account) {
    try { await connect(); await loadHeld(); } catch (e) { msg.value = walletError(e); }
    return;
  }
  busy.value = label;
  acting = wallet.account;
  try {
    // the market the API names must be the pinned one before a purchase or an approval is signed
    await pinnedMarket(info.value && info.value.address);
    await fn();
    busy.value = '';
    await load();
    await loadHeld();
  } catch (e) {
    msg.value = /ListingChanged/.test(String(e.message)) ? 'The seller changed this listing since this page showed it. Nothing was bought. The list has been refreshed.' : /Stale|NotListed|WrongPayment/.test(String(e.message)) ? 'This NFT is no longer for sale at that price. The list has been refreshed.' : walletError(e);
    await load();
  } finally {
    busy.value = '';
  }
}
// through the NFT pages' purchase: it names the listing shown here, and an OysBio name must still be the registration this page
// showed
const buy = (l) => run(key(l), async () => {
  const expect = await nameExpect(l);
  txHash.value = await buyItem(info.value.address, l, () => {}, expect);
  msg.value = `You bought ${title(l)} for ${num(l.price)} ${S.value}.`;
});
const cancel = (x) => run(key(x), async () => {
  await send(info.value.address, encodeFunctionData({ abi: MKT, functionName: 'cancel', args: [x.collection, BigInt(x.tokenId)] }), 0n, GAS.cancel);
  msg.value = `${title(x)} is no longer for sale.`;
});
async function readCall(to, abi, functionName, args) {
  const r = await post('/call', { to, data: encodeFunctionData({ abi, functionName, args }) });
  if (r.error) throw new Error(r.error);
  return decodeFunctionResult({ abi, functionName, data: r.result });
}
const list = (n) => run(key(n), async () => {
  const p = String(prices[key(n)] || '').trim();
  const wei = parseNftPrice(p); // more than 0, at most 18 decimals, at most what the market stores
  const id = BigInt(n.tokenId);
  // The price first, the approval second: the NFT cannot be bought before the price is the one just set here (an
  // older price left on this NFT is replaced before the market is allowed to move it).
  await send(info.value.address, encodeFunctionData({ abi: MKT, functionName: 'list', args: [n.collection, id, wei, 0n] }), 0n, GAS.list);
  const approved = String(await readCall(n.collection, NFT, 'getApproved', [id])).toLowerCase() === info.value.address;
  if (!approved) {
    busy.value = 'approve:' + key(n);
    await send(n.collection, encodeFunctionData({ abi: NFT, functionName: 'approve', args: [info.value.address, id] }), 0n, GAS.approve);
    busy.value = key(n);
  }
  msg.value = `${title(n)} is for sale at ${num(p)} ${S.value}.`;
  prices[key(n)] = '';
});
const withdraw = () => run('withdraw', async () => {
  await send(info.value.address, encodeFunctionData({ abi: MKT, functionName: 'withdraw' }), 0n, GAS.withdraw);
  msg.value = 'Your waiting payments were sent to your wallet.';
});
// what this wallet left on an earlier market contract
const earlier = computed(() => (held.value && held.value.earlier) || { prices: [], credits: [] });
const dropEarlier = (p) => run('old:' + key(p), async () => {
  txHash.value = await cancelEarlier(p.market, p);
  msg.value = `The old price of ${title(p)} is cancelled.`;
});
const collectEarlier = (c) => run('old:' + c.market, async () => {
  txHash.value = await withdrawEarlier(c.market);
  msg.value = 'Your waiting payments were sent to your wallet.';
});
const youGet = (p) => {
  const v = Number(p);
  if (!(v > 0) || !info.value) return '';
  return `You get ${num(v * (1 - info.value.feeBps / 10000))} ${S.value} or a little less if the collection asks a royalty`;
};
const busyLabel = (k, idle) => (busy.value === 'approve:' + k ? 'Now allow the market…' : busy.value === k ? 'Confirm in your wallet…' : idle);

let t;
onMounted(async () => {
  await restoreAccount().catch(() => {});
  await load();
  await loadHeld();
  t = everySeen(load, 20000);
});
onBeforeUnmount(() => clearSeen(t));
watch(() => wallet.account, () => { loadHeld(); loadKinds().catch(() => {}); });
</script>

<template>
  <div>
    <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Market']" title="Market" :sub="`Buy and sell NFTs made on OysBio Chain, priced in ${S}. Listing is free, and your NFT stays in your wallet until someone buys it.`" />
    <div class="wrap pg-wrap">
      <Loading v-if="!info && !error" />
      <ErrorState v-else-if="error" :message="error" />
      <DexClosed v-else-if="!info.enabled" what="The NFT market" page="market" />
      <template v-else>
        <p v-if="isTestnet()" class="dx-test"><b>Testnet.</b> NFTs and coins here have no value. Make a test collection in Studio to try selling.</p>
        <p v-if="info.paused" class="dx-test"><b>Paused.</b> Listing and buying are paused; you can still cancel listings and withdraw payments.</p>

        <dl class="mk-stats">
          <div><dt>For sale now</dt><dd class="mono">{{ info.listings.length }}</dd></div>
          <div><dt>Sales, 24h</dt><dd class="mono">{{ info.totals.sales24h }}</dd></div>
          <div><dt>Volume, 24h</dt><dd class="mono">{{ num(info.totals.volume24h, 2) }} {{ S }}</dd></div>
          <div><dt>Market fee</dt><dd class="mono">{{ info.feeBps / 100 }}%</dd></div>
          <div><dt>Creator royalty</dt><dd class="mono">up to {{ info.maxRoyaltyBps / 100 }}%</dd></div>
        </dl>

        <div v-if="held && Number(held.credit) > 0" class="mk-credit">
          <span>{{ num(held.credit) }} {{ S }} from your sales could not be sent to your wallet automatically and is waiting for you.</span>
          <button class="btn primary sm" type="button" :disabled="!!busy" @click="withdraw">Withdraw</button>
        </div>

        <div v-for="c in earlier.credits" :key="c.market" class="mk-credit">
          <span>{{ num(c.credit) }} {{ S }} from your sales is waiting for you on an earlier market contract, <a class="mono" :href="explorerHref(`/address/${c.market}`)">{{ short(c.market, 6, 4) }}</a>.</span>
          <button class="btn primary sm" type="button" :disabled="!!busy" @click="collectEarlier(c)">Withdraw</button>
        </div>
        <div v-for="p in earlier.prices" :key="p.market + key(p)" class="mk-credit" data-test="mk-earlier">
          <span>{{ title(p) }} has a price of {{ num(p.price) }} {{ S }} on an earlier market contract, <a class="mono" :href="explorerHref(`/address/${p.market}`)">{{ short(p.market, 6, 4) }}</a>. {{ p.active ? 'It can still be bought there at that price.' : 'It is not active.' }} List it again under “Sell yours”, which ends the old price, or cancel the old price.</span>
          <button class="btn sm" type="button" :disabled="!!busy" @click="dropEarlier(p)">Cancel old price</button>
        </div>

        <div class="mk-tabs" role="tablist">
          <button type="button" role="tab" :aria-selected="tab === 'buy'" :class="{ on: tab === 'buy' }" data-test="tab-buy" @click="tab = 'buy'">For sale <span>{{ info.listings.length }}</span></button>
          <button type="button" role="tab" :aria-selected="tab === 'sell'" :class="{ on: tab === 'sell' }" data-test="tab-sell" @click="tab = 'sell'">Sell yours<span v-if="held">{{ held.nfts.length }}</span></button>
          <button type="button" role="tab" :aria-selected="tab === 'activity'" :class="{ on: tab === 'activity' }" data-test="tab-activity" @click="tab = 'activity'">Sales <span>{{ info.totals.sales }}</span></button>
          <select v-if="tab === 'buy' && collections.length > 1" v-model="filter" class="mk-filter" aria-label="Collection">
            <option value="">All collections</option>
            <option v-for="[a, n] in collections" :key="a" :value="a">{{ n }}</option>
          </select>
        </div>
        <p v-if="msg" class="mk-msg" data-test="mk-msg">{{ msg }} <a v-if="txHash" :href="explorerHref(`/tx/${txHash}`)" target="_blank" rel="noopener">View transaction ↗</a></p>

        <template v-if="tab === 'buy'">
          <p v-if="!listings.length" class="dx-empty">Nothing is for sale right now. List an NFT you own under “Sell yours”.</p>
          <ul v-else class="mk-grid" data-test="listings">
            <li v-for="l in listings" :key="key(l)" class="mk-card" :data-item="key(l)">
              <a class="mk-img" :href="explorerHref(`/token/${l.collection}?id=${l.tokenId}`)" :aria-label="title(l)">
                <img v-if="media[key(l)] && media[key(l)].image" :src="media[key(l)].image" alt="" loading="lazy" decoding="async">
                <span v-else class="mk-noimg">#{{ l.tokenId }}</span>
              </a>
              <div class="mk-meta">
                <b>{{ title(l) }}</b>
                <small>{{ l.name }} · by <span class="mono">{{ short(l.seller, 6, 4) }}</span></small>
                <small :class="l.verified ? 'mk-ok' : 'mk-unv'">{{ l.studio ? 'Made with OysBio Studio' : l.verified ? 'Contract verified' : 'Unverified contract: check the collection first' }}</small>
              </div>
              <div v-if="isName(l)" class="mk-name" data-test="mk-name-kind">
                <small :class="{ 'mk-unv': !shown(l).ok && kinds[key(l)] && !kinds[key(l)].loading }" data-test="mk-name-line">{{ shown(l).line }}</small>
                <small v-if="shown(l).note" :class="{ 'mk-unv': shown(l).tick }" data-test="mk-name-note">{{ shown(l).note }}</small>
                <small v-if="shown(l).rule" data-test="mk-name-rule">{{ shown(l).rule }}</small>
                <label v-if="shown(l).tick && !mine(l)" class="mk-ack"><input v-model="acks[key(l)]" type="checkbox" data-test="mk-name-ack"> I understand and still want to buy this name.</label>
              </div>
              <div class="mk-buy">
                <span class="mk-price"><b class="mono">{{ num(l.price) }}</b> {{ S }}</span>
                <button v-if="mine(l)" class="btn sm" type="button" :disabled="!!busy" @click="cancel(l)">{{ busyLabel(key(l), 'Cancel') }}</button>
                <button v-else class="btn primary sm" type="button" :disabled="!!busy || (!wallet.account && !hasWallet()) || (isName(l) && shown(l).tick && !acks[key(l)])" data-test="buy" @click="buy(l)">{{ wallet.account ? busyLabel(key(l), 'Buy') : 'Connect' }}</button>
              </div>
            </li>
          </ul>
        </template>

        <template v-else-if="tab === 'sell'">
          <p v-if="!wallet.account" class="dx-empty">Connect your wallet to see the NFTs you hold.</p>
          <p v-else-if="!held" class="dx-empty">Reading your NFTs…</p>
          <p v-else-if="!held.nfts.length" class="dx-empty">This wallet holds no NFTs on this network yet. Make a collection in <RouterLink to="/create">Studio</RouterLink>, or buy one under “For sale”.</p>
          <ul v-else class="mk-grid" data-test="held">
            <li v-for="n in held.nfts" :key="key(n)" class="mk-card" :data-item="key(n)">
              <div class="mk-img">
                <img v-if="media[key(n)] && media[key(n)].image" :src="media[key(n)].image" alt="" loading="lazy" decoding="async">
                <span v-else class="mk-noimg">#{{ n.tokenId }}</span>
              </div>
              <div class="mk-meta"><b>{{ title(n) }}</b><small>{{ n.name }}</small></div>
              <div v-if="n.listed" class="mk-buy">
                <span class="mk-price">For sale at <b class="mono">{{ num(n.listed.price) }}</b> {{ S }}</span>
                <button class="btn sm" type="button" :disabled="!!busy" @click="cancel(n)">{{ busyLabel(key(n), 'Cancel') }}</button>
              </div>
              <form v-else class="mk-list" @submit.prevent="list(n)">
                <label class="mk-pin"><input v-model="prices[key(n)]" type="text" inputmode="decimal" placeholder="Price" :aria-label="`Price for ${title(n)} in ${S}`" data-test="price"><em>{{ S }}</em></label>
                <button class="btn primary sm" type="submit" :disabled="!!busy" data-test="list">{{ busyLabel(key(n), 'List') }}</button>
                <small v-if="prices[key(n)]">{{ youGet(prices[key(n)]) }}</small>
                <small v-else-if="n.waiting" class="mk-wait" data-test="waiting">A price of {{ num(n.waiting.price) }} {{ S }} was set on this NFT earlier and is not active. Set the price again to sell it, or <button type="button" class="mk-x" :disabled="!!busy" @click="cancel(n)">remove that price</button>.</small>
              </form>
            </li>
          </ul>
          <p class="dx-foot">Listing asks your wallet twice: first to set the price, then to let the market move this one NFT when it sells. You can cancel at any time. The NFT stays in your wallet until it sells: the market contract moves it only at the sale, and OysBio never holds NFTs or payments. The 2% market fee goes to the OysBio FeeVault, which only the 48-hour Treasury timelock can move. If you send the NFT elsewhere the listing ends by itself, and it does not come back when the NFT returns.</p>
        </template>

        <template v-else>
          <p v-if="!info.sales.length" class="dx-empty">No sales yet.</p>
          <table v-else class="dx-table" data-test="sales">
            <thead><tr><th>When</th><th>Item</th><th class="r">Price</th><th class="hide-s">From</th><th class="hide-s">To</th><th class="r">Transaction</th></tr></thead>
            <tbody>
              <tr v-for="s in info.sales" :key="s.tx + s.tokenId">
                <td>{{ s.ts ? ago(s.ts) : '—' }}</td>
                <td>{{ s.name }} #{{ s.tokenId }}</td>
                <td class="r mono">{{ num(s.price) }} {{ S }}</td>
                <td class="hide-s"><a class="mono" :href="explorerHref(`/address/${s.seller}`)">{{ short(s.seller, 6, 4) }}</a></td>
                <td class="hide-s"><a class="mono" :href="explorerHref(`/address/${s.buyer}`)">{{ short(s.buyer, 6, 4) }}</a></td>
                <td class="r"><a class="mono" :href="explorerHref(`/tx/${s.tx}`)">{{ short(s.tx, 6, 4) }}</a></td>
              </tr>
            </tbody>
          </table>
        </template>

        <section class="dx-sec mk-how">
          <div><h3>When an NFT sells</h3><p>The buyer pays the price in {{ S }}. {{ info.feeBps / 100 }}% goes to the market, the royalty the collection asks for goes to its creator (honoured up to {{ info.maxRoyaltyBps / 100 }}%), and the rest goes to the seller, all in the same transaction as the NFT. A listing never pays a higher fee or royalty than when it was made.</p></div>
          <div><h3>What the market can do</h3><p>Only move an NFT that is listed, to the buyer who pays the full price. It never holds your NFTs and cannot change a price you set.</p></div>
          <p class="dx-foot">Contract <a class="mono" :href="explorerHref(`/address/${info.address}`)">{{ short(info.address, 8, 6) }}</a>, source verified on the explorer · API <code>GET /api/market</code></p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.mk-stats { margin: 0 0 26px; display: grid; grid-template-columns: repeat(5, minmax(0, auto)); justify-content: start; gap: 8px 40px; padding-bottom: 18px; border-bottom: 1px solid var(--border-strong); }
.mk-stats dt { color: var(--text-3); font-size: var(--fs-small); }
.mk-stats dd { margin: 3px 0 0; font-size: var(--fs-body); }
.mk-credit { display: flex; align-items: center; justify-content: space-between; gap: 12px 20px; flex-wrap: wrap; margin-bottom: 20px; padding: 12px 16px; border-radius: 12px; background: var(--surface-2); font-size: var(--fs-small); }
.mk-tabs { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin-bottom: 18px; }
.mk-tabs button { height: 36px; padding: 0 14px; border: 1px solid transparent; border-radius: 10px; background: none; color: var(--text-2); font: 600 var(--fs-small) var(--font); cursor: pointer; }
.mk-tabs button span { margin-left: 6px; color: var(--text-3); font-weight: 500; }
.mk-tabs button.on { border-color: var(--border); background: var(--surface); color: var(--text); }
.mk-filter { margin-left: auto; height: 36px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font: 500 var(--fs-small) var(--font); }
.mk-msg { margin: 0 0 16px; font-size: var(--fs-small); color: var(--text-2); }
.mk-msg a { color: var(--brand); font-weight: 600; }
.mk-grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 22px; }
.mk-card { display: grid; gap: 10px; align-content: start; min-width: 0; }
.mk-img { display: grid; place-items: center; aspect-ratio: 1; border-radius: 14px; overflow: hidden; background: var(--surface-2); border: 1px solid var(--border); }
.mk-img img { width: 100%; height: 100%; object-fit: cover; image-rendering: auto; }
.mk-noimg { color: var(--text-3); font: 600 var(--fs-body) var(--mono); }
.mk-meta { display: grid; gap: 2px; min-width: 0; }
.mk-meta b { font: 600 var(--fs-body)/var(--lh-body) var(--font); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mk-meta small { color: var(--text-3); font-size: var(--fs-small); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mk-meta small.mk-ok { color: var(--ok); }
.mk-meta small.mk-unv { color: var(--warn); white-space: normal; }
.mk-name { display: grid; gap: 3px; min-width: 0; }
.mk-name small { color: var(--text-3); font-size: var(--fs-small); line-height: var(--lh-small); }
.mk-name small.mk-unv { color: var(--warn); }
.mk-ack { display: flex; align-items: flex-start; gap: 6px; color: var(--text-2); font-size: var(--fs-small); line-height: var(--lh-small); cursor: pointer; }
.mk-ack input { margin-top: 2px; }
.mk-buy { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-top: 10px; border-top: 1px solid var(--border); }
.mk-price { font-size: var(--fs-small); color: var(--text-3); }
.mk-price b { font-size: var(--fs-body); color: var(--text); font-weight: 600; }
.mk-list { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; padding-top: 10px; border-top: 1px solid var(--border); }
.mk-list small { grid-column: 1 / -1; color: var(--text-3); font-size: var(--fs-small); }
.mk-list small.mk-wait { color: var(--warn); line-height: 1.5; }
.mk-x { border: 0; background: none; padding: 0; color: var(--brand); font: inherit; font-weight: 600; cursor: pointer; text-decoration: underline; }
.mk-pin { display: flex; align-items: center; height: 30px; padding: 0 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); }
.mk-pin input { flex: 1; min-width: 0; border: 0; background: none; outline: none; color: var(--text); font: 500 var(--fs-body) var(--font); }
.mk-pin em { font-style: normal; color: var(--text-3); font-size: var(--fs-small); }
.mk-how { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 40px; padding-top: 22px; border-top: 1px solid var(--border-strong); }
.mk-how h3 { margin: 0 0 6px; font: 600 var(--fs-body) var(--display); letter-spacing: var(--ls-body); }
.mk-how p { margin: 0; color: var(--text-2); font-size: var(--fs-small); line-height: var(--lh-small); }
.mk-how .dx-foot { grid-column: 1 / -1; }
@media (max-width: 800px) {
  .mk-stats { grid-template-columns: repeat(3, minmax(0, auto)); }
  .mk-how { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 520px) {
  .mk-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .mk-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .mk-filter { margin-left: 0; }
}
</style>
