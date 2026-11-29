import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Moshe Henig, 2026-11-10: the Transactions summary says "transaction(s)", not "gift(s)". Since 2026-11-11 the
// summary is the totals line above the one Transactions list (the Last 7 Days tab became a date range).
describe('Transactions summary wording', () => {
  const src = readFileSync('src/pages/Donations.tsx', 'utf8');
  it('says transactions, singular or plural', () => {
    // The words are in countedLabel now (src/lib/countText.ts, Moshe's site review 2026-11-29).
    expect(src).toContain('countedLabel(Number(totals.data?.counted ?? 0), data?.count)');
    expect(readFileSync('src/lib/countText.ts', 'utf8')).toContain("(n === 1 ? 'transaction' : 'transactions')");
    expect(src).toMatch(/failed transactions/);
  });
  it('no longer says gift in the summary', () => {
    const totals = src.slice(src.indexOf('<div className="totals-bar" aria-label="Totals for this view">'), src.indexOf('</div>', src.indexOf('<div className="totals-bar" aria-label="Totals for this view">')));
    expect(totals).not.toMatch(/gift/i);
    expect(src).not.toMatch(/failed gifts/);
  });
});
