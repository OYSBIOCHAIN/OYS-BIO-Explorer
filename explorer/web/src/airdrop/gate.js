// The terms of the airdrop: shown once before the site opens, and again when VERSION goes up. What a person approved is kept in their
// own browser only; nothing is sent to a server.
import { ref } from 'vue';

export const VERSION = '3';
const KEY = 'oysbio-airdrop-terms';
export const TERMS = [
  ['Taking part is free', 'You join with an address and a human check. You sign nothing, pay nothing, and give no name and no email. OysBio never asks for your recovery phrase, and never asks you to send coins first.'],
  ['One person, one address', 'Each person takes part once. Addresses that got their first coins from the same private address count as one. Programs, farms and bought accounts get nothing.'],
  ['No VPN for the checks', 'Joining, the human check of every month and connecting Discord work only without a VPN, a proxy or a rented server.'],
  ['No amount is promised', 'Your part depends on your points and on how many people take part. It can be very small, and OYS can lose value.'],
  ['Two parts', '2,000,000 OYS are for tasks on the Testnet from 1 February to 31 May 2027. 1,000,000 OYS are for tasks on Mainnet. Those have not started, and their rules are published first.'],
  ['When it is paid', 'The first payment of the Testnet tasks comes at the listing, planned for 1 July 2027, and five more follow until March 2029. If the listing moves, every payment moves with it.'],
  ['A quarter for health', 'Of every payment 75% goes to you and 25% to GHAI, our health programme.'],
  ['Test coins stay test coins', 'Coins of the Testnet have no value and are never exchanged for OYS. Only your points count.'],
  ['Honest work', 'Posts, memes and articles must be your own. Do not promise anybody a price or a profit. Points that came from cheating are taken back.'],
  ['What we keep', 'Your address, the time you joined, your points and the days behind them, who invited you, which address sent your first coins, the links of posts that counted, and a mark that shows how many people joined from one network, not which network. With the Early role also the numbers of your Discord and X accounts. Points of an address are public.'],
  ['Your own responsibility', 'You decide for yourself to take part, and you follow the laws and pay the taxes of the place where you live.'],
  ['When these terms change', 'The new text is shown here before you go on, and you approve it again.'],
];

const approved = () => { try { return localStorage.getItem(KEY) === VERSION; } catch { return false; } };
export const gate = ref(approved() ? '' : 'first'); // '' closed, 'first' before the site opens, 'again' only to read
export const tour = ref(false); // the tour of the overview: once by itself after the terms, later with its button
const TOUR = 'oysbio-airdrop-tour';
export function firstTour() { try { if (localStorage.getItem(TOUR)) return; localStorage.setItem(TOUR, '1'); } catch { /* it starts again on the next visit */ } tour.value = true; }
export function approve() { try { localStorage.setItem(KEY, VERSION); } catch { /* asked again on the next visit */ } }
