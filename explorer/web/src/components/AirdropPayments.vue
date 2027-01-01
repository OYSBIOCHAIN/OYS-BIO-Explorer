<script setup>
// How the airdrop is paid: every payment as a pile of coins, each coin 50,000 OYS (lib/airdrop-plan.js). wide: the piles beside the figures.
import { group } from '../lib/format.js';
import { shades, TONE, EDGE } from '../lib/iso.js';
import { COIN, PAYMENTS } from '../lib/airdrop-plan.js';

defineProps({ wide: Boolean });
const A = 25, B = 13, H = 8.6, W = 64, TALL = 10 * H + 2 * B + 4;
function pile(n, color) {
  const c = shades(color), out = [], l = W / 2 - A;
  for (let i = 0; i < n; i++) {
    const t = TALL - B - 2 - (i + 1) * H, arc = `a${A} ${B} 0 0 `;
    out.push({ d: `M${l} ${t}${arc}1 ${2 * A} 0v${H}${arc}1 ${-2 * A} 0Z`, fill: c.right }, { d: `M${l} ${t}${arc}0 ${A} ${B}v${H}${arc}1 ${-A} ${-B}Z`, fill: c.left, bare: true }, { d: `M${l} ${t}${arc}1 ${2 * A} 0${arc}1 ${-2 * A} 0Z`, fill: c.top });
  }
  return out;
}
const PILES = PAYMENTS.map((p, i) => ({ ...p, shapes: pile(p.coins, i ? TONE.mint : TONE.sand), month: new Date(p.at * 1000).toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }) }));
</script>

<template>
  <section class="card pg-win" :class="{ wide }" aria-label="How it is paid">
    <div class="card-h"><h2>Six payments for the Testnet tasks</h2><span class="tag-r">1 coin = {{ group(COIN) }} OYS</span></div>
    <ol class="ad-piles">
      <li v-for="p in PILES" :key="p.day">
        <svg :viewBox="`0 0 ${W} ${TALL}`" aria-hidden="true" stroke-linejoin="round" stroke-width="1"><path v-for="(s, i) in p.shapes" :key="i" :d="s.d" :fill="s.fill" :stroke="s.bare ? 'none' : EDGE" vector-effect="non-scaling-stroke" /></svg>
        <b><span class="ad-full">{{ group(p.oys) }}</span><span class="ad-k" aria-hidden="true">{{ p.oys / 1000 }}k</span></b><small>{{ p.month }}</small>
      </li>
    </ol>
    <div class="ad-facts"><dl class="pg-rows">
      <div><dt>At the listing, planned for 1 July 2027</dt><dd>300,000 OYS</dd></div>
      <div><dt>In five payments until March 2029, as staked coins</dt><dd>1,700,000 OYS</dd></div>
      <div><dt>Of every payment</dt><dd>75% to you, 25% to GHAI</dd></div>
    </dl></div>
    <p class="pg-cap">If the listing moves, all six dates move with it. Staked coins are taken out in turn, after the buyers of the sale. The 1,000,000 OYS for Mainnet tasks follow in June and September 2029.</p>
  </section>
</template>

<style scoped>
.ad-piles { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 6px; flex: 1; align-items: end; margin: 0; padding: 26px 26px 20px; list-style: none; text-align: center; }
.ad-piles svg { display: block; width: 100%; max-width: 92px; height: auto; margin: 0 auto 12px; overflow: visible; }
.ad-piles b { display: block; font: 500 var(--fs-body)/1.3 var(--display); letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.ad-piles small { color: var(--t3); }
.ad-k { display: none; }
.ad-facts { padding: 0 26px; }
.ad-facts .pg-rows > :last-child { border-bottom: 0; }
@media (min-width: 1001px) {
  .card.pg-win.wide { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); }
  .wide > :is(.card-h, .pg-cap) { grid-column: 1 / -1; }
  .wide .ad-facts { align-self: center; }
  .wide .pg-rows { border-top: 0; }
}
@media (max-width: 720px) {
  .ad-piles { gap: 2px; padding: 20px 14px 16px; }
  .ad-piles svg { margin-bottom: 8px; }
  .ad-full { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .ad-k { display: inline; }
  .ad-facts { padding: 0 18px; }
  .ad-facts dd { flex: none; }
}
</style>
