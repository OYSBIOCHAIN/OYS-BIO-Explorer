<script setup>
// Mining on the Testnet from the airdrop site: in the browser, on Linux and on Windows, with the processor or the graphics card. The
// commands are written for the address of the visitor. AirdropApp keeps this page alive, so the miner goes on behind the other pages.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import WebMiner from '../components/WebMiner.vue';
import MiningPoints from '../components/MiningPoints.vue';
import { PageHead } from '../../components/Ui.js';
import { api } from '../../lib/api.js';
import { bigText, rateText } from '../../lib/miner.js';
import { isAddress } from '../../lib/airdrop-plan.js';
import { tasksApi, testnetHref } from '../../lib/net.js';
import { miner, rules, s } from '../state.js';

defineOptions({ name: 'AirdropMining' });
const WAYS = [['web', 'Browser'], ['linux', 'Linux'], ['windows', 'Windows']];
const way = ref('web'), card = ref(true), typed = ref(''), copied = ref(''), net = ref(null), miners = ref([]), me = ref(null);
const address = computed(() => (isAddress(typed.value) ? typed.value.trim() : '0xYourAddress'));
const FILE = 'https://oys.bio/miner/oysbio-miner.mjs';
const base = computed(() => `node oysbio-miner.mjs --address ${address.value}${card.value ? ' --gpu' : ''}`);
const measure = computed(() => ['Measure your device', 'Ten seconds. It says how fast this device is and how long one solution takes. Nothing is sent.', `${base.value} --measure`]);
const run = base;
const steps = computed(() => (way.value === 'linux' ? [
  ['Get the miner', 'Needs Node.js 20 or newer. The last line checks that the file is complete.', `mkdir -p oysbio-miner && cd oysbio-miner\ncurl -fsSLO ${FILE}\ncurl -fsSLO ${FILE}.sha256\nsha256sum -c oysbio-miner.mjs.sha256`],
  ...(card.value ? [['Get ready for the graphics card', 'Once. The driver of the card must offer Vulkan; the drivers of NVIDIA and AMD do.', 'npm install webgpu']] : []),
  measure.value,
  ['Start it', 'It says what it finds and what is paid. Ctrl+C stops it.', run.value],
  ['Or let it run as a worker', 'It goes on when you close the window. Ctrl+C ends only the view of the log; pkill -f oysbio-miner stops the miner.', `setsid nohup ${run.value} > miner.log 2>&1 < /dev/null &\ntail -f miner.log`],
] : [
  ['Get Node.js', 'In PowerShell, once. Then close PowerShell and open it again.', 'winget install OpenJS.NodeJS.LTS'],
  ['Get the miner', 'The last line checks that the file is complete: it must say True.', `mkdir oysbio-miner; cd oysbio-miner\ncurl.exe -fsSLO ${FILE}\n(Get-FileHash oysbio-miner.mjs).Hash -eq (curl.exe -fsSL ${FILE}.sha256).Split(' ')[0]`],
  ...(card.value ? [['Get ready for the graphics card', 'Once. Windows 10 and 11 need nothing more than the normal driver of the card.', 'npm.cmd install webgpu']] : []),
  measure.value,
  ['Start it', 'It says what it finds and what is paid. Ctrl+C stops it.', run.value],
  ['Or let it run as a worker', 'In a window of its own, made small.', `Start-Process node -WindowStyle Minimized -ArgumentList "${run.value.slice(5)}"`],
]));
async function copy(text) {
  try { await navigator.clipboard.writeText(text); copied.value = text; setTimeout(() => { if (copied.value === text) copied.value = ''; }, 1800); } catch { copied.value = ''; }
}
// Four threads of an older office PC (i5-7400): about 1.3 million hashes a second with the miner file, 0.9 million in the browser.
const work = computed(() => (net.value ? (net.value.work.point || net.value.work).hashesPerSolution : 0));
const pcTime = computed(() => { const m = work.value / 1e6 / 60; return !m ? '' : m < 1.5 ? 'about a minute' : m < 90 ? `about ${Math.round(m)} minutes` : `about ${Math.round(m / 60)} hours`; });
const look = async () => {
  try { const r = await api('/mining', tasksApi()); net.value = r.enabled ? r : null; } catch { /* the page is complete without the figures */ }
  try { const b = await api(`/mining/board?period=today${isAddress(typed.value) ? `&address=${typed.value.trim()}` : ''}`, tasksApi()); miners.value = b.items.slice(0, 5); me.value = b.me; } catch { /* as above */ }
};
watch(typed, (a) => { miner.value = isAddress(a) ? a.trim() : ''; });
watch(() => s.row && s.row.address, (a) => { if (a && !typed.value) typed.value = a; });
let timer = 0;
onMounted(() => { if (/windows/i.test(navigator.userAgent)) way.value = 'windows'; else if (/linux/i.test(navigator.userAgent) && !/android/i.test(navigator.userAgent)) way.value = 'linux'; else way.value = 'web'; typed.value = (s.row && s.row.address) || ''; look(); timer = setInterval(() => { if (!document.hidden) look(); }, 30000); });
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div>
    <PageHead :crumbs="false" title="Mine on the Testnet" quiet="in your browser or on a server." sub="A day with one accepted solution counts for the airdrop. Mining also pays test coins." />
    <div class="wrap desk pg-wrap">
      <section class="card pg-win" aria-label="The network now">
        <div class="pg-stats am-stats">
          <div class="pg-stat"><span>For the airdrop</span><b>1 solution a day</b><small>at most {{ rules.miningDays }} days a week count</small></div>
          <div class="pg-stat"><span>Work for one solution</span><b data-test="am-work">{{ net ? `${bigText(work)} hashes` : '…' }}</b><small>{{ pcTime ? `${pcTime} on average with a PC of 4 threads` : 'the same for everybody' }}</small></div>
          <div class="pg-stat"><span>All miners together</span><b>{{ net ? rateText(net.stats.hashrate) : '…' }}</b><small>in the last hour</small></div>
          <div class="pg-stat"><span>Free for each address</span><b>20 solutions a day</b><small>{{ net && net.points ? 'paid in test OYS, then every solution is a mining point' : 'worth 2 test OYS, 75% to you and 25% to GHAI' }}</small></div>
        </div>
      </section>

      <section class="card pg-win" aria-label="Start mining">
        <div class="am-bar">
          <div class="seg" role="group" aria-label="Where"><button v-for="[k, t] in WAYS" :key="k" type="button" :class="{ on: way === k }" :aria-pressed="way === k" :data-test="`am-${k}`" @click="way = k">{{ t }}</button></div>
          <div v-if="way !== 'web'" class="seg" role="group" aria-label="With"><button type="button" :class="{ on: card }" :aria-pressed="card" data-test="am-gpu" @click="card = true">Graphics card</button><button type="button" :class="{ on: !card }" :aria-pressed="!card" data-test="am-cpu" @click="card = false">Processor</button></div>
        </div>
        <label class="am-in"><span>The address you joined with</span><input v-model="typed" class="mono" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="0x…" data-test="am-address"></label>
        <WebMiner v-show="way === 'web'" :address="typed" />
        <template v-if="way !== 'web'">
          <ol class="am-steps">
            <li v-for="[title, text, code] in steps" :key="title"><div><b>{{ title }}</b><small>{{ text }}</small></div><div class="am-code"><pre tabindex="0"><code><template v-for="(w, i) in code.split(/( |\n)/)" :key="i"><span v-if="w.startsWith('-')" class="am-o">{{ w }}</span><template v-else>{{ w }}</template></template></code></pre><button class="btn" type="button" :aria-label="`Copy: ${title}`" data-test="am-copy" @click="copy(code)">{{ copied === code ? 'Copied' : 'Copy' }}</button></div></li>
          </ol>
        </template>
      </section>

      <MiningPoints v-if="net && net.points" :address="typed" :rules="net.points" />

      <section v-if="net && net.points" class="card pg-win am-list" aria-label="Leaderboard today">
        <h2>Leaderboard today <RouterLink class="am-more" to="/leaderboard">See everybody</RouterLink></h2>
        <div v-if="miners.length" class="table-wrap"><table class="am-tab" data-test="am-miners">
          <thead><tr><th>Miner</th><th class="num">Solutions</th><th class="num">Proven work</th></tr></thead>
          <tbody><tr v-for="(m, i) in miners" :key="i"><td class="mono"><span class="am-rank">{{ m.rank }}</span>{{ m.address }}<span v-if="me && me.address === m.address && me.rank === m.rank" class="am-you">you</span></td><td class="num">{{ m.solutions.toLocaleString('en-US') }}</td><td class="num">{{ bigText(m.hashes) }} hashes</td></tr></tbody>
        </table></div>
        <p>{{ miners.length ? 'Work is counted from accepted solutions only, never from what a miner says about itself.' : 'No solution yet today. The first one takes the first place.' }}</p>
      </section>

      <section class="card pg-help">
        <div>
          <h3>Is a graphics card better?</h3>
          <p>It tries far more numbers in a second, so it finds the first solution of the day much sooner. The work is heavy on purpose. For the airdrop a day is a day: a faster device gives no extra points.</p>
        </div>
        <div>
          <h3>Is it safe?</h3>
          <p>The miner needs your address only. It never asks for a private key or a recovery phrase, and you pay no gas. Your address is part of every number it tries, so nobody can take the reward. <a class="am-more" :href="testnetHref('app', '/mining?more')">The contract and all figures</a></p>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.am-stats { --cols: 4; }
