// Stripe for the donor phone line (Shulim, 2026-12-16): Twilio <Pay> with the organization's Stripe Pay Connector
// returns a Stripe PaymentMethod id (pm_...); these calls use the organization's own Stripe secret key to finish the
// gift, and the recurring-charges job bills the cards kept this way. Only ids and the card's brand, last four and
// expiry come back; card numbers never reach FundBase.
//
// Each answer is put in the shape record_gateway_result already reads for Sola (xResult A/D/E, xRefNum, xToken,
// xMaskedCardNumber, xCardType, xExp, xError, xErrorCode), so a phone gift is recorded exactly like a web gift.
// The saved card's token is "stripe:<customer id>:<payment method id>" (encrypted in donor_cards like any token).

export const STRIPE_API = 'https://api.stripe.com/v1';
export const STRIPE_TOKEN = /^stripe:(cus_[A-Za-z0-9]+):(pm_[A-Za-z0-9]+)$/;
export const PM_ID = /^pm_[A-Za-z0-9]{8,}$/;

type Fetch = typeof fetch;
export interface StripeDonor { name: string; email?: string | null; phone?: string | null }
export interface Gift { kind: 'sale' | 'save'; amount: number; invoice: string; description?: string | null; recurring: boolean }
export type Result = Record<string, string>;

/** Stripe's form encoding, with nested keys (metadata[invoice], expand[]). */
export function form(fields: Record<string, unknown>): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach(x => p.append(`${k}[]`, String(x)));
    else if (typeof v === 'object') for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) { if (v2 != null && v2 !== '') p.append(`${k}[${k2}]`, String(v2)); }
    else p.append(k, String(v));
  }
  return p;
}

