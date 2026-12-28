import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, MANAGER_1, OIZER, as, rows, seededDb } from './harness';

// Payment page bank gifts by amount (Shulim, 2026-12-28): up to $650 Sola, from $651 instant bank login through Stripe
// when the organization has both Stripe keys. Sample keys, donors and ids only.
const SK = 'sk_test_SAMPLEsample0000';
const PK = 'pk_test_SAMPLEsample0000';
const sql = (db: PGlite, q: string, params: unknown[] = [], user = ADMIN) => as(db, user, tx => tx.query(q, params));
const svc = async (db: PGlite, q: string, params: unknown[] = []) => (await rows<Record<string, any>>(db, 'service_role', q, params))[0];
const DONOR = { first_name: 'Sample', last_name: 'Donor', phone: '7185550123', email: 'sample.donor@example.org', zip: '11219', country: 'USA' };
const page = async (db: PGlite) => (await rows<{ p: any }>(db, 'anon', `select public.public_give_page($1, '1001') p`, [OIZER]))[0].p;
const begin = (db: PGlite, amount = 700, o: { donor?: object; recurring?: object | null; agreed?: boolean } = {}) =>
  svc(db, `select public.begin_public_stripe_bank($1, '1001', $2, false, $3, '{}', '203.0.113.9', $4, $5) r`,
    [OIZER, amount, JSON.stringify(o.donor ?? DONOR), o.recurring ? JSON.stringify(o.recurring) : null, o.agreed ?? true]).then(x => x.r);
const gw = async (db: PGlite, id: string) => (await db.query<Record<string, any>>(
  `select status, method, kind, stripe_intent, stripe_ach, settlement, ach_consent, ref_num, invoice, attempted_at from public.gateway_transactions where id = $1`, [id])).rows[0];

