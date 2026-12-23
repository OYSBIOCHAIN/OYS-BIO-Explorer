'use strict';
// The pages of one address (transactions, internal transactions, token transfers), without sorting all rows of the address.
//
// An address is a sender, a recipient or a contract. Each of those is read in index order (txs_sender_page and its
// siblings in server.js) with a limit of offset + page size, and the few rows that come back are merged. The first page of the
// busiest address reads a page, not its whole history (internal review of 22 December 2026, EB5). The functions keep the
// parameters of the statements they replace and return rows in the same order.

const BIG = Number.MAX_SAFE_INTEGER;
// one parameter: the service contract
const NOT_CHILD = "NOT EXISTS (SELECT 1 FROM internal_txs v WHERE v.tx = internal_txs.tx AND v.sender = ? AND v.recipient = internal_txs.sender AND v.type LIKE 'CREATE%')";

function addressQueries(db) {
  const part = (table, where, order) => `SELECT * FROM (SELECT * FROM ${table} WHERE ${where} ORDER BY ${order} LIMIT ?)`;
  const merged = (table, wheres, order) => `SELECT * FROM (${wheres.map((w) => part(table, w, order)).join(' UNION ')}) ORDER BY ${order} LIMIT ? OFFSET ?`;

  const TX = 'block DESC, idx DESC';
  const NOT_SERVICE = 'recipient IS NOT ? AND contract IS NOT ?';
  const txs = db.prepare(merged('txs', ['sender = ?', 'recipient = ?', 'contract = ?'], TX));
  const plainTxs = db.prepare(merged('txs', ['sender = ? AND ' + NOT_SERVICE, 'recipient = ? AND ' + NOT_SERVICE, 'contract = ? AND ' + NOT_SERVICE], TX));
  const TR = 'block DESC, log_idx DESC';
  const transfers = db.prepare(`SELECT x.*, t.name, t.symbol, t.decimals, t.kind FROM (${merged('transfers', ['sender = ?', 'recipient = ?'], TR)}) x
    LEFT JOIN tokens t ON t.address = x.token ORDER BY x.block DESC, x.log_idx DESC`);
  const IN = 'block DESC, tx, idx';
  const internals = db.prepare(merged('internal_txs', ['sender = ?', 'recipient = ?'], IN));
  // OYS-1101: a payment the vault makes through a child contract it creates and destroys in the same call (CREATE, then
  // SELFDESTRUCT to the payee) is hidden too: rows sent by an address the vault created in that transaction.
  const NOT_SVC2 = 'sender IS NOT ? AND recipient IS NOT ? AND ' + NOT_CHILD;
  const plainInternals = db.prepare(merged('internal_txs', ['sender = ? AND ' + NOT_SVC2, 'recipient = ? AND ' + NOT_SVC2], IN));
  const cap = (limit, off) => [Math.max(0, Math.min(BIG, Number(limit) || 0)), Math.max(0, Math.min(BIG, Number(off) || 0))];

  return {
    // (a, a, a, limit, offset)
    addrTxs: { all: (a, b, c, limit, off) => { const [l, o] = cap(limit, off); return txs.all(a, l + o, b, l + o, c, l + o, l, o); } },
    // (a, a, a, service, service, limit, offset)
    plainTxs: {
      all: (a, b, c, s1, s2, limit, off) => {
        const [l, o] = cap(limit, off);
        return plainTxs.all(a, s1, s2, l + o, b, s1, s2, l + o, c, s1, s2, l + o, l, o);
      },
    },
    // (a, a, limit, offset)
    addrTransfers: { all: (a, b, limit, off) => { const [l, o] = cap(limit, off); return transfers.all(a, l + o, b, l + o, l, o); } },
    addrInternals: { all: (a, b, limit, off) => { const [l, o] = cap(limit, off); return internals.all(a, l + o, b, l + o, l, o); } },
    // (a, a, service, service, limit, offset)
    plainInternals: {
      all: (a, b, s1, s2, limit, off) => {
        const [l, o] = cap(limit, off);
        return plainInternals.all(a, s1, s2, s1, l + o, b, s1, s2, s1, l + o, l, o);
      },
    },
  };
}

module.exports = { addressQueries, NOT_CHILD };
