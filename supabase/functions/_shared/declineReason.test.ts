import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { declineMessage } from './declineReason.ts';

// What a donor is told when a card is declined (Moshe Henig, 2026-12-31). Sample gateway answers only.
describe('card decline messages', () => {
  it('says what the decline was, from the bank\'s words or its response code', () => {
    expect(declineMessage({ xError: 'Insufficient Funds' })).toBe('The card was declined for insufficient funds. Please try another card.');
    expect(declineMessage({ xError: 'Declined', xErrorCode: '00051' })).toMatch(/insufficient funds/);
    expect(declineMessage({ xError: 'DO NOT HONOR' })).toBe('The card was declined by the bank (do not honor). Please call the bank or try another card.');
    expect(declineMessage({ xErrorCode: '05' })).toMatch(/do not honor/);
    expect(declineMessage({ xError: 'Expired Card' })).toMatch(/^The card has expired/);
    expect(declineMessage({ xError: 'CVV mismatch' })).toMatch(/security code \(CVV\) didn't match/);
    expect(declineMessage({ xErrorCode: 'N7' })).toMatch(/CVV/);
    expect(declineMessage({ xError: 'AVS mismatch: ZIP does not match' })).toMatch(/billing ZIP code/);
    expect(declineMessage({ xError: 'Invalid Card Number' })).toMatch(/card number isn't valid/);
    expect(declineMessage({ xError: 'Exceeds withdrawal limit' })).toMatch(/over its limit/);
    expect(declineMessage({ xError: 'Transaction not permitted to cardholder' })).toMatch(/doesn't allow this card/);
    expect(declineMessage({ xError: 'Duplicate Transaction' })).toMatch(/duplicate/);
    // Stripe's decline codes (the same helper reads them).
    expect(declineMessage({ xError: 'Your card has insufficient funds.', xErrorCode: 'insufficient_funds' })).toMatch(/insufficient funds/);
    expect(declineMessage({ xError: 'Your card was declined.', xErrorCode: 'do_not_honor' })).toMatch(/do not honor/);
  });

  it('keeps reasons that hint at fraud or a lost or stolen card generic', () => {
    for (const r of [{ xError: 'Pick Up Card' }, { xError: 'Lost Card' }, { xError: 'Stolen Card, Pick Up' }, { xError: 'Suspected Fraud' },
                     { xErrorCode: '41' }, { xErrorCode: '0043' }, { xError: 'Your card was declined.', xErrorCode: 'stolen_card' }, { xErrorCode: 'fraudulent' }]) {
      expect(declineMessage(r)).toBe('The card was declined. Please check the details or try another card.');
    }
  });

  it('reads out other plain reasons, and never digits or odd text from the gateway', () => {
    expect(declineMessage({ xError: 'Issuer Unavailable' })).toBe('The card was declined (Issuer Unavailable). Please check the details or try another card.');
    for (const r of [{ xError: 'Declined' }, { xError: 'DECLINE' }, { xError: '' }, {}, null, { xError: 'Error 4111111111111111' },
                     { xError: '<script>alert(1)</script>' }, { xError: 'x'.repeat(200) }]) {
      expect(declineMessage(r as never)).toBe('The card was declined. Please check the details or try another card.');
    }
  });

  it('is what the payment page\'s card declines say', () => {
    const give = readFileSync('supabase/functions/give/index.ts', 'utf8');
    expect(give).toContain("b.method === 'card' ? declineMessage(result)");
    expect(give).toContain("b.method === 'card' ? declineMessage({ xError: a.error })");
  });
});
