// What a donor is told when a card is declined (Moshe Henig, 2026-12-31): what the decline was (insufficient funds,
// do not honor, an expired card...) from the gateway's decline reason, instead of a generic decline. Sola passes the
// bank's answer in xError (and often its response code in xErrorCode); Stripe's answers carry its decline code. Only
// safe, useful reasons are read out: reasons that hint at fraud or a lost or stolen card stay generic, and nothing
// from the gateway is shown unless it's plain words (no long digit runs, no card data).

export interface DeclineAnswer { xError?: string | null; xErrorCode?: string | null }

const GENERIC = 'The card was declined. Please check the details or try another card.';

/** Reasons a donor may be told, by what the bank's answer says (text) or its response code. */
const REASONS: { text: RegExp; codes: string[]; say: string }[] = [
  { text: /insufficient|nsf\b|not sufficient/i, codes: ['51', 'insufficient_funds'],
    say: 'The card was declined for insufficient funds. Please try another card.' },
  { text: /do not honou?r|don'?t honou?r/i, codes: ['05', 'do_not_honor'],
    say: 'The card was declined by the bank (do not honor). Please call the bank or try another card.' },
  { text: /expired/i, codes: ['54', '33', 'expired_card'],
    say: 'The card has expired. Please check the expiry date or try another card.' },
  { text: /cvv|cvc|cv2|security code/i, codes: ['N7', '82', 'incorrect_cvc', 'invalid_cvc'],
    say: 'The card\'s security code (CVV) didn\'t match. Please check it and try again.' },
  { text: /\bavs\b|zip|postal code|address verification/i, codes: ['incorrect_zip'],
    say: 'The billing ZIP code didn\'t match the card. Please check it and try again.' },
  { text: /invalid card|invalid account|card number|no such (card|issuer)|invalid number/i, codes: ['14', '15', 'incorrect_number', 'invalid_number'],
    say: 'The card number isn\'t valid. Please check it and try again.' },
  { text: /exceeds? .*(limit|amount)|over (the )?limit|withdrawal limit|activity limit/i, codes: ['61', '65', 'card_velocity_exceeded', 'withdrawal_count_limit_exceeded'],
    say: 'The card was declined because it\'s over its limit. Please try another card or a smaller amount.' },
  { text: /not permitted|not allowed|restricted card|transaction not allowed/i, codes: ['57', '58', '62', 'transaction_not_allowed', 'card_not_supported'],
    say: 'The bank doesn\'t allow this card for this payment. Please try another card.' },
  { text: /duplicate/i, codes: ['94', 'duplicate_transaction'],
    say: 'This looks like a duplicate of a payment just made, so it wasn\'t charged again.' },
  { text: /call (the )?(issuer|bank)|refer to (card )?issuer/i, codes: ['01', '02', 'call_issuer'],
    say: 'The bank asked to be called before approving this card. Please call the bank or try another card.' },
];

/** Reasons that stay generic (fraud, lost or stolen, pick up): never read out to the donor. */
const PRIVATE = { text: /fraud|lost|stolen|pick ?up|security violation|suspected/i, codes: ['04', '07', '41', '43', '59', 'lost_card', 'stolen_card', 'fraudulent', 'pickup_card', 'merchant_blacklist'] };

/** A response code as given (05, 00051, N7, insufficient_funds), compared without leading zeros. */
const codeOf = (c: string | null | undefined) => String(c ?? '').trim().toLowerCase();
const sameCode = (a: string, b: string) => a === b.toLowerCase() || (/^\d+$/.test(a) && /^\d+$/.test(b) && Number(a) === Number(b));

/** The message for a declined card. */
export function declineMessage(r: DeclineAnswer | null | undefined): string {
  const text = String(r?.xError ?? '').trim();
  const code = codeOf(r?.xErrorCode);
  if (PRIVATE.text.test(text) || (code && PRIVATE.codes.some(c => sameCode(code, c)))) return GENERIC;
  for (const x of REASONS) if (x.text.test(text) || (code && x.codes.some(c => sameCode(code, c)))) return x.say;
  // Anything else: the bank's words when they're plain and short, otherwise the generic message.
  const plain = /^[A-Za-z][A-Za-z .,'()/-]{2,60}$/.test(text) && !/^(declined?|decline|error|failed|card declined)\.?$/i.test(text);
  return plain ? `The card was declined (${text.replace(/\.$/, '')}). Please check the details or try another card.` : GENERIC;
}
