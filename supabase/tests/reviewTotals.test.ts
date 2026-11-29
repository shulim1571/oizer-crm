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
});
