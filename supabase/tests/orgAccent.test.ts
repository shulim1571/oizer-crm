import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, MANAGER_1, OIZER, as, rows, seededDb } from './harness';

// The interface accent per organization (Moshe Henig, approved by Shulim, 2026-12-31). Sample organizations only.
const OTHER = '00000000-0000-4000-8000-0000000000ee';
const accent = async (db: PGlite, org: string, who = 'anon') => (await rows<{ a: string }>(db, who, `select public.org_accent($1) a`, [org]))[0].a;

describe('organization accent', () => {
  let base: PGlite;
  let db: PGlite;
  beforeAll(async () => {
    base = await seededDb();
    await base.query(`insert into public.organizations (id, name, slug) values ($1, 'Sample Teal Org', 'sample-teal-org')`, [OTHER]);
  });
  beforeEach(async () => { db = await base.clone(); });

  it('Oizer has the earlier indigo; every other organization keeps Fund teal (the default)', async () => {
    expect(await accent(db, OIZER)).toBe('indigo');
    expect(await accent(db, OTHER)).toBe('teal');
    expect(await accent(db, '00000000-0000-4000-8000-0000000000ff')).toBe('teal');   // unknown: teal
    expect(await accent(db, OIZER, ADMIN)).toBe('indigo');                            // signed in too
  });

  it('only the Super Admin changes it, to teal or indigo, for their own organization', async () => {
    await db.query(`update public.org_members set role = 'super_admin' where user_id = $1`, [ADMIN]);
    await as(db, ADMIN, tx => tx.query(`select public.save_org_accent('teal')`));
    expect(await accent(db, OIZER)).toBe('teal');
    await expect(as(db, ADMIN, tx => tx.query(`select public.save_org_accent('#4f46e5')`))).rejects.toThrow(/Fund teal or Indigo/);
    await as(db, ADMIN, tx => tx.query(`select public.save_org_accent('indigo')`));
    expect(await accent(db, OIZER)).toBe('indigo');
    expect(await accent(db, OTHER)).toBe('teal');                                       // another organization untouched
    await db.query(`update public.org_members set role = 'admin' where user_id = $1`, [ADMIN]);
    await expect(as(db, ADMIN, tx => tx.query(`select public.save_org_accent('teal')`))).rejects.toThrow(/Super Admin/);
    await expect(rows(db, 'anon', `select public.save_org_accent('teal')`)).rejects.toThrow(/permission denied/);
  });

  it("an admin editing the organization's details can't change the accent; their other edits still work", async () => {
    await db.query(`update public.org_members set role = 'admin' where user_id = $1`, [ADMIN]);
    await expect(as(db, ADMIN, tx => tx.query(`update public.organizations set accent = 'teal' where id = $1`, [OIZER]))).rejects.toThrow(/permission denied/);   // not one of the columns admins may edit
    await as(db, ADMIN, tx => tx.query(`update public.organizations set phone = '718-555-0100' where id = $1`, [OIZER]));
    expect((await db.query<{ phone: string; accent: string }>(`select phone, accent from public.organizations where id = $1`, [OIZER])).rows[0])
      .toEqual({ phone: '718-555-0100', accent: 'indigo' });
    await expect(db.query(`update public.organizations set accent = 'purple' where id = $1`, [OIZER])).rejects.toThrow(/check/i);
    expect(await accent(db, OIZER, MANAGER_1)).toBe('indigo');
  });
});
