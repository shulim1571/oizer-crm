import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emailFromSpeech, handle, parseAmount, twilioSignature, type Deps } from './donorLine.ts';

// Donor phone line (Shulim, 2026-12-16; streamlined at Moshe Henig's request, approved by Shulim, 2026-12-28).
// Sample data only: made-up organization, numbers, names and tokens.
const BASE = 'https://sample.supabase.co/functions/v1/donate-line';
const ORG = '00000000-0000-4000-8000-000000000001';
const TOKEN = '0123456789abcdef0123456789abcdef';
const CALL = 'CA' + '1'.repeat(32);
const TO = '+18456134801';
const FROM = '+17185550123';
const VOICE = '<Say voice="Polly.Matthew-Neural">';

const nodeSig = (url: string, form: URLSearchParams, token: string) =>
  createHmac('sha1', token).update(url + [...form.keys()].sort().map(k => k + form.get(k)).join('')).digest('base64');

// The standard charity card prefixes every organization starts with (sample copy of the seeded list).
const STANDARD = [{ prefix: '659997', program: 'Pledger' }, { prefix: '659999', program: 'Donors Fund' }, { prefix: '6900', program: 'OJC' }, { prefix: '8628', program: 'Matbia' }];
interface World { deps: Deps; calls: { name: string; args: any }[]; fetches: { url: string; init: any }[]; state: Record<string, any> }
function world(o: { orgs?: any[]; page?: any; stripe?: { status: number; body: any }; sola?: any; record?: (a: any) => any; begin?: (a: any) => any;
                    prefixes?: any[]; receiptFails?: boolean; ids?: Record<string, string | null> } = {}): World {
  const calls: World['calls'] = []; const fetches: World['fetches'] = [];
  const state: Record<string, any> = {};
  const fund: Record<string, any> = {};
  const page = o.page ?? { payments: { ready: true, daf: [], ach: true }, campaign: { name: 'Sample Wedding Fund' }, teams: [{ id: '1001A', name: 'Sample Team' }],
    page: { allow_other: true, presets: [36, 72], min: 5, cover_fee: true, custom_fields: [{ name: 'Dedication', type: 'text', required: true }] } };
  const orgs = o.orgs ?? [{ org_id: ORG, org_name: 'Sample Org', org_code: null, enabled: true, twilio_token: TOKEN, pay_connector: 'StripeConn', max_amount: 5000 }];
  const rpc = async (name: string, args: any) => {
    calls.push({ name, args });
    switch (name) {
      case 'donor_line_orgs': return args.p_to === TO ? orgs : [];
      case 'donor_line_get': return state[args.p_call] ?? null;
      case 'donor_line_put': state[args.p_call] = { org_id: args.p_org, caller: args.p_caller, state: JSON.parse(JSON.stringify(args.p_state)) }; return null;
      case 'donor_line_end': delete state[args.p_call]; return null;
      case 'public_give_page': return args.p_campaign === '1001' || args.p_campaign === 'AS-1005' ? page : null;
      // The campaign the digits mean (the database: active, exact id, else AS-<digits>, never deleted).
      case 'phone_campaign_id': return o.ids && args.p_digits in o.ids ? o.ids[args.p_digits] : args.p_digits === '1001' ? '1001' : null;
      case 'donor_line_begin_quick': return o.begin ? o.begin(args) : { id: 'gw-1', token: 'pub-1', total: 37.6, kind: 'sale', donor_known: false };
      case 'donor_line_fund_put': fund[args.p_call] = { ...(fund[args.p_call] ?? {}), ...args.p_part }; return null;
      case 'donor_line_fund_take': { const v = fund[args.p_call] ?? null; delete fund[args.p_call]; return v; }
      case 'donor_line_prefixes': return o.prefixes ?? STANDARD;
      case 'claim_gateway_request': return [{ kind: 'sale', invoice: 'INV-2', amount: 50, api_key: 'sample_sola_key', campaign_label: 'Sample Wedding Fund - 1001' }];
      case 'donor_line_claim': return [{ kind: 'sale', invoice: 'INV-1', amount: 37.6, campaign_label: 'Sample Wedding Fund - 1001', recurring: false }];
      case 'org_stripe_key': return 'sk_test_SAMPLEsample0000';
      // A phone card gift is recorded by donor_line_record_card (record_gateway_result plus the Twilio Pay fee).
      case 'record_gateway_result':
      case 'donor_line_record_card': return o.record ? o.record(args) : { status: args.p_result.xResult === 'A' ? 'approved' : 'declined', amount: 37.6, masked_card: 'xxxxxxxxxxxx1111', ref_num: 'R123' };
      case 'donor_line_receipt': if (o.receiptFails) throw new Error('boom'); return args.p_email;
      case 'donor_line_abandon': return null;
    }
    throw new Error(`unexpected rpc ${name}`);
  };
  const fetchFn = (async (url: string, init: any) => {
    fetches.push({ url, init });
    if (url === 'https://x1.cardknox.com/gatewayjson') return new Response(JSON.stringify(o.sola ?? { xResult: 'A', xRefNum: 'SOLA77', xMaskedCardNumber: '6xxxxxxxxxxx5678', xCardType: 'Pledger' }), { status: 200 });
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
  return { ...r, raw: r.body, body: r.body.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') };
}
/** Start, campaign 1001, $50: the whole flow before paying. */
async function toPay(w: World, amount = '50') {
  await step(w, null); await step(w, 'campaign', { Digits: '1001' });
  return step(w, 'amount', { Digits: amount });
}
const fundPage = (daf: string[]) => ({ payments: { ready: true, daf, ach: true }, campaign: { name: 'Sample Wedding Fund' }, teams: [],
  page: { allow_other: true, presets: [], cover_fee: true, custom_fields: [] } });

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
    const w = world({ orgs: [{ org_id: ORG, org_name: 'Sample Org', org_code: null, enabled: false, twilio_token: TOKEN, pay_connector: 'StripeConn', max_amount: 5000 }] });
    expect((await step(w, null)).body).toContain('<Reject/>');
  });

  it('asks for the organization code when organizations share the number', async () => {
    const other = { org_id: '00000000-0000-4000-8000-000000000002', org_name: 'Other Sample', org_code: '22', enabled: true, twilio_token: TOKEN, pay_connector: 'C', max_amount: 5000 };
    const w = world({ orgs: [{ org_id: ORG, org_name: 'Sample Org', org_code: '11', enabled: true, twilio_token: TOKEN, pay_connector: 'StripeConn', max_amount: 5000 }, other] });
    expect((await step(w, null)).body).toContain("Enter the organization's code");
    expect((await step(w, 'org', { Digits: '22' })).body).toContain('Thank you for calling the Other Sample donation line.');
  });

  it('takes a gift in four steps: campaign, amount, card; the caller\'s number is the donor\'s phone; no other questions before paying', async () => {
    const w = world();
    const hello = (await step(w, null)).body;
    expect(hello).toContain('Thank you for calling the Sample Org donation line.');
    expect(hello).toContain('Please enter the campaign number, then press pound.');
    const amount = (await step(w, 'campaign', { Digits: '1001' })).body;
    expect(amount).toContain('Campaign 1 0 0 1, Sample Wedding Fund.');
    expect(amount).toContain('Enter the amount in dollars');
    // The page has teams, a fee and a required question; none of them is asked by phone.
    expect(amount).not.toMatch(/team|fee/i);
    const pay = (await step(w, 'amount', { Digits: '36*5' })).body;
    // No charity cards on this page: straight to the card (no menu, no review, no name or phone questions).
    expect(pay).toContain('$36.50. Your card will be charged $37.60.');
    expect(pay).toMatch(/<Pay paymentConnector="StripeConn" chargeAmount="0" tokenType="payment-method"[^>]*action="donate-line\?step=paid">/);
    expect(pay).not.toMatch(/press 3|press 4|recurring|monthly|first name|ZIP|confirm and enter/i);
    expect(w.calls.find(c => c.name === 'donor_line_begin_quick')!.args).toEqual({ p_org: ORG, p_call: CALL, p_campaign: '1001', p_amount: 36.5, p_method: 'card', p_program: null });
    expect(w.state[CALL].caller).toBe(FROM);   // the caller ID, kept with the call for the database to match the donor

    const done = (await step(w, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' })).body;
    expect(done).toContain('Thank you. Your gift of $37.60 went through on your card ending in 1 1 1 1. Your confirmation number is R 1 2 3.');
    expect(done).toContain('Would you like a receipt for this donation? Press 1 for yes, or press 2 for no.');
    // One time: charged now, no Stripe customer, no card kept.
    const pi = Object.fromEntries(w.fetches.find(f => f.url.endsWith('/payment_intents'))!.init.body);
    expect(pi).toMatchObject({ amount: '3760', currency: 'usd', payment_method: 'pm_SampleCard1', confirm: 'true', 'allowed_payment_method_types[]': 'card' });
    expect(pi.customer).toBeUndefined();
    expect(pi.setup_future_usage).toBeUndefined();
    expect(w.calls.find(c => c.name === 'donor_line_record_card')!.args.p_result).not.toHaveProperty('xToken');
    // The card through <Pay> is recorded with the Twilio Pay fee (donor_line_record_card), never the plain way.
    expect(w.calls.some(c => c.name === 'record_gateway_result')).toBe(false);
  });

  it('after the gift, 2 or no answer thanks the caller and hangs up; the gift is already saved', async () => {
    for (const answer of ['2', '']) {
      const w = world();
      await toPay(w); await step(w, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' });
      const r = await step(w, 'receipt', { Digits: answer });
      expect(r.body).toContain('Thank you for your gift. Goodbye.');
      expect(r.body).toContain('<Hangup/>');
      expect(w.calls.some(c => c.name === 'donor_line_receipt')).toBe(false);
      expect(w.state[CALL]).toBeUndefined();
    }
  });

  it('after the gift, 1 asks for the name and email, each read back, saves them on the gift and requests the receipt', async () => {
    const w = world();
    await toPay(w); await step(w, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' });
    expect((await step(w, 'receipt', { Digits: '1' })).body).toContain('Please say your first name.');
    expect((await step(w, 'heard', { SpeechResult: 'avraham.' })).body).toContain("We heard: Avraham. If that's right, press 1. To say it again, press 2.");
    expect((await step(w, 'confirm', { Digits: '2' })).body).toContain('Please say your first name.');   // say it again
    await step(w, 'heard', { SpeechResult: 'avraham' });
    expect((await step(w, 'confirm', { Digits: '1' })).body).toContain('Please say your last name.');
    await step(w, 'heard', { SpeechResult: 'cohen' });
    expect((await step(w, 'confirm', { Digits: '1' })).body).toContain('Please say your email address.');
    expect((await step(w, 'heard', { SpeechResult: 'not an email' })).body).toContain("That didn't sound like an email address.");
    expect((await step(w, 'heard', { SpeechResult: 'avraham dot cohen at example dot org' })).body).toContain('We heard: a v r a h a m dot c o h e n at example dot o r g.');
    const done = (await step(w, 'confirm', { Digits: '1' })).body;
    expect(done).toContain('Thank you, Avraham. Your receipt will be emailed to a v r a h a m dot c o h e n at example dot o r g. Goodbye.');
    expect(w.calls.find(c => c.name === 'donor_line_receipt')!.args).toEqual({ p_org: ORG, p_id: 'gw-1', p_first: 'Avraham', p_last: 'Cohen', p_email: 'avraham.cohen@example.org' });
    expect(w.state[CALL]).toBeUndefined();   // the call's answers are gone
  });

  it('the receipt never risks the gift: nothing heard three times, or a failed save, ends politely', async () => {
    let w = world();
    await toPay(w); await step(w, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' }); await step(w, 'receipt', { Digits: '1' });
    await step(w, 'heard', {}); await step(w, 'heard', {});
    expect((await step(w, 'heard', {})).body).toContain('Your gift is saved; please call the office for your receipt. Goodbye.');
    w = world({ receiptFails: true });
    await toPay(w); await step(w, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' }); await step(w, 'receipt', { Digits: '1' });
    let last = '';
    for (const said of ['sample', 'donor', 'sample at example dot org']) { await step(w, 'heard', { SpeechResult: said }); last = (await step(w, 'confirm', { Digits: '1' })).body; }
    expect(last).toContain("We couldn't save that right now. Your gift is saved; please call the office for your receipt. Goodbye.");
    expect(w.state[CALL]).toBeUndefined();
  });

  it('offers exactly two ways to pay: card, or charity card when the page takes any', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger', 'Donors Fund']) });
    const menu = (await toPay(w)).body;
    expect(menu).toContain('$50.00. To pay by credit or debit card, press 1. To pay with a charity card, press 2.');
    expect(menu).not.toMatch(/press 3|press 4|bank account|not sure/i);
    expect((await step(w, 'method', { Digits: '3' })).body).toContain("That isn't one of the choices.");
    expect((await step(w, 'method', { Digits: '1' })).body).toContain('<Pay ');
  });

  it('a charity card is found from its prefix and sent to Sola with the caller\'s number', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger', 'Donors Fund']) });
    await toPay(w);
    expect((await step(w, 'method', { Digits: '2' })).body).toContain('Enter your charity card number');
    expect((await step(w, 'dafnum', { Digits: '6599973975864259' })).body).toContain("Enter the Pledger card's expiry date");
    expect((await step(w, 'fundexp', { Digits: '1330' })).body).toContain("That isn't an expiry date");
    expect((await step(w, 'fundexp', { Digits: '0329' })).body).toContain("Enter the Pledger card's CVV");
    const done = (await step(w, 'fundcvv', { Digits: '1234' })).body;
    expect(done).toContain('Your gift of $37.60 went through on your Pledger card ending in 1 1 1 1.');   // as the (mock) record reports it
    expect(done).toContain('Would you like a receipt for this donation?');
    expect(w.calls.find(c => c.name === 'donor_line_begin_quick')!.args).toMatchObject({ p_method: 'daf', p_program: 'Pledger', p_amount: 50 });
    const sola = JSON.parse(w.fetches.find(f => f.url === 'https://x1.cardknox.com/gatewayjson')!.init.body);
    expect(sola).toMatchObject({ xKey: 'sample_sola_key', xCommand: 'grant:Recommendation', xCardNum: '6599973975864259', xExp: '0329', xCVV: '1234',
      xAmount: '50.00', xInvoice: 'INV-2', xBillPhone: '7185550123' });
    expect(sola.xBillFirstName).toBeUndefined();
    // The card's parts went to the encrypted holder, never into the call's answers.
    expect(w.calls.filter(c => c.name === 'donor_line_fund_put').map(c => Object.keys(c.args.p_part))).toEqual([['card'], ['exp'], ['cvv']]);
    expect(JSON.stringify(w.calls.filter(c => c.name === 'donor_line_put').map(c => c.args.p_state))).not.toContain('6599973975864259');
    expect(w.fetches.some(f => f.url.includes('stripe.com'))).toBe(false);
    // A charity card isn't a Twilio <Pay> transaction: recorded the plain way, no Twilio Pay fee.
    expect(w.calls.some(c => c.name === 'record_gateway_result')).toBe(true);
    expect(w.calls.some(c => c.name === 'donor_line_record_card')).toBe(false);
  });

  it('turns away a payment card keyed in as a charity card, and asks which card when its prefix doesn\'t say', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger', 'Matbia', 'Donors Fund']) });
    await toPay(w); await step(w, 'method', { Digits: '2' });
    expect((await step(w, 'dafnum', { Digits: '4111111111111111' })).body).toContain("That's a Visa card number, not a charity card. To pay by credit or debit card, press 1.");
    expect(w.calls.some(c => c.name === 'donor_line_fund_put')).toBe(false);
    await step(w, 'method', { Digits: '2' });
    expect((await step(w, 'dafnum', { Digits: '6599121234567890' })).body).toContain('Which charity card is it? For Pledger, press 1. For Donors Fund, press 2.');
    expect((await step(w, 'fund', { Digits: '2' })).body).toContain('Enter the Donors Fund CVV (3 digits).');
  });

  it('asks each fund for what it needs: Donors Fund has no expiry and a 3-digit CVV', async () => {
    const w = world({ page: fundPage(['Donors Fund']) });
    await toPay(w);
    expect((await step(w, 'method', { Digits: '2' })).body).toContain('Enter your Donors Fund card number');
    expect((await step(w, 'dafnum', { Digits: '6599992999456587' })).body).toContain('Enter the Donors Fund CVV (3 digits).');
    expect((await step(w, 'fundcvv', { Digits: '1234' })).body).toContain('Enter the Donors Fund CVV (3 digits).');
    await step(w, 'fundcvv', { Digits: '123' });
    const sola = JSON.parse(w.fetches.find(f => f.url === 'https://x1.cardknox.com/gatewayjson')!.init.body);
    expect(sola).toMatchObject({ xCardNum: '6599992999456587', xCVV: '123' });
    expect(sola.xExp).toBeUndefined();
  });

  it('reads out the friendly fund message when Sola refuses, and offers another try', async () => {
    const w = world({ page: fundPage(['OJC', 'Pledger']), sola: { xResult: 'E', xErrorCode: '01298', xError: 'Invalid Account Setup' } });
    await toPay(w); await step(w, 'method', { Digits: '2' });
    await step(w, 'dafnum', { Digits: '6900664467242419' });
    const r = (await step(w, 'fundexp', { Digits: '0329' })).body;
    expect(r).toContain("OJC cards can't be used by phone right now. Please choose another way to pay, or contact the organization.");
    expect(r).toContain('To try again or pay another way, press 1');
    expect((await step(w, 'again', { Digits: '1' })).body).toContain('To pay by credit or debit card, press 1');
  });

  it('presets, and the line\'s largest gift and the page\'s smallest', async () => {
    let w = world({ page: { payments: { ready: true }, campaign: { name: 'Sample Wedding Fund' }, teams: [], page: { allow_other: false, presets: [36, 72], cover_fee: false, custom_fields: [] } } });
    await step(w, null);
    expect((await step(w, 'campaign', { Digits: '1001' })).body).toContain('For $36.00, press 1. For $72.00, press 2.');
    expect((await step(w, 'amount', { Digits: '2' })).body).toContain('$72.00. Your card will be charged');
    w = world();
    await step(w, null); await step(w, 'campaign', { Digits: '1001' });
    expect((await step(w, 'amount', { Digits: '9000' })).body).toContain('By phone, the largest gift is $5000.00');
    expect((await step(w, 'amount', { Digits: '2' })).body).toContain('The smallest gift is $5.00');
    expect((await step(w, 'campaign', { Digits: '999' })).body).toContain("That campaign isn't taking donations by phone.");
  });

  it('reads out the page\'s own refusal, and closes an attempt whose card was never entered', async () => {
    let w = world({ begin: () => { throw new Error('Too many attempts from this connection. Please try again later'); } });
    expect((await toPay(w)).body).toContain("Sorry, we can't take this gift: Too many attempts from this connection. Please try again later. Goodbye.");
    w = world();
    w.state[CALL] = { org_id: ORG, state: { org: ORG, campaign: '1001', amount: 36, gateway: { id: 'gw-1', total: 36, kind: 'sale' }, pay_tries: 1 } };
    const r = await step(w, 'paid', { Result: 'too-many-failed-attempts' });
    expect(r.body).toContain("We couldn't take that card");
    expect(r.body).toContain('To try another card, press 1');
    expect(w.calls.find(c => c.name === 'donor_line_abandon')!.args).toMatchObject({ p_org: ORG, p_id: 'gw-1' });
    expect(w.calls.some(c => c.name === 'donor_line_claim')).toBe(false);
  });

  it('records a decline, and never records a charge whose answer it didn\'t get', async () => {
    const declined = world({ stripe: { status: 402, body: { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.', payment_intent: { id: 'pi_Declined' } } } } });
    declined.state[CALL] = { org_id: ORG, state: { org: ORG, campaign: '1001', amount: 36, gateway: { id: 'gw-1', total: 36, kind: 'sale', token: 'pub-1' }, pay_tries: 1 } };
    expect((await step(declined, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' })).body).toContain('The card was declined');
    expect(declined.calls.find(c => c.name === 'donor_line_record_card')!.args.p_result).toEqual({ xResult: 'D', xError: 'Your card was declined.', xErrorCode: 'card_declined', xRefNum: 'pi_Declined' });
    const silent = world({ stripe: { status: 500, body: 'Server error' } });
    silent.state[CALL] = { org_id: ORG, state: { org: ORG, campaign: '1001', amount: 36, gateway: { id: 'gw-1', total: 36, kind: 'sale' }, pay_tries: 1 } };
    expect((await step(silent, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' })).body).toContain("Please don't give again yet");
    expect(silent.calls.some(c => c.name === 'donor_line_record_card' || c.name === 'record_gateway_result')).toBe(false);
  });

  it('speaks in one male voice everywhere, <Pay>\'s own prompts included', async () => {
    const w = world({ page: fundPage(['OJC']) });
    const replies = [(await step(w, null)).raw, (await step(w, 'campaign', { Digits: '1001' })).raw, (await step(w, 'amount', { Digits: '50' })).raw,
                     (await step(w, 'method', { Digits: '1' })).raw, (await step(w, 'paid', { Result: 'success', PaymentToken: 'pm_SampleCard1' })).raw,
                     (await step(w, 'receipt', { Digits: '1' })).raw];
    for (const xml of replies) {
      const says = xml.match(/<Say[^>]*>/g) ?? [];
      expect(says.length).toBeGreaterThan(0);
      for (const tag of says) expect(tag).toBe(VOICE);
    }
    const pay = replies[3];
    for (const p of ['payment-card-number', 'expiration-date', 'security-code', 'payment-processing']) expect(pay).toContain(`<Prompt for="${p}">${VOICE}`);
    expect(pay).toContain(`<Prompt for="payment-card-number" errorType="timeout">${VOICE}`);
    expect(pay).toContain(`<Prompt for="security-code" errorType="timeout invalid-security-code">${VOICE}`);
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
    expect(lib).not.toMatch(/PaymentCardNumber|SecurityCode|ExpirationDate|BankAccountNumber|BankRoutingNumber/);   // never read
    expect(lib).not.toMatch(/vault|enigma/i);
    // Sola is only for charity cards: its one request is grant:Recommendation; credit cards go to Stripe through <Pay>.
    expect(lib.match(/xCommand: '[^']+'/g)).toEqual(["xCommand: 'grant:Recommendation'"]);
    expect(lib).not.toMatch(/'cc:|check:/);
    // No bare <Say>: the only one written is say()'s, with the voice.
    expect(lib.match(/`<Say/g)).toEqual(['`<Say']);
    expect(lib).toContain('`<Say voice="${VOICE}">');
    expect(lib).not.toMatch(/\+1\d{10}/);   // no phone numbers in the code
  });

  // AppSheet campaign ids (Moshe Henig, 2026-12-27): the caller keys 1005 for a campaign stored as AS-1005.
  it('the caller keys only the number; a campaign stored as AS-<number> is found and the gift is recorded on it', async () => {
    const w = world({ ids: { '1005': 'AS-1005' } });
    await step(w, null);
    const r = (await step(w, 'campaign', { Digits: '1005' })).body;
    expect(w.calls.find(c => c.name === 'phone_campaign_id')!.args).toEqual({ p_org: ORG, p_digits: '1005' });   // active campaigns only
    expect(w.calls.filter(c => c.name === 'public_give_page').map(c => c.args.p_campaign)).toEqual(['AS-1005']);
    expect(r).toContain('Campaign 1 0 0 5, Sample Wedding Fund.');
    expect(r).not.toContain('A S');
    expect(w.state[CALL].state.campaign).toBe('AS-1005');
    await step(w, 'amount', { Digits: '50' });
    expect(w.calls.find(c => c.name === 'donor_line_begin_quick')!.args).toMatchObject({ p_campaign: 'AS-1005', p_amount: 50 });
  });

  it('a number that means no active campaign (none, or only a deleted one) isn\'t taking donations', async () => {
    const w = world({ ids: { '1005': null } });
    await step(w, null);
    expect((await step(w, 'campaign', { Digits: '1005' })).body).toContain("That campaign isn't taking donations by phone.");
    expect(w.calls.some(c => c.name === 'public_give_page')).toBe(false);
  });
});
