<script setup>
import { computed, onMounted, ref } from 'vue';
import Icon from '../components/Icon.vue';
import CoinMark from '../components/CoinMark.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { net } from '../lib/net.js';
import { wallet, hasWallet, connect, ensureChain, restoreAccount, walletError, rpcCall } from '../lib/wallet.js';
import { chainName, isTestnet, toast } from '../lib/store.js';
import { short } from '../lib/format.js';
import { solveFaucetPow } from '../lib/faucet-pow.js';

const info = ref(null);
const error = ref('');
const address = ref('');
const busy = ref(false);
const result = ref(null);
const failure = ref('');
const work = ref('');
const testnetPath = computed(() => (net.list.find((n) => n.key === 'testnet') || { path: '/testnet' }).path);
const valid = computed(() => /^0x[0-9a-fA-F]{40}$/.test(address.value.trim()));
// Everything one request sends: the test coin of the chain plus every test token (tUSD and the stand-ins for
// well-known coins). Older servers only report one token.
const tokens = computed(() => (info.value && (info.value.tokens || (info.value.token ? [info.value.token] : []))) || []);
const num = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 6 });
const wait = computed(() => { const h = info.value ? info.value.limits.perAddressHours : 24; return h >= 48 && h % 24 === 0 ? `${h / 24} days` : `${h} hours`; });
const sentTokens = computed(() => (result.value && (result.value.tokens || (result.value.token ? [result.value.token] : []))) || []);
async function addToWallet(t) {
  try {
    // the token belongs to this network: the wallet is connected and on it first, or the token lands on another chain
    await connect();
    await ensureChain();
    const options = { address: t.address, symbol: t.symbol, decimals: t.decimals };
    try {
      await rpcCall('wallet_watchAsset', { type: 'ERC20', options: t.logo ? { ...options, image: t.logo } : options });
    } catch (e) {
      if (!t.logo || e.code === 4001) throw e;
      await rpcCall('wallet_watchAsset', { type: 'ERC20', options });
    }
  } catch (e) {
    toast(walletError(e));
  }
}

// when the faucet asks for a proof of work (info.pow), find a nonce so that
// sha256("oysbio-faucet:<chainId>:<address>:<ts>:<nonce>") starts with info.pow.bits zero bits. No third party, no tracking.
let clockSkew = 0;
const zeroBits = (b) => { let n = 0; for (const x of b) { if (x === 0) { n += 8; continue; } return n + Math.clz32(x) - 24; } return n; };
const makeWorker = () => new Worker(new URL('../lib/faucet-pow-worker.js', import.meta.url));
async function proofOfWork(addr) {
  const p = info.value && info.value.pow;
  if (!p || !(p.bits > 0)) return null;
  const ts = Math.floor(Date.now() / 1000) + clockSkew;
  if (p.algorithm === 'scrypt') {
    work.value = 'Your device is working on a short puzzle. Keep this page open.';
    try {
      return await solveFaucetPow({ pow: p, address: addr, ts, makeWorker, onProgress: ({ tries, expected, rate }) => { if (tries >= 8) work.value = `Your device is working on a short puzzle, about ${Math.max(1, Math.round(expected / rate))} seconds on average. Keep this page open.`; } });
    } finally {
      work.value = '';
    }
  }
  const head = `oysbio-faucet:${p.chainId}:${addr.toLowerCase()}:${ts}:`;
  const enc = new TextEncoder();
  for (let n = 0; n < 2 ** 32; n++) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(head + n)));
    if (zeroBits(h) >= p.bits) return { ts, nonce: String(n) };
    if (n % 5000 === 4999) await new Promise((r) => setTimeout(r));
  }
  throw new Error('The proof of work could not be finished. Reload the page and try again.');
}

async function load() {
  try {
    info.value = await api('/faucet');
    error.value = '';
    if (info.value && info.value.pow && Number.isInteger(info.value.pow.serverTime)) clockSkew = info.value.pow.serverTime - Math.floor(Date.now() / 1000);
  } catch (e) {
    if (!info.value) error.value = e.message; // a page that was read stays, with what was sent on it
  }
}
async function useWallet() {
  try {
    address.value = await connect();
  } catch (e) {
    toast(walletError(e));
  }
}
async function drip() {
  failure.value = '';
  result.value = null;
  busy.value = true;
  try {
    const to = address.value.trim();
    if (info.value && info.value.pow) await load(); // the work asked now, and the server's clock
    result.value = await post('/faucet', { address: to, ...(info.value && info.value.pow ? { pow: await proofOfWork(to) } : {}) });
    load();
  } catch (e) {
    failure.value = e.message;
  } finally {
    busy.value = false;
  }
}
onMounted(async () => {
  await load();
  if (await restoreAccount()) address.value = address.value || wallet.account;
});
</script>

