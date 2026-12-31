'use strict';
// Token transfers out of events and payments out of traces, as the index keeps them. Anyone's contract writes these events, so
// nothing here may take longer, or keep more, than one word of it.
const TOPIC = {
  Transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  TransferSingle: '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62',
  TransferBatch: '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
};
const num = (h) => (h == null ? null : parseInt(h, 16));
// A number from the node: a word at most. Contracts may answer with megabytes, and a number of that length takes minutes.
const big = (h) => (h == null || h === '0x' ? 0n : BigInt(typeof h === 'string' && h.length > 66 ? h.slice(0, 66) : h));
const topicAddr = (t) => '0x' + t.slice(26);
function isTransferLog(l) {
  return l.topics && l.topics[0] === TOPIC.Transfer && (l.topics.length === 3 || l.topics.length === 4);
}
function tokenTransfers(l) {
  const t0 = l.topics && l.topics[0];
  const token = l.address.toLowerCase();
  const li = num(l.logIndex);
  if (isTransferLog(l)) {
    const nft = l.topics.length === 4;
    const amount = nft ? null : word(l.data, 0); // one word, never the whole data: an event may carry megabytes
    if (!nft && !amount) return [];
    return [{ token, kind: nft ? 'ERC-721' : 'ERC-20', idx: li, sender: topicAddr(l.topics[1]), recipient: topicAddr(l.topics[2]), value: nft ? null : big(amount).toString(), tokenId: nft ? big(l.topics[3]).toString() : null }];
  }
  if ((t0 === TOPIC.TransferSingle || t0 === TOPIC.TransferBatch) && l.topics.length === 4) {
    const sender = topicAddr(l.topics[2]);
    const recipient = topicAddr(l.topics[3]);
    try {
      if (t0 === TOPIC.TransferSingle) {
        const id = word(l.data, 0);
        const v = word(l.data, 1);
        if (!id || !v) return [];
        return [{ token, kind: 'ERC-1155', idx: 1000000 + li * 1000, sender, recipient, value: big(v).toString(), tokenId: big(id).toString() }];
      }
      const d = (l.data || '0x').slice(2);
      const at = (pos) => BigInt('0x' + d.slice(pos * 2, pos * 2 + 64));
      const oi = Number(at(0));
      const ov = Number(at(32));
      const n = Number(at(oi));
      if (n !== Number(at(ov)) || n > 1000) return [];
      const out = [];
      for (let i = 0; i < n; i++) {
        out.push({ token, kind: 'ERC-1155', idx: 1000000 + li * 1000 + i, sender, recipient, value: at(ov + 32 + i * 32).toString(), tokenId: at(oi + 32 + i * 32).toString() });
      }
      return out;
    } catch {
      return [];
    }
  }
  return [];
}
function word(data, i) {
  const d = (data || '0x').slice(2);
  return d.length >= (i + 1) * 64 ? '0x' + d.slice(i * 64, (i + 1) * 64) : null;
}

// a call inside a call that was rolled back was rolled back with it, also when it has no error of its own
function flattenCalls(frame, out = [], depth = 0, undone = null) {
  const above = undone || (frame.error ? 'the call around it was rolled back' : null);
  for (const c of frame.calls || []) {
    const type = (c.type || 'CALL').toUpperCase();
    // DELEGATECALL and CALLCODE run foreign code inside the caller: the node reports the value of the call around them, but no coins move
    const value = type === 'DELEGATECALL' || type === 'CALLCODE' ? 0n : big(c.value);
    if (value > 0n || type.startsWith('CREATE') || type === 'SELFDESTRUCT') {
      out.push({
        type, depth: depth + 1, from: (c.from || '').toLowerCase(), to: c.to ? c.to.toLowerCase() : null,
        value: value.toString(), error: c.error || above,
      });
    }
    flattenCalls(c, out, depth + 1, above);
  }
  return out;
}

module.exports = { num, big, topicAddr, word, tokenTransfers, flattenCalls };
