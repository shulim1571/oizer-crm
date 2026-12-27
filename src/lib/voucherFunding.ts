import { feeUp } from './feeMath';

/**
 * Voucher fees and funding (Shulim, 2026-12-27), the same rules as the database (add_voucher_funding,
 * voucher_expected): a $150 voucher with a $2 fee brings in up to $148. What arrives is cash after the issuer's fee;
 * the fee goes on top of it for the gift's gross ($150 Raised, $2 Fees, $148 to the balance), never off it.
 */
export interface VoucherFee { face_value: number | string; fee_type: string; fee_percent?: number | string | null; fee_flat?: number | string | null }

const pctTotal = (v: VoucherFee) =>
  v.fee_type === 'percent' || v.fee_type === 'percent_flat' ? feeUp(Number(v.face_value) * Number(v.fee_percent ?? 0) / 100) : 0;
const flatTotal = (v: VoucherFee) => (v.fee_type === 'flat' || v.fee_type === 'percent_flat' ? Number(v.fee_flat ?? 0) : 0);
const cents = (n: number) => Math.round(n * 100) / 100;

/** The fee on the whole voucher: a percent of the face value (rounded up to the cent) and/or the flat fee. */
export const voucherFeeTotal = (v: VoucherFee) => cents(pctTotal(v) + flatTotal(v));

/** What the issuer will send: face value minus the fee. */
export const expectedFunding = (v: VoucherFee) => Math.max(cents(Number(v.face_value) - voucherFeeTotal(v)), 0);

/** The voucher's fee as words: "$2.00 once", "5% of the face value", "5% of the face value + $2.00 once". */
export function feeText(v: VoucherFee): string {
  const flat = `$${Number(v.fee_flat ?? 0).toFixed(2)} once`;
  switch (v.fee_type) {
    case 'flat': return flat;
    case 'percent': return `${Number(v.fee_percent)}% of the face value`;
    case 'percent_flat': return `${Number(v.fee_percent)}% of the face value + ${flat}`;
    default: return 'None';
  }
}

/**
 * The fee on one funding entry, for the cash received: the flat fee on the first entry only; a percent fee in
 * proportion to the expected funding; the entry that completes the voucher carries what's left of the fee.
 * `prior` is the counting funding entries so far (their cash and fees).
 */
export function fundingFee(v: VoucherFee, cash: number, prior: { received: number; fees: number; entries: number }): number {
  const expected = expectedFunding(v);
  if (prior.received + cash >= expected - 0.000001) return Math.max(cents(voucherFeeTotal(v) - prior.fees), 0);
  const flat = prior.entries === 0 ? flatTotal(v) : 0;
  const pct = expected > 0 ? feeUp(pctTotal(v) * cash / expected) : 0;
  return cents(flat + pct);
}
