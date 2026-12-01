import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OIZER, seededDb } from './harness';

// Address suggestions nearby first (Moshe, 2026-12-01): Oizer's own setting, added only when it has none.
const MIGRATION = readFileSync('supabase/migrations/20261222010700_oizer_address_near.sql', 'utf8');

describe("Oizer's address suggestions setting", () => {
  it('favors Brooklyn, then NY, then NJ, for Oizer only', async () => {
    const db = await seededDb();
    await db.query(`insert into public.organizations (id, name, slug) values ('00000000-0000-4000-8000-0000000000aa', 'Sample Other Org', 'sample-other')`).catch(() => null);
    const rows = (await db.query<{ org_id: string; value: any }>(`select org_id, value from public.settings where key = 'address_region'`)).rows;
    expect(rows.map(r => r.org_id)).toEqual([OIZER]);
    expect(rows[0].value).toEqual({ mode: 'prefer', states: ['NY', 'NJ'], near: { name: 'Brooklyn, NY', lat: 40.6501, lon: -73.9496, miles: 15 } });
  });

  it("doesn't replace a setting Oizer already chose", async () => {
    const db = await seededDb();
    await db.query(`update public.settings set value = '{"mode":"only","states":["CT"]}' where org_id = $1 and key = 'address_region'`, [OIZER]);
    await db.exec(MIGRATION);   // run again, as if Oizer had had a setting first
    const [{ value }] = (await db.query<{ value: any }>(`select value from public.settings where org_id = $1 and key = 'address_region'`, [OIZER])).rows;
    expect(value).toEqual({ mode: 'only', states: ['CT'] });
  });
});
