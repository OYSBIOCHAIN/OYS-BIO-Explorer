'use strict';
// The logs and token transfers of one transaction for /api/tx, with a bound on the answer. A block of 30,000,000 gas can hold a
// transaction with tens of thousands of logs or megabytes of log data, and the page asks for all of it at once.
//   logsTotal, transfersTotal   how many the transaction has; the lists hold the first ones
//   dataCut: true, dataSize     a log whose data is not given whole (its first 1,024 bytes are), with its real size in bytes
const LIMITS = { logs: 1500, transfers: 1500, dataBytes: 1024 * 1024, headBytes: 1024 };

function txLogs(all, { decode, transfersOf, num, limits = LIMITS }) {
  const logs = [];
  const transfers = []; // { log, transfer }: the caller adds the token's name and symbol
  let transfersTotal = 0;
  let left = limits.dataBytes;
  for (const l of all) {
    if (logs.length < limits.logs) {
      const data = l.data || '0x';
      const size = (data.length - 2) / 2;
      const row = { index: num(l.logIndex), address: l.address.toLowerCase(), topics: l.topics, data, decoded: null };
      if (size <= left || size <= limits.headBytes) {
        left -= size;
        row.decoded = decode(l);
      } else {
        row.data = data.slice(0, 2 + limits.headBytes * 2);
        row.dataCut = true;
        row.dataSize = size;
      }
      logs.push(row);
    }
    const found = transfersOf(l);
    transfersTotal += found.length;
    for (const t of found) {
      if (transfers.length >= limits.transfers) break;
      transfers.push(t);
    }
  }
  return { logs, logsTotal: all.length, transfers, transfersTotal };
}

module.exports = { txLogs, LIMITS };
