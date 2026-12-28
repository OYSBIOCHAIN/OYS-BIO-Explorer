// What a claim really paid, read from its receipt: the event RewardSplit of the paying contract (lib/ghai-core.js).
import { decodeEventLog, formatEther } from 'viem';
import { GHAI_ABI } from './ghai-core.js';

const EVENTS = GHAI_ABI.filter((x) => x.type === 'event');

/**
 * { reward, toAccount, toGhai, waits } in whole coins as text, or null when `contract` split nothing in this transaction (an older
 * contract, or nothing to pay). waits: the GHAI pool did not take its part, which stays in the contract until it is sent on.
 */
export function splitOf(receipt, contract) {
  let reward = 0n, toAccount = 0n, toGhai = 0n, waits = false, seen = false;
  for (const l of (receipt && receipt.logs) || []) {
    if (String(l.address).toLowerCase() !== String(contract).toLowerCase()) continue;
    let e;
    try { e = decodeEventLog({ abi: EVENTS, data: l.data, topics: l.topics }); } catch { continue; } // another event
    if (e.eventName === 'RewardSplit') { seen = true; reward += e.args.reward; toAccount += e.args.toAccount; toGhai += e.args.toGhai; }
    if (e.eventName === 'GhaiNotTaken') waits = true;
  }
  return seen ? { reward: formatEther(reward), toAccount: formatEther(toAccount), toGhai: formatEther(toGhai), waits } : null;
}
