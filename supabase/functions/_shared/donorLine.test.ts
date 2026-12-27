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
// The standard charity card prefixes every organization starts with (sample copy of the seeded list).
const STANDARD = [{ prefix: '659997', program: 'Pledger' }, { prefix: '659999', program: 'Donors Fund' }, { prefix: '6900', program: 'OJC' }, { prefix: '8628', program: 'Matbia' }];
function world(o: { orgs?: any[]; page?: any; stripe?: { status: number; body: any }; sola?: any; record?: (a: any) => any; begin?: (a: any) => any; recurring?: boolean;
                    prefixes?: any[] } = {}): World {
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
      case 'donor_line_prefixes': return o.prefixes ?? STANDARD;
      case 'donor_line_ach_wording': return 'I authorize Sample Org to debit my bank account through the ACH network for the amount shown above, and on the schedule shown above.';
      case 'donor_line_begin_bank': return o.begin ? o.begin(args) : { id: 'gw-bank', token: 'pub-3', total: 50, kind: 'sale' };
    }
    throw new Error(`unexpected rpc ${name}`);
  };
  const fetchFn = (async (url: string, init: any) => {
    fetches.push({ url, init });
    if (url === 'https://x1.cardknox.com/gatewayjson') return new Response(JSON.stringify(o.sola ?? { xResult: 'A', xRefNum: 'SOLA77', xMaskedCardNumber: '6xxxxxxxxxxx5678', xCardType: 'Pledger' }), { status: 200 });
    if (url === 'https://api.stripe.com/v1/customers') return new Response(JSON.stringify({ id: 'cus_Sample1' }), { status: 200 });
    if (url.startsWith('https://api.stripe.com/v1/payment_methods/')) return new Response(JSON.stringify({ id: 'pm_SampleBank1' }), { status: 200 });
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
    expect(lib).not.toMatch(/BankAccountNumber|BankRoutingNumber/);              // nor the bank account's numbers
    expect(lib).not.toMatch(/vault|enigma/i);
    // Sola is only for charity cards: its one request is grant:Recommendation; credit cards go to Stripe through <Pay>.
    expect(lib.match(/xCommand: '[^']+'/g)).toEqual(["xCommand: 'grant:Recommendation'"]);
    // Bank accounts go to Sola too, as the web page sends them; never a card command.
    expect(lib).toContain("xCommand: later ? 'check:save' : 'check:sale'");
    expect(lib).not.toMatch(/'cc:/);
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

  it('offers card, charity card and "not sure"; option 2 finds Pledger from its prefix and sends it to Sola', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger', 'Donors Fund']) });
    expect(await toReview(w)).toContain('To confirm and enter your card, press 1');
    const menu = (await step(w, 'review', { Digits: '1' })).body;
    expect(menu).toContain("To pay by credit or debit card, press 1. To pay with a charity card, such as OJC or Pledger or Donors Fund, press 2. If you're not sure whether your card is a credit card or a charity card, press 4.");
    expect(menu).not.toContain('press 3');   // the page doesn't take bank accounts
    expect(w.calls.find(c => c.name === 'donor_line_prefixes')!.args).toEqual({ p_org: ORG });
    expect((await step(w, 'method', { Digits: '2' })).body).toContain('Enter your charity card number');
    // 659997... is Pledger's prefix: no program menu.
    expect((await step(w, 'dafnum', { Digits: '6599973975864259' })).body).toContain("Enter the Pledger card's expiry date");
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
    expect((await step(w, 'method', { Digits: '2' })).body).toContain('Enter your Donors Fund card number');   // the only fund: no list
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

  // Round 3 (Shulim, 2026-12-27): prefixes, "not sure", and bank accounts.
  it('option 2 turns away a payment card before Sola and never keeps it; an unlisted charity number asks which program', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger', 'Matbia']) });
    await toReview(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '2' });
    const visa = (await step(w, 'dafnum', { Digits: '4111111111111111' })).body;
    expect(visa).toContain("That's a Visa card number, not a charity card. To pay by credit or debit card, press 1.");
    expect(w.calls.some(c => c.name === 'donor_line_fund_put')).toBe(false);
    expect(JSON.stringify(w.calls.filter(c => c.name === 'donor_line_put'))).not.toContain('4111111111111111');
    for (const n of ['5105105105105100', '378282246310005', '6011111111111117']) {
      await step(w, 'method', { Digits: '2' });
      expect((await step(w, 'dafnum', { Digits: n })).body).toMatch(/That's a (Mastercard|American Express|Discover) card number/);
    }
    // A Matbia card with no prefix on the list: kept (encrypted), and the caller says which card it is.
    await step(w, 'method', { Digits: '2' });
    expect((await step(w, 'dafnum', { Digits: '8123456789012345' })).body).toContain('Which charity card is it? For OJC, press 1. For Pledger, press 2. For Matbia, press 3.');
    expect((await step(w, 'fund', { Digits: '3' })).body).toContain("Enter the Matbia card's expiry date");
    await step(w, 'fundexp', { Digits: '0329' });
    expect(JSON.parse(w.fetches.find(f => f.url === 'https://x1.cardknox.com/gatewayjson')!.init.body)).toMatchObject({ xCardNum: '8123456789012345', xExp: '0329' });
    expect(w.calls.find(c => c.name === 'donor_line_begin_method')!.args).toMatchObject({ p_method: 'daf', p_program: 'Matbia' });
  });

  it('option 2: a 65 number not on the list (Discover\'s range, where charity cards sit) asks which program instead of refusing', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger']), prefixes: [{ prefix: '6900', program: 'OJC' }] });
    await toReview(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '2' });
    expect((await step(w, 'dafnum', { Digits: '6599973975864259' })).body).toContain('Which charity card is it?');
  });

  it('option 4 asks only for the first four digits: a charity prefix goes on to the rest of the number and Sola', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger', 'Donors Fund']) });
    await toReview(w); await step(w, 'review', { Digits: '1' });
    const ask = (await step(w, 'method', { Digits: '4' })).body;
    expect(ask).toContain('Enter only the first four digits of your card.');
    expect(ask).toMatch(/<Gather input="dtmf" numDigits="4"[^>]*action="donate-line\?step=probe"/);
    expect((await step(w, 'probe', { Digits: '6900' })).body).toContain("That's a OJC card. Enter the rest of the OJC card number, after the first four digits, then press pound.");
    expect((await step(w, 'fundrest', { Digits: '664467242419' })).body).toContain("Enter the OJC card's expiry date");
    await step(w, 'fundexp', { Digits: '0329' });
    expect(JSON.parse(w.fetches.find(f => f.url === 'https://x1.cardknox.com/gatewayjson')!.init.body)).toMatchObject({ xCardNum: '6900664467242419', xExp: '0329' });
    // The first digits were held encrypted, then the whole number; never in the call's answers.
    expect(w.calls.filter(c => c.name === 'donor_line_fund_put').map(c => c.args.p_part)).toEqual([{ lead: '6900' }, { card: '6900664467242419' }, { exp: '0329' }]);
    expect(JSON.stringify(w.calls.filter(c => c.name === 'donor_line_put'))).not.toMatch(/6900664|"lead"/);
  });

  it('option 4: a prefix shared by programs (6599) asks for two more digits, then the rest', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger', 'Donors Fund']) });
    await toReview(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '4' });
    const more = (await step(w, 'probe', { Digits: '6599' })).body;
    expect(more).toContain('Now enter the next 2 digits of your card.');
    expect(more).toMatch(/numDigits="2"[^>]*step=probe2/);
    expect((await step(w, 'probe2', { Digits: '97' })).body).toContain("That's a Pledger card. Enter the rest of the Pledger card number, after the first six digits");
    expect((await step(w, 'fundrest', { Digits: '3975864259' })).body).toContain("Enter the Pledger card's expiry date");
    await step(w, 'fundexp', { Digits: '0329' }); await step(w, 'fundcvv', { Digits: '123' });
    expect(JSON.parse(w.fetches.find(f => f.url === 'https://x1.cardknox.com/gatewayjson')!.init.body)).toMatchObject({ xCardNum: '6599973975864259' });
  });

  it('option 4: anything that isn\'t a charity prefix goes to <Pay>, after at most six digits, and nothing is kept', async () => {
    for (const [first, next] of [['4111', null], ['5105', null], ['6011', null]] as const) {
      const w = world({ page: fundPage(['OJC', 'Pledger', 'Donors Fund']) });
      await toReview(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '4' });
      let r = (await step(w, 'probe', { Digits: first })).body;
      if (next) r = (await step(w, 'probe2', { Digits: next })).body;
      expect(r).toContain("That's a credit or debit card. Your card will be charged $37.60. Please enter your card when asked.");
      expect(r).toMatch(/<Pay paymentConnector="StripeConn" chargeAmount="0" tokenType="payment-method"/);
      expect(w.calls.find(c => c.name === 'donor_line_begin_method')!.args).toMatchObject({ p_method: 'card' });
      // The 4 (or 6) digits never reached Sola or the call's answers, and nothing is left held.
      expect(w.fetches.some(f => f.url.includes('cardknox'))).toBe(false);
      expect(JSON.stringify(w.calls.filter(c => c.name === 'donor_line_put'))).not.toContain(first + (next ?? ''));
      expect(await w.deps.rpc('donor_line_fund_take', { p_call: CALL })).toBeNull();
    }
  });

  it('option 4: 6599 but neither Pledger\'s nor Donors Fund\'s six digits asks which card it is, credit card included', async () => {
    let w = world({ page: fundPage(['OJC', 'Pledger', 'Donors Fund']) });
    await toReview(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '4' }); await step(w, 'probe', { Digits: '6599' });
    const ask = (await step(w, 'probe2', { Digits: '12' })).body;
    expect(ask).toContain('For a Pledger card, press 1. For a Donors Fund card, press 2. For a credit or debit card, press 3.');
    expect((await step(w, 'probepick', { Digits: '2' })).body).toContain("That's a Donors Fund card. Enter the rest of the Donors Fund card number, after the first six digits");
    expect((await step(w, 'fundrest', { Digits: '1234567890' })).body).toContain('Enter the Donors Fund CVV (3 digits).');
    await step(w, 'fundcvv', { Digits: '123' });
    expect(JSON.parse(w.fetches.find(f => f.url === 'https://x1.cardknox.com/gatewayjson')!.init.body)).toMatchObject({ xCardNum: '6599121234567890', xCVV: '123' });
    // A credit card after all: the six digits are dropped and <Pay> takes it.
    w = world({ page: fundPage(['OJC', 'Pledger', 'Donors Fund']) });
    await toReview(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '4' }); await step(w, 'probe', { Digits: '6599' });
    await step(w, 'probe2', { Digits: '12' });
    expect((await step(w, 'probepick', { Digits: '3' })).body).toMatch(/Please enter your card when asked.<\/Say><Pay /);
    expect(await w.deps.rpc('donor_line_fund_take', { p_call: CALL })).toBeNull();
    expect(w.fetches.some(f => f.url.includes('cardknox'))).toBe(false);
  });

  it('option 2: Matbia 8628 is found from its prefix; 6599 with neither six-digit prefix asks only Pledger or Donors Fund', async () => {
    let w = world({ page: fundPage(['OJC', 'Pledger', 'Matbia', 'Donors Fund']) });
    await toReview(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '2' });
    expect((await step(w, 'dafnum', { Digits: '8628123456789012' })).body).toContain("Enter the Matbia card's expiry date");
    w = world({ page: fundPage(['OJC', 'Pledger', 'Matbia', 'Donors Fund']) });
    await toReview(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '2' });
    const menu = (await step(w, 'dafnum', { Digits: '6599121234567890' })).body;
    expect(menu).toContain('Which charity card is it? For Pledger, press 1. For Donors Fund, press 2.');
    expect(menu).not.toContain('OJC');
    expect((await step(w, 'fund', { Digits: '1' })).body).toContain("Enter the Pledger card's expiry date");
  });

  it('option 4 isn\'t offered without prefixes; a wrong entry asks again', async () => {
    let w = world({ page: fundPage(['OJC']), prefixes: [] });
    await toReview(w);
    expect((await step(w, 'review', { Digits: '1' })).body).not.toContain('press 4');
    w = world({ page: fundPage(['OJC']) });
    await toReview(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '4' });
    expect((await step(w, 'probe', { Digits: '69' })).body).toContain('Enter only the first four digits of your card.');
  });

  // Option 3, bank accounts (Shulim, 2026-12-28): keyed in and sent straight to Sola, one time or recurring, no email.
  const achPage = () => ({ ...fundPage([]), payments: { ready: true, daf: [], ach: true } });
  async function toReviewBank(w: World, freq = '1', email = false) {
    await step(w, null); await step(w, 'campaign', { Digits: '1001' }); await step(w, 'amount', { Digits: '50' }); await step(w, 'freq', { Digits: freq });
    if (freq !== '1') await step(w, 'count', { Digits: '' });
    await step(w, 'heard', { SpeechResult: 'sample' }); await step(w, 'confirm', { Digits: '1' });
    await step(w, 'heard', { SpeechResult: 'donor' }); await step(w, 'confirm', { Digits: '1' });
    await step(w, 'field', { Digits: '1' });
    if (email) { await step(w, 'heard', { SpeechResult: 'sample dot donor at example dot org' }); await step(w, 'confirm', { Digits: '1' }); }
    else await step(w, 'heard', { Digits: '1' });   // no email
    await step(w, 'heard', { Digits: '1' }); await step(w, 'field', { Digits: '11219' });
    return (await step(w, 'heard', { Digits: '1' })).body;
  }
  const ROUTING = '011000015';        // a sample routing number that passes the ABA checksum
  const ACCOUNT = '000123456789';     // a made-up account number
  const BANK_OK = { xResult: 'A', xRefNum: 'SOLA88', xMaskedAccountNumber: 'xxxxxxxx6789', xToken: 'sola-bank-token-sample' };
  const bankRecord = (a: any) => ({ status: a.p_result.xResult === 'A' ? 'approved' : 'declined', amount: 50, masked_card: 'xxxxxxxx6789', ref_num: 'SOLA88' });

  it('option 3: a one-time bank gift with no email, keyed in, held encrypted, sent to Sola as check:sale', async () => {
    const w = world({ page: achPage(), sola: BANK_OK, record: bankRecord });
    await toReviewBank(w);
    const menu = (await step(w, 'review', { Digits: '1' })).body;
    expect(menu).toContain('To pay by credit or debit card, press 1. To pay from a bank account, press 3.');
    expect((await step(w, 'method', { Digits: '3' })).body).toContain('For a checking account, press 1. For a savings account, press 2.');
    const wording = (await step(w, 'achtype', { Digits: '1' })).body;
    expect(wording).toContain('I authorize Sample Org to debit my bank account through the ACH network for the amount of $50.00, and on the schedule you heard.');
    expect(wording).toContain('To agree and enter your bank account, press 1. To choose another way to pay, press 2.');
    expect((await step(w, 'achok', { Digits: '1' })).body).toContain('Enter the nine digit routing number, then press pound.');
    expect((await step(w, 'achrouting', { Digits: '123456789' })).body).toContain("That isn't a routing number.");   // fails the checksum
    expect((await step(w, 'achrouting', { Digits: ROUTING })).body).toContain('Enter the account number, then press pound.');
    expect((await step(w, 'achaccount', { Digits: '12' })).body).toContain("That isn't an account number.");
    const done = (await step(w, 'achaccount', { Digits: ACCOUNT })).body;
    expect(done).toContain('Your gift of $50.00 from your bank account ending in 6 7 8 9 is on its way. A bank payment takes one to three business days.');
    expect(done).toContain('Your confirmation number is S O L A 8 8.');
    // Opened with the page's rules and the caller's agreement: the account type and last four only.
    expect(w.calls.find(c => c.name === 'donor_line_begin_bank')!.args).toMatchObject({ p_org: ORG, p_call: CALL, p_campaign: '1001', p_amount: 50,
      p_recurring: null, p_account_type: 'Checking', p_last4: '6789', p_donor: { first_name: 'Sample', last_name: 'Donor' } });
    expect(w.calls.find(c => c.name === 'donor_line_begin_bank')!.args.p_donor.email).toBeUndefined();
    // Straight to Sola, as the web page sends a bank payment, with the organization's Sola key.
    const sola = JSON.parse(w.fetches.find(f => f.url === 'https://x1.cardknox.com/gatewayjson')!.init.body);
    expect(sola).toMatchObject({ xKey: 'sample_sola_key', xCommand: 'check:sale', xRouting: ROUTING, xAccount: ACCOUNT, xAccountType: 'Checking',
      xName: 'Sample Donor', xAmount: '50.00', xInvoice: 'INV-2' });
    expect(w.calls.find(c => c.name === 'record_gateway_result')!.args.p_result).toEqual(BANK_OK);
    // The numbers went only to the encrypted holder, and were read once; never into the call's answers.
    expect(w.calls.filter(c => c.name === 'donor_line_fund_put').map(c => c.args.p_part)).toEqual([{ routing: ROUTING }, { account: ACCOUNT }]);
    expect(JSON.stringify(w.calls.filter(c => c.name === 'donor_line_put'))).not.toMatch(new RegExp(`${ROUTING}|${ACCOUNT}`));
    expect(w.fetches.some(f => f.url.includes('stripe.com'))).toBe(false);
  });

  it('option 3 is offered for recurring gifts too; Sola\'s token is kept for the recurring job', async () => {
    const w = world({ page: achPage(), sola: BANK_OK, record: bankRecord });
    await toReviewBank(w, '2');
    expect((await step(w, 'review', { Digits: '1' })).body).toContain('To pay from a bank account, press 3.');
    await step(w, 'method', { Digits: '3' });
    expect((await step(w, 'achtype', { Digits: '2' })).body).toContain('and on the schedule you heard, every month, until you cancel.');
    await step(w, 'achok', { Digits: '1' }); await step(w, 'achrouting', { Digits: ROUTING });
    const done = (await step(w, 'achaccount', { Digits: ACCOUNT })).body;
    expect(done).toContain('is on its way');
    expect(done).toContain('To get a receipt by text message, press 1');
    expect(w.calls.find(c => c.name === 'donor_line_begin_bank')!.args).toMatchObject({ p_account_type: 'Savings', p_recurring: { frequency: 'monthly', count: null } });
    expect(JSON.parse(w.fetches.find(f => f.url.includes('cardknox'))!.init.body)).toMatchObject({ xCommand: 'check:sale', xAccountType: 'Savings' });
    expect(w.calls.find(c => c.name === 'record_gateway_result')!.args.p_result.xToken).toBe('sola-bank-token-sample');
  });

  it('option 3: a recurring gift that starts later only saves the account (check:save, no amount)', async () => {
    const w = world({ page: achPage(), sola: BANK_OK, record: bankRecord, begin: () => ({ id: 'gw-bank', token: 'pub-3', total: 50, kind: 'save' }) });
    await toReviewBank(w, '2'); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '3' });
    await step(w, 'achtype', { Digits: '1' }); await step(w, 'achok', { Digits: '1' }); await step(w, 'achrouting', { Digits: ROUTING });
    expect((await step(w, 'achaccount', { Digits: ACCOUNT })).body).toContain('Your bank account ending in 6 7 8 9 is saved, and your first gift will be taken on the start date.');
    const sola = JSON.parse(w.fetches.find(f => f.url.includes('cardknox'))!.init.body);
    expect(sola.xCommand).toBe('check:save');
    expect(sola.xAmount).toBeUndefined();
  });

  it('option 3: a refusal from Sola offers another try; declining the authorization goes back to the menu', async () => {
    const w = world({ page: achPage(), sola: { xResult: 'D', xError: 'Invalid routing number' }, record: bankRecord });
    await toReviewBank(w); await step(w, 'review', { Digits: '1' }); await step(w, 'method', { Digits: '3' }); await step(w, 'achtype', { Digits: '1' });
    expect((await step(w, 'achok', { Digits: '2' })).body).toContain('To pay by credit or debit card, press 1. To pay from a bank account, press 3.');
    await step(w, 'method', { Digits: '3' }); await step(w, 'achtype', { Digits: '1' }); await step(w, 'achok', { Digits: '1' });
    await step(w, 'achrouting', { Digits: ROUTING });
    const r = (await step(w, 'achaccount', { Digits: ACCOUNT })).body;
    expect(r).toContain("The bank account wasn't accepted (Invalid routing number).");
    expect(r).toContain('To try again or pay another way, press 1');
    expect(await w.deps.rpc('donor_line_fund_take', { p_call: CALL })).toBeNull();   // nothing left held
  });

  it('option 3 isn\'t offered when the page doesn\'t take bank payments', async () => {
    const w = world({ page: fundPage(['OJC']) });
    await toReviewBank(w);
    expect((await step(w, 'review', { Digits: '1' })).body).not.toContain('press 3');
  });
});
