// What a receipt says about a transaction that was sent. waitForReceipt() gives null when it has seen no receipt within its
// waiting time: that is not a failure, and the same transaction must not be sent again on the strength of it.
export const txOutcome = (receipt) => (!receipt ? 'unknown' : receipt.status === '0x1' ? 'done' : 'failed');

export const NOT_SEEN = 'It was sent, but its confirmation has not been seen yet. Do not send it again: look for it in your wallet or on the explorer first.';

/** The receipt of a transaction that went through; otherwise an error. error.unsure: sent, but the result is not known. */
export function mustSucceed(receipt, failedText) {
  const out = txOutcome(receipt);
  if (out === 'done') return receipt;
  throw Object.assign(new Error(out === 'failed' ? failedText : NOT_SEEN), { unsure: out === 'unknown' });
}