<template>
<div>
    <PageHead art="faucet" :crumbs="['Faucet']" title="Testnet faucet" quiet="for free test coins."
      :sub="isTestnet() ? `Free ${info && info.symbol ? info.symbol : 'test coins'} for building and testing on ${chainName()}. Test coins have no value.` : 'Test coins for the OysBio testnet.'" />
    <div class="wrap desk pg-wrap">
      <ErrorState v-if="error" :message="error" />
      <Loading v-else-if="!info" />
      <section v-else-if="!isTestnet() || (!info.available && !info.balance)" class="card pg-na"><Spot k="lock" />
        <div>
          <h3>{{ isTestnet() ? 'The faucet is not running on this server' : 'The faucet is for the testnet only' }}</h3>
          <p>{{ isTestnet() ? info.reason : 'Mainnet coins are never given away. Build and test on the testnet first: its coins are free and have no value.' }}</p>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/faucet`">Open the testnet faucet</a>
        </div>
      </section>
      <template v-else>
        <div class="pg-deal">
          <section class="card pg-win" data-test="faucet-coins" aria-label="What one request sends">
            <div class="card-h"><h2>One request sends</h2><span class="tag-r">{{ tokens.length + 1 }} coin{{ tokens.length ? 's' : '' }}</span></div>
            <ul class="fc-coins">
              <li>
                <CoinMark class="fc-logo" :size="36" />
                <span class="fc-c"><b>{{ info.amount }} {{ info.symbol }}</b><small>Test coin of the chain, pays gas</small></span>
              </li>
              <li v-for="t in tokens" :key="t.address" :data-test="`coin-${t.symbol}`">
                <img v-if="t.logo" class="fc-logo" :src="t.logo" alt="" width="36" height="36">
                <span v-else class="fc-logo fc-letter">{{ t.symbol.replace(/^t/, '').slice(0, 1) }}</span>
                <span class="fc-c"><b>{{ num(t.amount) }} {{ t.symbol }}</b><small><RouterLink class="mono" :to="`/token/${t.address}`">{{ short(t.address, 6, 4) }}</RouterLink> · {{ t.decimals }}&nbsp;decimals</small></span>
                <button v-if="hasWallet()" type="button" class="btn sm fc-add" :aria-label="`Add ${t.symbol} to your wallet`" @click="addToWallet(t)">Add</button>
              </li>
            </ul>
            <p v-if="tokens.length" class="pg-cap">Test stand-ins for well-known coins, so every app can be tried with familiar assets. They are not the real coins, are not backed by anything and have no value. They exist on the testnet only.</p>
          </section>

          <section class="card iv pg-act" aria-label="Ask for test coins">
            <label class="field">
              <span>Your wallet address</span>
              <input v-model="address" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" @keydown.enter.prevent="valid && !busy && drip()">
            </label>
            <button v-if="hasWallet()" class="btn fc-mine" type="button" @click="useWallet">Use my wallet</button>
            <dl class="pg-rows">
              <div><dt>You can ask</dt><dd>every {{ wait }}</dd></div>
              <div><dt>Per connection</dt><dd>{{ info.limits.perIpPerDay === 1 ? 'one request' : `${info.limits.perIpPerDay} requests` }} in {{ wait }}</dd></div>
              <div><dt>Faucet balance</dt><dd>{{ Number(info.balance).toLocaleString('en-US', { maximumFractionDigits: 2 }) }} {{ info.symbol }}<span v-if="info.low" class="t-warn"> (low)</span></dd></div>
            </dl>
            <div class="pg-do">
              <button class="btn primary pg-cta" type="button" :disabled="!valid || busy || !info.available" @click="drip">{{ busy ? (work ? 'Working…' : 'Sending…') : tokens.length ? `Send me ${info.amount} ${info.symbol} and ${tokens.length} test token${tokens.length > 1 ? 's' : ''}` : `Send me ${info.amount} ${info.symbol}` }}</button>
              <p v-if="work" class="pg-small" role="status" data-test="faucet-work">{{ work }}</p>
              <p v-if="!info.available" class="pg-small t-bad">The faucet is empty right now. Try again later.</p>
              <div v-if="result" class="fc-ok"><Spot k="done" sm />
                <b data-test="faucet-sent">Sent {{ result.amount }} {{ result.symbol }}{{ sentTokens.length ? ` and ${sentTokens.length} test token${sentTokens.length > 1 ? 's' : ''}` : '' }} to {{ short(result.address, 8, 6) }}</b>
                <span>Transaction <RouterLink class="mono" :to="`/tx/${result.txHash}`">{{ short(result.txHash, 10, 8) }}</RouterLink>. It arrives within a few seconds.</span>
                <span v-if="sentTokens.length" class="fc-sent">Tokens:
                  <RouterLink v-for="t in sentTokens" :key="t.txHash" class="mono" :to="`/tx/${t.txHash}`">{{ num(t.amount) }} {{ t.symbol }}</RouterLink></span>
              </div>
              <p v-if="failure" class="pg-small t-bad">{{ failure }}</p>
            </div>
          </section>
        </div>

        <section class="card pg-help">
          <div>
            <h3>Limits</h3>
            <ul>
              <li>{{ info.amount }} {{ info.symbol }}{{ tokens.length ? ' and the test tokens above' : '' }} per address every {{ wait }}.</li>
              <li>{{ info.limits.perIpPerDay === 1 ? 'One request per connection (IP address)' : `At most ${info.limits.perIpPerDay} requests per connection (IP address)` }} every {{ wait }}.</li>
              <li v-if="info.pow && info.pow.algorithm === 'scrypt'">Your browser solves a puzzle for each request. It is four times as long for each further request from the same connection.</li>
              <li>Addresses that already hold {{ info.limits.maxBalance }} {{ info.symbol }} or more do not need more.</li>
            </ul>
          </div>
          <div>
            <h3>For developers</h3>
            <ul>
              <li>From the command line: <code>oysbio faucet &lt;address&gt;</code> (SDK), or <code>POST /api/faucet</code> (<RouterLink to="/developers/api">API</RouterLink>).</li>
            </ul>
          </div>
          <p class="pg-foot">Faucet address <RouterLink class="mono" :to="`/address/${info.address}`">{{ short(info.address, 8, 6) }}</RouterLink> · Next steps: <RouterLink to="/developers">developer docs</RouterLink></p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.fc-coins { flex: 1; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: 1fr; margin: 0; padding: 0; overflow: hidden; list-style: none; }
.fc-coins li { display: flex; align-items: center; gap: 13px; min-width: 0; min-height: 78px; padding: 12px 20px 12px 24px; box-shadow: -1px 0 0 var(--hair), 0 -1px 0 var(--hair); }
.fc-logo { flex: none; width: 36px; height: 36px; border-radius: 50%; object-fit: cover; }
.fc-letter { display: grid; place-items: center; background: var(--fill-2); color: var(--t1); font: 500 var(--fs-body) var(--display); }
.fc-c { display: grid; gap: 2px; min-width: 0; flex: 1; }
.fc-c b { font: 500 var(--fs-body)/var(--lh-body) var(--display); letter-spacing: var(--ls-body); }
.fc-c small { overflow: hidden; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.fc-add { flex: none; }
.fc-mine { align-self: flex-start; height: 40px; margin-top: -6px; }
.fc-ok { display: grid; gap: 5px; padding: 15px 17px; border-radius: 16px; background: var(--ok-soft); font-size: var(--fs-small); line-height: var(--lh-small); }
.fc-ok b { font-weight: 600; color: var(--ok); }
.fc-ok a { border-bottom: 1px solid var(--link); }
.fc-sent { display: flex; flex-wrap: wrap; gap: 4px 10px; }
.t-bad { color: var(--bad); }
.t-warn { color: var(--warn); }
@media (max-width: 720px) {
  .fc-coins { grid-template-columns: minmax(0, 1fr); }
  .fc-coins li { min-height: 66px; padding: 11px 18px; }
}
/* the colour of what is wrong or right wins over the quiet one of .pg-small */
.pg-small:is(.t-bad, .t-bad.t-bad) { color: var(--bad); }
@media (max-width: 720px) {
  .btn.sm { height: 40px; padding: 0 15px; }
}
</style>
