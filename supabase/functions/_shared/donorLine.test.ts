import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emailFromSpeech, handle, parseAmount, twilioSignature, type Deps } from './donorLine.ts';

// Donor phone line (Shulim, 2026-12-16). Sample data only: made-up organization, numbers, names and tokens.
const BASE = 'https://sample.supabase.co/functions/v1/donate-line';
const ORG = '00000000-0000-4000-8000-000000000001';
const TOKEN = '0123456789abcdef0123456789abcdef';
const CALL = 'CA' + '1'.repeat(32);
const TO = '+18456134801';
const FROM = '+17185550123';

const nodeSig = (url: string, form: URLSearchParams, token: string) =>
  createHmac('sha1', token).update(url + [...form.keys()].sort().map(k => k + form.get(k)).join('')).digest('base64');

interface World { deps: Deps; calls: { name: string; args: any }[]; fetches: { url: string; init: any }[]; state: Record<string, any> }
function world(o: { orgs?: any[]; page?: any; stripe?: { status: number; body: any }; sola?: any; record?: (a: any) => any; begin?: (a: any) => any; recurring?: boolean } = {}): World {
  const calls: World['calls'] = []; const fetches: World['fetches'] = [];
  const state: Record<string, any> = {};
  const fund: Record<string, any> = {};
  const page = o.page ?? { payments: { ready: true }, campaign: { name: 'Sample Wedding Fund' }, teams: [],
    page: { allow_other: true, presets: [36, 72], min: 5, cover_fee: true, custom_fields: [{ name: 'Dedication', type: 'text', required: false }] } };
  const orgs = o.orgs ?? [{ org_id: ORG, org_name: 'Sample Org', org_code: null, enabled: true, twilio_token: TOKEN, pay_connector: 'StripeConn', max_amount: 5000 }];
  const rpc = async (name: string, args: any) => {
    calls.push({ name, args });
    switch (name) {
      case 'donor_line_orgs': return args.p_to === TO ? orgs : [];
      case 'donor_line_get': return state[args.p_call] ?? null;
      case 'donor_line_put': state[args.p_call] = { org_id: args.p_org, state: JSON.parse(JSON.stringify(args.p_state)) }; return null;
      case 'donor_line_end': delete state[args.p_call]; return null;
      case 'public_give_page': return args.p_campaign === '1001' || args.p_campaign === '1001A' ? page : null;
      case 'donor_line_begin_method': return o.begin ? o.begin(args) : { id: 'gw-1', token: 'pub-1', total: 37.6, kind: 'sale' };
      case 'donor_line_fund_put': fund[args.p_call] = { ...(fund[args.p_call] ?? {}), ...args.p_part }; return null;
      case 'donor_line_fund_take': { const v = fund[args.p_call] ?? null; delete fund[args.p_call]; return v; }
      case 'claim_gateway_request': return [{ kind: 'sale', invoice: 'INV-2', amount: 50, api_key: 'sample_sola_key', campaign_label: 'Sample Wedding Fund - 1001' }];
      case 'donor_line_claim': return [{ kind: 'sale', invoice: 'INV-1', amount: 37.6, campaign_label: 'Sample Wedding Fund - 1001', recurring: o.recurring ?? true }];
      case 'org_stripe_key': return 'sk_test_SAMPLEsample0000';
      case 'record_gateway_result': return o.record ? o.record(args) : { status: args.p_result.xResult === 'A' ? 'approved' : 'declined', amount: 37.6, masked_card: 'xxxxxxxxxxxx1111', ref_num: 'pi_Sample1' };
      case 'request_receipt': case 'donor_line_abandon': return null;
    }
    throw new Error(`unexpected rpc ${name}`);
  };
  const fetchFn = (async (url: string, init: any) => {
    fetches.push({ url, init });
    if (url === 'https://x1.cardknox.com/gatewayjson') return new Response(JSON.stringify(o.sola ?? { xResult: 'A', xRefNum: 'SOLA77', xMaskedCardNumber: '6xxxxxxxxxxx5678', xCardType: 'Pledger' }), { status: 200 });
    if (url === 'https://api.stripe.com/v1/customers') return new Response(JSON.stringify({ id: 'cus_Sample1' }), { status: 200 });
    if (url === 'https://api.stripe.com/v1/payment_intents') {
      const r = o.stripe ?? { status: 200, body: { id: 'pi_Sample1', status: 'succeeded', amount: 3760, amount_received: 3760,
        payment_method: { id: 'pm_SampleCard1', card: { brand: 'visa', last4: '1111', exp_month: 12, exp_year: 2030 } } } };
      return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
  return { deps: { rpc, fetch: fetchFn }, calls, fetches, state };
}

async function step(w: World, stepName: string | null, extra: Record<string, string> = {}, token = TOKEN) {
  const url = stepName ? `${BASE}?step=${stepName}` : BASE;
  const form = new URLSearchParams({ CallSid: CALL, To: TO, From: FROM, ...extra });
  const r = await handle(url, form, nodeSig(url, form, token), w.deps);
  // Read the TwiML's words as the caller hears them.
  return { ...r, body: r.body.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') };
}

describe('donor phone line', () => {
  it('signs like Twilio: HMAC-SHA1 of the URL and sorted fields', async () => {
    const form = new URLSearchParams({ To: TO, CallSid: CALL, Digits: '12', From: FROM });
    expect(await twilioSignature(`${BASE}?step=amount`, form, TOKEN)).toBe(nodeSig(`${BASE}?step=amount`, form, TOKEN));
  });

  it('refuses requests not signed by the organization at that number', async () => {
    const w = world();
    expect((await step(w, null, {}, 'f'.repeat(32))).status).toBe(401);
    const form = new URLSearchParams({ CallSid: CALL, To: TO, From: FROM });
    expect((await handle(BASE, form, null, w.deps)).status).toBe(401);
    expect((await handle(BASE, new URLSearchParams({ CallSid: 'bad', To: TO }), 'x', w.deps)).status).toBe(401);
  });

  it('rejects calls while the line is off', async () => {
    const w = world({ orgs: [{ org_id: ORG, org_name: 'Sample Org', org_code: null, enabled: false, twilio_token: TOKEN, pay_connector: 'Default', max_amount: 5000 }] });
    expect((await step(w, null)).body).toContain('<Reject/>');
  });

  it('asks for the organization code when organizations share the number', async () => {
    const other = { org_id: '00000000-0000-4000-8000-000000000002', org_name: 'Other Sample', org_code: '22', enabled: true, twilio_token: TOKEN, pay_connector: 'Default', max_amount: 5000 };
    const mine = { org_id: ORG, org_name: 'Sample Org', org_code: '11', enabled: true, twilio_token: TOKEN, pay_connector: 'Default', max_amount: 5000 };
    const w = world({ orgs: [mine, other] });
    expect((await step(w, null)).body).toContain("Enter the organization's code");
    expect((await step(w, 'org', { Digits: '99' })).body).toContain("That code isn't on file");
    expect((await step(w, 'org', { Digits: '11' })).body).toContain('Thank you for calling the Sample Org donation line');
    expect(w.state[CALL].org_id).toBe(ORG);
  });

  it('takes a whole gift: every web field, read back, card through <Pay> to Stripe, charged with the org\'s key, recorded like the web', async () => {
    const w = world();
    expect((await step(w, null)).body).toContain('Please enter the campaign number');
    expect((await step(w, 'campaign', { Digits: '1001' })).body).toContain('Enter the amount in dollars');
    expect((await step(w, 'amount', { Digits: '36*5' })).body).toContain('To add the processing fee');
    expect((await step(w, 'cover', { Digits: '1' })).body).toContain('For a one time gift, press 1');
    expect((await step(w, 'freq', { Digits: '2' })).body).toContain('How many payments');
    expect((await step(w, 'count', { Digits: '' })).body).toContain('Please say your first name');
    expect((await step(w, 'heard', { SpeechResult: 'avraham.' })).body).toContain('We heard: Avraham');
    expect((await step(w, 'confirm', { Digits: '1' })).body).toContain('Please say your last name');
    await step(w, 'heard', { SpeechResult: 'cohen' });
    expect((await step(w, 'confirm', { Digits: '1' })).body).toContain('ending in 0 1 2 3');
    expect((await step(w, 'field', { Digits: '1' })).body).toContain('say your email address');
    expect((await step(w, 'heard', { SpeechResult: 'avraham dot cohen at example dot org' })).body).toContain('We heard: a v r a h a m dot c o h e n at example dot o r g.');
    expect((await step(w, 'confirm', { Digits: '1' })).body).toContain('Please say your street address');
    await step(w, 'heard', { SpeechResult: '100 Sample Street' });
    expect((await step(w, 'confirm', { Digits: '1' })).body).toContain('five digit ZIP code');
    expect((await step(w, 'field', { Digits: '11219' })).body).toContain('Please say your Dedication');
    await step(w, 'heard', { SpeechResult: 'in honor of a sample friend' });
    expect((await step(w, 'confirm', { Digits: '1' })).body).toContain('Please say your message or dedication');
    const review = (await step(w, 'heard', { Digits: '1' })).body;   // skips the message
    expect(review).toContain("You're giving $36.50 every month, until you cancel, plus the processing fee, to campaign 1 0 0 1, Sample Wedding Fund.");
    expect(review).toContain('Name: Avraham Cohen.');
    expect(review).toContain('Phone: 7 1 8 5 5 5 0 1 2 3.');
    expect(review).toContain('Dedication: in honor of a sample friend.');
    expect(review).toContain('To confirm and enter your card, press 1');

    const pay = (await step(w, 'review', { Digits: '1' })).body;
    const begin = w.calls.find(c => c.name === 'donor_line_begin_method')!.args;
    expect(begin).toMatchObject({ p_method: 'card', p_program: null });   // no charity cards on this page: straight to the card
    expect(begin).toMatchObject({ p_org: ORG, p_call: CALL, p_campaign: '1001', p_amount: 36.5, p_cover_fee: true,
      p_recurring: { frequency: 'monthly', count: null }, p_custom: { Dedication: 'in honor of a sample friend' } });
    expect(begin.p_donor).toMatchObject({ first_name: 'Avraham', last_name: 'Cohen', phone: '7185550123', email: 'avraham.cohen@example.org',
      street: '100 Sample Street', zip: '11219', country: 'USA', address: '100 Sample Street, 11219' });
    expect(pay).toContain('Your card will be charged $37.60.');
    expect(pay).toMatch(/<Pay paymentConnector="StripeConn" chargeAmount="0" tokenType="payment-method"[^>]*action="donate-line\?step=paid"\/>/);

    const done = (await step(w, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' })).body;
    expect(done).toContain('Your gift of $37.60 went through on your card ending in 1 1 1 1.');
    // Stripe: a customer for the recurring gift, then the charge, with the org's key, the PaymentMethod id and no card data.
    const pi = w.fetches.find(f => f.url.endsWith('/payment_intents'))!;
    expect(pi.init.headers.Authorization).toBe('Bearer sk_test_SAMPLEsample0000');
    expect(pi.init.headers['Idempotency-Key']).toBe('INV-1-charge');
    expect(Object.fromEntries(pi.init.body)).toMatchObject({ amount: '3760', currency: 'usd', payment_method: 'pm_SampleCard1', customer: 'cus_Sample1',
      confirm: 'true', setup_future_usage: 'off_session', error_on_requires_action: 'true' });
    // Recorded through record_gateway_result, the kept card as "stripe:<customer>:<payment method>" for the next payments.
    expect(w.calls.find(c => c.name === 'record_gateway_result')!.args).toEqual({ p_org: ORG, p_id: 'gw-1',
      p_result: { xResult: 'A', xRefNum: 'pi_Sample1', xAuthAmount: '37.60', xMaskedCardNumber: 'xxxxxxxxxxxx1111', xCardType: 'Visa', xExp: '1230', xToken: 'stripe:cus_Sample1:pm_SampleCard1' } });
    expect(done).toContain('To get a receipt by email, press 1');
    expect((await step(w, 'receipt', { Digits: '1' })).body).toContain('The office will send your receipt');
    expect(w.calls.find(c => c.name === 'request_receipt')!.args).toEqual({ p_token: 'pub-1', p_email: 'avraham.cohen@example.org', p_phone: null });
    expect(w.state[CALL]).toBeUndefined();   // the call's answers are gone
  });

  it('offers teams, presets and a recurring gift starting later the same way the page does', async () => {
    const w = world({ page: { payments: { ready: true }, campaign: { name: 'Sample Wedding Fund' }, teams: [{ id: '1001A', name: 'Sample Team' }],
      page: { allow_other: false, presets: [36, 72], cover_fee: false, custom_fields: [] } } });
    await step(w, null);
    expect((await step(w, 'campaign', { Digits: '1001' })).body).toContain('For the team Sample Team, press 1');
    expect((await step(w, 'team', { Digits: '1' })).body).toContain('For $36.00, press 1. For $72.00, press 2.');
    expect((await step(w, 'amount', { Digits: '2' })).body).toContain('$72.00.');
    expect(w.state[CALL].state.campaign).toBe('1001A');
  });

  it('holds to the line\'s largest gift and the page\'s smallest', async () => {
    const w = world();
    await step(w, null); await step(w, 'campaign', { Digits: '1001' });
    expect((await step(w, 'amount', { Digits: '9000' })).body).toContain('By phone, the largest gift is $5000.00');
    expect((await step(w, 'amount', { Digits: '2' })).body).toContain('The smallest gift is $5.00');
  });

  it('closes an attempt whose card was never entered, and offers another card', async () => {
    const w = world();
    w.state[CALL] = { org_id: ORG, state: { org: ORG, campaign: '1001', amount: 36, donor: { first_name: 'A', last_name: 'B', phone: '7185550123' }, custom: {}, gateway: { id: 'gw-1', total: 36, kind: 'sale' }, pay_tries: 1 } };
    const r = await step(w, 'paid', { Result: 'too-many-failed-attempts' });
    expect(r.body).toContain("We couldn't take that card");
    expect(r.body).toContain('To try another card, press 1');
    expect(w.calls.find(c => c.name === 'donor_line_abandon')!.args).toMatchObject({ p_org: ORG, p_id: 'gw-1' });
    expect(w.calls.some(c => c.name === 'donor_line_claim')).toBe(false);
  });

  it('records a decline, and never records a charge whose answer it didn\'t get', async () => {
    const declined = world({ recurring: false, stripe: { status: 402, body: { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.', payment_intent: { id: 'pi_Declined' } } } } });
    declined.state[CALL] = { org_id: ORG, state: { org: ORG, campaign: '1001', amount: 36, donor: { first_name: 'A', last_name: 'B', phone: '7185550123' }, custom: {}, gateway: { id: 'gw-1', total: 36, kind: 'sale', token: 'pub-1' }, pay_tries: 1 } };
    expect((await step(declined, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' })).body).toContain('The card was declined');
    expect(declined.calls.find(c => c.name === 'record_gateway_result')!.args.p_result).toEqual({ xResult: 'D', xError: 'Your card was declined.', xErrorCode: 'card_declined', xRefNum: 'pi_Declined' });

    const silent = world({ stripe: { status: 500, body: 'Server error' } });
    silent.state[CALL] = { org_id: ORG, state: { org: ORG, campaign: '1001', amount: 36, donor: { first_name: 'A', last_name: 'B', phone: '7185550123' }, custom: {}, gateway: { id: 'gw-1', total: 36, kind: 'sale' }, pay_tries: 1 } };
    expect((await step(silent, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' })).body).toContain("Please don't give again yet");
    expect(silent.calls.some(c => c.name === 'record_gateway_result')).toBe(false);
  });

  it('reads amounts and spoken emails', () => {
    expect(parseAmount('36')).toBe(36); expect(parseAmount('36*5')).toBe(36.5); expect(parseAmount('0')).toBeNull(); expect(parseAmount('3*')).toBeNull();
    expect(emailFromSpeech('Sample Name at example dot org.')).toBe('samplename@example.org');
    expect(emailFromSpeech('j underscore doe at mail dash box dot co dot uk')).toBe('j_doe@mail-box.co.uk');
    expect(emailFromSpeech('not an email')).toBeNull();
  });

  it('keeps card data, keys and what callers say out of the code and the logs', () => {
    const fn = readFileSync('supabase/functions/donate-line/index.ts', 'utf8');
    const lib = readFileSync('supabase/functions/_shared/donorLine.ts', 'utf8');
    expect(fn).toContain("import { apiHeaders } from '../_shared/keys.ts';");
    expect(fn).not.toMatch(/Deno\.env\.get\('(TWILIO|SOLA|STRIPE)/);
    expect(fn).toContain("console.error('donate-line: step %s failed: %s', u.searchParams.get('step') ?? 'start', e instanceof Error ? e.name : 'error');");
    expect(lib).not.toMatch(/console\./);
    expect(lib).not.toMatch(/PaymentCardNumber|SecurityCode|ExpirationDate/);   // never read; the card stays at Twilio and Stripe
    expect(lib).not.toMatch(/vault|enigma/i);
    // Sola is only for charity cards: its one request is grant:Recommendation; credit cards go to Stripe through <Pay>.
    expect(lib.match(/xCommand: '[^']+'/g)).toEqual(["xCommand: 'grant:Recommendation'"]);
  });

  // Charity (DAF) cards (Shulim, 2026-12-17): keyed in and sent straight to Sola, like the web page.
  const fundPage = (daf: string[]) => ({ payments: { ready: true, daf }, campaign: { name: 'Sample Wedding Fund' }, teams: [],
    page: { allow_other: true, presets: [], cover_fee: false, custom_fields: [] } });
  async function toReview(w: World) {
    await step(w, null); await step(w, 'campaign', { Digits: '1001' }); await step(w, 'amount', { Digits: '50' }); await step(w, 'freq', { Digits: '1' });
    await step(w, 'heard', { SpeechResult: 'sample' }); await step(w, 'confirm', { Digits: '1' });
    await step(w, 'heard', { SpeechResult: 'donor' }); await step(w, 'confirm', { Digits: '1' });
    await step(w, 'field', { Digits: '1' }); await step(w, 'heard', { Digits: '1' }); await step(w, 'heard', { Digits: '1' });
    await step(w, 'field', { Digits: '11219' });
    return (await step(w, 'heard', { Digits: '1' })).body;
  }

  it('offers card or charity card, then takes a Pledger card by keypad and sends it to Sola', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger', 'Donors Fund']) });
    expect(await toReview(w)).toContain('To confirm and enter your card, press 1');
    expect((await step(w, 'review', { Digits: '1' })).body).toContain('To pay by credit or debit card, press 1. To pay with a charity card, such as OJC or Pledger or Donors Fund, press 2.');
    expect((await step(w, 'method', { Digits: '2' })).body).toContain('For OJC, press 1. For Pledger, press 2. For Donors Fund, press 3.');
    expect((await step(w, 'fund', { Digits: '2' })).body).toContain('Enter the Pledger card number');
    expect((await step(w, 'fundcard', { Digits: '6599973975864259' })).body).toContain("Enter the Pledger card's expiry date");
    expect((await step(w, 'fundexp', { Digits: '1330' })).body).toContain("That isn't an expiry date");
    expect((await step(w, 'fundexp', { Digits: '0329' })).body).toContain("Enter the Pledger card's CVV");
    const done = (await step(w, 'fundcvv', { Digits: '1234' })).body;
    expect(done).toContain('Your gift of $37.60 went through on your Pledger card ending in 1 1 1 1.');   // as the (mock) record reports it
    expect(w.calls.find(c => c.name === 'donor_line_begin_method')!.args).toMatchObject({ p_method: 'daf', p_program: 'Pledger', p_amount: 50 });
    const sola = JSON.parse(w.fetches.find(f => f.url === 'https://x1.cardknox.com/gatewayjson')!.init.body);
    expect(sola).toMatchObject({ xKey: 'sample_sola_key', xCommand: 'grant:Recommendation', xCardNum: '6599973975864259', xExp: '0329', xCVV: '1234', xAmount: '50.00', xInvoice: 'INV-2' });
    expect(w.calls.find(c => c.name === 'record_gateway_result')!.args.p_result).toEqual({ xResult: 'A', xRefNum: 'SOLA77', xMaskedCardNumber: '6xxxxxxxxxxx5678', xCardType: 'Pledger' });
    // The card's parts went to the encrypted holder, never into the call's answers.
    expect(w.calls.filter(c => c.name === 'donor_line_fund_put').map(c => Object.keys(c.args.p_part))).toEqual([['card'], ['exp'], ['cvv']]);
    expect(JSON.stringify(w.calls.filter(c => c.name === 'donor_line_put').map(c => c.args.p_state))).not.toContain('6599973975864259');
    expect(w.fetches.some(f => f.url.includes('stripe.com'))).toBe(false);
  });

  it('asks each fund for what it needs: Donors Fund has no expiry and a 3-digit CVV', async () => {
    const w = world({ page: fundPage(['Donors Fund']) });
    await toReview(w);
    expect((await step(w, 'review', { Digits: '1' })).body).toContain('such as Donors Fund, press 2');
    expect((await step(w, 'method', { Digits: '2' })).body).toContain('Enter the Donors Fund card number');   // the only fund: no list
    expect((await step(w, 'fundcard', { Digits: '6599992999456587' })).body).toContain('Enter the Donors Fund CVV (3 digits).');
    expect((await step(w, 'fundcvv', { Digits: '1234' })).body).toContain('Enter the Donors Fund CVV (3 digits).');
    await step(w, 'fundcvv', { Digits: '123' });
    const sola = JSON.parse(w.fetches.find(f => f.url === 'https://x1.cardknox.com/gatewayjson')!.init.body);
    expect(sola).toMatchObject({ xCardNum: '6599992999456587', xCVV: '123' });
    expect(sola.xExp).toBeUndefined();
  });

  it('reads out the friendly fund message when Sola refuses, and offers another try', async () => {
    const w = world({ page: fundPage(['OJC']), sola: { xResult: 'E', xErrorCode: '01298', xError: 'Invalid Account Setup' } });
    await toReview(w);
    await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '2' });
    await step(w, 'fundcard', { Digits: '6900664467242419' });
    const r = (await step(w, 'fundexp', { Digits: '0329' })).body;
    expect(r).toContain("OJC cards can't be used by phone right now. Please choose another way to pay, or contact the organization.");
    expect(r).toContain('To try again or pay another way, press 1');
    expect((await step(w, 'again', { Digits: '1' })).body).toContain('To pay by credit or debit card, press 1');
  });

  it('offers only the funds the organization takes, and no charity option when it takes none', async () => {
    const w = world({ page: fundPage(['Fidelity', 'OJC']) });
    await toReview(w);
    const r = (await step(w, 'review', { Digits: '1' })).body;
    expect(r).toContain('such as OJC, press 2');
    expect(r).not.toContain('Fidelity');
  });
});

