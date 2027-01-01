// The monthly payments that fill the two reward contracts. They wait in the timelocks for years, so the Governance page lists them in
// a tab of their own and the proposals stay readable.
// Narrow on purpose: one call, coins only, to a reward contract named here, queued far longer than the delay asks. Anything else,
// also a payment to another address, stays among the proposals. explorer/test/monthly-payments.test.mjs compares the addresses with
// chain/<network>/contracts.json.
export const REWARD_CONTRACTS = {
  69797: { '0xc876f67a61ac710fa58d4223c5f0af50073e1ffd': 'Mining', '0x636ff74208bc884cd4a26a9f0e9ce962c9ac42e0': 'Validator staking' },
  69798: { '0xb3f8e53d266dc63b8838dc5e73d285095f1f9615': 'Mining', '0x8614cc4cc6c01ad16ba2ec45b3f287a06a02f25f': 'Validator staking' },
};
const MONTH = 28 * 86400;

export function paymentTo(o, chainId) {
  const c = o.calls && o.calls.length === 1 ? o.calls[0] : null;
  if (!c || c.data !== '0x' || !(BigInt(c.value || 0) > 0n) || !(Number(o.delay) >= MONTH)) return null;
  return (REWARD_CONTRACTS[Number(chainId)] || {})[String(c.target).toLowerCase()] || null;
}

// { proposals, payments (by date), groups: [{ name, target, count, paid, total, next }] }
export function splitOperations(operations, chainId) {
  const proposals = [], payments = [], by = new Map();
  for (const o of operations || []) {
    const name = paymentTo(o, chainId);
    if (name) payments.push({ ...o, name, amount: BigInt(o.calls[0].value) }); else proposals.push(o);
  }
  payments.sort((a, b) => a.readyAt - b.readyAt || a.name.localeCompare(b.name));
  for (const p of payments) {
    if (!by.has(p.name)) by.set(p.name, { name: p.name, target: p.calls[0].target, count: 0, paid: 0, total: 0n, next: null });
    const x = by.get(p.name);
    if (p.status === 'cancelled') continue;
    x.count++; x.total += p.amount;
    if (p.status === 'executed') x.paid++; else if (!x.next) x.next = p;
  }
  return { proposals, payments, groups: [...by.values()] };
}
