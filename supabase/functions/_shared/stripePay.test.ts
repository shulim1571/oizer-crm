import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chargeSaved, form, phoneGift } from './stripePay.ts';

// Stripe for the donor phone line (Shulim, 2026-12-16). Sample data only: made-up keys and ids.
const KEY = 'sk_test_SAMPLEsample0000';
const CARD = { id: 'pm_SampleCard1', card: { brand: 'mastercard', last4: '4444', exp_month: 3, exp_year: 2031 } };
function stripe(answers: Record<string, { status: number; body: any }>) {
  const sent: { path: string; key: string; body: Record<string, string> }[] = [];
  const f = (async (url: string, init: any) => {
    const path = url.replace('https://api.stripe.com/v1/', '');
    sent.push({ path, key: init.headers['Idempotency-Key'], body: Object.fromEntries(init.body) });
    const a = answers[path];
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return { f, sent };
}

describe('Stripe for the phone line', () => {
  it('a one-time gift is charged, and the card is not kept', async () => {
    const s = stripe({ payment_intents: { status: 200, body: { id: 'pi_1', status: 'succeeded', amount: 5000, amount_received: 5000, payment_method: CARD } } });
    const r = await phoneGift(s.f, KEY, 'pm_SampleCard1', { kind: 'sale', amount: 50, invoice: 'INV-9', recurring: false, description: 'Donation' }, { name: 'Sample Donor' });
    expect(r).toEqual({ xResult: 'A', xRefNum: 'pi_1', xAuthAmount: '50.00', xMaskedCardNumber: 'xxxxxxxxxxxx4444', xCardType: 'MasterCard', xExp: '0331' });
    expect(s.sent.map(x => x.path)).toEqual(['payment_intents']);
    expect(s.sent[0].body.customer).toBeUndefined();
    expect(s.sent[0].body.setup_future_usage).toBeUndefined();
  });

  it('a recurring gift starting later only keeps the card on a customer (a SetupIntent), charging nothing', async () => {
    const s = stripe({ customers: { status: 200, body: { id: 'cus_9' } },
      setup_intents: { status: 200, body: { id: 'seti_1', status: 'succeeded', payment_method: CARD } } });
    const r = await phoneGift(s.f, KEY, 'pm_SampleCard1', { kind: 'save', amount: 18, invoice: 'INV-7', recurring: true }, { name: 'Sample Donor', email: 'sample@example.org', phone: '7185550123' });
    expect(r).toMatchObject({ xResult: 'A', xRefNum: 'seti_1', xToken: 'stripe:cus_9:pm_SampleCard1', xMaskedCardNumber: 'xxxxxxxxxxxx4444' });
    expect(s.sent.map(x => [x.path, x.key])).toEqual([['customers', 'INV-7-customer'], ['setup_intents', 'INV-7-setup']]);
    expect(s.sent[1].body).toMatchObject({ customer: 'cus_9', payment_method: 'pm_SampleCard1', confirm: 'true', usage: 'off_session' });
    expect(s.sent.some(x => x.path === 'payment_intents')).toBe(false);
  });

  it('a card that would need extra verification is a decline (nobody can verify on a phone call)', async () => {
    const s = stripe({ payment_intents: { status: 200, body: { id: 'pi_2', status: 'requires_action' } } });
    expect(await phoneGift(s.f, KEY, 'pm_SampleCard1', { kind: 'sale', amount: 10, invoice: 'I', recurring: false }, { name: 'S' }))
      .toMatchObject({ xResult: 'D', xRefNum: 'pi_2', xError: 'The card needs extra verification. Please use another card.' });
  });

  it('a refused key is an error, not a decline; a missing card is never sent', async () => {
    const s = stripe({ payment_intents: { status: 401, body: { error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } } } });
    expect(await phoneGift(s.f, KEY, 'pm_SampleCard1', { kind: 'sale', amount: 10, invoice: 'I', recurring: false }, { name: 'S' }))
      .toEqual({ xResult: 'E', xError: 'Invalid API Key provided' });
    expect(await phoneGift(s.f, KEY, 'tok_notapm', { kind: 'sale', amount: 10, invoice: 'I', recurring: false }, { name: 'S' })).toMatchObject({ xResult: 'E' });
  });

  it('bills a kept card off session, with one key for every retry of the same payment', async () => {
    const s = stripe({ payment_intents: { status: 200, body: { id: 'pi_3', status: 'succeeded', amount: 1800, amount_received: 1800, payment_method: CARD } } });
    const r = await chargeSaved(s.f, KEY, 'stripe:cus_9:pm_SampleCard1', { amount: 18, invoice: 'INV-NEW', description: 'Recurring: Sample' }, 'recurring-abc-3');
    expect(r).toMatchObject({ xResult: 'A', xRefNum: 'pi_3' });
    expect(s.sent[0].key).toBe('recurring-abc-3-charge');
    expect(s.sent[0].body).toMatchObject({ amount: '1800', customer: 'cus_9', payment_method: 'pm_SampleCard1', off_session: 'true', confirm: 'true' });
    expect(await chargeSaved(s.f, KEY, 'card_old', { amount: 1, invoice: 'I' }, 'k')).toMatchObject({ xResult: 'E' });
  });

  it('encodes nested fields as Stripe expects', () => {
    expect(form({ a: 1, metadata: { invoice: 'X' }, expand: ['payment_method'], skip: undefined }).toString())
      .toBe('a=1&metadata%5Binvoice%5D=X&expand%5B%5D=payment_method');
  });

  it('the recurring job sends only cards the phone line kept to Stripe, with the per-payment key', () => {
    const job = readFileSync('supabase/functions/recurring-charges/index.ts', 'utf8');
    expect(job).toContain("if (c.card_token?.startsWith('stripe:')) {");
    expect(job).toContain("await rpc('stripe_idempotency_key', { p_org: c.org_id, p_id: c.id })");
    expect(job).toContain("const res = await fetch(GATEWAY, {");   // Sola cards unchanged
  });
});
