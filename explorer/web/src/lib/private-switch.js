// Private transactions on the Testnet: version 2 takes the place of version 1. The date, the words, and the one rule by which the app sees
// that version 2 is open. Nothing is deployed at the switch: the pages go by the answer of the service (private-v2.js).
export const SWITCH_AT = Date.UTC(2026, 11, 15, 23, 0); // the only place of the date; null while there is none

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = (n) => String(n).padStart(2, '0');
export const dateText = (at) => { const d = new Date(at); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`; };
export const SWITCH_DATE = SWITCH_AT === null ? null : dateText(SWITCH_AT);
// the date has passed; asked only while version 2 is not open yet
export const late = (now = Date.now()) => SWITCH_AT !== null && now >= SWITCH_AT;

// The 20 minutes: an order signed for version 1 is valid for 15 minutes at most, and none may still be valid when version 2 starts
// (shielded/service/DESIGN.md, "Running beside version 1").
export const SWITCH_NOTICE = 'Version 2 of private transactions starts on {date}. Version 1 is paused at least 20 minutes before that. Every balance of version 1 moves to version 2, and only its own address can take it: by opening a private address there, or as a withdrawal back to itself. Nothing has to be done before {date}. Only an address that has never opened its private balance in version 1 has to open it once before that, or it cannot read its history of version 1 later.';
export const switchNotice = (date = SWITCH_DATE) => (date ? SWITCH_NOTICE.replaceAll('{date}', date) : '');
export const ENDED = 'Every balance of version 1 was moved to version 2, and only its own address can take it. Open private transfers with the same wallet and take it there: as a private balance, by opening a private address, or back to your own address on the chain, in public.';

// Version 2 is open: its ledger has a first step that is final, so two of the three validators signed it. Before that the explorer answers
// { available: false, open: false }, or the service { open: false, final: 0 }. The wallet has the same rule (wallet/src/core/private-v2.js).
export const opened = (info, chainId = 69798) => !!info && info.chainId === chainId && info.open === true && Number.isSafeInteger(info.final) && info.final >= 1;
