import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, MANAGER_1, OIZER, as, rows, seededDb } from './harness';

// Donor phone line (Shulim, 2026-12-16). Sample data only: made-up keys, numbers and donors.
const TOKEN = '0123456789abcdef0123456789abcdef';
const SID = 'AC' + '0123456789abcdef0123456789abcdef';
const CALL = 'CA' + '2'.repeat(32);
const sql = (db: PGlite, q: string, params: unknown[] = [], user = ADMIN) => as(db, user, tx => tx.query(q, params));
const svc = async (db: PGlite, q: string, params: unknown[] = []) => (await rows<Record<string, any>>(db, 'service_role', q, params))[0];
const STRIPE = 'sk_test_SAMPLEsample0000';
const stripeKeys = (db: PGlite, secret: string | null = STRIPE, connector: string | null = 'StripeConn', user = ADMIN) =>
  sql(db, `select public.save_stripe_keys($1, $2)`, [secret, connector], user);
const save = async (db: PGlite, o: { enabled?: boolean; phone?: string; code?: string | null; max?: number; token?: string | null; stripe?: boolean } = {}, user = ADMIN) => {
  if (o.stripe !== false) await stripeKeys(db, STRIPE, 'StripeConn', user);
  return sql(db, `select public.save_donor_line_settings($1, $2, $3, $4, $5, $6)`,
    [o.enabled ?? true, o.phone ?? '(845) 613-4801', o.code ?? null, o.max ?? 5000, SID, o.token === undefined ? TOKEN : o.token], user);
};
const DONOR = { first_name: 'Sample', last_name: 'Donor', phone: '7185550123', email: 'sample.donor@example.org', street: '100 Sample St', zip: '11219', country: 'USA', address: '100 Sample St, 11219' };

