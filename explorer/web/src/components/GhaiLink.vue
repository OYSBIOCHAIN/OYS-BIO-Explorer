<script setup>
// The GHAI logo in the bar of the explorer, the app, the DEX and the NFT market (decided 28 December 2026): it beats like a heart and opens
// the page of the Global Health Access Initiative on oys.bio. Drawing and rhythm are those of oys.bio (website/src/site/ghai/).
import '../styles/ghai-button.css';
</script>

<template>
  <a class="gh-btn" href="https://oys.bio/ghai" aria-label="GHAI, Global Health Access Initiative" data-test="ghai">
    <svg class="gh-mark" viewBox="4 0 24 32" width="15" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="4.6" d="M6.3 28.5V13.7a9.7 9.7 0 0 1 19.4 0V28.5" /><path class="gh-spark" d="M16 15.2l5.2 6.4-5.2 6.4-5.2-6.4z" /></svg>
    <svg class="gh-word" viewBox="24 0 63 32" width="39.4" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" transform="translate(33 7.3) scale(1.142)" d="M11.3 3.1A5.8 5.8 0 1 0 12.8 7.2H8M17.4 0V14M25.6 0V14M17.4 7H25.6M30.4 14V6.2a5 5 0 0 1 10 0V14M30.4 9.4H40.4M45.2 0V14" /></svg>
  </a>
</template>

<style>
/* room for the logo in the bars of the four sites (styles/night.css). Wide: the key hint of the search steps aside on the explorer, whose
   bar holds the most. Phones: the gate alone, and the bar closes up */
@media (min-width: 1181px) {
  html.night:not(.apphost) .nav .nav-row.wrap:has(.gh-btn) { max-width: 1240px; }
  html.night:not(.apphost) .nav-row:has(.gh-btn) .hsearch { width: 38px; padding: 0; justify-content: center; }
  html.night:not(.apphost) .nav-row:has(.gh-btn) .hsearch kbd { display: none; }
  html.night:not(.apphost) .nav-row:has(.gh-btn) .menu :is(.tools-btn, a:not(.dd-pop a, .tools-pop a)) { padding: 0 11px; }
}
@media (max-width: 820px) {
  html .nav .gh-btn { width: 40px; padding: 0; }
  html .nav .gh-word { display: none; }
}
@media (max-width: 440px) {
  html.night .nav .nav-row.wrap:has(.gh-btn) { gap: 4px; padding-left: 12px; }
  html.night .nav-row:has(.gh-btn) :is(.nav-right, .nav-right:has(.btn)) { gap: 4px; }
  html.night .nav-row:has(.gh-btn) .net-select { margin-left: 0; }
}
@media (max-width: 400px) {
  html.night .nav .nav-row:has(.gh-btn) .net-btn { padding: 0 9px; }
  html.night .nav-row:has(.gh-btn) .net-btn .chev { display: none; }
}
@media (max-width: 380px) {
  html .nav .gh-btn { width: 34px; }
  html.night .nav .nav-row.wrap:has(.gh-btn) { gap: 3px; padding: 0 5px 0 10px; }
  html.night .nav-row:has(.gh-btn) :is(.nav-right, .nav-right:has(.btn)) { gap: 3px; }
  html.night .nav .nav-row:has(.gh-btn) :is(.btn.icon-only, .hsearch) { width: 38px; height: 38px; }
  html.night .nav .nav-row:has(.gh-btn) .btn.aw-connect { padding-inline: 10px; }
  html.night .nav .nav-row:has(.gh-btn) .net-btn { padding: 0 7px; }
  html.night .nav-row:has(.gh-btn) .nav-right:has(.aw-connect) [data-test="help"] { display: none; }
}
@media (max-width: 356px) {
  html.night .nav-row:has(.gh-btn) .nav-right:has(.aw-connect) [data-test="nav-search"] { display: none; }
  html.night .nav-row:has(.gh-btn) .aw-acct .aw-chev { display: none; }
}
</style>
