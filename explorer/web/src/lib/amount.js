import { formatUnits } from 'viem';

// An amount as a person types it, in the smallest unit; null when it is not a plain decimal number. The text is read digit by
// digit: a number field gives 1e-7 for 0.0000001 and rounds long amounts. Digits beyond the
// decimals of the coin are cut, never rounded up.
export function typedUnits(text, decimals = 18) {
  const s = String(text ?? '').trim();
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const [i, f = ''] = s.split('.');
  return BigInt((i || '0') + f.slice(0, decimals).padEnd(decimals, '0'));
}
/** The same amount as a number, for figures on the page and comparisons; 0 when it is not one. */
export const typedNumber = (text, decimals = 18) => Number(formatUnits(typedUnits(text, decimals) ?? 0n, decimals));
