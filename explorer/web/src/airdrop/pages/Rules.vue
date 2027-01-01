<script setup>
import { PageHead } from '../../components/Ui.js';
import { group } from '../../lib/format.js';
import { MAINNET, POTS, TOTAL } from '../../lib/airdrop-plan.js';
import { gate } from '../gate.js';
import { open, s } from '../state.js';
</script>

<template>
  <div>
    <PageHead :crumbs="false" title="The rules" quiet="in plain words." sub="Everything that decides who gets a part, and how large it is." />
    <div class="wrap desk pg-wrap">
      <section class="card pg-help">
        <div>
          <h3>Who takes part</h3>
          <ul class="ar">
            <li><b>One person, one address.</b> Addresses that got their first coins from the same private address count as one. The faucet ties nobody together.</li>
            <li><b>One active week is enough.</b> That is a week with two days of use, or two days of mining.</li>
            <li><b>Without a VPN for the checks.</b> Joining, the monthly human check and connecting Discord work only without a VPN, a proxy or a rented server. At other times you can use one. We compare with a public list and do not store the address of your connection.</li>
            <li><b>A human check once a month.</b> Without it the days of that month do not count. It can be done until seven days after the month. Single tasks count without it.</li>
            <li><b>Your own wallet must send it.</b> Chat messages that OysBio sends for you without a fee, and what a multisig sends, are not seen as yours.</li>
            <li><b>Staking counts as a product too.</b> The day you stake or take coins out counts, not the days in between. The smallest stake stands on the page Tasks.</li>
          </ul>
        </div>
        <div>
          <h3>What you get</h3>
          <ul class="ar">
            <li><b>No amount is promised.</b> It depends on how many people take part; with very many it is a few OYS each.</li>
            <li><b>{{ group(MAINNET) }} more are for tasks on Mainnet.</b> They come after the Testnet tasks, with rules of their own that are published first.</li>
            <li><b>25% goes to GHAI,</b> our health programme, and 75% to you.</li>
            <li><b>The list is public first.</b> It stands open for at least 14 days before the first payment, so that mistakes can be reported.</li>
            <li><b>Test coins stay test coins.</b> They have no value and are never exchanged for OYS.</li>
            <li><b>OysBio never asks for your recovery phrase,</b> and never asks you to send coins to receive an airdrop.</li>
          </ul>
        </div>
      </section>
      <section class="card pg-help">
        <div>
          <h3>How the {{ group(TOTAL) }} for the Testnet tasks are divided</h3>
          <ul class="ar-pots"><li v-for="p in POTS" :key="p.key"><b>{{ p.title }}</b><span>{{ group(p.oys) }}</span><small>{{ p.text }}</small><i aria-hidden="true"><i :style="{ width: `${(p.oys / TOTAL) * 100}%` }" /></i></li></ul>
        </div>
        <div>
          <h3 id="early">Early and Discord</h3>
          <ul class="ar">
            <li><b>The Early role goes to the first 10,000.</b> You need our Discord, an X account that is linked in your Discord account, a follow of @OysBioChain and an address that joined.</li>
            <li><b>Each counts once.</b> One Discord account, one X account and one address belong together and cannot be changed later.</li>
            <li><b>It is paid only if you take part.</b> You stay in Discord, keep the follow and have at least one active week.</li>
            <li><b>Your own posts count, likes do not.</b> A post, a meme or an article with the tag #OysBioAirdrop gives points once our bot has checked it in Discord. A like or a repost gives nothing. Say what you really think, and promise nobody a price.</li>
            <li><b>What we keep for it.</b> The number of your Discord account, the number of your X account and your address. No name, no message and no password.</li>
          </ul>
        </div>
        <p class="pg-foot ar-foot"><template v-if="open && s.info.people">{{ group(s.info.people) }} {{ s.info.people === 1 ? 'person has' : 'people have' }} joined<template v-if="s.info.active">, {{ group(s.info.active) }} {{ s.info.active === 1 ? 'takes' : 'take' }} part</template>. </template>Days and weeks are counted in UTC. <a href="https://oys.bio/tokenomics">The airdrop in the tokenomics</a> <button class="ar-terms" type="button" data-test="ar-terms" @click="gate = 'again'">Terms and conditions</button></p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ar b, .ar-pots b { font-weight: 500; color: var(--t1); }
.ar-pots li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 16px; }
.ar-pots span { color: var(--t1); font-variant-numeric: tabular-nums; }
.ar-pots small { color: var(--t3); }
.ar-pots li > i { grid-column: 1 / -1; display: block; height: 3px; margin-top: 7px; border-radius: 3px; background: rgba(232, 246, 236, .08); overflow: hidden; }
.ar-pots li > i > i { display: block; height: 100%; border-radius: 3px; background: #a9e8cb; }
.ar-terms { margin-left: 14px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
#early { scroll-margin-top: 100px; }
.pg-help .pg-foot.ar-foot.ar-foot { max-width: none; padding-right: 30px; }
@media (max-width: 760px) { .pg-help .pg-foot.ar-foot.ar-foot { padding-right: 18px; } }
</style>