.am-bar { display: flex; flex-wrap: wrap; gap: 10px 16px; justify-content: space-between; padding: 18px 26px; border-bottom: 1px solid var(--hair); }
.am-in { display: grid; gap: 8px; padding: 24px 26px 4px; }
.am-in span { color: var(--t3); font-size: var(--fs-small); }
.am-in input { width: 100%; max-width: 560px; height: 50px; padding: 0 18px; border: 1px solid var(--hair-2); border-radius: 14px; background: rgba(2, 14, 13, .35); color: var(--t1); font-size: 15px; }
.am-steps { margin: 0; padding: 8px 26px 14px; list-style: none; }
.am-steps li { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 7fr); gap: 12px 36px; padding: 22px 0; border-top: 1px solid var(--hair); }
.am-steps li:first-child { border-top: 0; }
.am-steps li > div { min-width: 0; }
.am-steps b { display: block; font: 500 17px/1.3 var(--display); letter-spacing: -.02em; }
.am-steps small { display: block; margin-top: 5px; color: var(--t3); line-height: 1.5; text-wrap: pretty; }
.am-code { display: flex; gap: 10px; align-items: flex-start; padding: 9px 9px 9px 18px; border: 1px solid var(--hair); border-radius: 14px; background: rgba(2, 14, 13, .5); }
.am-code pre { flex: 1; min-width: 0; margin: 0; padding: 8px 0; white-space: pre-wrap; overflow-wrap: anywhere; color: #d8f3e4; font: 400 13.5px/1.75 var(--mono, 'IBM Plex Mono', monospace); }
.am-code .btn { flex: none; height: 40px; padding: 0 16px; font-size: var(--fs-small); background: #10433d; }
.am-list { padding: 28px 26px 24px; }
.am-list h2 { margin: 0 0 12px; font: 500 var(--fs-h3, 20px)/1.2 var(--display); letter-spacing: -.02em; }
.am-list h2 { display: flex; flex-wrap: wrap; gap: 4px 20px; align-items: baseline; justify-content: space-between; }
.am-list h2 .am-more { font-weight: 400; font-size: var(--fs-small); letter-spacing: 0; }
.am-rank { display: inline-block; min-width: 30px; color: var(--t3); }
.am-list p { margin: 14px 0 0; color: var(--t3); font-size: var(--fs-small); }
.am-more { display: inline-block; padding: 10px 0; }
.am-o { white-space: nowrap; }
.am-tab { width: 100%; }
.am-tab .num { text-align: right; }
.am-tab th:first-child, .am-tab td:first-child { padding-left: 0; }
.am-tab th:last-child, .am-tab td:last-child { padding-right: 0; }
.am-you { margin-left: 10px; color: var(--t3); font-family: var(--sans, inherit); }
@media (max-width: 1000px) { .am-stats { --cols: 2; } .am-steps li { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 720px) { .am-bar { padding: 14px 18px; } .am-in { padding: 20px 18px 0; } .am-steps { padding: 4px 18px 10px; } .am-code { padding-left: 14px; } .am-code pre { font-size: 12.5px; } .am-list { padding: 24px 18px 20px; } }
@media (max-width: 480px) { .am-stats { --cols: 1; } }
</style>
