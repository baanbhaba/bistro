const SUFFIX_MULT = 37;
const SUFFIX_ADD = 19;

/**
 * Formats an order number for customer slips by keeping the real order number
 * prefix intact and appending a deterministic pseudo-random 2-digit suffix
 * (e.g. order #14 -> "1437"), so dropping the last 2 digits immediately reveals
 * the real order number to the owner.
 */
export function encodeSlipOrderCode(orderNumber: number): string {
  const n = Math.max(1, Math.floor(orderNumber));
  const suffixNum = (((n * SUFFIX_MULT + SUFFIX_ADD) % 100) + 100) % 100;
  const suffix = String(suffixNum).padStart(2, '0');
  return `${n}${suffix}`;
}

/**
 * Recovers the internal order number from a slip code by verifying and
 * stripping the randomized 2-digit suffix.
 */
export function decodeSlipOrderCode(raw: string): number | null {
  const clean = raw.trim().replace(/^#/, '');
  if (!/^\d{3,}$/.test(clean)) return null;
  const prefix = clean.slice(0, -2);
  const n = Number(prefix);
  if (!Number.isInteger(n) || n < 1) return null;
  return encodeSlipOrderCode(n) === clean ? n : null;
}
