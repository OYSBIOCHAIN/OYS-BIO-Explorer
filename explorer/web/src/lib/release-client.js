// What the page "Token release" does with the wallet: ask the contract first (a call that changes nothing), send, wait, and read
// from the receipt what really happened. The words for a refusal are in release-core.js.
import { decodeErrorResult, decodeEventLog, encodeFunctionData, numberToHex } from 'viem';
import { net } from './net.js';
import { network, sendTransaction, waitForReceipt } from './wallet.js';
import { RELEASE_ABI, RESERVE_ABI, errorText, releaseMismatch } from './release-core.js';

const ALL = [...RELEASE_ABI, ...RESERVE_ABI.filter((x) => x.type === 'error' && !RELEASE_ABI.some((y) => y.type === 'error' && y.name === x.name))];
const dataIn = (e) => { for (const v of [e && e.data, e && e.data && e.data.data, e && e.data && e.data.originalError && e.data.originalError.data]) if (typeof v === 'string' && /^0x[0-9a-fA-F]{8}/.test(v)) return v; return null; };

/** The contract's refusal in words, or null when there is none that this page knows. */
export function refusal(error) {
  const data = dataIn(error);
  if (!data) return null;
  try { const { errorName, args } = decodeErrorResult({ abi: ALL, data }); return errorText(errorName, args || []) || `The contract refused this (${errorName}). Nothing was sent.`; } catch { return null; }
}

// The same call on the public RPC of this network, sending nothing. Only a clear refusal stops the page: a node that does not
// answer is no reason to keep somebody from his coins, the wallet then checks it once more.
async function ask({ from, to, data, value = 0n, gas }) {
  const cur = net.list.find((x) => x.key === net.key);
  const url = cur && (cur.publicRpcUrl || (cur.publicRpcUrls || [])[0]);
  if (!url) return;
  let j;
  try {
    const r = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ from, to, data, gas: numberToHex(gas), ...(value > 0n ? { value: numberToHex(value) } : {}) }, 'latest'] }) });
    j = await r.json();
  } catch { return; }
  if (!j || !j.error) return;
  const why = refusal(j.error);
  if (why) throw new Error(why);
  if (/insufficient funds/i.test(j.error.message || '')) throw new Error('This wallet does not hold enough OYS for this and the network fee. Nothing was sent.');
  if (/revert/i.test(j.error.message || '')) throw new Error('The contract refused this. Nothing was sent.');
}

/**
 * One transaction to the release contract or the reserve. info: the answer of /api/release; step(name): 'check', 'wallet',
 * 'chain'. Returns { hash, receipt, events }; receipt is null when the block did not come within three minutes.
 */
export async function act({ info, account, target = 'release', fn, args = [], value = 0n, gas, step = () => {} }) {
  step('check');
  const { chainId } = await network();
  const bad = releaseMismatch(chainId, info);
  if (bad) throw new Error(bad);
  const abi = target === 'reserve' ? RESERVE_ABI : RELEASE_ABI;
  const to = target === 'reserve' ? info.reserve : info.address;
  const data = encodeFunctionData({ abi, functionName: fn, args });
  await ask({ from: account, to, data, value, gas });
  step('wallet');
  const hash = await sendTransaction({ to, data, value, gas, expect: account });
  step('chain', hash);
  const receipt = await waitForReceipt(hash);
  if (receipt && receipt.status !== '0x1') throw Object.assign(new Error('The transaction failed on the chain. Your coins did not move; only the network fee was paid.'), { hash });
  const events = [];
  for (const l of (receipt && receipt.logs) || []) {
    if (String(l.address).toLowerCase() !== to) continue;
    try { events.push(decodeEventLog({ abi, data: l.data, topics: l.topics })); } catch { /* another event */ }
  }
  return { hash, receipt, events };
}

/** What a request did in its own transaction: { request, asked, paid, kept } (kept: the wallet refused the coins, they wait as owed). */
export function requestResult(events) {
  const r = events.find((e) => e.eventName === 'ExitRequested');
  if (!r) return null;
  const out = { request: Number(r.args.request), asked: r.args.amount, paid: 0n, kept: 0n };
  for (const e of events) if (e.eventName === 'Exited' && e.args.request === r.args.request) { if (e.args.delivered) out.paid += e.args.amount; else out.kept += e.args.amount; }
  return out;
}
