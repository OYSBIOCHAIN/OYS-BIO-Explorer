// What a market page shows about an OysBio name that is for sale, read from GET /api/names/kind, and what the name buy guard is
// given: exactly the registration (mintBlock) and kind the buyer was shown. Pure: no fetch, no DOM, so it is tested on its own.
export const RISKY_RENEWALS = ['late', 'lost', 'make-permanent'];
export const day = (t) => (t ? new Date(Number(t) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
// The announced rule for free names (oys.bio/announcements), beside every free name that can be moved or bought
export const freeRule = (amount = '1,000 OYS') => `From 4 January 2027 at the earliest, a free name works only in the wallet that registered it. If it is moved or sold, it stops working until its new holder makes it permanent for ${amount}, paid once.`;
const fee = (k, coin) => `${Number((k && k.keepFee) || 1000).toLocaleString('en-US')} ${coin}`;

// { line, note, tick, ok }: the kind and expiry (line), what it means for this buyer (note), whether the buyer must tick
// the box first (tick), and whether the name can be bought at all (ok: held, with the block of its registration)
export function nameShown(k, coin = 'OYS') {
  if (!k || k.loading) return { line: 'Reading the kind of this name…', note: '', tick: false, ok: false };
  if (k.error) return { line: k.error, note: 'Its kind and expiry are not shown, so it is not sold here right now.', tick: false, ok: false };
  if (!k.held) return { line: 'Not held', note: 'This name is not held any more. Do not buy it.', tick: false, ok: false };
  const b = k.buyer || null;
  const tick = !!(b && RISKY_RENEWALS.includes(b.renewal));
  const ok = k.mintBlock != null;
  if (k.kind === 'Bought') return { line: 'Bought · never expires', note: '', tick, ok };
  const grace = k.status === 'grace' ? ` (expired: in its grace period until ${day(k.graceEnds)})` : '';
  const line = `Free · expires ${day(k.expiry)}${grace}`;
  let note = '';
  if (b && b.renewal === 'make-permanent' && k.status === 'grace') note = `Only the wallet that registered this name can renew it, and nobody else can make it permanent any more. If you buy it, you lose it on ${day(k.graceEnds)}.`;
  else if (b && b.renewal === 'make-permanent') note = `A free name renews free only for the wallet that registered it. If you buy it, keep it by paying ${fee(k, coin)} once to make it permanent before ${day(k.expiry)}; otherwise it runs out on that date.`;
  else if (b && b.renewal === 'late') note = `Your free renewal opens only on ${day(b.renewOpensAt)}, after this name expires on ${day(k.expiry)}. It stops resolving in between.`;
  else if (b && b.renewal === 'lost') note = `Your free renewal opens only on ${day(b.renewOpensAt)}, after the grace period ends on ${day(k.graceEnds)}. You would lose this name.`;
  else if (b) note = `Your free renewal: ${b.freeRenewalFrom > k.at ? `from ${day(b.freeRenewalFrom)}` : 'open now'}.`;
  else if (k.registrantOnly) note = `A free name renews free only for the wallet that registered it. If you buy it, keep it by paying ${fee(k, coin)} once to make it permanent before ${day(k.expiry)}; otherwise it runs out on that date.`;
  else note = 'Connect your wallet to see when you could renew this name for free.';
  return { line, note, tick, ok, rule: freeRule(fee(k, coin)) };
}

// Before a purchase: { expect } with what the page showed, or { refuse, reload } when it may not go on. `me` is the
// buyer's address in lower case; the answer shown must have been read for that buyer.
export function nameReady(k, ack, me) {
  if (k && k.error) return { refuse: 'The kind of this name could not be read right now, so it is not bought. Nothing was sent; try again in a minute.', reload: true };
  if (!k || k.loading || !me || !k.buyer || k.buyer.address !== me) return { refuse: 'The kind and expiry of this name are shown now. Check them and press Buy again. Nothing was sent.', reload: true };
  const s = nameShown(k);
  if (!s.ok) return { refuse: 'This name is not held any more, or its registration could not be read. Nothing was sent.' };
  if (s.tick && !ack) return { refuse: 'Read the note about this name and tick the box first. Nothing was sent.' };
  return { expect: { mintBlock: k.mintBlock, permanent: !!k.permanent } };
}

// Right before the purchase the kind is read again: '' when the name is still exactly what the page showed, else why not.
export function nameStill(shown, now) {
  if (!now || now.error) return 'The kind of this name could not be read again right now, so it is not bought. Nothing was sent; try again in a minute.';
  const same = (f) => String(now[f]) === String(shown[f]);
  if (!['held', 'kind', 'expiry', 'owner', 'mintBlock', 'permanent'].every(same)) return 'This name changed since this page showed it (kind, expiry, holder or registration). Check it again; nothing was sent.';
  return '';
}
