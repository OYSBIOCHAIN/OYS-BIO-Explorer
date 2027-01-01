<script setup>
// The mark of an app: a few bands laid over and under each other, like the rings of the logo.
// Each band is drawn three times: a gap in the colour of the ground, its two edges, its inside. Later bands lie on top.
import { computed } from 'vue';

const props = defineProps({ name: { type: String, required: true } });
const ring = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0`;
const K = {
  trade: ['g M5 33H43', 'm M5 37L17 22L27 31L43 10'],
  swap: ['w M4 34C22 34 26 14 44 14', 'm M4 14C22 14 26 34 44 34'],
  bridge: ['m M9 42V25A15 15 0 0 1 39 25V42', 'w M3 31H45'],
  liquidity: ['g M3 33C10 23 17 23 24 33S38 43 45 33', 'm M3 17C10 7 17 7 24 17S38 27 45 17'],
  market: ['m M10 10H38V38H10Z', 'w M4 29C13 20 18 20 25 27S37 33 44 24'],
  token: ['m ' + ring(24, 24, 15), 'w M24 3V45'],
  meme: ['m ' + ring(24, 24, 16), 'w M15 25C17 34 31 34 33 25'],
  nft: ['g M16 7H41V32H16Z', 'm M7 16H32V41H7Z'],
  lock: ['w M15 28V17A9 9 0 0 1 33 17V28', 'm M8 25H40V41H8Z'],
  earn: ['m M4 40H15V29H26V18H37V5'],
  mining: ['m M16 4V44', 'm M32 4V44', 'w M4 16H44', 'w M4 32H44', 'm M16 25V39', 'm M32 9V23'],
  staking: ['g M4 10C20 10 20 24 44 24', 'w M4 38C20 38 20 24 44 24', 'm M4 24H44'],
  multisig: ['m M12 5V43', 'm M24 5V43', 'm M36 5V43', 'w M4 24H44'],
  multisend: ['g M4 24C26 24 24 10 44 10', 'w M4 24C26 24 24 38 44 38', 'm M4 24H44'],
  portfolio: ['m ' + ring(22, 26, 15), 'w M22 26V5', 'w M19 26H43'],
  airdrop: ['m M8 20H40V41H8Z', 'g M24 20V41', 'w M12 9C20 9 24 14 24 20C24 14 28 9 36 9'],
  revoke: ['m ' + ring(24, 24, 15), 'w M7 41L41 7'],
  chat: ['m M7 9H41V31H23L13 40V31H7Z', 'w M3 20H45'],
  names: ['m M6 13H30L42 24L30 35H6Z', 'w M3 24H26', 'x ' + ring(33, 24, 3)],
  supply: ['m M6 12H42', 'g M6 24H33', 'w M6 36H22'],
  faucet: ['m M24 5C32 17 37 23 37 30A13 13 0 0 1 11 30C11 23 16 17 24 5Z', 'w M4 31H44'],
  private: ['w M3 24H45', 'm ' + ring(24, 24, 12), 'x ' + ring(24, 24, 7)],
  'private-pool': ['w M4 14C22 14 26 34 44 34', 'm ' + ring(24, 24, 12), 'x ' + ring(24, 24, 7)],
  privacy: ['g M3 30C10 20 17 20 24 30S38 40 45 30', 'm ' + ring(24, 19, 11), 'x ' + ring(24, 19, 6)],
};
const C = { m: ['#a9e9c9', '#14483f'], w: ['#f3f7ee', '#41584f'], g: ['#4fb597', '#0f3b34'] };
const bands = computed(() => (K[props.name] || K.token).map((s) => ({ c: s[0], d: s.slice(2) })));
</script>

<template>
  <svg class="knot" viewBox="0 0 48 48" width="44" height="44" fill="none" aria-hidden="true">
    <template v-for="(b, i) in bands" :key="i">
      <path v-if="b.c === 'x'" :d="b.d" fill="var(--knot-ground, #08241f)" />
      <template v-else>
        <path v-if="i" :d="b.d" stroke="var(--knot-ground, #08241f)" stroke-width="11" />
        <path :d="b.d" :stroke="C[b.c][0]" stroke-width="7.4" />
        <path :d="b.d" :stroke="C[b.c][1]" stroke-width="5" />
      </template>
    </template>
  </svg>
</template>

<style scoped>
.knot { display: block; flex: none; stroke-linejoin: round; }
</style>
