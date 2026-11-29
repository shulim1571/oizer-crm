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
