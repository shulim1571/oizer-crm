import { readFileSync } from 'node:fs';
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
    expect(d).toMatchObject({ amount: '36.00', status: 'completed', source: 'Phone', created_by: 'Phone donation line', card_last4: '1111', name: 'Sample Donor' });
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

  // Round 3 (Shulim, 2026-12-27): charity card prefixes and bank accounts by phone.
  it('every organization starts with the standard charity card prefixes; the Super Admin changes them, admins see them', async () => {
    const list = () => rows<Record<string, any>>(db, ADMIN, `select prefix, program from public.charity_card_prefixes_list()`);
    expect(await list()).toEqual([{ prefix: '659999', program: 'Donors Fund' }, { prefix: '8628', program: 'Matbia' }, { prefix: '6900', program: 'OJC' }, { prefix: '659997', program: 'Pledger' }]);
    const id = (await rows<{ id: string }>(db, ADMIN, `select public.save_charity_card_prefix(null, ' 8123 ', 'Matbia') id`))[0].id;
    expect(await list()).toContainEqual({ prefix: '8123', program: 'Matbia' });
    await sql(db, `select public.save_charity_card_prefix($1, '81234', 'Matbia')`, [id]);
    expect((await list()).map(r => r.prefix)).toContain('81234');
    for (const [p, why] of [['4111', /Visa, Mastercard/], ['5105', /Visa, Mastercard/], ['2221', /Visa, Mastercard/], ['3711', /Visa, Mastercard/], ['6011', /Visa, Mastercard/],
                            ['6445', /Visa, Mastercard/], ['690', /4 to 6 digits/], ['6900123', /4 to 6 digits/], ['6900', /already on the list/]] as const) {
      await expect(sql(db, `select public.save_charity_card_prefix(null, $1, 'OJC')`, [p])).rejects.toThrow(why);
    }
    await expect(sql(db, `select public.save_charity_card_prefix(null, '7001', 'Fidelity')`)).rejects.toThrow(/Choose OJC, Pledger, Matbia or Donors Fund/);
    await sql(db, `select public.delete_charity_card_prefix($1)`, [id]);
    expect((await list()).map(r => r.prefix)).not.toContain('81234');
    // The phone line's copy, longest first; server only.
    expect((await rows<Record<string, any>>(db, 'service_role', `select * from public.donor_line_prefixes($1)`, [OIZER])).map(r => r.prefix)).toEqual(['659997', '659999', '6900', '8628']);
    await expect(rows(db, ADMIN, `select * from public.donor_line_prefixes($1)`, [OIZER])).rejects.toThrow(/permission denied/);
    await expect(rows(db, ADMIN, `select * from public.charity_card_prefixes`)).rejects.toThrow(/permission denied/);
    // Admins see; only the Super Admin changes; fundraisers don't see.
    await db.query(`update public.org_members set role = 'admin' where user_id = $1`, [ADMIN]);
    expect(await list()).toHaveLength(4);
    await expect(sql(db, `select public.save_charity_card_prefix(null, '8123', 'Matbia')`)).rejects.toThrow(/Only the Super Admin/);
    await expect(sql(db, `select public.delete_charity_card_prefix(gen_random_uuid())`)).rejects.toThrow(/Only the Super Admin/);
    await expect(rows(db, MANAGER_1, `select * from public.charity_card_prefixes_list()`)).rejects.toThrow();
  });

  it('a new organization gets the standard prefixes too', async () => {
    const other = '00000000-0000-4000-8000-0000000000cc';
    await db.query(`insert into public.organizations (id, name, slug) values ($1, 'Sample New Org', 'sample-new-org')`, [other]);
    expect((await rows<Record<string, any>>(db, 'service_role', `select * from public.donor_line_prefixes($1)`, [other])).length).toBe(4);
  });

  const achGift = async (email: string | null = 'sample.donor@example.org') => {
    await save(db);
    await sql(db, `select public.save_payment_options(true, '{}', null)`);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    return (await svc(db, `select public.donor_line_begin_ach($1, $2, '1001', 50, false, $3, '{}', 'Checking') r`,
      [OIZER, CALL, JSON.stringify({ ...DONOR, email })])).r;
  };
  const started = async (g: any, state = 'verifying') => {
    await svc(db, `select * from public.donor_line_claim($1, $2)`, [OIZER, g.id]);
    return (await svc(db, `select public.donor_line_ach_started($1, $2, $3, $4) r`, [OIZER, g.id,
      JSON.stringify({ xResult: 'A', xRefNum: 'pi_SampleAch1', xAuthAmount: '50.00', xMaskedAccountNumber: 'xxxxx6789', xCardType: 'STRIPE TEST BANK' }), state])).r;
  };
  const gw = async (id: string) => (await db.query<Record<string, any>>(`select status, method, stripe_ach, settlement, ach_consent, requested_email, return_reason from public.gateway_transactions where id = $1`, [id])).rows[0];
  const dn = async (id: string) => (await db.query<Record<string, any>>(`select status, notes, reversal_reason, campaign_id from public.donations where id = $1`, [id])).rows[0];

  it('a phone bank gift: the page must take bank payments, an email is needed, and the caller\'s agreement is kept', async () => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    await expect(svc(db, `select public.donor_line_begin_ach($1, $2, '1001', 50, false, $3, '{}', 'Checking')`, [OIZER, CALL, JSON.stringify(DONOR)]))
      .rejects.toThrow(/doesn't take bank payments/);
    await expect(achGift(null)).rejects.toThrow(/needs an email address/);
    await expect(svc(db, `select public.donor_line_begin_ach($1, $2, '1001', 50, false, $3, '{}', 'Brokerage')`, [OIZER, CALL, JSON.stringify(DONOR)]))
      .rejects.toThrow(/Choose checking or savings/);
    const g = await achGift();
    const t = await gw(g.id);
    expect(t).toMatchObject({ method: 'ach', status: 'pending', requested_email: 'Phone donation line' });
    expect(t.ach_consent).toMatchObject({ by: 'donor by phone', caller: '+17185550123', account_type: 'Checking', name: 'Sample Donor', last4: null, processor: 'Stripe' });
    expect(t.ach_consent.wording).toMatch(/I authorize .* to debit my bank account/);
    expect((await svc(db, `select public.donor_line_ach_wording($1) w`, [OIZER])).w).toBe(t.ach_consent.wording);
  });

  it('waits as pending until the donor confirms the micro-deposits, then counts, then settles', async () => {
    const g = await achGift();
    const r = await started(g);
    expect(r).toMatchObject({ status: 'approved', ref_num: 'pi_SampleAch1', stripe_ach: 'verifying', settlement: 'pending' });
    expect((await gw(g.id)).ach_consent.last4).toBe('6789');
    expect(await dn(r.donation_id)).toMatchObject({ status: 'pending' });
    expect((await dn(r.donation_id)).notes).toContain('Waiting for the donor to confirm the bank account');
    expect(await rows(db, 'service_role', `select id, ref_num, stripe_ach from public.stripe_ach_due(10)`)).toEqual([{ id: g.id, ref_num: 'pi_SampleAch1', stripe_ach: 'verifying' }]);
    expect((await svc(db, `select public.record_stripe_ach($1, $2, 'verifying') s`, [OIZER, g.id])).s).toBe('verifying');
    expect((await svc(db, `select public.record_stripe_ach($1, $2, 'processing') s`, [OIZER, g.id])).s).toBe('processing');
    const d = await dn(r.donation_id);
    expect(d.status).toBe('completed');
    expect(d.notes).not.toContain('Waiting for the donor');
    expect(d.notes).toContain('Bank account confirmed');
    expect((await svc(db, `select public.record_stripe_ach($1, $2, 'succeeded') s`, [OIZER, g.id])).s).toBe('done');
    expect(await gw(g.id)).toMatchObject({ stripe_ach: 'done', settlement: 'settled' });
    expect(await rows(db, 'service_role', `select * from public.stripe_ach_due(10)`)).toEqual([]);
  });

  it('never confirmed: the gift is marked failed and nothing was taken; returned after the debit: on the Task Sheet', async () => {
    let g = await achGift();
    let r = await started(g);
    await svc(db, `select public.record_stripe_ach($1, $2, 'failed', 'Microdeposit verification timed out.')`, [OIZER, g.id]);
    expect(await dn(r.donation_id)).toMatchObject({ status: 'failed', reversal_reason: 'Bank account never confirmed' });
    expect(await gw(g.id)).toMatchObject({ stripe_ach: 'done', settlement: null, return_reason: 'Microdeposit verification timed out.' });

    await db.query(`delete from public.donor_line_calls`);
    g = await achGift();
    r = await started(g, 'processing');
    expect((await dn(r.donation_id)).status).toBe('completed');   // already verified: counts now, like a Sola debit
    await svc(db, `select public.record_stripe_ach($1, $2, 'failed', 'Insufficient funds')`, [OIZER, g.id]);
    expect(await dn(r.donation_id)).toMatchObject({ status: 'returned', reversal_reason: 'Bank returned the ACH debit' });
    expect(await gw(g.id)).toMatchObject({ settlement: 'returned', return_reason: 'Insufficient funds' });
    const [task] = (await db.query<Record<string, any>>(`select task_type, summary from public.task_items where task_key = $1`, [`ach_returned:${r.donation_id}`])).rows;
    expect(task.task_type).toBe('ach_returned');
    expect(task.summary).toContain('Insufficient funds');
  });

  it('a campaign closed while the donor confirms: the gift lands unattributed', async () => {
    const g = await achGift();
    const r = await started(g);
    await db.query(`update public.campaigns set status = 'closed' where org_id = $1 and id = '1001'`, [OIZER]);
    await svc(db, `select public.record_stripe_ach($1, $2, 'processing')`, [OIZER, g.id]);
    expect(await dn(r.donation_id)).toMatchObject({ status: 'completed', campaign_id: null });
  });

  it('the bank helpers are for the server only, and only take phone bank gifts', async () => {
    for (const user of [ADMIN, 'anon']) {
      await expect(rows(db, user, `select public.donor_line_ach_wording($1)`, [OIZER])).rejects.toThrow(/permission denied/);
      await expect(rows(db, user, `select * from public.stripe_ach_due(5)`)).rejects.toThrow(/permission denied/);
      await expect(rows(db, user, `select public.record_stripe_ach($1, gen_random_uuid(), 'failed')`, [OIZER])).rejects.toThrow(/permission denied/);
      await expect(rows(db, user, `select public.donor_line_ach_started($1, gen_random_uuid(), '{}', 'verifying')`, [OIZER])).rejects.toThrow(/permission denied/);
    }
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    const card = (await svc(db, `select public.donor_line_begin($1, $2, '1001', 36, false, $3, '{}', null) r`, [OIZER, CALL, JSON.stringify(DONOR)])).r;
    await expect(svc(db, `select public.donor_line_ach_started($1, $2, '{"xResult":"A"}', 'verifying')`, [OIZER, card.id])).rejects.toThrow(/Not a phone bank payment/);
  });

  // Option 3 to Sola (Shulim, 2026-12-28): keyed in, one time or recurring, no email.
  const bankGift = async (recurring: object | null = null, donor: object = DONOR) => {
    await save(db);
    await sql(db, `select public.save_payment_options(true, '{}', null)`);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    return (await svc(db, `select public.donor_line_begin_bank($1, $2, '1001', 50, false, $3, '{}', $4, 'Checking', '6789') r`,
      [OIZER, CALL, JSON.stringify(donor), recurring && JSON.stringify(recurring)])).r;
  };

  it('a phone bank gift to Sola: no email needed, the caller\'s agreement kept with the account\'s last four, recorded like a web bank gift', async () => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550123', '{}')`, [CALL, OIZER]);
    await expect(svc(db, `select public.donor_line_begin_bank($1, $2, '1001', 50, false, $3, '{}', null, 'Checking', '6789')`, [OIZER, CALL, JSON.stringify(DONOR)]))
      .rejects.toThrow(/doesn't take bank payments/);
    const { email: _skip, ...noEmail } = DONOR;
    const g = await bankGift(null, noEmail);
    await expect(svc(db, `select public.donor_line_begin_bank($1, $2, '1001', 50, false, $3, '{}', null, 'Brokerage', '6789')`, [OIZER, CALL, JSON.stringify(noEmail)]))
      .rejects.toThrow(/Choose checking or savings/);
    await expect(svc(db, `select public.donor_line_begin_bank($1, $2, '1001', 50, false, $3, '{}', null, 'Checking', '12')`, [OIZER, CALL, JSON.stringify(noEmail)]))
      .rejects.toThrow(/Enter the account number/);
    const [t] = (await db.query<Record<string, any>>(`select method, kind, requested_email, ach_consent from public.gateway_transactions where id = $1`, [g.id])).rows;
    expect(t).toMatchObject({ method: 'ach', kind: 'sale', requested_email: 'Phone donation line' });
    expect(t.ach_consent).toMatchObject({ by: 'donor by phone', caller: '+17185550123', account_type: 'Checking', last4: '6789', name: 'Sample Donor', processor: 'Sola' });
    expect(t.ach_consent.wording).toMatch(/I authorize .* to debit my bank account/);
    // The organization's Sola key, then Sola's answer recorded by the web page's own function.
    expect((await svc(db, `select * from public.claim_gateway_request($1, $2)`, [OIZER, g.id])).api_key).toBe('api_secret');
    const r = (await svc(db, `select public.record_gateway_result($1, $2, $3) r`, [OIZER, g.id,
      JSON.stringify({ xResult: 'A', xRefNum: 'SOLA88', xMaskedAccountNumber: 'xxxxxxxx6789' })])).r;
    expect(r).toMatchObject({ status: 'approved', settlement: 'pending', stripe_ach: null });
    const [d] = (await db.query<Record<string, any>>(`select status, payment_method, created_by, amount from public.donations where id = $1`, [r.donation_id])).rows;
    expect(d).toMatchObject({ status: 'completed', payment_method: 'ACH', created_by: 'Phone donation line', amount: '50.00' });
  });

  it('a recurring phone bank gift keeps Sola\'s token, and the recurring job bills it through Sola like a web bank gift', async () => {
    const g = await bankGift({ frequency: 'monthly' });
    await svc(db, `select * from public.claim_gateway_request($1, $2)`, [OIZER, g.id]);
    const r = (await svc(db, `select public.record_gateway_result($1, $2, $3) r`, [OIZER, g.id,
      JSON.stringify({ xResult: 'A', xRefNum: 'SOLA89', xMaskedAccountNumber: 'xxxxxxxx6789', xToken: 'sola-bank-token-sample' })])).r;
    const [card] = (await db.query<Record<string, any>>(`select method, extensions.pgp_sym_decrypt(token, public.payment_keys_key()) t from public.donor_cards where id = $1`, [r.card_id])).rows;
    expect(card).toEqual({ method: 'ach', t: 'sola-bank-token-sample' });
    await db.query(`update public.recurring_donations set next_charge = current_date - 1 where id = $1`, [r.recurring_id]);
    const due = await svc(db, `select * from public.claim_recurring_charges(5)`);
    expect(due).toMatchObject({ method: 'ach', card_token: 'sola-bank-token-sample', api_key: 'api_secret' });
  });

  it('the Sola bank helper is for the server only', async () => {
    for (const user of [ADMIN, 'anon']) {
      await expect(rows(db, user, `select public.donor_line_begin_bank($1, $2, '1001', 50, false, '{}', '{}', null, 'Checking', '6789')`, [OIZER, CALL]))
        .rejects.toThrow(/permission denied/);
    }
  });

  // The campaign balance line's transfer to the donation line (Shulim, 2026-12-28).
  it('gives the balance line the donation number only while the donor phone line is on, and never the number called', async () => {
    const number = (to: string) => svc(db, `select public.phone_donation_number($1, $2) n`, [OIZER, to]).then(x => x.n);
    expect(await number('+18456134272')).toBeNull();                       // no donor phone line yet
    await save(db);
    expect(await number('+18456134272')).toBe('+18456134801');
    expect(await number('(845) 613-4801')).toBeNull();                      // that is the donation line itself
    await save(db, { enabled: false });
    expect(await number('+18456134272')).toBeNull();
    for (const user of [ADMIN, 'anon']) {
      await expect(rows(db, user, `select public.phone_donation_number($1, '+18456134272')`, [OIZER])).rejects.toThrow(/permission denied/);
    }
  });

  // Streamlined line (Moshe Henig's request, approved by Shulim, 2026-12-28): campaign, amount, method; the caller's
  // number is the donor's phone; a receipt afterwards, with the name and email said then.
  const quick = async (caller: string | null, method = 'card', program: string | null = null) => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, $3, '{}')`, [CALL, OIZER, caller]);
    return (await svc(db, `select public.donor_line_begin_quick($1, $2, '1001', 36, $3, $4) r`, [OIZER, CALL, method, program])).r;
  };
  const approve = async (id: string) => {
    await svc(db, `select * from public.donor_line_claim($1, $2)`, [OIZER, id]);
    return (await svc(db, `select public.record_gateway_result($1, $2, '{"xResult":"A","xRefNum":"pi_SampleQ1","xMaskedCardNumber":"xxxxxxxxxxxx1111","xCardType":"Visa"}') r`, [OIZER, id])).r;
  };
  const gift = async (id: string) => (await db.query<Record<string, any>>(`select name, email, donor_id, phone from public.donations where id = $1`, [id])).rows[0];

  it('a quick gift from an unknown caller keeps their number: no name asked, a phone-only donor, named on the receipt', async () => {
    const g = await quick('+17185550199');
    expect(g).toMatchObject({ kind: 'sale', total: 36, donor_known: false });
    const [t] = (await db.query<Record<string, any>>(`select requested_email, card_name, donor_id, donor_info, recurring_plan, method from public.gateway_transactions where id = $1`, [g.id])).rows;
    expect(t).toEqual({ requested_email: 'Phone donation line', card_name: 'Phone donor', donor_id: null, donor_info: { phone: '7185550199', country: 'USA' }, recurring_plan: null, method: 'card' });
    const r = await approve(g.id);
    const d = await gift(r.donation_id);
    expect(d.name).toBe('Phone donor');
    const [donor] = (await db.query<Record<string, any>>(`select first_name, last_name, phone, email, display_name from public.donors where id = $1`, [d.donor_id])).rows;
    expect(donor).toEqual({ first_name: null, last_name: null, phone: '7185550199', email: null, display_name: '(no name)' });
    // The receipt: the name and email said after the gift go on it, fill the donor's blanks, and the receipt is requested.
    expect((await svc(db, `select public.donor_line_receipt($1, $2, 'Sample', 'Caller', 'Sample.Caller@Example.org') e`, [OIZER, g.id])).e).toBe('sample.caller@example.org');
    expect(await gift(r.donation_id)).toMatchObject({ name: 'Sample Caller', email: 'sample.caller@example.org', donor_id: d.donor_id });
    expect((await db.query<Record<string, any>>(`select first_name, last_name, email from public.donors where id = $1`, [d.donor_id])).rows[0])
      .toEqual({ first_name: 'Sample', last_name: 'Caller', email: 'sample.caller@example.org' });
    const [task] = (await db.query<Record<string, any>>(`select task_type from public.task_items where task_key = $1`, [`receipt_requested:${r.donation_id}`])).rows;
    expect(task.task_type).toBe('receipt_requested');
  });

  it('a caller already on file is the gift\'s donor, and a receipt never replaces their details', async () => {
    await db.query(`insert into public.donors (org_id, id, first_name, last_name, phone, email) values ($1, 'dq1', 'Known', 'Donor', '(718) 555-0123', 'known@example.org')`, [OIZER]);
    const g = await quick('+17185550123');
    expect(g.donor_known).toBe(true);
    const [t] = (await db.query<Record<string, any>>(`select card_name, donor_id, email from public.gateway_transactions where id = $1`, [g.id])).rows;
    expect(t).toEqual({ card_name: 'Known Donor', donor_id: 'dq1', email: 'known@example.org' });
    const r = await approve(g.id);
    expect(await gift(r.donation_id)).toMatchObject({ name: 'Known Donor', donor_id: 'dq1' });
    await svc(db, `select public.donor_line_receipt($1, $2, 'Other', 'Name', 'other@example.org')`, [OIZER, g.id]);
    expect((await db.query<Record<string, any>>(`select first_name, last_name, email from public.donors where id = 'dq1'`)).rows[0])
      .toEqual({ first_name: 'Known', last_name: 'Donor', email: 'known@example.org' });
  });

  it('a hidden caller ID: no donor until the receipt, then one found or added by the email', async () => {
    const g = await quick(null);
    const [t] = (await db.query<Record<string, any>>(`select donor_info, card_name from public.gateway_transactions where id = $1`, [g.id])).rows;
    expect(t).toEqual({ donor_info: null, card_name: 'Phone donor' });
    const r = await approve(g.id);
    expect((await gift(r.donation_id)).donor_id).toBeNull();
    await svc(db, `select public.donor_line_receipt($1, $2, 'Hidden', 'Caller', 'hidden@example.org')`, [OIZER, g.id]);
    const d = await gift(r.donation_id);
    expect(d.donor_id).toBeTruthy();
    expect((await db.query<Record<string, any>>(`select first_name, email from public.donors where id = $1`, [d.donor_id])).rows[0]).toEqual({ first_name: 'Hidden', email: 'hidden@example.org' });
  });

  it('quick gifts keep the page\'s rules and only card or charity card; the receipt checks what it\'s given', async () => {
    await expect(quick('+17185550199', 'ach')).rejects.toThrow(/Choose how to pay/);
    await expect(quick('+17185550199', 'daf', 'Pledger')).rejects.toThrow(/doesn't take that fund/);
    const g = await quick('+17185550199');
    await expect(svc(db, `select public.donor_line_receipt($1, $2, 'Sample', 'Caller', 'sample@example.org')`, [OIZER, g.id])).rejects.toThrow(/Gift not found/);   // not approved yet
    await approve(g.id);
    await expect(svc(db, `select public.donor_line_receipt($1, $2, 'Sample', 'Caller', 'not-an-email')`, [OIZER, g.id])).rejects.toThrow(/Check the email address/);
    await expect(svc(db, `select public.donor_line_receipt($1, $2, ' ', 'Caller', 'sample@example.org')`, [OIZER, g.id])).rejects.toThrow(/first and last name/);
    for (const user of [ADMIN, 'anon']) {
      await expect(rows(db, user, `select public.donor_line_begin_quick($1, $2, '1001', 36, 'card', null)`, [OIZER, CALL])).rejects.toThrow(/permission denied/);
      await expect(rows(db, user, `select public.donor_line_receipt($1, $2, 'A', 'B', 'a@example.org')`, [OIZER, g.id])).rejects.toThrow(/permission denied/);
    }
  });

  // AppSheet campaign ids (Moshe Henig, 2026-12-27): a caller keys 1005 for a campaign stored as AS-1005.
  const campaigns = async () => {
    await db.query(`insert into public.campaigns (org_id, id, internal_name, status, deleted_at) values
      ($1, '1005', 'Deleted test', 'active', now()), ($1, 'AS-1005', 'Sample AppSheet 1005', 'active', null),
      ($1, '1006', 'Sample numeric 1006', 'active', null), ($1, 'AS-1006', 'Sample AppSheet 1006', 'active', null),
      ($1, 'AS-1007', 'Sample AppSheet 1007', 'active', null), ($1, 'as-1008', 'Sample lower case 1008', 'active', null),
      ($1, '1009', 'Sample closed 1009', 'closed', null), ($1, 'AS-1009', 'Sample AppSheet 1009', 'active', null),
      ($1, 'AS-1010', 'Sample archived 1010', 'archived', null)`, [OIZER]);
  };
  const resolve = async (digits: string, any = false) => (await svc(db, `select public.phone_campaign_id($1, $2, $3) id`, [OIZER, digits, any])).id;

  it('finds the campaign for a number keyed in: exact id first, else AS-<number>, never a deleted one', async () => {
    await campaigns();
    expect(await resolve('1006')).toBe('1006');            // an active exact match wins over AS-1006
    expect(await resolve('1005')).toBe('AS-1005');         // the deleted test campaign 1005 is skipped
    expect(await resolve('1007')).toBe('AS-1007');         // no campaign 1007: AS-1007
    expect(await resolve('1008')).toBe('as-1008');         // any letter case
    expect(await resolve('1009')).toBe('AS-1009');         // donation line: active only, so the closed 1009 is skipped
    expect(await resolve('1009', true)).toBe('1009');      // balance line: any status, as before
    expect(await resolve('1010')).toBeNull();              // archived: not for donations
    expect(await resolve('1010', true)).toBe('AS-1010');
    expect(await resolve('9999')).toBeNull();
    expect(await resolve('AS-1005')).toBeNull();           // digits only
    for (const user of [ADMIN, 'anon']) await expect(rows(db, user, `select public.phone_campaign_id($1, '1005')`, [OIZER])).rejects.toThrow(/permission denied/);
  });

  it('records a phone gift keyed as 1005 on AS-1005, never on the deleted 1005', async () => {
    await campaigns();
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550199', '{}')`, [CALL, OIZER]);
    const g = (await svc(db, `select public.donor_line_begin_quick($1, $2, '1005', 36, 'card', null) r`, [OIZER, CALL])).r;
    expect(g.campaign).toBe('AS-1005');
    expect((await db.query<{ c: string }>(`select campaign_id c from public.gateway_transactions where id = $1`, [g.id])).rows[0].c).toBe('AS-1005');
    await svc(db, `select * from public.donor_line_claim($1, $2)`, [OIZER, g.id]);
    const r = (await svc(db, `select public.record_gateway_result($1, $2, '{"xResult":"A","xRefNum":"pi_SampleAS1"}') r`, [OIZER, g.id])).r;
    expect((await db.query<{ c: string }>(`select campaign_id c from public.donations where id = $1`, [r.donation_id])).rows[0].c).toBe('AS-1005');
    // The stored id itself works too, and a number for no active campaign is refused.
    expect((await svc(db, `select public.donor_line_begin_quick($1, $2, 'AS-1007', 36, 'card', null) r`, [OIZER, CALL])).r.campaign).toBe('AS-1007');
    await expect(svc(db, `select public.donor_line_begin_quick($1, $2, '1010', 36, 'card', null)`, [OIZER, CALL])).rejects.toThrow(/isn't taking donations/);
  });

  // Phone gifts' source (Moshe Henig, 2026-12-27): "Phone donation", with the online payment page's fees.
  const creditCardFee = () => db.query(`update public.payment_methods set fee_type = 'percent', fee_percent = 3, fee_flat = 0 where org_id = $1 and lower(name) = 'credit card'`, [OIZER]);
  const phoneGift = async (amount = 36) => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550199', '{}')`, [CALL, OIZER]);
    const g = (await svc(db, `select public.donor_line_begin_quick($1, $2, '1001', $3, 'card', null) r`, [OIZER, CALL, amount])).r;
    await svc(db, `select * from public.donor_line_claim($1, $2)`, [OIZER, g.id]);
    return (await svc(db, `select public.record_gateway_result($1, $2, '{"xResult":"A","xRefNum":"pi_SampleSrc1"}') r`, [OIZER, g.id])).r;
  };
  const pageGift = async (amount = 36) => {
    const g = (await svc(db, `select public.begin_public_payment($1, '1001', $2, false, $3, '{}', '203.0.113.7', null, 'card', null, null) r`,
      [OIZER, amount, JSON.stringify({ first_name: 'Sample', last_name: 'Online', phone: '7185550144' })])).r;
    await svc(db, `select * from public.claim_gateway_request($1, $2)`, [OIZER, g.id]);
    return (await svc(db, `select public.record_gateway_result($1, $2, '{"xResult":"A","xRefNum":"SOLA-SRC-1"}') r`, [OIZER, g.id])).r;
  };
  const sourced = async (id: string) => (await db.query<Record<string, any>>(`select source, fee, net_donation, amount, created_by from public.donations where id = $1`, [id])).rows[0];

  it('records a phone-line gift with the "Phone donation" source and the online payment page\'s fee', async () => {
    await creditCardFee();
    const phone = await sourced((await phoneGift(36)).donation_id);
    const page = await sourced((await pageGift(36)).donation_id);
    expect(phone).toMatchObject({ source: 'Phone', created_by: 'Phone donation line', amount: '36.00' });
    expect(page.source).toBe('Online');
    expect(Number(phone.fee)).toBeGreaterThan(0);
    expect([phone.fee, phone.net_donation]).toEqual([page.fee, page.net_donation]);   // identical to the online page's
    expect((await svc(db, `select public.fee_processor('Phone', null, 'pi_SampleSrc1') p`)).p).toBe('sola');   // the online page's processor rule
    // Shown and reported as "Phone donation", in the Phone category.
    expect((await db.query<{ name: string }>(`select name from public.sources where org_id = $1 and id = 'Phone'`, [OIZER])).rows[0].name).toBe('Phone donation');
    const [line] = (await db.query<Record<string, any>>(`select source_tag, source_category from public.source_lines where org_id = $1 and source = 'Phone'`, [OIZER])).rows;
    expect(line).toEqual({ source_tag: 'Phone donation', source_category: 'Phone' });
  });

  it('moves phone-line gifts already recorded to "Phone donation" without touching their fees or any online page gift', async () => {
    await creditCardFee();
    // As recorded before this change: the phone line's gifts came in as Online.
    await db.query(`insert into public.donations (org_id, id, campaign_id, type, status, amount, payment_method, source, created_by, gateway_id) values
      ($1, 'ph-done', '1001', 'Payment', 'completed', 100, 'Credit Card', 'Online', 'Phone donation line', 'pi_SampleOld1'),
      ($1, 'ph-fail', '1001', 'Payment', 'failed', 50, 'Credit Card', 'Online', 'Phone donation line', 'pi_SampleOld2'),
      ($1, 'ph-void', '1001', 'Payment', 'completed', 70, 'Credit Card', 'Online', 'Phone donation line', 'pi_SampleOld3'),
      ($1, 'web-1', '1001', 'Payment', 'completed', 100, 'Credit Card', 'Online', 'Online payment page', 'SOLA-OLD-1')`, [OIZER]);
    await db.query(`update public.donations set status = 'voided' where id = 'ph-void'`);
    await db.query(`select public.refund_part($1, 'ph-done', 10, current_date, 'Sample part refund', 'Credit Card')`, [OIZER]);
    const before = (await db.query<Record<string, any>>(`select id, fee, net_donation, status from public.donations where id in ('ph-done', 'ph-fail', 'ph-void', 'web-1') or refund_of = 'ph-done' order by id`)).rows;
    // The migration again (it's safe to run twice).
    await db.exec(readFileSync('supabase/migrations/20261222011800_phone_donation_source.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20261222011800_phone_donation_source.sql', 'utf8'));
    const after = (await db.query<Record<string, any>>(`select id, fee, net_donation, status from public.donations where id in ('ph-done', 'ph-fail', 'ph-void', 'web-1') or refund_of = 'ph-done' order by id`)).rows;
    expect(after).toEqual(before);   // fees, nets and statuses exactly as they were
    const src = Object.fromEntries((await db.query<{ id: string; source: string; refund_of: string | null }>(
      `select id, source, refund_of from public.donations where id in ('ph-done', 'ph-fail', 'ph-void', 'web-1') or refund_of = 'ph-done'`)).rows
      .map(r => [r.refund_of ? 'refund' : r.id, r.source]));
    expect(src).toEqual({ 'ph-done': 'Phone', 'ph-fail': 'Phone', 'ph-void': 'Phone', refund: 'Phone', 'web-1': 'Online' });
  });

  it('every organization has the "Phone donation" source, new ones too', async () => {
    const other = '00000000-0000-4000-8000-0000000000dd';
    await db.query(`insert into public.organizations (id, name, slug) values ($1, 'Sample Source Org', 'sample-source-org')`, [other]);
    expect((await db.query<{ name: string }>(`select name from public.sources where org_id = $1 and id = 'Phone'`, [other])).rows[0].name).toBe('Phone donation');
  });

  // The Twilio <Pay> fee (Shulim, 2026-12-27): $0.15 (per organization) on a phone card gift, on top of the card fee.
  const cardGift = async (amount = 36, result = '{"xResult":"A","xRefNum":"pi_SamplePay1"}') => {
    await save(db);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550199', '{}')`, [CALL, OIZER]);
    const g = (await svc(db, `select public.donor_line_begin_quick($1, $2, '1001', $3, 'card', null) r`, [OIZER, CALL, amount])).r;
    await svc(db, `select * from public.donor_line_claim($1, $2)`, [OIZER, g.id]);
    return { g, r: (await svc(db, `select public.donor_line_record_card($1, $2, $3) r`, [OIZER, g.id, result])).r };
  };
  const feeOf = async (id: string) => (await db.query<Record<string, any>>(`select fee, net_donation, amount, notes, status from public.donations where id = $1`, [id])).rows[0];

  it('adds the Twilio Pay fee ($0.15) to a phone card gift, on top of the online card fee, once', async () => {
    await creditCardFee();
    const { g, r } = await cardGift(36);
    const phone = await feeOf(r.donation_id);
    const web = await feeOf((await pageGift(36)).donation_id);
    expect(Number(web.fee)).toBeGreaterThan(0);
    expect(Number(phone.fee)).toBeCloseTo(Number(web.fee) + 0.15, 2);
    expect(phone.fee).toBe((Number(web.fee) + 0.15).toFixed(2));                     // exact to the cent
    expect(phone.net_donation).toBe((36 - Number(phone.fee)).toFixed(2));
    expect(phone.notes).toContain('Includes the $0.15 Twilio Pay fee');
    expect(web.notes ?? '').not.toContain('Twilio');
    // Recorded again (a resend): the fee isn't added twice.
    await svc(db, `select public.donor_line_record_card($1, $2, '{"xResult":"A","xRefNum":"pi_SamplePay1"}')`, [OIZER, g.id]);
    expect((await feeOf(r.donation_id)).fee).toBe(phone.fee);
  });

  it('adds nothing to a declined card, a phone charity card gift or a web gift, and only takes phone card gifts', async () => {
    await creditCardFee();
    const declined = (await cardGift(36, '{"xResult":"D","xError":"Declined","xRefNum":"pi_SamplePay2"}')).r;
    expect(declined.status).toBe('declined');
    expect(((await feeOf(declined.donation_id))?.notes ?? '')).not.toContain('Twilio');
    // A charity card: Sola, no <Pay>, the plain record and the fund's own fee.
    await db.query(`delete from public.donor_line_calls`);
    await sql(db, `select public.save_payment_options(false, '{Pledger}', null)`);
    await svc(db, `select public.donor_line_put($1, $2, '+17185550199', '{}')`, [CALL, OIZER]);
    const daf = (await svc(db, `select public.donor_line_begin_quick($1, $2, '1001', 36, 'daf', 'Pledger') r`, [OIZER, CALL])).r;
    await svc(db, `select * from public.claim_gateway_request($1, $2)`, [OIZER, daf.id]);
    await expect(svc(db, `select public.donor_line_record_card($1, $2, '{"xResult":"A"}')`, [OIZER, daf.id])).rejects.toThrow(/Not a phone card gift/);
    const dafGift = (await svc(db, `select public.record_gateway_result($1, $2, '{"xResult":"A","xRefNum":"SOLA-PAY-1"}') r`, [OIZER, daf.id])).r;
    const d = await db.query<Record<string, any>>(`select fee, notes, source, payment_method, campaign_id, amount, donary_id, gateway_id from public.donations where id = $1`, [dafGift.donation_id]);
    const row = d.rows[0];
    expect(row.notes ?? '').not.toContain('Twilio');
    const expected = (await svc(db, `select public.calculate_fee($1, $2, $3, $4, public.fee_processor($5, $6, $7)) f`,
      [OIZER, row.campaign_id, row.payment_method, row.amount, row.source, row.donary_id, row.gateway_id])).f;
    expect(Number(row.fee)).toBe(Number(expected ?? 0));
    // A web gift can't be recorded through it.
    const web = (await svc(db, `select public.begin_public_payment($1, '1001', 36, false, $2, '{}', '203.0.113.8', null, 'card', null, null) r`,
      [OIZER, JSON.stringify({ first_name: 'Sample', last_name: 'Web', phone: '7185550145' })])).r;
    await expect(svc(db, `select public.donor_line_record_card($1, $2, '{"xResult":"A"}')`, [OIZER, web.id])).rejects.toThrow(/Not a phone card gift/);
  });

  it('the Twilio Pay fee is the organization\'s own: shown to admins, changed by the Super Admin, 0 turns it off', async () => {
    await creditCardFee();
    expect((await rows<{ f: string }>(db, ADMIN, `select public.donor_line_pay_fee() f`))[0].f).toBe('0.15');
    await sql(db, `select public.save_donor_line_pay_fee(0.25)`);
    const web = await feeOf((await pageGift(40)).donation_id);
    const a = await feeOf((await cardGift(40, '{"xResult":"A","xRefNum":"pi_SamplePay3"}')).r.donation_id);
    expect(a.fee).toBe((Number(web.fee) + 0.25).toFixed(2));
    await sql(db, `select public.save_donor_line_pay_fee(0)`);
    await db.query(`delete from public.donor_line_calls`);
    const b = await feeOf((await cardGift(40, '{"xResult":"A","xRefNum":"pi_SamplePay4"}')).r.donation_id);
    expect(b.fee).toBe(web.fee);
    expect(b.notes ?? '').not.toContain('Twilio');
    await expect(sql(db, `select public.save_donor_line_pay_fee(9)`)).rejects.toThrow(/between \$0.00 and \$5.00/);
    await db.query(`update public.org_members set role = 'admin' where user_id = $1`, [ADMIN]);
    await expect(sql(db, `select public.save_donor_line_pay_fee(0.15)`)).rejects.toThrow(/Super Admin/);
    expect((await rows<{ f: string | null }>(db, MANAGER_1, `select public.donor_line_pay_fee() f`))[0].f).toBeNull();
    for (const user of [ADMIN, 'anon']) await expect(rows(db, user, `select public.donor_line_record_card($1, gen_random_uuid(), '{}')`, [OIZER])).rejects.toThrow(/permission denied/);
  });
});
