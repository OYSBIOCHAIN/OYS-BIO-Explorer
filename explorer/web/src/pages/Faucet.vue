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

const info = ref(null);
const error = ref('');
const address = ref('');
const busy = ref(false);
const result = ref(null);
const failure = ref('');
const testnetPath = computed(() => (net.list.find((n) => n.key === 'testnet') || { path: '/testnet' }).path);
const valid = computed(() => /^0x[0-9a-fA-F]{40}$/.test(address.value.trim()));
// Everything one request sends: the test coin of the chain plus every test token (tUSD and the stand-ins for
// well-known coins). Older servers only report one token.
const tokens = computed(() => (info.value && (info.value.tokens || (info.value.token ? [info.value.token] : []))) || []);
const num = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 6 });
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

async function load() {
  try {
    info.value = await api('/faucet');
  } catch (e) {
    error.value = e.message;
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
    result.value = await post('/faucet', { address: address.value.trim() });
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
    <PageHead :crumbs="['Faucet']" title="Testnet faucet"
      :sub="isTestnet() ? `Free ${info && info.symbol ? info.symbol : 'test coins'} for building and testing on ${chainName()}. Test coins have no value.` : 'Test coins for the OysBio testnet.'" />
    <div class="wrap fc-wrap">
      <ErrorState v-if="error" :message="error" />
      <Loading v-else-if="!info" />
      <section v-else-if="!isTestnet() || (!info.available && !info.balance)" class="card"><div class="card-b fc-na">
        <Icon name="info" />
        <div>
          <h3>{{ isTestnet() ? 'The faucet is not running on this server' : 'The faucet is for the testnet only' }}</h3>
          <p>{{ isTestnet() ? info.reason : 'Mainnet coins are never given away. Build and test on the testnet first: its coins are free and have no value.' }}</p>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/faucet`">Open the testnet faucet</a>
        </div>
      </div></section>
      <template v-else>
        <section class="card"><div class="card-b stack-sm">
          <label class="field">
            <span>Your wallet address</span>
            <div class="fc-row">
              <input v-model="address" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" @keydown.enter.prevent="valid && !busy && drip()">
              <button v-if="hasWallet()" class="btn" type="button" @click="useWallet"><Icon name="wallet" />Use my wallet</button>
            </div>
          </label>
          <div class="fc-row">
            <button class="btn primary" type="button" :disabled="!valid || busy || !info.available" @click="drip">
              <Icon name="download" />{{ busy ? 'Sending…' : tokens.length ? `Send me ${info.amount} ${info.symbol} and ${tokens.length} test token${tokens.length > 1 ? 's' : ''}` : `Send me ${info.amount} ${info.symbol}` }}</button>
            <span v-if="!info.available" class="t-bad">The faucet is empty right now. Try again later.</span>
          </div>
          <div v-if="result" class="fc-ok">
            <b data-test="faucet-sent"><Icon name="check" />Sent {{ result.amount }} {{ result.symbol }}{{ sentTokens.length ? ` and ${sentTokens.length} test token${sentTokens.length > 1 ? 's' : ''}` : '' }} to {{ short(result.address, 8, 6) }}</b>
            <span>Transaction <RouterLink class="mono" :to="`/tx/${result.txHash}`">{{ short(result.txHash, 10, 8) }}</RouterLink>. It arrives within a few seconds.</span>
            <span v-if="sentTokens.length" class="fc-sent">Tokens:
              <RouterLink v-for="t in sentTokens" :key="t.txHash" class="mono" :to="`/tx/${t.txHash}`">{{ num(t.amount) }} {{ t.symbol }}</RouterLink></span>
          </div>
          <p v-if="failure" class="err-text fc-p">{{ failure }}</p>
        </div></section>

        <section v-if="tokens.length" class="card" data-test="faucet-coins">
          <div class="card-b">
            <h3 class="fc-h">What one request sends</h3>
            <p class="fc-p faint">Test stand-ins for well-known coins, so every app can be tried with familiar assets. They are not the real coins, are not backed by anything and have no value. They exist on the testnet only.</p>
            <ul class="fc-coins">
              <li>
                <CoinMark class="fc-logo" :size="36" />
                <span class="fc-c"><b>{{ info.amount }} {{ info.symbol }}</b><small>Test coin of the chain, pays gas</small></span>
              </li>
              <li v-for="t in tokens" :key="t.address" :data-test="`coin-${t.symbol}`">
                <img v-if="t.logo" class="fc-logo" :src="t.logo" alt="" width="36" height="36">
                <span v-else class="fc-logo fc-letter">{{ t.symbol.replace(/^t/, '').slice(0, 1) }}</span>
                <span class="fc-c"><b>{{ num(t.amount) }} {{ t.symbol }}</b><small><RouterLink class="mono" :to="`/token/${t.address}`">{{ short(t.address, 6, 4) }}</RouterLink> · {{ t.decimals }} decimals</small></span>
                <button v-if="hasWallet()" type="button" class="btn sm fc-add" :aria-label="`Add ${t.symbol} to your wallet`" @click="addToWallet(t)"><Icon name="wallet" />Add</button>
              </li>
            </ul>
          </div>
        </section>

        <section class="card"><div class="card-b fc-help">
          <h3>Limits</h3>
          <ul>
            <li>{{ info.amount }} {{ info.symbol }}{{ tokens.length ? ' and the test tokens above' : '' }} per address every {{ info.limits.perAddressHours }} hours.</li>
            <li v-if="tokens.length">Need more test tokens? Each test token contract has a public <code>mint</code> function with a cap per call; it is listed on the token's contract page.</li>
            <li>{{ info.limits.perIpPerDay === 1 ? 'One request per connection (IP address)' : `At most ${info.limits.perIpPerDay} requests per connection (IP address)` }} every 24 hours.</li>
            <li>Addresses that already hold {{ info.limits.maxBalance }} {{ info.symbol }} or more do not need more.</li>
            <li>From the command line: <code>oysbio faucet &lt;address&gt;</code> (SDK), or <code>POST /api/faucet</code> (<RouterLink to="/developers/api">API</RouterLink>).</li>
          </ul>
          <p class="fc-p faint">Faucet address <RouterLink class="mono" :to="`/address/${info.address}`">{{ short(info.address, 8, 6) }}</RouterLink>, balance {{ Number(info.balance).toLocaleString('en-US', { maximumFractionDigits: 2 }) }} {{ info.symbol }}<span v-if="info.low" class="t-warn"> (running low)</span>. Next steps: <RouterLink to="/developers">developer docs</RouterLink>.</p>
        </div></section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.fc-wrap { display: grid; gap: 20px; max-width: 760px; }
.fc-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.fc-row input { flex: 1 1 320px; min-width: 0; }
.fc-ok { display: grid; gap: 4px; padding: 12px 14px; border-radius: 10px; background: color-mix(in srgb, var(--ok) 10%, transparent); font-size: 13.5px; }
.fc-ok b { display: flex; align-items: center; gap: 6px; color: var(--ok); }
.fc-ok .icon { width: 15px; height: 15px; }
.fc-p { margin: 0; font-size: 13px; line-height: 1.55; }
.fc-help h3 { margin: 0 0 10px; font: 600 14px var(--display); }
.fc-help ul { margin: 0 0 12px; padding-left: 18px; display: grid; gap: 8px; color: var(--text-2); font-size: 13px; line-height: 1.5; }
.fc-na { display: flex; gap: 16px; align-items: flex-start; }
.fc-na .icon { width: 28px; height: 28px; color: var(--brand); flex: none; }
.fc-na h3 { margin: 0 0 6px; font: 600 16px var(--display); }
.fc-na p { margin: 0 0 14px; color: var(--text-2); max-width: 62ch; }
.fc-h { margin: 0 0 6px; font: 600 15px var(--display); }
.fc-coins { list-style: none; margin: 14px 0 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
.fc-coins li { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 12px; min-width: 0; }
.fc-logo { width: 36px; height: 36px; border-radius: 50%; flex: none; object-fit: cover; }
.fc-letter { display: grid; place-items: center; background: color-mix(in srgb, var(--brand) 16%, transparent); color: var(--brand); font: 700 15px var(--display); }
.fc-c { display: grid; gap: 2px; min-width: 0; flex: 1; }
.fc-c b { font-size: 14px; }
.fc-c small { color: var(--text-3, var(--text-2)); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fc-add { flex: none; }
.fc-sent { display: flex; flex-wrap: wrap; gap: 4px 10px; }
.t-bad { color: var(--bad); }
.t-warn { color: var(--warn); }
</style>
