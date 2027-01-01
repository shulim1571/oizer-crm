/**
 * Moving to the next card field by itself on the payment page (Moshe Henig, 2027-01-01): once the card number is
 * complete, to the expiry; once the expiry is complete (MM/YY), to the CVV. For charity cards too.
 *
 * Card number and CVV are Sola's iFields (frames on Sola's domain). Their values never reach our page: Sola's
 * key-press callback (addIfieldKeyPressCallback) reports only non-sensitive facts (whether the number is valid, its
 * formatted length, the issuer, which field changed), and focusIfield('cvv') moves into Sola's CVV frame. PCI scope
 * doesn't change.
 */

/** What Sola's key-press callback reports (documented fields; cardNumberLength if Sola also sends it). */
export interface IfieldKeyPress {
  lastIfieldChanged?: string;
  cardNumberIsValid?: boolean;
  cardNumberFormattedLength?: number;
  cardNumberLength?: number;
  issuer?: string;
}

/** A complete card number's digits: 15 for American Express, 16 for the other cards the page takes. */
export const cardDigitsNeeded = (issuer?: string) => (issuer === 'amex' ? 15 : 16);

/** The digits typed, from what Sola reports: its length when it sends one, otherwise the formatted length less the
 *  spaces auto-formatting adds (4-4-4-4, or 4-6-5 for American Express). */
export function cardDigitCount(d: IfieldKeyPress): number {
  if (typeof d.cardNumberLength === 'number') return d.cardNumberLength;
  const len = Number(d.cardNumberFormattedLength ?? 0);
  if (d.issuer === 'amex') return len - (len > 11 ? 2 : len > 4 ? 1 : 0);
  return len - Math.floor(len / 5);
}

/** The card number is done: Sola says it's valid and it has all its digits for its card type. */
export const cardNumberComplete = (d: IfieldKeyPress) =>
  d.lastIfieldChanged === 'card-number' && d.cardNumberIsValid === true && cardDigitCount(d) >= cardDigitsNeeded(d.issuer);

/** The card number is wrong (Moshe Henig, 2026-12-31): as long as a complete one for its card type, or longer, and
 *  Sola says it isn't valid. Shown at once, while the donor can still fix it. */
export const cardNumberInvalid = (d: IfieldKeyPress) =>
  d.lastIfieldChanged === 'card-number' && d.cardNumberIsValid === false && cardDigitCount(d) >= cardDigitsNeeded(d.issuer);

/** A complete expiry: MM/YY with a real month. */
export const expComplete = (v: string) => /^(0[1-9]|1[0-2])\/\d{2}$/.test(v);

/** A complete charity card number (OJC, Pledger, Matbia and Donors Fund cards have 16 digits). */
export const charityCardComplete = (v: string) => v.replace(/\D/g, '').length === 16;

/** Whether to move on now: only as the field becomes complete, not on every key while it stays complete (so going
 *  back to fix a digit doesn't throw the donor out of the field). */
export const justCompleted = (before: boolean, after: boolean) => after && !before;
