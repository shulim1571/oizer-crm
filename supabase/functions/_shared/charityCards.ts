// Charity (DAF) card prefixes for the donor phone line (Shulim, 2026-12-27). Each organization keeps its own list
// (Settings > Messaging > Donor Phone Line; charity_card_prefixes): a card number starting with the prefix is that
// program's card, and the longest matching prefix wins. Nothing here is hardcoded per organization.

export interface Prefix { prefix: string; program: string }

/** The program whose prefix the number starts with (the longest one), or null. */
export function matchProgram(number: string, list: Prefix[]): string | null {
  let best: Prefix | null = null;
  for (const p of list) if (number.startsWith(p.prefix) && (!best || p.prefix.length > best.prefix.length)) best = p;
  return best?.program ?? null;
}

/** Visa, Mastercard, American Express or Discover, from a number's first digits (null when it's none of them). */
export function cardNetwork(number: string): string | null {
  if (/^4/.test(number)) return 'Visa';
  if (/^5[1-5]/.test(number)) return 'Mastercard';
  const four = Number(number.slice(0, 4));
  if (number.length >= 4 && four >= 2221 && four <= 2720) return 'Mastercard';
  if (/^3[47]/.test(number)) return 'American Express';
  if (/^(6011|64[4-9]|65)/.test(number)) return 'Discover';
  return null;
}

/** The programs whose prefixes share the number's first four digits (6599: Pledger 659997 and Donors Fund 659999),
 *  when the number matches none of them in full. */
export function sharedFour(number: string, list: Prefix[]): string[] {
  if (number.length < 4) return [];
  return [...new Set(list.filter(p => p.prefix.length > 4 && p.prefix.slice(0, 4) === number.slice(0, 4)).map(p => p.program))];
}

/**
 * The "not sure" option: what the first digits of a card say. Called with the first four digits, then (when a longer
 * prefix starts with them, such as 6599 for Pledger 659997 and Donors Fund 659999) with up to six. Never asks for
 * more than six digits: a card's first six digits aren't protected card data, and anything that isn't a charity
 * card goes to Twilio <Pay>.
 *  - { program }  a charity card: the caller keys in the rest of the number
 *  - { more: n }  key in n more digits to tell
 *  - { ask }      only the first four match (6599 but neither 659997 nor 659999): ask which of these it is, or a
 *                 credit or debit card (a 6599 number can be a Discover card)
 *  - { none }     not a charity card on the list: a credit or debit card
 */
export function probe(digits: string, list: Prefix[]): { program: string } | { more: number } | { ask: string[] } | { none: true } {
  const longer = list.filter(p => p.prefix.length > digits.length && p.prefix.startsWith(digits));
  const longest = Math.min(6, Math.max(0, ...longer.map(p => p.prefix.length)));
  if (longest > digits.length) return { more: longest - digits.length };
  const program = matchProgram(digits, list);
  if (program) return { program };
  const ask = sharedFour(digits, list);
  return ask.length ? { ask } : { none: true };
}

/**
 * A charity card number keyed in (option 2): its program from the prefixes; a Visa, Mastercard, American Express or
 * Discover number is turned away before Sola. Discover's 65 range is the exception: charity cards (Pledger 659997,
 * Donors Fund 659999, ...) sit in it, so a 65 number that isn't on the list goes to the program menu rather than
 * being refused (a real Discover card is then refused by Sola, which can't charge it as a grant). When the number
 * shares only its first four digits with prefixes on the list, `candidates` names those programs.
 */
export function charityCard(number: string, list: Prefix[]): { program: string } | { network: string } | { unknown: true; candidates: string[] } {
  const program = matchProgram(number, list);
  if (program) return { program };
  const network = cardNetwork(number);
  if (network && !/^65/.test(number)) return { network };
  // Only the first four digits match (6599): the menu offers just those programs (Pledger, Donors Fund).
  return { unknown: true, candidates: sharedFour(number, list) };
}
