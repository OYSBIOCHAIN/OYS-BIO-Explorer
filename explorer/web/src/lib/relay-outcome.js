// What an error of POST /privacy/relay says about the payment. The relayer's own refusals
// (400, 409, 429, 503) mean that nothing moved. No answer at all, or an error of a server in between or of the sending itself
// (500, 502, 504, 52x), leaves it open: the withdrawal may be on the chain all the same.
export const relayUnknown = (e) => {
  const s = e && e.status;
  return typeof s !== 'number' || (s >= 500 && s !== 503);
};
export const RELAY_UNKNOWN = 'The relayer did not say how it ended, so the payment may have gone out all the same. Check your private balance and the receiver before you try again.';
export const RELAY_FAILED = 'The withdrawal failed on the chain. Your private balance is unchanged.';
/** The receipt of a relayed withdrawal: at once when the relayer saw it in a block, else read by the page (null: not seen yet). */
export async function relayReceipt(res, waitForReceipt) {
  return res.pending ? waitForReceipt(res.txHash, { timeoutMs: 120000 }) : { status: '0x1', blockNumber: res.block };
}
