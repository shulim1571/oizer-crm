import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { expectedFunding, feeText, fundingFee, voucherFeeTotal } from './voucherFunding';

// Shulim, 2026-12-27: a $150 voucher with a $2 fee brings in up to $148. Sample values only.
const FLAT = { face_value: 150, fee_type: 'flat', fee_percent: 0, fee_flat: 2 };
const PCT = { face_value: 1000, fee_type: 'percent', fee_percent: 5, fee_flat: 0 };
const none = { received: 0, fees: 0, entries: 0 };

describe('voucher funding', () => {
  it('expects the face value less the fee', () => {
    expect([voucherFeeTotal(FLAT), expectedFunding(FLAT)]).toEqual([2, 148]);
    expect([voucherFeeTotal(PCT), expectedFunding(PCT)]).toEqual([50, 950]);
    expect(expectedFunding({ face_value: 100, fee_type: 'percent_flat', fee_percent: 3.3, fee_flat: 1 })).toBe(95.7);
    expect(expectedFunding({ face_value: 100, fee_type: 'none' })).toBe(100);
    expect(expectedFunding({ face_value: 1, fee_type: 'flat', fee_flat: 2 })).toBe(0);
  });

  it('charges a flat fee once, on the first entry', () => {
    expect(fundingFee(FLAT, 148, none)).toBe(2);
    expect(fundingFee(FLAT, 100, none)).toBe(2);
    expect(fundingFee(FLAT, 48, { received: 100, fees: 2, entries: 1 })).toBe(0);
    expect(fundingFee(FLAT, 20, { received: 100, fees: 2, entries: 1 })).toBe(0);
  });

  it('keeps a percent fee proportional, the last entry taking what is left', () => {
    expect(fundingFee(PCT, 380, none)).toBe(20);
    expect(fundingFee(PCT, 332.5, { received: 380, fees: 20, entries: 1 })).toBe(17.5);
    expect(fundingFee(PCT, 237.5, { received: 712.5, fees: 37.5, entries: 2 })).toBe(12.5);
  });

  it('says what the fee is', () => {
    expect(feeText(FLAT)).toBe('$2.00 once');
    expect(feeText(PCT)).toBe('5% of the face value');
    expect(feeText({ face_value: 1, fee_type: 'none' })).toBe('None');
  });

  it('is what the database does, and the form never takes the fee off the amount typed', () => {
    const sql = readFileSync('supabase/migrations/20261222011200_voucher_net_funding.sql', 'utf8');
    expect(sql).toContain('values (v_org, v_campaign, v.donor_id, v.name, p_amount + v_fee, v_fee, p_amount,');
    expect(sql).toContain('v_fee := (case when v_entries = 0 then v_flat_total else 0 end)');
    const page = readFileSync('src/pages/Vouchers.tsx', 'utf8');
    expect(page).not.toMatch(/n - fee|amount - fee/);
    expect(page).toContain('p_amount: n,');
  });
});
