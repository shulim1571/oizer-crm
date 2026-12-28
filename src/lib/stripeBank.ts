/**
 * Instant bank login on the payment page (Shulim, 2026-12-28): bank gifts from $651 can go through Stripe Financial
 * Connections (lower fees) when the organization has both Stripe keys; smaller ones, and any donor who prefers it,
 * type routing and account numbers through Sola. The page learns both the publishable key and the amount from
 * public_give_page (payments.stripe_bank, payments.stripe_bank_min), so the rule lives in the database.
 */
export interface StripeBankPage { stripe_bank?: string | null; stripe_bank_min?: number | string | null; ach?: boolean }

/** Whether this gift may use instant bank login: bank payments on, the organization's publishable key, and the amount. */
export function instantBankOffered(payments: StripeBankPage | null | undefined, amount: number | null | undefined): boolean {
  if (!payments?.ach || !payments.stripe_bank || payments.stripe_bank_min == null) return false;
  return Number(amount ?? 0) >= Number(payments.stripe_bank_min);
}

/** A key typed in Settings, checked before it's saved (the database checks the same, and that both keys share a mode). */
export function stripeKeyProblem(secret: string, publishable: string): string | null {
  const s = secret.trim();
  const p = publishable.trim();
  if (s && !/^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/.test(s)) return 'That isn\'t a Stripe secret key: it starts with sk_live_, sk_test_, rk_live_ or rk_test_.';
  if (p && !/^pk_(test|live)_[A-Za-z0-9]{10,}$/.test(p)) return 'That isn\'t a Stripe publishable key: it starts with pk_live_ or pk_test_.';
  const sm = /^(?:sk|rk)_(test|live)_/.exec(s)?.[1];
  const pm = /^pk_(test|live)_/.exec(p)?.[1];
  if (sm && pm && sm !== pm) return `The publishable key is ${pm} mode but the secret key is ${sm} mode: use the same Stripe mode for both.`;
  return null;
}

/** Stripe.js, loaded once from Stripe (it must come from js.stripe.com) when a donor chooses instant bank login. */
let loading: Promise<unknown> | null = null;
export function loadStripeJs(): Promise<unknown> {
  const w = window as unknown as { Stripe?: unknown };
  if (w.Stripe) return Promise.resolve(w.Stripe);
  loading ??= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = 'https://js.stripe.com/v3/';
    el.async = true;
    el.onload = () => (w.Stripe ? resolve(w.Stripe) : reject(new Error('Stripe didn\'t load')));
    el.onerror = () => { loading = null; reject(new Error('Stripe didn\'t load')); };
    document.head.appendChild(el);
  });
  return loading;
}
