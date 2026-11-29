import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, OIZER, rows, seededDb } from './harness';

// Moshe's site review (Shulim, 2026-11-29): totals that disagreed between screens. Sample data only.
const q = <T = Record<string, any>>(db: PGlite, sql: string, params: unknown[] = []) => rows<T>(db, ADMIN, sql, params, OIZER);
const add = (db: PGlite, id: string, cols: string, vals: string, campaign = '1003') =>
  db.query(`insert into public.donations (org_id, id, campaign_id, ${cols}) values ('${OIZER}', '${id}', '${campaign}', ${vals})`);

describe('totals agree between screens', () => {
  let base: PGlite;
  let db: PGlite;
  beforeAll(async () => { base = await seededDb(); });
  beforeEach(async () => { db = await base.clone(); });

  // Item 1: Dashboard "This month" and Reports → Sources for the month differed by checks not delivered yet.
  it('Reports by source counts raised by the same rule as the Dashboard', async () => {
    await add(db, 'rv-pay', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 100, 3, 'Cash'`);
    await add(db, 'rv-und', 'type, status, amount, fee, payment_method, delivered', `'Payment', 'completed', 2050, 0, 'Check', false`);
    await add(db, 'rv-batch', 'type, status, amount, funded, batch_pending, fee, payment_method', `'Batch', 'completed', 500, 300, 200, 0, 'OJC'`);
    const lines = await q(db, `select id, amount, raised, net from public.source_lines where id like 'rv-%' order by id`);
    expect(lines.map(l => [l.id, Number(l.amount), Number(l.raised), Number(l.net)])).toEqual([
      ['rv-batch', 500, 300, 300],   // a Batch deposit counts what's funded so far
      ['rv-pay', 100, 100, 97],
    ]);                              // the check not delivered yet isn't counted
    const [{ s }] = await q(db, `select public.dashboard_stats(current_date - 40, current_date) as s`);
    const [{ tz }] = await q(db, `select coalesce((select value #>> '{}' from public.settings where key = 'timezone'), 'America/New_York') as tz`);
    const [{ raised }] = await q(db, `select coalesce(sum(raised), 0) as raised from public.source_lines
      where (created_at at time zone $1)::date >= date_trunc('month', (now() at time zone $1))::date`, [tz]);
    expect(Number(raised)).toBeCloseTo(Number(s.periods.month.raised), 2);
  });

  // Item 2: on the Campaigns list a parent's Balance includes its teams; the list now shows the with-teams figures
  // next to it (combined_*), so Balance = Raised − Fees − Expenses on every row that isn't a team.
  it("every campaign's balance is its with-teams raised less fees and expenses", async () => {
    await db.query(`insert into public.campaigns (org_id, id, internal_name, status, parent_campaign_id, balance_mode) values ($1, '1003T', 'Sample Team', 'active', '1003', 'shared')`, [OIZER]);
    await add(db, 'rv-team', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 150, 1.5, 'Cash'`, '1003T');
    const list = await q(db, `select id, balance_mode, raised, fees, expenses, balance, combined_raised, combined_fees, combined_expenses from public.campaign_summary`);
    const parent = list.find(r => r.id === '1003')!;
    expect(Number(parent.combined_raised) - Number(parent.raised)).toBe(150);
    expect(Number(parent.combined_fees) - Number(parent.fees)).toBeCloseTo(1.5, 2);
    for (const r of list.filter(r => r.balance_mode !== 'shared'))
      expect(Number(r.balance), r.id).toBeCloseTo(Number(r.combined_raised) - Number(r.combined_fees) - Number(r.combined_expenses), 2);
    expect(Number(list.find(r => r.id === '1003T')!.balance)).toBe(0);   // a team shows "Shared (in parent)"
  });

  // Item 4: the books check counts campaigns below zero of every status; it now says so.
  it('says the books check counts campaigns below zero of every status', async () => {
    const [check] = (await db.query<Record<string, any>>(`select label, n from public.integrity_checks($1) where check_key = 'negative_balance'`, [OIZER])).rows;
    expect(check.label).toBe('Campaigns below zero, of every status (active, archived and closed)');
    const [{ all }] = (await db.query<Record<string, any>>(`select count(*) as all from public.campaign_summary where org_id = $1 and pool_id is null and balance < 0`, [OIZER])).rows;
    expect(Number(check.n)).toBe(Number(all));
  });

  // Item 5: the books box said its findings were all "on the Task Sheet"; dismissed ones aren't, held ones are set aside.
  it('a dismissed books-check finding leaves the Task Sheet, a held one stays there marked held', async () => {
    await add(db, 'rv-noacct', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 25, 0, 'Cash'`);   // no bank account
    await add(db, 'rv-zero', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 0, 0, 'Cash'`);    // $0 gift
    await db.query(`select public.run_integrity($1)`, [OIZER]);
    const sheet = async () => (await q(db, `select task_key, held from public.admin_task_sheet where task_type = 'integrity' order by task_key`))
      .map(r => [r.task_key, r.held]);
    const before = await sheet();
    expect(before).toEqual(expect.arrayContaining([['integrity:no_account', false], ['integrity:fee_out_of_range', false]]));
    await q(db, `select public.log_task_action('integrity:no_account', 'integrity', 'Books check', 'dismissed', null)`);
    await q(db, `select public.log_task_action('integrity:fee_out_of_range', 'integrity', 'Books check', 'held', null)`);
    const after = await sheet();
    expect(after.find(r => r[0] === 'integrity:no_account')).toBeUndefined();
    expect(after).toContainEqual(['integrity:fee_out_of_range', true]);
  });

  // Item 9: one method spelled two ways was two slices on the Dashboard chart and two lines in Reports.
  it('groups payment methods whatever their case', async () => {
    await db.query(`insert into public.payment_methods (org_id, name, fee_type, fee_percent, fee_flat) values ($1, 'Samplepay', 'percent_flat', 0, 0)`, [OIZER]);
    await add(db, 'rv-m1', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 10, 0, 'Samplepay'`);
    await add(db, 'rv-m2', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 20, 0, 'samplepay'`);
    await add(db, 'rv-m3', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 30, 0, ' SAMPLEPAY '`);
    await add(db, 'rv-u1', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 5, 0, 'Unlistedpay'`);
    await add(db, 'rv-u2', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 6, 0, 'unlistedpay'`);
    await add(db, 'rv-u3', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 7, 0, 'unlistedpay'`);
    await add(db, 'rv-u4', 'type, status, amount, fee, payment_method', `'Payment', 'completed', 8, 0, 'Unlistedpay Online'`);
    const [{ s }] = await q(db, `select public.dashboard_stats(current_date - 1, current_date) as s`);
    const methods = (s.methods as { name: string; total: number; count: number }[]).filter(m => /pay/i.test(m.name));
    expect(methods.map(m => [m.name, Number(m.total), Number(m.count)]).sort()).toEqual([
      ['Samplepay', 60, 3],             // the name on the methods list
      ['Unlistedpay Online', 8, 1],     // a different name stays its own
      ['unlistedpay', 18, 3],           // not on the list: the spelling most gifts use
    ]);
    const tags = await q(db, `select distinct source_tag from public.source_lines where id like 'rv-m%'`);
    expect(tags.map(t => t.source_tag)).toEqual(['Manual — Samplepay']);
    // The gifts keep the method they were recorded with.
    expect((await q(db, `select payment_method from public.donations where id = 'rv-m2'`))[0].payment_method).toBe('samplepay');
  });

  // Item 10: sources that landed in Other go where they belong, for display.
  it('shows unregistered machine sources, device keys, Cartis and Scheduler where they belong', async () => {
    await db.query(`insert into public.sources (org_id, id, name) values ($1, 'SRC-M6', 'Sample #6'), ($1, 'SRC-CART', 'Cartis'), ($1, 'SRC-SCHED', 'Scheduler'), ($1, 'SRC-WEB', 'Sample Website'), ($1, 'DP_12948', 'DP_12948')`, [OIZER]);
    const g = (id: string, source: string) => add(db, id, 'type, status, amount, fee, payment_method, source', `'Payment', 'completed', 10, 0, 'Credit Card', '${source}'`);
    await g('rv-s1', 'SRC-M6'); await g('rv-s2', 'DP_12948'); await g('rv-s3', 'SRC-CART'); await g('rv-s4', 'SRC-SCHED'); await g('rv-s5', 'SRC-WEB');
    const lines = await q(db, `select id, source, source_tag, source_category from public.source_lines where id like 'rv-s%' order by id`);
    expect(lines.map(l => [l.source_tag, l.source_category])).toEqual([
      ['Donary — Machine 6', 'Donary Machines'],
      ['Donary — DP_12948 (not set up as a machine)', 'Donary Machines'],
      ['Elevon (Cartis)', 'Online'],
      ['Recurring (Scheduler)', 'Recurring'],
      ['Sample Website', 'Other'],          // anything else stays as it was
    ]);
    // The gifts keep their source.
    expect(lines.map(l => l.source)).toEqual(['SRC-M6', 'DP_12948', 'SRC-CART', 'SRC-SCHED', 'SRC-WEB']);
  });
});

