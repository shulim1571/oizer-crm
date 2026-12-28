import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { instantBankOffered, stripeKeyProblem } from './stripeBank';

// Instant bank login on the payment page (Shulim, 2026-12-28). Sample keys only.
const PAGE = { ach: true, stripe_bank: 'pk_test_SAMPLEsample0000', stripe_bank_min: 651 };

describe('instant bank login', () => {
  it('is offered from $651 when the organization has its Stripe keys and takes bank payments', () => {
    expect(instantBankOffered(PAGE, 650)).toBe(false);
    expect(instantBankOffered(PAGE, 650.99)).toBe(false);
    expect(instantBankOffered(PAGE, 651)).toBe(true);
    expect(instantBankOffered(PAGE, 5000)).toBe(true);
    expect(instantBankOffered({ ...PAGE, stripe_bank: null }, 5000)).toBe(false);   // no publishable key: Sola for every amount
    expect(instantBankOffered({ ...PAGE, ach: false }, 5000)).toBe(false);
    expect(instantBankOffered({ ...PAGE, stripe_bank_min: '651' }, 700)).toBe(true);
    expect(instantBankOffered(null, 5000)).toBe(false);
    expect(instantBankOffered(PAGE, null)).toBe(false);
  });

  it('checks the keys typed in Settings', () => {
    expect(stripeKeyProblem('sk_test_SAMPLEsample0000', 'pk_test_SAMPLEsample0000')).toBeNull();
    expect(stripeKeyProblem('', 'pk_live_SAMPLEsample0000')).toBeNull();
    expect(stripeKeyProblem('', '')).toBeNull();
    expect(stripeKeyProblem('pk_test_SAMPLEsample0000', '')).toMatch(/secret key/);
    expect(stripeKeyProblem('', 'sk_test_SAMPLEsample0000')).toMatch(/publishable key/);
    expect(stripeKeyProblem('sk_live_SAMPLEsample0000', 'pk_test_SAMPLEsample0000')).toMatch(/same Stripe mode/);
  });

  it('the page keeps the Sola choice, uses only the publishable key, and records through give', () => {
    const page = readFileSync('src/pages/Give.tsx', 'utf8');
    expect(page).toContain("stripe_bank: 'start'");
    expect(page).toContain("stripe_bank: 'finish'");
    expect(page).toContain('(data.payments.stripe_bank)');            // Stripe.js opened with the publishable key
    expect(page).toContain('numbers={!instant}');                      // routing and account numbers stay for Sola
    expect(page).not.toMatch(/sk_(live|test)_|stripe_secret|org_stripe_key/);
  });
});
