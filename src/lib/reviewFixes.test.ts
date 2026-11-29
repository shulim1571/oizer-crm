import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Moshe's site review (Shulim, 2026-11-29). The numbers themselves are tested against the database in
// supabase/tests/reviewTotals.test.ts; these check the screens use them.
const read = (p: string) => readFileSync(p, 'utf8');

describe("Moshe's site review fixes", () => {
  it('Reports by source sums raised and cuts days in the organization time zone, as the Dashboard does', () => {
    const r = read('src/pages/Reports.tsx');
    expect(r).toContain('s.gross += Number(l.raised ?? l.amount)');
    expect(r).toContain('const bounds = (from: string, to: string) => [orgDayStart(from), orgDayStart(shiftDay(to, 1))];');
    expect(r).not.toContain('localToday');
  });

  it('Campaigns list shows with-teams raised, fees and expenses where the balance includes teams', async () => {
    const { hasTeams, listMoney } = await import('./campaignMoney');
    const parent = { balance_mode: 'normal', raised: 1995, fees: 0.93, expenses: 111, combined_raised: 2147, combined_fees: 2.44, combined_expenses: 111, balance: 2033.56 };
    expect(hasTeams(parent)).toBe(true);
    expect(listMoney(parent, 'raised') - listMoney(parent, 'fees') - listMoney(parent, 'expenses')).toBeCloseTo(parent.balance, 2);
    const plain = { balance_mode: 'normal', raised: 500, fees: 5, expenses: 0, combined_raised: 500, combined_fees: 5, combined_expenses: 0 };
    expect(hasTeams(plain)).toBe(false);
    expect(listMoney(plain, 'raised')).toBe(500);
    expect(hasTeams({ ...parent, balance_mode: 'shared' })).toBe(false);   // a team keeps its own figures
  });
});

