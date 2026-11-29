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

  it('Transactions summary says how many of the listed transactions are counted', async () => {
    const { countedLabel } = await import('./countText');
    expect(countedLabel(3873, 3877)).toBe('3,873 of 3,877 transactions counted');
    expect(countedLabel(3877, 3877)).toBe('3,877 transactions');
    expect(countedLabel(1, 1)).toBe('1 transaction');
    expect(countedLabel(0, 1)).toBe('0 of 1 transaction counted');
    expect(read('src/pages/Donations.tsx')).toContain("countedLabel(Number(totals.data?.counted ?? 0), data?.count)");
  });

  it("Campaigns' Below zero button says which campaigns it counts", () => {
    expect(read('src/pages/Campaigns.tsx')).toContain("title={`${TITLES[mode]} below zero. The Dashboard's books check counts campaigns below zero of every status.`}");
  });

  it('Books health counts only the findings still waiting on the Task Sheet', async () => {
    const { booksFindings } = await import('./booksHealth');
    const results = [
      { key: 'fee_missing', label: 'Completed gifts with a payment method but no fee', n: 3084 },
      { key: 'batch_mismatch', label: 'Batch deposits', n: 538 },
      { key: 'negative_balance', label: 'Campaigns below zero', n: 76 },
      { key: 'net_mismatch', label: 'Net', n: 0 },
    ];
    const sheet = [{ task_key: 'integrity:fee_missing', held: false }, { task_key: 'integrity:batch_mismatch', held: true }];
    const { findings, waiting } = booksFindings(results, sheet);
    expect(findings.map(f => [f.key, f.state])).toEqual([['fee_missing', 'waiting'], ['batch_mismatch', 'held'], ['negative_balance', 'dismissed']]);
    expect(waiting).toBe(1);
    const d = read('src/pages/Dashboard.tsx');
    expect(d).toContain(".from('admin_task_sheet').select('task_key, held').eq('task_type', 'integrity')");
    expect(d).toContain('{waiting} waiting on the Task Sheet');
    expect(d).not.toContain('<Link to="/task-sheet">on the Task Sheet</Link>');
  });

  it('phones get a two-row top bar and a calendar that fits', () => {
    const css = read('src/styles.css');
    const phone = css.slice(css.indexOf('@media (max-width: 640px) {\n  .app { grid-template: "top" auto'));
    expect(phone).toMatch(/\.topbar \{ flex-wrap: wrap;/);
    expect(phone).toMatch(/\.topbar \.search \{ order: 10; flex: 1 1 calc\(100% - 136px\);/);
    expect(phone).toMatch(/\.topbar \.id-jump \{ width: 128px; \}/);
    expect(css).toContain('@media (max-width: 720px) { .calendar-line.booking { display: none; } }');
    expect(css).toContain('.calendar-count .short { display: inline; }');
    const cal = read('src/pages/Calendar.tsx');
    expect(cal).toContain('<span className="short">{bookings.length}/{machines}{over ? \' !\' : \'\'}</span>');
    expect(cal).toContain("title={`${bookings.length} of ${machines} machines${over ? ' · Over Capacity' : ''}`}");
  });

  it('Reports by source makes one line per source whatever its case', () => {
    const r = read('src/pages/Reports.tsx');
    expect(r).toContain("const key = String(l.source_tag ?? '').trim().toLowerCase();");
  });

  it('the Transactions heading names the type shown', async () => {
    const { transactionsHeading } = await import('./countText');
    expect(transactionsHeading('Successful')).toBe('Transactions: Successful');
    expect(transactionsHeading('')).toBe('All Transactions');
    expect(read('src/pages/Donations.tsx')).toContain("title={!filter && title === 'All Transactions' ? transactionsHeading(kindFilter) : title}");
  });

  it('a donor search of only a quote mark finds nobody, and one match says "matches"', async () => {
    const { searchWords, donorMatchLabel } = await import('./countText');
    expect(searchWords('"')).toEqual([]);
    expect(searchWords(' "Cohen" ')).toEqual(['Cohen']);
    expect(donorMatchLabel(1, 'Cohen')).toBe('1 donor matches “Cohen”');
    expect(donorMatchLabel(3712, 'a')).toBe('3,712 donors match “a”');
    const d = read('src/pages/Donors.tsx');
    expect(d).toContain('if (nothingToSearch) return { rows: [] as Row[], count: 0 };');
    expect(d).not.toMatch(/donor\$\{count === 1 \? '' : 's'\} match/);
  });

  it("Balance after reads the whole statement, not its first 1,000 lines", () => {
    const st = read('src/pages/campaignStatement.tsx');
    expect(st).toContain(".order('at').order('kind').order('id').range(a, b)");
    expect(st).toContain('fetchAll(');
  });

  it('payouts above the balance get a clear warning before saving, and can still be saved', () => {
    const note = read('src/components/CampaignBalanceNote.tsx');
    expect(note).toContain('export function OverBalanceWarning');
    expect(note).toContain("<div className=\"over-balance-warning\" role=\"alert\">");
    expect(note).toContain('{after !== null && after < 0 && <OverBalanceWarning amount={Number(amount)} balance={balance} />}');
    expect(note).toContain("select('id, internal_name, balance, balance_mode, pending_balance, pool_id')");   // a team's: its parent's
    const p = read('src/pages/Payouts.tsx');
    expect(p).toContain('{balance != null && n > balance && <OverBalanceWarning amount={n} balance={balance} next="You can still approve it." />}');
    // The fundraiser's Request a payout shows the same warning.
    expect(p).toContain('{!full && balance != null && n > balance && <OverBalanceWarning amount={n} balance={balance} next="You can still send the request; the office decides." />}');
    expect(p).not.toContain('This is more than the balance and would leave it at');
    expect(p).toContain('disabled={!(n > 0)}');                    // still allowed
    expect(p).not.toContain('p_over_balance');
    expect(read('src/lib/schemas.ts')).not.toContain('over_balance_ok');
  });

  it('Reports by source can filter the new Recurring category', () => {
    expect(read('src/pages/Reports.tsx')).toContain("const CATEGORIES = ['Online', 'Phone', 'Donary Machines', 'Recurring', 'DAF', 'Manual', 'Imported', 'Other'];");
  });
});

