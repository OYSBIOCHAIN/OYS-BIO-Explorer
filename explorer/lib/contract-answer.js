'use strict';
// A failed eth_call has two very different reasons: the contract itself said no (it reverted, or it has no such function), or the
// node did not answer. Only the first one says anything about the contract; the second must not be shown, or kept, as "it has none".
const { BaseError } = require('viem');

const OWN = /revert|out of gas|invalid opcode|invalid jump|stack (?:underflow|limit)|return data out of bounds|write protection|gas uint64 overflow|gas required exceeds allowance/i;

/** true when the contract refused or gave an answer that is none (viem could not read it); false when the node failed. */
const contractSaidNo = (e) => !!e && (e instanceof BaseError || e.code === 3 || OWN.test(String(e.message || '')));

/** For .catch(): the value for a contract without the function; every other failure goes on. */
const ifRefused = (value) => (e) => {
  if (contractSaidNo(e)) return value;
  throw e;
};

module.exports = { contractSaidNo, ifRefused };
