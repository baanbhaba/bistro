import type { DiscountType } from '../types';

/**
 * Pure integer minor-unit billing math (no tax).
 */
export function computeLineTotalMinor(
  unitPriceMinor: number,
  qty: number,
  extras: Array<{ priceMinor: number; qty: number }>,
  discountMinor = 0
): number {
  let extrasSum = 0;
  for (const e of extras) {
    extrasSum += e.priceMinor * e.qty;
  }
  const gross = (unitPriceMinor + extrasSum) * qty;
  const clampedDisc = Math.max(0, Math.min(gross, discountMinor));
  return gross - clampedDisc;
}

export function computeBillDiscountMinor(
  subtotalMinor: number,
  discountType: DiscountType | null,
  discountValue: number
): number {
  if (!discountType || discountValue <= 0 || subtotalMinor <= 0) return 0;
  if (discountType === 'percent') {
    const bps = Math.min(10000, Math.max(0, Math.round(discountValue)));
    return Math.min(subtotalMinor, Math.round((subtotalMinor * bps) / 10000));
  }
  return Math.min(subtotalMinor, Math.max(0, Math.round(discountValue)));
}

export function computeBillGrandTotal(args: {
  subtotalMinor: number;
  discountType: DiscountType | null;
  discountValue: number;
  extraChargeMinor: number;
}): {
  subtotalMinor: number;
  discountMinor: number;
  extraChargeMinor: number;
  totalMinor: number;
} {
  const subtotalMinor = Math.max(0, Math.round(args.subtotalMinor));
  const discountMinor = computeBillDiscountMinor(
    subtotalMinor,
    args.discountType,
    args.discountValue
  );
  const extraChargeMinor = Math.max(0, Math.round(args.extraChargeMinor));
  const totalMinor = Math.max(0, subtotalMinor - discountMinor + extraChargeMinor);
  return { subtotalMinor, discountMinor, extraChargeMinor, totalMinor };
}

/**
 * Splits a minor-unit amount evenly across N shares, assigning any remainder
 * minor units to the final share so the sum matches exactly.
 */
export function splitAmountEvenly(totalMinor: number, ways: number): number[] {
  const n = Math.max(1, Math.floor(ways));
  const safeTotal = Math.max(0, Math.round(totalMinor));
  const base = Math.floor(safeTotal / n);
  const rem = safeTotal - base * n;
  const shares = new Array<number>(n).fill(base);
  if (rem > 0) {
    shares[n - 1] += rem;
  }
  return shares;
}

export function computeCashChange(
  tenderedMinor: number,
  dueMinor: number
): number {
  return Math.max(0, Math.round(tenderedMinor) - Math.round(dueMinor));
}