describe('payment page: instant bank login through Stripe', () => {
  let base: PGlite;
  let db: PGlite;
  beforeAll(async () => {
    base = await seededDb();
    await base.query(`update public.org_members set role = 'super_admin' where user_id = $1`, [ADMIN]);
    await as(base, ADMIN, tx => tx.query(`select public.save_payment_settings('ifields_public', 'api_secret', null, true)`));
  });
  beforeEach(async () => { db = await base.clone(); });
  const ready = async () => {
    await sql(db, `select public.save_payment_options(true, '{}', null)`);
    await sql(db, `select public.save_stripe_web_keys($1, $2)`, [SK, PK]);
  };

  it('keeps the Stripe keys per organization: the secret encrypted and never shown, the publishable key shown; Super Admin only', async () => {
    await sql(db, `select public.save_stripe_web_keys($1, $2)`, [SK, PK]);
    const [raw] = (await db.query<Record<string, any>>(`select stripe_secret, stripe_publishable from public.integration_keys where org_id = $1`, [OIZER])).rows;
    expect(Buffer.from(raw.stripe_secret).toString()).not.toContain(SK);
    expect(raw.stripe_publishable).toBe(PK);
    const status = (await rows<{ s: any }>(db, ADMIN, `select public.stripe_web_status() s`))[0].s;
    expect(status).toEqual({ secret_set: true, mode: 'test', publishable: PK, bank_min: 651 });
    expect(JSON.stringify(status)).not.toContain(SK);
    // Empty secret keeps the one on file; null publishable keeps it; empty publishable turns it off.
    await sql(db, `select public.save_stripe_web_keys('', null)`);
    expect((await svc(db, `select public.org_stripe_key($1) k`, [OIZER])).k).toBe(SK);
    expect((await rows<{ s: any }>(db, ADMIN, `select public.stripe_web_status() s`))[0].s.publishable).toBe(PK);
    await sql(db, `select public.save_stripe_web_keys(null, '')`);
    expect((await rows<{ s: any }>(db, ADMIN, `select public.stripe_web_status() s`))[0].s.publishable).toBeNull();
    await expect(sql(db, `select public.save_stripe_web_keys(null, 'sk_test_SAMPLEsample0000')`)).rejects.toThrow(/publishable key/);
    await expect(sql(db, `select public.save_stripe_web_keys(null, 'pk_live_SAMPLEsample0000')`)).rejects.toThrow(/same Stripe mode/);
    await db.query(`update public.org_members set role = 'admin' where user_id = $1`, [ADMIN]);
    await expect(sql(db, `select public.save_stripe_web_keys(null, $1)`, [PK])).rejects.toThrow(/Super Admin/);
    expect((await rows<{ s: any }>(db, MANAGER_1, `select public.stripe_web_status() s`))[0].s).toBeNull();
  });

  it('the page learns only the publishable key and the amount, and only with both keys and bank payments on', async () => {
    expect((await page(db)).payments).toMatchObject({ stripe_bank: null, stripe_bank_min: 651 });
    await sql(db, `select public.save_stripe_web_keys(null, $1)`, [PK]);                 // no secret key yet
    await sql(db, `select public.save_payment_options(true, '{}', null)`);
    expect((await page(db)).payments.stripe_bank).toBeNull();
    await sql(db, `select public.save_stripe_web_keys($1, null)`, [SK]);
    const p = await page(db);
    expect(p.payments).toMatchObject({ ach: true, stripe_bank: PK, stripe_bank_min: 651 });
    expect(JSON.stringify(p)).not.toContain(SK);
    await sql(db, `select public.save_payment_options(false, '{}', null)`);              // bank payments off: Sola only, so nothing
    expect((await page(db)).payments.stripe_bank).toBeNull();
  });

  it('starts only from $651, with both keys, the donor\'s agreement and an email; the agreement is kept with the gift', async () => {
    await sql(db, `select public.save_payment_options(true, '{}', null)`);
    await expect(begin(db)).rejects.toThrow(/isn't available on this page/);
    await sql(db, `select public.save_stripe_web_keys($1, $2)`, [SK, PK]);
    await expect(begin(db, 650)).rejects.toThrow(/\$651\.00, or more/);
    await expect(begin(db, 700, { agreed: false })).rejects.toThrow(/agree to the ACH authorization/);
    const { email: _skip, ...noEmail } = DONOR;
    await expect(begin(db, 700, { donor: noEmail })).rejects.toThrow(/email/);
    const g = await begin(db, 651);
    expect(g).toMatchObject({ kind: 'sale', total: 651 });
    expect(g.invoice).toBeTruthy();
    const t = await gw(db, g.id);
    expect(t).toMatchObject({ method: 'ach', status: 'pending', stripe_intent: null });
    expect(t.ach_consent).toMatchObject({ by: 'donor', ip: '203.0.113.9', processor: 'Stripe', name: 'Sample Donor', last4: null });
    expect(t.ach_consent.wording).toMatch(/I authorize .* to debit my bank account/);
  });

  it('records a finished login like a bank gift and tracks the debit until it settles', async () => {
    await ready();
    const g = await begin(db);
    await svc(db, `select public.stripe_bank_intent($1, $2, 'pi_SampleW1')`, [OIZER, g.id]);
    await expect(svc(db, `select public.stripe_bank_intent($1, $2, 'pi_Other')`, [OIZER, g.id])).rejects.toThrow(/can't take a Stripe intent/);
    expect(await svc(db, `select * from public.stripe_bank_claim($1, $2)`, [OIZER, g.id])).toMatchObject({ kind: 'sale', amount: '700.00', stripe_intent: 'pi_SampleW1', recurring: false, status: 'pending' });
    const r = (await svc(db, `select public.record_stripe_bank($1, $2, $3, 'processing', 'Savings') r`, [OIZER, g.id,
      JSON.stringify({ xResult: 'A', xRefNum: 'pi_SampleW1', xAuthAmount: '700.00', xMaskedAccountNumber: 'xxxxxxxx6789', xCardType: 'STRIPE TEST BANK' })])).r;
    expect(r).toMatchObject({ status: 'approved', ref_num: 'pi_SampleW1', stripe_ach: 'processing', settlement: 'pending' });
    expect((await gw(db, g.id)).ach_consent).toMatchObject({ last4: '6789', account_type: 'Savings', mandate: 'Stripe online mandate on pi_SampleW1' });
    const [d] = (await db.query<Record<string, any>>(`select status, payment_method, amount from public.donations where id = $1`, [r.donation_id])).rows;
    expect(d).toEqual({ status: 'completed', payment_method: 'ACH', amount: '700.00' });
    // Recorded once: finishing again changes nothing.
    expect((await svc(db, `select public.record_stripe_bank($1, $2, '{"xResult":"D"}', null) r`, [OIZER, g.id])).r.status).toBe('approved');
    // The hourly job's tracking, as for the phone line's Stripe debits.
    expect((await rows<Record<string, any>>(db, 'service_role', `select id from public.stripe_ach_due(10)`)).map(x => x.id)).toEqual([g.id]);
    await svc(db, `select public.record_stripe_ach($1, $2, 'succeeded')`, [OIZER, g.id]);
    expect(await gw(db, g.id)).toMatchObject({ stripe_ach: 'done', settlement: 'settled' });
  });

  it('a recurring gift keeps the account at Stripe for the recurring job, whose debits are tracked too; one starting later is only saved', async () => {
    await ready();
    const g = await begin(db, 700, { recurring: { frequency: 'monthly' } });
    await svc(db, `select public.stripe_bank_intent($1, $2, 'pi_SampleW2')`, [OIZER, g.id]);
    const r = (await svc(db, `select public.record_stripe_bank($1, $2, $3, 'processing', 'Checking') r`, [OIZER, g.id,
      JSON.stringify({ xResult: 'A', xRefNum: 'pi_SampleW2', xMaskedAccountNumber: 'xxxxxxxx6789', xToken: 'stripe:cus_SampleW2:pm_SampleBank2' })])).r;
    const [card] = (await db.query<Record<string, any>>(`select method, extensions.pgp_sym_decrypt(token, public.payment_keys_key()) t from public.donor_cards where id = $1`, [r.card_id])).rows;
    expect(card).toEqual({ method: 'ach', t: 'stripe:cus_SampleW2:pm_SampleBank2' });
    await db.query(`update public.recurring_donations set next_charge = current_date - 1 where id = $1`, [r.recurring_id]);
    const due = await svc(db, `select * from public.claim_recurring_charges(5)`);
    expect(due).toMatchObject({ method: 'ach', card_token: 'stripe:cus_SampleW2:pm_SampleBank2' });
    await svc(db, `select public.record_gateway_result($1, $2, $3)`, [OIZER, due.id, JSON.stringify({ xResult: 'A', xRefNum: 'pi_SampleR1', xStatus: 'processing' })]);
    await svc(db, `select public.stripe_ach_track($1, $2)`, [OIZER, due.id]);
    expect((await gw(db, due.id)).stripe_ach).toBe('processing');

    await db.query(`delete from public.recurring_donations`);
    const start = (await db.query<{ d: string }>(`select (public.org_today() + 60)::text d`)).rows[0].d;
    const later = await begin(db, 700, { recurring: { frequency: 'monthly', start } });
    expect(later.kind).toBe('save');
    await svc(db, `select public.stripe_bank_intent($1, $2, 'seti_SampleW3')`, [OIZER, later.id]);
    const s = (await svc(db, `select public.record_stripe_bank($1, $2, $3, 'saved', 'Checking') r`, [OIZER, later.id,
      JSON.stringify({ xResult: 'A', xRefNum: 'seti_SampleW3', xToken: 'stripe:cus_SampleW3:pm_SampleBank3' })])).r;
    expect(s).toMatchObject({ status: 'approved', stripe_ach: null });
  });

  it('a refused login records a decline; logins never finished are found by the hourly job', async () => {
    await ready();
    const g = await begin(db);
    await svc(db, `select public.stripe_bank_intent($1, $2, 'pi_SampleW4')`, [OIZER, g.id]);
    expect(await rows(db, 'service_role', `select * from public.stripe_bank_unfinished(10)`)).toEqual([]);   // too recent
    await db.query(`update public.gateway_transactions set created_at = now() - interval '20 minutes' where id = $1`, [g.id]);
    expect((await rows<Record<string, any>>(db, 'service_role', `select id, stripe_intent from public.stripe_bank_unfinished(10)`))).toEqual([{ id: g.id, stripe_intent: 'pi_SampleW4' }]);
    const r = (await svc(db, `select public.record_stripe_bank($1, $2, '{"xResult":"D","xError":"The bank account is closed."}', null) r`, [OIZER, g.id])).r;
    expect(r).toMatchObject({ status: 'declined', stripe_ach: null });
    expect(await rows(db, 'service_role', `select * from public.stripe_bank_unfinished(10)`)).toEqual([]);
    await expect(svc(db, `select * from public.stripe_bank_claim($1, gen_random_uuid())`, [OIZER])).rejects.toThrow(/not found/);
  });

  it('its helpers are for the server only', async () => {
    for (const user of [ADMIN, 'anon']) {
      for (const q of [`select public.stripe_bank_key($1)`, `select * from public.stripe_bank_claim($1, gen_random_uuid())`,
                       `select public.record_stripe_bank($1, gen_random_uuid(), '{}', null)`, `select * from public.stripe_bank_unfinished(5)`,
                       `select public.stripe_ach_track($1, gen_random_uuid())`]) {
        await expect(rows(db, user, q, q.includes('$1') ? [OIZER] : [])).rejects.toThrow(/permission denied/);
      }
      await expect(rows(db, user, `select public.begin_public_stripe_bank($1, '1001', 700, false, '{}', '{}', null, null, true)`, [OIZER])).rejects.toThrow(/permission denied/);
    }
    await expect(rows(db, 'anon', `select public.save_stripe_web_keys(null, $1)`, [PK])).rejects.toThrow(/permission denied/);
  });
});