describe('donor phone line', () => {
  let base: PGlite;
  let db: PGlite;
  beforeAll(async () => {
    base = await seededDb();
    await base.query(`update public.org_members set role = 'super_admin' where user_id = $1`, [ADMIN]);
    await as(base, ADMIN, tx => tx.query(`select public.save_payment_settings('ifields_public', 'api_secret', null, true)`));
  });
  beforeEach(async () => { db = await base.clone(); });

  it('only the Super Admin saves it; secrets are encrypted and never shown', async () => {
    await save(db);
    const [raw] = (await db.query<Record<string, any>>(`select * from public.donor_line_settings where org_id = $1`, [OIZER])).rows;
    expect(raw.phone_number).toBe('+18456134801');
    expect(Buffer.from(raw.twilio_token).toString()).not.toContain(TOKEN);
    const [keys] = (await db.query<Record<string, any>>(`select stripe_secret, stripe_pay_connector from public.integration_keys where org_id = $1`, [OIZER])).rows;
    expect(Buffer.from(keys.stripe_secret).toString()).not.toContain(STRIPE);
    expect(keys.stripe_pay_connector).toBe('StripeConn');
    const status = (await rows<{ s: any }>(db, ADMIN, `select public.donor_line_status() s`))[0].s;
    expect(status).toMatchObject({ enabled: true, phone_number: '+18456134801', twilio_token_set: true, twilio_sid_last4: 'cdef',
                                   stripe_key_set: true, stripe_mode: 'test', pay_connector: 'StripeConn' });
    expect(JSON.stringify(status)).not.toContain(TOKEN);
    expect(JSON.stringify(status)).not.toContain(STRIPE);
    // An empty key keeps the one on file.
    await stripeKeys(db, '', null);
    await save(db, { token: '', stripe: false });
    expect(await svc(db, `select public.org_stripe_key($1) k`, [OIZER])).toEqual({ k: STRIPE });
    expect((await svc(db, `select twilio_token from public.donor_line_orgs('+18456134801')`)).twilio_token).toBe(TOKEN);
    await db.query(`update public.org_members set role = 'admin' where user_id = $1`, [ADMIN]);
    await expect(save(db, { stripe: false })).rejects.toThrow(/Only the Super Admin/);
    await expect(stripeKeys(db)).rejects.toThrow(/Only the Super Admin/);
    expect((await rows<{ s: any }>(db, MANAGER_1, `select public.donor_line_status() s`))[0].s).toBeNull();   // fundraisers: nothing
  });

  it("can't be turned on without its keys, and organizations sharing a number need a code", async () => {
    await expect(save(db, { stripe: false })).rejects.toThrow(/first enter the Stripe secret key and the Pay Connector name/);
    await expect(stripeKeys(db, 'pk_test_notasecret')).rejects.toThrow(/isn't a Stripe secret key/);
    await expect(save(db, { token: null })).rejects.toThrow(/To turn the phone line on/);
    await expect(save(db, { phone: '123' })).rejects.toThrow(/US phone number/);
    const other = '00000000-0000-4000-8000-0000000000bb';
    await db.query(`insert into public.organizations (id, name, slug) values ($1, 'Sample Other', 'sample-other')`, [other]);
    await db.query(`insert into public.donor_line_settings (org_id, phone_number, org_code) values ($1, '+18456134801', '22')`, [other]);
    await expect(save(db)).rejects.toThrow(/give yours an organization code/);
    await save(db, { code: '11' });
  });

  it("the function's helpers are for the server only", async () => {
    await save(db);
    for (const user of [ADMIN, 'anon']) {
      await expect(rows(db, user, `select * from public.donor_line_orgs('+18456134801')`)).rejects.toThrow(/permission denied/);
      await expect(rows(db, user, `select public.org_stripe_key($1)`, [OIZER])).rejects.toThrow(/permission denied/);
      await expect(rows(db, user, `select * from public.donor_line_claim($1, $2)`, [OIZER, '00000000-0000-4000-8000-000000000099'])).rejects.toThrow(/permission denied/);
      await expect(rows(db, user, `select public.donor_line_get($1)`, [CALL])).rejects.toThrow(/permission denied/);
    }
    expect((await svc(db, `select pay_connector from public.donor_line_orgs('+18456134801')`)).pay_connector).toBe('StripeConn');
  });

  it('keeps a call\'s answers only for the call, and never moves it to another organization', async () => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{"amount": 36}')`, [CALL, OIZER]);
    expect((await svc(db, `select public.donor_line_get($1) g`, [CALL])).g).toEqual({ org_id: OIZER, caller: '+17185550123', state: { amount: 36 } });
    await svc(db, `select public.donor_line_put($1, '00000000-0000-4000-8000-0000000000bb', null, '{"amount": 1}')`, [CALL]);
    expect((await svc(db, `select public.donor_line_get($1) g`, [CALL])).g.state).toEqual({ amount: 36 });
    await svc(db, `select public.donor_line_end($1)`, [CALL]);
    expect((await svc(db, `select public.donor_line_get($1) g`, [CALL])).g).toBeNull();
  });

  it('a phone gift follows the page\'s rules and is recorded exactly like a web gift, marked as by phone', async () => {
    await save(db, { max: 500 });
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    const begin = (amount: number, recurring: object | null = null) =>
      svc(db, `select public.donor_line_begin($1, $2, '1001', $3, false, $4, '{}', $5) r`, [OIZER, CALL, amount, JSON.stringify(DONOR), recurring && JSON.stringify(recurring)]).then(x => x.r);
    await expect(begin(600)).rejects.toThrow(/By phone, the largest gift is \$500/);
    const g = await begin(36, { frequency: 'monthly' });
    const [t] = (await db.query<Record<string, any>>(`select requested_email, ip, method, kind, recurring_plan from public.gateway_transactions where id = $1`, [g.id])).rows;
    expect(t).toMatchObject({ requested_email: 'Phone donation line', ip: 'phone +17185550123', method: 'card', kind: 'sale' });
    // Claimed once (it can't be sent twice), charged at Stripe, and Stripe's answer recorded by the web page's own function.
    expect(await svc(db, `select * from public.donor_line_claim($1, $2)`, [OIZER, g.id])).toMatchObject({ kind: 'sale', amount: '36.00', recurring: true });
    await expect(svc(db, `select * from public.donor_line_claim($1, $2)`, [OIZER, g.id])).rejects.toThrow(/already sent/);
    const r = (await svc(db, `select public.record_gateway_result($1, $2, $3) r`, [OIZER, g.id,
      JSON.stringify({ xResult: 'A', xRefNum: 'pi_Sample1', xToken: 'stripe:cus_Sample1:pm_SampleCard1', xMaskedCardNumber: 'xxxxxxxxxxxx1111', xCardType: 'Visa', xExp: '1230' })])).r;
    expect(r).toMatchObject({ status: 'approved', ref_num: 'pi_Sample1' });
    const [d] = (await db.query<Record<string, any>>(`select amount, status, source, created_by, card_last4, name from public.donations where id = $1`, [r.donation_id])).rows;
    expect(d).toMatchObject({ amount: '36.00', status: 'completed', source: 'Online', created_by: 'Phone donation line', card_last4: '1111', name: 'Sample Donor' });
    const [rec] = (await db.query<Record<string, any>>(`select frequency, status, payments_made from public.recurring_donations where id = $1`, [r.recurring_id])).rows;
    expect(rec).toMatchObject({ frequency: 'monthly', status: 'active', payments_made: 1 });
    // The kept card is the Stripe customer and payment method, encrypted like any token; the recurring job reads it back.
    const [card] = (await db.query<{ t: string }>(`select extensions.pgp_sym_decrypt(token, public.payment_keys_key()) t from public.donor_cards where id = $1`, [r.card_id])).rows;
    expect(card.t).toBe('stripe:cus_Sample1:pm_SampleCard1');
    // A scheduled payment's Stripe key is the schedule and the payment's number: the same for every retry of it.
    await db.query(`update public.recurring_donations set next_charge = current_date - 1 where id = $1`, [r.recurring_id]);
    const due = await svc(db, `select * from public.claim_recurring_charges(5)`);
    expect(due.card_token).toBe('stripe:cus_Sample1:pm_SampleCard1');
    expect((await svc(db, `select public.stripe_idempotency_key($1, $2) k`, [OIZER, due.id])).k).toBe(`recurring-${r.recurring_id}-2`);
  });

  it('closes an attempt whose card was never entered, but never one already sent', async () => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    const g = (await svc(db, `select public.donor_line_begin($1, $2, '1001', 36, false, $3, '{}', null) r`, [OIZER, CALL, JSON.stringify(DONOR)])).r;
    await svc(db, `select public.donor_line_abandon($1, $2, 'Card not entered (caller-hung-up)')`, [OIZER, g.id]);
    expect((await db.query<Record<string, any>>(`select status, error from public.gateway_transactions where id = $1`, [g.id])).rows[0])
      .toEqual({ status: 'error', error: 'Card not entered (caller-hung-up)' });
    const g2 = (await svc(db, `select public.donor_line_begin($1, $2, '1001', 36, false, $3, '{}', null) r`, [OIZER, CALL, JSON.stringify(DONOR)])).r;
    await svc(db, `select * from public.donor_line_claim($1, $2)`, [OIZER, g2.id]);
    await svc(db, `select public.donor_line_abandon($1, $2, 'x')`, [OIZER, g2.id]);
    expect((await db.query<Record<string, any>>(`select status from public.gateway_transactions where id = $1`, [g2.id])).rows[0].status).toBe('pending');
  });

  it('takes nothing while the line is off', async () => {
    await save(db, { enabled: false });
    await svc(db, `select public.donor_line_put($1, $2, null, '{}')`, [CALL, OIZER]);
    await expect(svc(db, `select public.donor_line_begin($1, $2, '1001', 36, false, $3, '{}', null) r`, [OIZER, CALL, JSON.stringify(DONOR)])).rejects.toThrow(/isn't taking donations/);

  });

  // Charity (DAF) cards by phone (Shulim, 2026-12-17).
  it('holds a charity card encrypted between keypad steps, reads it once, and never in the call\'s answers', async () => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{"amount": 36}')`, [CALL, OIZER]);
    await svc(db, `select public.donor_line_fund_put($1, '{"card": "6599973975864259"}')`, [CALL]);
    await svc(db, `select public.donor_line_fund_put($1, '{"exp": "0329", "cvv": "123"}')`, [CALL]);
    const [raw] = (await db.query<{ f: Uint8Array }>(`select fund_card f from public.donor_line_calls where call_sid = $1`, [CALL])).rows;
    expect(Buffer.from(raw.f).toString()).not.toContain('6599973975864259');
    expect(JSON.stringify((await svc(db, `select public.donor_line_get($1) g`, [CALL])).g)).not.toContain('6599973975864259');
    // The state keeps going without touching the card.
    await svc(db, `select public.donor_line_put($1, $2, null, '{"amount": 50}')`, [CALL, OIZER]);
    expect((await svc(db, `select public.donor_line_fund_take($1) c`, [CALL])).c).toEqual({ card: '6599973975864259', exp: '0329', cvv: '123' });
    expect((await svc(db, `select public.donor_line_fund_take($1) c`, [CALL])).c).toBeNull();   // once
    for (const user of [ADMIN, 'anon']) {
      await expect(rows(db, user, `select public.donor_line_fund_take($1)`, [CALL])).rejects.toThrow(/permission denied/);
      await expect(rows(db, user, `select public.donor_line_fund_put($1, '{}')`, [CALL])).rejects.toThrow(/permission denied/);
    }
  });

  it('a charity card gift follows the funds the organization takes and is recorded like a web one, recurring too', async () => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    const begin = (program: string, recurring: object | null = null) =>
      svc(db, `select public.donor_line_begin_method($1, $2, '1001', 50, false, $3, '{}', $4, 'daf', $5) r`, [OIZER, CALL, JSON.stringify(DONOR), recurring && JSON.stringify(recurring), program]).then(x => x.r);
    await expect(begin('Pledger')).rejects.toThrow(/doesn't take that fund/);
    await sql(db, `select public.save_payment_options(false, '{Pledger,OJC}', null)`);
    await expect(svc(db, `select public.donor_line_begin_method($1, $2, '1001', 50, false, $3, '{}', null, 'ach', null) r`, [OIZER, CALL, JSON.stringify(DONOR)])).rejects.toThrow(/Choose how to pay/);
    const g = await begin('Pledger', { frequency: 'monthly' });
    const [t] = (await db.query<Record<string, any>>(`select method, daf_program, requested_email from public.gateway_transactions where id = $1`, [g.id])).rows;
    expect(t).toEqual({ method: 'daf', daf_program: 'Pledger', requested_email: 'Phone donation line' });
    const claim = await svc(db, `select * from public.claim_gateway_request($1, $2)`, [OIZER, g.id]);
    expect(claim.api_key).toBe('api_secret');   // the organization's Sola key (sample)
    const r = (await svc(db, `select public.record_gateway_result($1, $2, $3) r`, [OIZER, g.id,
      JSON.stringify({ xResult: 'A', xRefNum: 'SOLA77', xToken: 'sola-daf-token-sample', xMaskedCardNumber: '6xxxxxxxxxxx4259', xCardType: 'Pledger' })])).r;
    expect(r).toMatchObject({ status: 'approved' });
    const [d] = (await db.query<Record<string, any>>(`select payment_method, created_by, status from public.donations where id = $1`, [r.donation_id])).rows;
    expect(d).toMatchObject({ created_by: 'Phone donation line', status: 'completed' });
    expect(d.payment_method).toMatch(/Pledger/);
    // Recurring: the fund card's Sola token is kept, and the recurring job bills it through Sola as for the web page.
    const [rec] = (await db.query<Record<string, any>>(`select status from public.recurring_donations where id = $1`, [r.recurring_id])).rows;
    expect(rec.status).toBe('active');
    const [card] = (await db.query<{ m: string; p: string }>(`select method m, daf_program p from public.donor_cards where id = $1`, [r.card_id])).rows;
    expect(card).toEqual({ m: 'daf', p: 'Pledger' });
  });

  // Void and refund through Stripe from FundBase's own actions (Shulim, 2026-12-17).
  const stripeGift = async (recurring: object | null = null) => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    const g = (await svc(db, `select public.donor_line_begin($1, $2, '1001', 50, false, $3, '{}', $4) r`, [OIZER, CALL, JSON.stringify(DONOR), recurring && JSON.stringify(recurring)])).r;
    await svc(db, `select * from public.donor_line_claim($1, $2)`, [OIZER, g.id]);
    return (await svc(db, `select public.record_gateway_result($1, $2, $3) r`, [OIZER, g.id,
      JSON.stringify({ xResult: 'A', xRefNum: 'pi_Sample1', xMaskedCardNumber: 'xxxxxxxxxxxx1111', xCardType: 'Visa', xExp: '1230',
                       ...(recurring ? { xToken: 'stripe:cus_Sample1:pm_SampleCard1' } : {}) })])).r;
  };
  const reversal = (donation: string, kind: 'void' | 'refund', amount: number | null = null) =>
    rows<{ id: string }>(db, ADMIN, `select public.begin_card_reversal($1, $2, $3) id`, [donation, kind, amount]).then(x => x[0].id);
  const donation = async (id: string) => (await db.query<Record<string, any>>(`select status, reversal_reason, reversal_notes from public.donations where id = $1`, [id])).rows[0];

  it('a Stripe gift is refunded in part, then in full, from FundBase: sent to Stripe once, and its notes say Stripe', async () => {
    const r = await stripeGift();
    const id1 = await reversal(r.donation_id, 'refund', 10);
    expect(await svc(db, `select * from public.claim_stripe_reversal($1, $2)`, [OIZER, id1]))
      .toEqual({ kind: 'refund', invoice: expect.any(String), amount: '10.00', original_ref: 'pi_Sample1' });
    // Claimed: it can't be sent again, to Stripe or to Sola.
    expect(await svc(db, `select * from public.claim_stripe_reversal($1, $2)`, [OIZER, id1])).toBeUndefined();
    await expect(svc(db, `select * from public.claim_gateway_request($1, $2)`, [OIZER, id1])).rejects.toThrow(/already sent/);
    const t1 = (await svc(db, `select public.record_stripe_reversal($1, $2, $3) r`, [OIZER, id1, JSON.stringify({ xResult: 'A', xRefNum: 're_Sample1', xAuthAmount: '10.00' })])).r;
    expect(t1).toMatchObject({ status: 'approved', ref_num: 're_Sample1', kind: 'refund' });
    const [part] = (await db.query<Record<string, any>>(`select amount, notes, status from public.donations where refund_of = $1`, [r.donation_id])).rows;
    expect(part).toEqual({ amount: '-10.00', status: 'completed', notes: `Partial refund of ${r.donation_id} · Refunded at Stripe, ref re_Sample1` });
    expect((await donation(r.donation_id)).status).toBe('completed');
    // The rest.
    const id2 = await reversal(r.donation_id, 'refund');
    expect((await svc(db, `select * from public.claim_stripe_reversal($1, $2)`, [OIZER, id2])).amount).toBe('40.00');
    await svc(db, `select public.record_stripe_reversal($1, $2, $3) r`, [OIZER, id2, JSON.stringify({ xResult: 'A', xRefNum: 're_Sample2' })]);
    expect(await donation(r.donation_id)).toMatchObject({ status: 'refunded', reversal_reason: 'Refunded at Stripe, ref re_Sample2' });
  });

  it('a Stripe gift is voided from FundBase; a Stripe refusal changes nothing', async () => {
    const r = await stripeGift();
    const no = await reversal(r.donation_id, 'void');
    await svc(db, `select * from public.claim_stripe_reversal($1, $2)`, [OIZER, no]);
    expect((await svc(db, `select public.record_stripe_reversal($1, $2, $3) r`, [OIZER, no, JSON.stringify({ xResult: 'E', xError: 'Charge pi_Sample1 has already been refunded.' })])).r)
      .toMatchObject({ status: 'error' });
    expect((await donation(r.donation_id)).status).toBe('completed');
    const id = await reversal(r.donation_id, 'void');
    await svc(db, `select * from public.claim_stripe_reversal($1, $2)`, [OIZER, id]);
    await svc(db, `select public.record_stripe_reversal($1, $2, $3) r`, [OIZER, id, JSON.stringify({ xResult: 'A', xRefNum: 're_Sample3' })]);
    expect(await donation(r.donation_id)).toEqual({ status: 'voided', reversal_reason: 'Voided at Stripe', reversal_notes: 'Stripe ref re_Sample3' });
  });

  it('a Sola gift is left to Sola: the Stripe claim passes it by without marking it sent', async () => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    const g = (await svc(db, `select public.donor_line_begin_method($1, $2, '1001', 50, false, $3, '{}', null, 'card', null) r`, [OIZER, CALL, JSON.stringify(DONOR)])).r;
    await svc(db, `select * from public.claim_gateway_request($1, $2)`, [OIZER, g.id]);
    const r = (await svc(db, `select public.record_gateway_result($1, $2, $3) r`, [OIZER, g.id, JSON.stringify({ xResult: 'A', xRefNum: '10049922831' })])).r;
    const id = await reversal(r.donation_id, 'refund');
    expect(await svc(db, `select * from public.claim_stripe_reversal($1, $2)`, [OIZER, id])).toBeUndefined();
    expect((await db.query<Record<string, any>>(`select attempted_at from public.gateway_transactions where id = $1`, [id])).rows[0].attempted_at).toBeNull();
    await expect(svc(db, `select public.record_stripe_reversal($1, $2, '{"xResult":"A"}') r`, [OIZER, id])).rejects.toThrow(/Not a Stripe void or refund/);
    expect((await svc(db, `select * from public.claim_gateway_request($1, $2)`, [OIZER, id])).original_ref).toBe('10049922831');
  });

  it('the Stripe reversal helpers are for the server only', async () => {
    for (const user of [ADMIN, 'anon']) {
      await expect(rows(db, user, `select * from public.claim_stripe_reversal($1, $2)`, [OIZER, '00000000-0000-4000-8000-000000000099'])).rejects.toThrow(/permission denied/);
      await expect(rows(db, user, `select public.record_stripe_reversal($1, $2, '{}')`, [OIZER, '00000000-0000-4000-8000-000000000099'])).rejects.toThrow(/permission denied/);
    }
  });

  it('a cancelled Stripe recurring gift is never billed again', async () => {
    const r = await stripeGift({ frequency: 'monthly' });
    await db.query(`update public.recurring_donations set next_charge = current_date - 1 where id = $1`, [r.recurring_id]);
    await sql(db, `select public.set_recurring_status($1, 'cancel', 'Sample: donor asked')`, [r.recurring_id]);
    expect(await rows(db, 'service_role', `select * from public.claim_recurring_charges(5)`)).toEqual([]);
    const [rec] = (await db.query<Record<string, any>>(`select status, next_charge from public.recurring_donations where id = $1`, [r.recurring_id])).rows;
    expect(rec).toEqual({ status: 'cancelled', next_charge: null });
  });
});