/** One Stripe call. Throws only when Stripe can't be reached or answers with a server error (nothing is known). */
async function call(f: Fetch, secret: string, path: string, fields: Record<string, unknown>, idempotencyKey: string): Promise<{ ok: boolean; status: number; body: any }> {
  const res = await f(`${STRIPE_API}/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': idempotencyKey },
    body: form(fields), signal: AbortSignal.timeout(30000),
  });
  const body = await res.json().catch(() => null);
  if (res.status >= 500 || !body) throw new Error(`stripe ${path}: ${res.status}`);
  return { ok: res.ok, status: res.status, body };
}

const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;
const BRAND: Record<string, string> = { amex: 'Amex', mastercard: 'MasterCard', visa: 'Visa', discover: 'Discover', diners: 'Diners', jcb: 'JCB', unionpay: 'UnionPay' };
/** The card's brand, last four and expiry, in Sola's field names. */
function card(pm: any): Result {
  const c = pm?.card;
  if (!c) return {};
  return {
    ...(c.last4 ? { xMaskedCardNumber: `xxxxxxxxxxxx${c.last4}` } : {}),
    ...(c.brand ? { xCardType: BRAND[c.brand] ?? cap(String(c.brand)) } : {}),
    ...(c.exp_month && c.exp_year ? { xExp: `${String(c.exp_month).padStart(2, '0')}${String(c.exp_year).slice(-2)}` } : {}),
  };
}
/** A refusal (a decline, or a request Stripe wouldn't take) in Sola's field names. */
function refused(status: number, body: any): Result {
  const e = body?.error ?? {};
  return {
    xResult: status === 402 || e.type === 'card_error' ? 'D' : 'E',
    xError: String(e.message ?? 'The card was declined'), ...(e.code ? { xErrorCode: String(e.decline_code ?? e.code) } : {}),
    ...(e.payment_intent?.id ? { xRefNum: String(e.payment_intent.id) } : {}),
  };
}
/** A PaymentIntent's outcome. Anything but succeeded is a decline (on a phone call nobody can do extra verification). */
function intent(pi: any, token?: string): Result {
  if (pi?.status === 'succeeded') {
    return { xResult: 'A', xRefNum: String(pi.id), xAuthAmount: (Number(pi.amount_received ?? pi.amount) / 100).toFixed(2), ...card(pi.payment_method), ...(token ? { xToken: token } : {}) };
  }
  return { xResult: 'D', xRefNum: String(pi?.id ?? ''), xError: String(pi?.last_payment_error?.message ?? (pi?.status === 'requires_action' ? 'The card needs extra verification. Please use another card.' : 'The card was declined')),
           ...(pi?.last_payment_error?.code ? { xErrorCode: String(pi.last_payment_error.code) } : {}), ...card(pi?.payment_method) };
}
const cents = (n: number) => Math.round(n * 100);
const meta = (g: Gift) => ({ invoice: g.invoice, source: 'FundBase phone line' });

/**
 * A gift from the phone line, with the PaymentMethod id <Pay> returned:
 *  - one time: charged now;
 *  - recurring, first payment today: charged now and kept on a Stripe customer for the next payments;
 *  - recurring starting later (kind "save"): only kept on a Stripe customer.
 * Idempotency keys come from the invoice, so a retried request never charges twice.
 */
export async function phoneGift(f: Fetch, secret: string, pm: string, g: Gift, d: StripeDonor): Promise<Result> {
  if (!PM_ID.test(pm)) return { xResult: 'E', xError: 'No card came back from the call' };
  let customer: string | undefined;
  if (g.recurring || g.kind === 'save') {
    const c = await call(f, secret, 'customers', { name: d.name, email: d.email, phone: d.phone, metadata: meta(g) }, `${g.invoice}-customer`);
    if (!c.ok) return refused(c.status, c.body);
    customer = String(c.body.id);
  }
  if (g.kind === 'save') {
    const s = await call(f, secret, 'setup_intents', { customer, payment_method: pm, confirm: true, usage: 'off_session', metadata: meta(g), expand: ['payment_method'] }, `${g.invoice}-setup`);
    if (!s.ok) return refused(s.status, s.body);
    if (s.body.status !== 'succeeded') return { xResult: 'D', xRefNum: String(s.body.id), xError: 'The card couldn\'t be saved. Please use another card.' };
    return { xResult: 'A', xRefNum: String(s.body.id), ...card(s.body.payment_method), xToken: `stripe:${customer}:${pm}` };
  }
  const p = await call(f, secret, 'payment_intents', {
    amount: cents(g.amount), currency: 'usd', payment_method: pm, customer, confirm: true, error_on_requires_action: true,
    ...(customer ? { setup_future_usage: 'off_session' } : {}), description: g.description, metadata: meta(g), expand: ['payment_method'],
  }, `${g.invoice}-charge`);
  if (!p.ok) return refused(p.status, p.body);
  return intent(p.body, customer ? `stripe:${customer}:${pm}` : undefined);
}

/** A recurring payment billed to a card the phone line kept ("stripe:<customer>:<payment method>"), off session.
 *  `key` is the same for every retry of one payment (stripe_idempotency_key), so a retry never charges twice. */
export async function chargeSaved(f: Fetch, secret: string, token: string, g: Omit<Gift, 'kind' | 'recurring'>, key: string): Promise<Result> {
  const m = STRIPE_TOKEN.exec(token);
  if (!m) return { xResult: 'E', xError: 'The saved card is no longer on file' };
  const p = await call(f, secret, 'payment_intents', {
    amount: cents(g.amount), currency: 'usd', customer: m[1], payment_method: m[2], off_session: true, confirm: true,
    description: g.description, metadata: { invoice: g.invoice, source: 'FundBase recurring' }, expand: ['payment_method'],
  }, `${key}-charge`);
  if (!p.ok) return refused(p.status, p.body);
  return intent(p.body);
}

/** A Stripe GET (no idempotency key needed). Throws like call() when nothing is known. */
async function read(f: Fetch, secret: string, path: string): Promise<{ ok: boolean; status: number; body: any }> {
  const res = await f(`${STRIPE_API}/${path}`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(30000) });
  const body = await res.json().catch(() => null);
  if (res.status >= 500 || !body) throw new Error(`stripe ${path}: ${res.status}`);
  return { ok: res.ok, status: res.status, body };
}

export const PI_ID = /^pi_[A-Za-z0-9]+$/;
export interface Reversal { kind: 'void' | 'refund'; invoice: string; ref: string; amount?: number | null }

/**
 * A void or refund from FundBase's own Void and Refund actions, for a gift charged through Stripe (the PaymentIntent
 * in `ref`):
 *  - a charge not captured yet is cancelled (nothing is taken from the card);
 *  - otherwise Stripe refunds it: the whole charge for a void or a full refund (Stripe refunds what's left of it, as
 *    Sola's cc:voidrefund does), or `amount` for part of it.
 * The idempotency key is the reversal's own invoice, so a resent request never refunds twice.
 */
export async function reverse(f: Fetch, secret: string, r: Reversal): Promise<Result> {
  if (!PI_ID.test(r.ref)) return { xResult: 'E', xError: 'This payment has no Stripe charge to reverse' };
  const pi = await read(f, secret, `payment_intents/${r.ref}`);
  if (!pi.ok) return refused(pi.status, pi.body);
  const status = String(pi.body.status ?? '');
  // Not captured (or never completed): nothing was taken, so the charge is cancelled.
  if (['requires_capture', 'requires_confirmation', 'requires_payment_method', 'requires_action'].includes(status)) {
    if (r.amount) return { xResult: 'E', xError: 'This charge hasn\'t been taken yet, so it can only be voided in full' };
    const c = await call(f, secret, `payment_intents/${r.ref}/cancel`, { cancellation_reason: 'requested_by_customer' }, `${r.invoice}-cancel`);
    if (!c.ok) return refused(c.status, c.body);
    return c.body.status === 'canceled' ? { xResult: 'A', xRefNum: String(c.body.id) } : { xResult: 'E', xError: `Stripe didn't cancel the charge (${c.body.status})` };
  }
  if (status !== 'succeeded') return { xResult: 'E', xError: status === 'canceled' ? 'This charge was already cancelled at Stripe' : `This charge can't be reversed yet (Stripe says ${status})` };
  const x = await call(f, secret, 'refunds', {
    payment_intent: r.ref, ...(r.kind === 'refund' && r.amount ? { amount: cents(r.amount) } : {}),
    reason: 'requested_by_customer', metadata: { invoice: r.invoice, source: r.kind === 'void' ? 'FundBase void' : 'FundBase refund' },
  }, `${r.invoice}-refund`);
  if (!x.ok) return { ...refused(x.status, x.body), xResult: 'E' };
  // A card refund is usually "succeeded" at once, or "pending" while the bank takes it: either way Stripe has it.
  if (['succeeded', 'pending'].includes(String(x.body.status))) return { xResult: 'A', xRefNum: String(x.body.id), xAuthAmount: (Number(x.body.amount) / 100).toFixed(2) };
  return { xResult: 'D', xRefNum: String(x.body.id), xError: `Stripe couldn't refund it (${x.body.failure_reason ?? x.body.status})` };
}
