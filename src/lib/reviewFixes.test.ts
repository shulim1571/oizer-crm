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
});
