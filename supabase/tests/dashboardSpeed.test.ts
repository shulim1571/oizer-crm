import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, OIZER, rows, seededDb } from './harness';

// Dashboard speed (Shulim, 2026-11-30): the payment-method chart now adds each method name up once instead of
// looking up every gift (20261222010600). The Dashboard's numbers must stay identical, so this runs the function as
// it was (the migration's change reversed) and as it is now on the same sample data, and compares everything.
const MIGRATION = readFileSync('supabase/migrations/20261222010600_dashboard_methods_fast.sql', 'utf8');
const [, before, , after] = MIGRATION.split('$s$');

const stats = async (db: PGlite) =>
  (await rows<{ s: Record<string, any> }>(db, ADMIN, `select public.dashboard_stats(current_date - 29, current_date) as s`, [], OIZER))[0].s;
/** Groups in the same order whatever order equal totals came out in. */
const byName = (m: { name: string }[]) => [...m].sort((a, b) => a.name.localeCompare(b.name));

describe('Dashboard numbers, worked out faster', () => {
  let now: PGlite;
  let old: PGlite;
  beforeAll(async () => {
    now = await seededDb();
    await now.query(`insert into public.payment_methods (org_id, name, fee_type, fee_percent, fee_flat) values ($1, 'Samplepay', 'percent_flat', 0, 0)`, [OIZER]);
    await now.query(`insert into public.payment_method_aliases (org_id, alias, method_name) values ($1, 'sp visa', 'Samplepay')`, [OIZER]);
    const gifts: [string, number, string | null, string][] = [
      ['Samplepay', 10, '0', 'Payment'], ['samplepay', 20, '1', 'Payment'], [' SAMPLEPAY ', 30, '2', 'Payment'], ['sp visa', 5, '3', 'Payment'],
      ['Unlistedpay', 5, '4', 'Payment'], ['unlistedpay', 6, '5', 'Payment'], ['UNLISTEDPAY', 7, '6', 'Payment'],   // a tie: one each
      ['Tiepay', 3, '7', 'Payment'], ['Tiepay', 3, '8', 'Payment'], ['tiepay', 3, '9', 'Payment'], ['tiepay', 3, '10', 'Payment'],   // 2 and 2
      ['Cash', 100, '11', 'Payment'], ['Check', 2050, '12', 'Payment'], ['OJC', 500, '13', 'Batch'], ['', 9, '14', 'Payment'], [null as unknown as string, 8, '15', 'Payment'],
    ].map(([m, a, d, t]) => [m as string, a as number, d as string, t as string]);
    for (const [i, [method, amount, daysAgo, type]] of gifts.entries())
      await now.query(`insert into public.donations (org_id, id, campaign_id, type, status, amount, fee, funded, batch_pending, payment_method, created_at, delivered)
                       values ($1, $2, '1003', $3, 'completed', $4, 0, $5, $6, $7, now() - make_interval(days => $8::int), $9)`,
        [OIZER, `ds-${i}`, type, amount, type === 'Batch' ? 300 : null, type === 'Batch' ? 200 : null, method, Number(daysAgo), method === 'Check' ? false : null]);
    old = await now.clone();
    const [{ d }] = (await old.query<{ d: string }>(`select pg_get_functiondef('public.dashboard_stats(date, date)'::regprocedure) d`)).rows;
    expect(d).toContain(after);
    await old.exec(d.replace(after, before));
  });

  it('gives exactly the same numbers as before', async () => {
    const [a, b] = [await stats(old), await stats(now)];
    expect(byName(b.methods)).toEqual(byName(a.methods));
    expect({ ...b, methods: null }).toEqual({ ...a, methods: null });
  });

  it('keeps the labels: the listed name, else the spelling most gifts use, the first in order on a tie', async () => {
    const m = Object.fromEntries((await stats(now)).methods.map((x: any) => [x.name, [Number(x.total), Number(x.count)]]));
    expect(m.Samplepay).toEqual([65, 4]);
    expect(m.UNLISTEDPAY).toEqual([18, 3]);   // one each: the first in order
    expect(m.Tiepay).toEqual([12, 4]);        // two each: the first in order
    expect(m['Not recorded'][1]).toBeGreaterThanOrEqual(2);   // an empty method and none are one group (with the sample's own)
  });

  it('no longer looks up each gift', () => {
    expect(after).toContain('group by r.payment_method');
    expect(after).not.toContain('from ranged r) m');
  });
});
