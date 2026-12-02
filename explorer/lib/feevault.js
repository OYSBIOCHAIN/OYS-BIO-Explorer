'use strict';
// OysBio fee vault (node rule ChainConfig.OysBioFeeVaultBlock / OysBioFeeVault, 2 December 2026): from the fee vault
// block on, the whole gas payment of every transaction (base fee and tip) goes to the vault contract. Nothing is burned
// any more and the block signer gets nothing. chain/<network>/network.json carries the same block and address as the
// node release: "feeVault": { "block": 289000, "address": "0x..." }.

function feeVaultOf(network) {
  const f = network && network.feeVault;
  if (!f) return null;
  const block = Number(f.block);
  const address = String(f.address || '').toLowerCase();
  if (!Number.isSafeInteger(block) || block < 0 || !/^0x[0-9a-f]{40}$/.test(address) || /^0x0{40}$/.test(address)) {
    throw new Error(`network.json feeVault is invalid: ${JSON.stringify(f)} (want { "block": <number>, "address": "0x..." })`);
  }
  return { block, address };
}

const paysVault = (fv, block) => !!fv && block != null && Number(block) >= fv.block;

// The base fee part that leaves the supply: gas used x base fee before the fee vault block, nothing from it on.
function burnedWei(fv, block, gasUsed, baseFee) {
  if (gasUsed == null || baseFee == null) return null;
  return paysVault(fv, block) ? 0n : BigInt(gasUsed) * BigInt(baseFee);
}

module.exports = { feeVaultOf, paysVault, burnedWei };
