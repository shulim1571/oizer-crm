// Counts in words (Moshe's site review, Shulim 2026-11-29).

/**
 * The summary's count. It counts what Raised counts, so it can be lower than the list's count (checks not delivered
 * yet are listed but not counted); then it says "3,873 of 3,877 transactions counted" rather than a second number that
 * looks like it disagrees with the heading (Moshe's site review, Shulim 2026-11-29).
 */
export function countedLabel(counted: number, shown?: number | null): string {
  const plural = (n: number) => (n === 1 ? 'transaction' : 'transactions');
  if (shown != null && shown > counted) return `${counted.toLocaleString()} of ${shown.toLocaleString()} ${plural(shown)} counted`;
  return `${counted.toLocaleString()} ${plural(counted)}`;
}

/**
 * The Transactions heading names the type it shows: it said "All Transactions" while showing Successful only (Moshe's
 * site review, Shulim 2026-11-29). "All Transactions" only when All types is picked.
 */
export const transactionsHeading = (kind: string) => (kind ? `Transactions: ${kind}` : 'All Transactions');

/**
 * The words a donor search looks for: characters the search can't use (,()*%\") are dropped. A search of only those
 * (a lone quote mark) has nothing to look for, so it matches nothing, not every donor (Moshe's site review).
 */
export const searchWords = (text: string) => text.trim().replace(/[,()*%\\"]/g, ' ').split(/\s+/).filter(Boolean);

/** "1 donor matches", "3 donors match" (it said "1 donor match"). */
export const donorMatchLabel = (count: number, text: string) =>
  `${count.toLocaleString()} ${count === 1 ? 'donor matches' : 'donors match'} “${text}”`;
