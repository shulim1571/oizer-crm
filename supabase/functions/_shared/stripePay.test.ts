import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STRIPE_VERSION, achStatus, bankIntent, bankIntentResult, chargeSaved, form, phoneAch, phoneGift, reverse } from './stripePay.ts';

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

// Void and refund from FundBase (Shulim, 2026-12-17): the donation's own Void and Refund, sent to Stripe.
function stripe2(answers: Record<string, { status: number; body: any } | undefined>) {
  const sent: { method: string; path: string; key?: string; auth: string; body: Record<string, string> }[] = [];
  const f = (async (url: string, init: any = {}) => {
    const path = url.replace('https://api.stripe.com/v1/', '');
    const method = init.method ?? 'GET';
    sent.push({ method, path, key: init.headers?.['Idempotency-Key'], auth: init.headers?.Authorization, body: init.body ? Object.fromEntries(init.body) : {} });
    const a = answers[`${method} ${path}`];
    if (!a) throw new Error(`unexpected ${method} ${path}`);
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return { f, sent };
}
const CHARGED = { status: 200, body: { id: 'pi_Sample1', status: 'succeeded', amount: 5000 } };

describe('Stripe void and refund', () => {
  it('a full refund refunds the whole charge (no amount), keyed by the reversal\'s invoice, with the org\'s key', async () => {
    const s = stripe2({ 'GET payment_intents/pi_Sample1': CHARGED, 'POST refunds': { status: 200, body: { id: 're_1', status: 'succeeded', amount: 5000 } } });
    expect(await reverse(s.f, KEY, { kind: 'refund', invoice: 'INV-R1', ref: 'pi_Sample1' })).toEqual({ xResult: 'A', xRefNum: 're_1', xAuthAmount: '50.00' });
    expect(s.sent.map(x => `${x.method} ${x.path}`)).toEqual(['GET payment_intents/pi_Sample1', 'POST refunds']);
    expect(s.sent.every(x => x.auth === `Bearer ${KEY}`)).toBe(true);
    expect(s.sent[1].key).toBe('INV-R1-refund');
    expect(s.sent[1].body).toMatchObject({ payment_intent: 'pi_Sample1', reason: 'requested_by_customer', 'metadata[invoice]': 'INV-R1' });
    expect(s.sent[1].body.amount).toBeUndefined();
  });

  it('a part refund sends the amount in cents', async () => {
    const s = stripe2({ 'GET payment_intents/pi_Sample1': CHARGED, 'POST refunds': { status: 200, body: { id: 're_2', status: 'pending', amount: 1250 } } });
    expect(await reverse(s.f, KEY, { kind: 'refund', invoice: 'INV-R2', ref: 'pi_Sample1', amount: 12.5 })).toEqual({ xResult: 'A', xRefNum: 're_2', xAuthAmount: '12.50' });
    expect(s.sent[1].body.amount).toBe('1250');
  });

  it('a void of a captured charge refunds all of it; an amount is ignored for a void', async () => {
    const s = stripe2({ 'GET payment_intents/pi_Sample1': CHARGED, 'POST refunds': { status: 200, body: { id: 're_3', status: 'succeeded', amount: 5000 } } });
    expect(await reverse(s.f, KEY, { kind: 'void', invoice: 'INV-V1', ref: 'pi_Sample1', amount: 10 })).toMatchObject({ xResult: 'A', xRefNum: 're_3' });
    expect(s.sent[1].body.amount).toBeUndefined();
    expect(s.sent[1].body['metadata[source]']).toBe('FundBase void');
  });

  it('a charge not captured yet is cancelled, not refunded', async () => {
    const s = stripe2({ 'GET payment_intents/pi_Sample1': { status: 200, body: { id: 'pi_Sample1', status: 'requires_capture' } },
      'POST payment_intents/pi_Sample1/cancel': { status: 200, body: { id: 'pi_Sample1', status: 'canceled' } } });
    expect(await reverse(s.f, KEY, { kind: 'void', invoice: 'INV-V2', ref: 'pi_Sample1' })).toEqual({ xResult: 'A', xRefNum: 'pi_Sample1' });
    expect(s.sent[1].key).toBe('INV-V2-cancel');
    expect(s.sent.some(x => x.path === 'refunds')).toBe(false);
  });

  it('a part refund of an uncaptured charge is refused without calling Stripe again', async () => {
    const s = stripe2({ 'GET payment_intents/pi_Sample1': { status: 200, body: { id: 'pi_Sample1', status: 'requires_capture' } } });
    expect(await reverse(s.f, KEY, { kind: 'refund', invoice: 'I', ref: 'pi_Sample1', amount: 5 })).toMatchObject({ xResult: 'E' });
    expect(s.sent).toHaveLength(1);
  });

  it('Stripe refusing the refund (already refunded, too much) is an error with Stripe\'s message; nothing is recorded as approved', async () => {
    const s = stripe2({ 'GET payment_intents/pi_Sample1': CHARGED,
      'POST refunds': { status: 400, body: { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'Charge pi_Sample1 has already been refunded.' } } } });
    expect(await reverse(s.f, KEY, { kind: 'refund', invoice: 'I', ref: 'pi_Sample1' }))
      .toEqual({ xResult: 'E', xError: 'Charge pi_Sample1 has already been refunded.', xErrorCode: 'charge_already_refunded' });
  });

  it('a failed refund is a decline; a cancelled or unknown charge is an error', async () => {
    let s = stripe2({ 'GET payment_intents/pi_Sample1': CHARGED, 'POST refunds': { status: 200, body: { id: 're_4', status: 'failed', failure_reason: 'expired_or_canceled_card', amount: 5000 } } });
    expect(await reverse(s.f, KEY, { kind: 'refund', invoice: 'I', ref: 'pi_Sample1' })).toMatchObject({ xResult: 'D', xRefNum: 're_4' });
    s = stripe2({ 'GET payment_intents/pi_Sample1': { status: 200, body: { id: 'pi_Sample1', status: 'canceled' } } });
    expect(await reverse(s.f, KEY, { kind: 'void', invoice: 'I', ref: 'pi_Sample1' })).toMatchObject({ xResult: 'E', xError: 'This charge was already cancelled at Stripe' });
    s = stripe2({ 'GET payment_intents/pi_Sample1': { status: 404, body: { error: { type: 'invalid_request_error', message: 'No such payment_intent' } } } });
    expect(await reverse(s.f, KEY, { kind: 'void', invoice: 'I', ref: 'pi_Sample1' })).toMatchObject({ xResult: 'E' });
    s = stripe2({});
    expect(await reverse(s.f, KEY, { kind: 'void', invoice: 'I', ref: '10049922831' })).toMatchObject({ xResult: 'E' });
    expect(s.sent).toHaveLength(0);
  });

  it('no answer from Stripe throws (the reversal stays pending, never recorded as declined)', async () => {
    const s = stripe2({ 'GET payment_intents/pi_Sample1': CHARGED, 'POST refunds': { status: 503, body: { error: {} } } });
    await expect(reverse(s.f, KEY, { kind: 'refund', invoice: 'I', ref: 'pi_Sample1' })).rejects.toThrow();
  });
});

describe('payments function routing (source check)', () => {
  const src = readFileSync(new URL('../payments/index.ts', import.meta.url), 'utf8');
  it('voids and refunds try Stripe first, with the org\'s Stripe key, and record through record_stripe_reversal', () => {
    const stripeAt = src.indexOf("rpc('claim_stripe_reversal'");
    const solaAt = src.indexOf("rpc('claim_gateway_request'");
    expect(stripeAt).toBeGreaterThan(0);
    expect(stripeAt).toBeLessThan(solaAt);
    expect(src).toContain("rpc('org_stripe_key'");
    expect(src).toContain("rpc('record_stripe_reversal'");
    expect(src).not.toMatch(/sk_(live|test)_/);
  });
  it('a card kept by the phone line is charged at Stripe, never sent to Sola', () => {
    expect(src).toMatch(/card_token\.startsWith\('stripe:'\)[\s\S]*chargeSaved\([\s\S]*if \(!c\?\.api_key\)/);
  });
});

// Bank accounts by phone (Shulim, 2026-12-27). Sample data only.
describe('Stripe bank accounts (ACH) by phone', () => {
  const BANK = { id: 'pm_SampleBank1', us_bank_account: { last4: '6789', bank_name: 'STRIPE TEST BANK' } };
  const DONOR = { name: 'Sample Donor', email: 'sample@example.org', phone: '7185550123' };
  const GIFT = { amount: 50, invoice: 'INV-A1', description: 'Donation' };

  it('encodes nested fields at any depth', () => {
    expect(Object.fromEntries(form({ a: { b: { c: 'x' } }, t: ['us_bank_account'], m: { k: 'v', e: '' } })))
      .toEqual({ 'a[b][c]': 'x', 't[]': 'us_bank_account', 'm[k]': 'v' });
  });

  it('starts micro-deposit verification: customer, the donor\'s email on the account, an offline mandate; nothing taken yet', async () => {
    const s = stripe2({ 'POST customers': { status: 200, body: { id: 'cus_A' } }, 'POST payment_methods/pm_SampleBank1': { status: 200, body: BANK },
      'POST payment_intents': { status: 200, body: { id: 'pi_A', status: 'requires_action', amount: 5000, next_action: { type: 'verify_with_microdeposits' }, payment_method: BANK } } });
    const r = await phoneAch(s.f, KEY, 'pm_SampleBank1', GIFT, DONOR);
    expect(r).toEqual({ state: 'verifying', result: { xResult: 'A', xRefNum: 'pi_A', xAuthAmount: '50.00', xMaskedAccountNumber: 'xxxxx6789', xCardType: 'STRIPE TEST BANK' } });
    expect(s.sent.map(x => [x.path, x.key])).toEqual([['customers', 'INV-A1-customer'], ['payment_methods/pm_SampleBank1', 'INV-A1-billing'], ['payment_intents', 'INV-A1-charge']]);
    expect(s.sent[2].body).toMatchObject({ customer: 'cus_A', 'allowed_payment_method_types[]': 'us_bank_account', 'payment_method_options[us_bank_account][verification_method]': 'microdeposits',
      'mandate_data[customer_acceptance][type]': 'offline', confirm: 'true', amount: '5000' });
    expect(s.sent[2].body.setup_future_usage).toBeUndefined();   // one-time gifts only
  });

  it('an account already verified is processing; anything else is a decline or Stripe\'s refusal', async () => {
    let s = stripe2({ 'POST customers': { status: 200, body: { id: 'cus_A' } }, 'POST payment_methods/pm_SampleBank1': { status: 200, body: BANK },
      'POST payment_intents': { status: 200, body: { id: 'pi_B', status: 'processing', amount: 5000, payment_method: BANK } } });
    expect((await phoneAch(s.f, KEY, 'pm_SampleBank1', GIFT, DONOR)).state).toBe('processing');
    s = stripe2({ 'POST customers': { status: 200, body: { id: 'cus_A' } }, 'POST payment_methods/pm_SampleBank1': { status: 200, body: BANK },
      'POST payment_intents': { status: 200, body: { id: 'pi_C', status: 'requires_payment_method', last_payment_error: { message: 'The bank account could not be verified.' } } } });
    expect(await phoneAch(s.f, KEY, 'pm_SampleBank1', GIFT, DONOR)).toEqual({ result: { xResult: 'D', xRefNum: 'pi_C', xError: 'The bank account could not be verified.' } });
    s = stripe2({ 'POST customers': { status: 200, body: { id: 'cus_A' } }, 'POST payment_methods/pm_SampleBank1': { status: 200, body: BANK },
      'POST payment_intents': { status: 400, body: { error: { type: 'invalid_request_error', message: 'Bad routing number' } } } });
    expect((await phoneAch(s.f, KEY, 'pm_SampleBank1', GIFT, DONOR)).result).toMatchObject({ xResult: 'E', xError: 'Bad routing number' });
    s = stripe2({});
    expect((await phoneAch(s.f, KEY, 'btok_Sample', GIFT, DONOR)).result.xResult).toBe('E');
    expect(s.sent).toHaveLength(0);
  });

  it('reads where a phone bank gift stands', async () => {
    const at = async (body: any, status = 200) => achStatus(stripe2({ 'GET payment_intents/pi_A': { status, body } }).f, KEY, 'pi_A');
    expect(await at({ status: 'requires_action' })).toEqual({ state: 'verifying' });
    expect(await at({ status: 'processing' })).toEqual({ state: 'processing' });
    expect(await at({ status: 'succeeded' })).toEqual({ state: 'succeeded' });
    expect(await at({ status: 'requires_payment_method', last_payment_error: { message: 'Microdeposit verification timed out.' } }))
      .toEqual({ state: 'failed', reason: 'Microdeposit verification timed out.' });
    expect(await at({ status: 'canceled', cancellation_reason: 'abandoned' })).toEqual({ state: 'failed', reason: 'Cancelled (abandoned)' });
    expect(await at({ error: { message: 'No such payment_intent' } }, 404)).toBeNull();
    expect(await achStatus(stripe2({}).f, KEY, 'not-a-pi')).toBeNull();
  });
});

// Web payment page: instant bank login (Shulim, 2026-12-28). Sample data only.
describe('instant bank login (Stripe Financial Connections)', () => {
  const BANK_PM = { id: 'pm_SampleBank2', type: 'us_bank_account', us_bank_account: { last4: '6789', bank_name: 'STRIPE TEST BANK', account_type: 'savings' } };

  it('a one-time gift: a us_bank_account PaymentIntent, instant verification, no customer; only the client secret comes back', async () => {
    const s = stripe2({ 'POST payment_intents': { status: 200, body: { id: 'pi_W1', client_secret: 'pi_W1_secret_sample' } } });
    const r = await bankIntent(s.f, KEY, { kind: 'sale', amount: 700, invoice: 'INV-W1', recurring: false, description: 'Donation' }, { name: 'Sample Donor', email: 'sample@example.org' });
    expect(r).toEqual({ intent: 'pi_W1', client_secret: 'pi_W1_secret_sample' });
    expect(s.sent.map(x => [x.path, x.key])).toEqual([['payment_intents', 'INV-W1-intent']]);
    expect(s.sent[0].body).toMatchObject({ amount: '70000', currency: 'usd', 'allowed_payment_method_types[]': 'us_bank_account',
      'payment_method_options[us_bank_account][financial_connections][permissions][]': 'payment_method',
      'payment_method_options[us_bank_account][verification_method]': 'instant', 'metadata[invoice]': 'INV-W1' });
    expect(s.sent[0].body.customer).toBeUndefined();
    expect(s.sent[0].body.setup_future_usage).toBeUndefined();
  });

  it('a recurring gift: a customer, and the account kept for the next payments; one starting later: a SetupIntent only', async () => {
    let s = stripe2({ 'POST customers': { status: 200, body: { id: 'cus_W2' } }, 'POST payment_intents': { status: 200, body: { id: 'pi_W2', client_secret: 'cs' } } });
    await bankIntent(s.f, KEY, { kind: 'sale', amount: 700, invoice: 'INV-W2', recurring: true }, { name: 'Sample Donor', email: 'sample@example.org' });
    expect(s.sent[1].body).toMatchObject({ customer: 'cus_W2', setup_future_usage: 'off_session' });
    s = stripe2({ 'POST customers': { status: 200, body: { id: 'cus_W3' } }, 'POST setup_intents': { status: 200, body: { id: 'seti_W3', client_secret: 'cs3' } } });
    expect(await bankIntent(s.f, KEY, { kind: 'save', amount: 700, invoice: 'INV-W3', recurring: true }, { name: 'Sample Donor' })).toEqual({ intent: 'seti_W3', client_secret: 'cs3' });
    expect(s.sent.map(x => [x.path, x.key])).toEqual([['customers', 'INV-W3-customer'], ['setup_intents', 'INV-W3-setup']]);
    expect(s.sent[1].body).toMatchObject({ customer: 'cus_W3', usage: 'off_session', 'payment_method_options[us_bank_account][verification_method]': 'instant' });
    s = stripe2({ 'POST payment_intents': { status: 400, body: { error: { type: 'invalid_request_error', message: 'us_bank_account is not activated' } } } });
    expect(await bankIntent(s.f, KEY, { kind: 'sale', amount: 700, invoice: 'I', recurring: false }, { name: 'S' })).toEqual({ error: { xResult: 'E', xError: 'us_bank_account is not activated' } });
  });

  it('reads the finished login from Stripe: a debit under way, already paid, an account kept, not finished, or refused', async () => {
    const at = async (path: string, body: any, status = 200) => bankIntentResult(stripe2({ [`GET ${path}?expand[]=payment_method`]: { status, body } }).f, KEY, path.split('/')[1]);
    expect(await at('payment_intents/pi_W1', { id: 'pi_W1', status: 'processing', amount: 70000, payment_method: BANK_PM }))
      .toEqual({ state: 'processing', account_type: 'Savings', result: { xResult: 'A', xRefNum: 'pi_W1', xAuthAmount: '700.00', xMaskedAccountNumber: 'xxxxxxxx6789', xCardType: 'STRIPE TEST BANK' } });
    expect(await at('payment_intents/pi_W2', { id: 'pi_W2', status: 'processing', amount: 70000, customer: 'cus_W2', setup_future_usage: 'off_session', payment_method: BANK_PM }))
      .toMatchObject({ state: 'processing', result: { xToken: 'stripe:cus_W2:pm_SampleBank2' } });
    expect((await at('payment_intents/pi_W4', { id: 'pi_W4', status: 'succeeded', amount: 70000, payment_method: BANK_PM })).state).toBe('succeeded');
    expect(await at('setup_intents/seti_W3', { id: 'seti_W3', status: 'succeeded', customer: 'cus_W3', payment_method: BANK_PM }))
      .toMatchObject({ state: 'saved', result: { xResult: 'A', xRefNum: 'seti_W3', xToken: 'stripe:cus_W3:pm_SampleBank2' } });
    expect(await at('payment_intents/pi_W5', { id: 'pi_W5', status: 'requires_payment_method' })).toEqual({ open: true });
    expect(await at('payment_intents/pi_W6', { id: 'pi_W6', status: 'requires_payment_method', last_payment_error: { message: 'The bank account is closed.', code: 'bank_account_closed' } }))
      .toEqual({ result: { xResult: 'D', xRefNum: 'pi_W6', xError: 'The bank account is closed.', xErrorCode: 'bank_account_closed' } });
    expect((await at('payment_intents/pi_W7', { id: 'pi_W7', status: 'canceled' })).result).toMatchObject({ xResult: 'E' });
    expect((await bankIntentResult(stripe2({}).f, KEY, 'not-an-intent')).result).toMatchObject({ xResult: 'E' });
  });

  it('a recurring payment on a kept bank account is a debit under way, not a decline; either kept type may be charged', async () => {
    const s = stripe2({ 'POST payment_intents': { status: 200, body: { id: 'pi_R1', status: 'processing', amount: 70000, payment_method: BANK_PM } } });
    expect(await chargeSaved(s.f, KEY, 'stripe:cus_W2:pm_SampleBank2', { amount: 700, invoice: 'INV-R1' }, 'recurring-x-2'))
      .toEqual({ xResult: 'A', xStatus: 'processing', xRefNum: 'pi_R1', xAuthAmount: '700.00', xMaskedAccountNumber: 'xxxxxxxx6789', xCardType: 'STRIPE TEST BANK' });
    // Both kept types may be charged (the raw request lists card and us_bank_account).
    let raw: URLSearchParams | null = null;
    const f = (async (_u: string, init: any) => { raw = init.body; return new Response(JSON.stringify({ id: 'pi_R2', status: 'succeeded', amount: 100 }), { status: 200 }); }) as unknown as typeof fetch;
    await chargeSaved(f, KEY, 'stripe:cus_W2:pm_SampleBank2', { amount: 1, invoice: 'INV-R2' }, 'k');
    expect(raw!.getAll('allowed_payment_method_types[]')).toEqual(['card', 'us_bank_account']);
  });
});

describe('payment page give function (source check)', () => {
  const src = readFileSync(new URL('../give/index.ts', import.meta.url), 'utf8');
  it('finishes from the intent stored at start, never one sent by the browser, and never holds a secret key', () => {
    expect(src).toContain("rpc('stripe_bank_claim'");
    expect(src).toContain('bankIntentResult(fetch, secret, c.stripe_intent)');
    expect(src).not.toMatch(/b\.(intent|stripe_intent|client_secret)/);
    expect(src).not.toMatch(/sk_(live|test)_|pk_(live|test)_/);
    expect(src).toContain("rpc('begin_public_stripe_bank'");
  });
});

// Stripe API 2026-09-30.endive removed payment_method_types from PaymentIntents and SetupIntents (live, 2026-12-28:
// "The payment_method_types parameter is no longer supported"). Every request pins the version, none sends the old
// parameter, and each intent names its types with allowed_payment_method_types.
describe('Stripe API version and payment method types', () => {
  it('every Stripe request pins the API version and never sends payment_method_types', async () => {
    const seen: { url: string; version: string; body: URLSearchParams | null }[] = [];
    const f = (async (url: string, init: any = {}) => {
      seen.push({ url, version: init.headers?.['Stripe-Version'], body: init.body ?? null });
      const path = url.replace('https://api.stripe.com/v1/', '');
      const body = path.startsWith('customers') ? { id: 'cus_V' }
        : path.startsWith('setup_intents') ? { id: 'seti_V', client_secret: 'cs', status: 'succeeded', payment_method: { id: 'pm_SampleCard1', card: { last4: '4242' } } }
        : path.startsWith('refunds') ? { id: 're_V', status: 'succeeded', amount: 100 }
        : { id: 'pi_V', client_secret: 'cs', status: 'succeeded', amount: 100, payment_method: { id: 'pm_SampleCard1', card: { last4: '4242' } } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    await phoneGift(f, KEY, 'pm_SampleCard1', { kind: 'sale', amount: 1, invoice: 'V1', recurring: true }, { name: 'S' });
    await phoneGift(f, KEY, 'pm_SampleCard1', { kind: 'save', amount: 1, invoice: 'V2', recurring: true }, { name: 'S' });
    await chargeSaved(f, KEY, 'stripe:cus_V:pm_SampleCard1', { amount: 1, invoice: 'V3' }, 'k3');
    await bankIntent(f, KEY, { kind: 'sale', amount: 700, invoice: 'V4', recurring: false }, { name: 'S', email: 's@example.org' });
    await bankIntent(f, KEY, { kind: 'save', amount: 700, invoice: 'V5', recurring: true }, { name: 'S', email: 's@example.org' });
    await bankIntentResult(f, KEY, 'pi_V');
    await reverse(f, KEY, { kind: 'refund', invoice: 'V6', ref: 'pi_V' });
    expect(seen.length).toBeGreaterThan(8);
    for (const r of seen) {
      expect(r.version).toBe(STRIPE_VERSION);
      expect(r.body ? [...r.body.keys()].filter(k => k.startsWith('payment_method_types')) : []).toEqual([]);
    }
    const types = (path: string) => seen.filter(r => r.url.endsWith(path) && r.body).map(r => r.body!.getAll('allowed_payment_method_types[]'));
    expect(types('/payment_intents')).toEqual([['card'], ['card', 'us_bank_account'], ['us_bank_account']]);   // phone card, saved, bank login
    expect(types('/setup_intents')).toEqual([['card'], ['us_bank_account']]);                                  // phone card saved, bank login later
    expect(STRIPE_VERSION).toBe('2026-09-30.endive');
  });

  it('the bank login keeps its Financial Connections options with the allowed type', async () => {
    const s = stripe2({ 'POST payment_intents': { status: 200, body: { id: 'pi_V7', client_secret: 'cs7' } } });
    await bankIntent(s.f, KEY, { kind: 'sale', amount: 951, invoice: 'V7', recurring: false }, { name: 'Sample Donor', email: 'sample@example.org' });
    expect(s.sent[0].body).toMatchObject({ amount: '95100', 'allowed_payment_method_types[]': 'us_bank_account',
      'payment_method_options[us_bank_account][financial_connections][permissions][]': 'payment_method',
      'payment_method_options[us_bank_account][verification_method]': 'instant' });
    expect(Object.keys(s.sent[0].body).some(k => k.startsWith('payment_method_types'))).toBe(false);
  });
});
