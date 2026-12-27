/**
 * Checks a charity card prefix before it's saved (the database checks the same): 4 to 6 digits, and not one of
 * Visa, Mastercard, American Express or Discover's own ranges, so a payment card is never sent to Sola as a charity
 * card. Discover's 65 range is allowed: charity cards such as 6599.. sit in it.
 */
export function prefixProblem(raw: string): string | null {
  const p = raw.replace(/\s/g, '');
  if (!/^\d{4,6}$/.test(p)) return 'A prefix is the first 4 to 6 digits of the card number.';
  const four = Number(p.slice(0, 4));
  if (/^4/.test(p) || /^5[1-5]/.test(p) || (four >= 2221 && four <= 2720) || /^3[47]/.test(p) || /^6011/.test(p) || /^64[4-9]/.test(p)) {
    return 'That prefix is used by Visa, Mastercard, American Express or Discover cards.';
  }
  return null;
}
