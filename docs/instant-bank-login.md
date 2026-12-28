# Payment page: bank gifts by amount (instant bank login)

Shulim, 2026-12-28. On a campaign's payment page, the Bank account (ACH) tab:

- **Up to $650**: the donor types the routing and account numbers and the gift goes to Sola, as before
  (`check:sale`, or `check:save` for a recurring gift that starts later).
- **$651 and up**, when the organization has **both Stripe keys** and takes bank payments: **Instant bank login** is
  offered first (recommended, with a note that it lowers processing fees), and **"Or enter routing & account
  numbers"** (Sola) stays available, for donors who prefer it or whose bank isn't listed.
- Without a Stripe publishable key or secret key, every bank gift uses Sola.

The threshold is one database function, `stripe_bank_min()` (651); the page reads it with the publishable key from
`public_give_page` (`payments.stripe_bank`, `payments.stripe_bank_min`), and the server enforces it.

## Settings

Settings > Payments > **Stripe** (Super Admin; admins see the status): the Stripe **secret key** (encrypted,
write-only; the same key the donor phone line uses) and the **publishable key** (`pk_...`, not a secret). Both must be
the same mode (test or live). Stored per organization in `integration_keys` (`stripe_secret`, `stripe_publishable`).
The page only ever receives the publishable key, and only when both keys are set and bank payments are on.

## How a gift goes

1. The donor fills in the page, agrees to the organization's ACH authorization (the same wording as for Sola) and
   gives an email (Stripe needs it for the bank login and its debit notices), then presses Donate.
2. **Start** (`give`, `stripe_bank: 'start'`): the robot check and the page's rules as for any gift
   (`begin_public_stripe_bank` → `begin_public_payment`, method ACH, from $651 only), then, with the organization's
   secret key, a PaymentIntent (or a SetupIntent for a recurring gift that starts later) for `us_bank_account` with
   `financial_connections.permissions: ['payment_method']` and `verification_method: 'instant'`; a recurring gift
   also gets a Stripe customer and `setup_future_usage: off_session`. The intent's id is stored on the gift
   (`stripe_intent`); only its client secret goes to the page. Idempotency keys come from the invoice.
3. **Bank login**: Stripe.js (loaded from js.stripe.com with the publishable key) opens Stripe's window
   (`collectBankAccountForPayment` / `ForSetup`), then confirms (`confirmUsBankAccountPayment` / `Setup`, which
   records Stripe's online mandate).
4. **Finish** (`give`, `stripe_bank: 'finish'`): the intent stored at start is read from Stripe (never an id from the
   browser) and recorded by `record_stripe_bank` → `record_gateway_result`, like any bank gift: the donation (ACH,
   settles later), the donor, and for a recurring gift the kept account (`stripe:<customer>:<payment method>`,
   encrypted, method ACH). The donor's agreement gains the account's type and last four and the mandate reference.
5. **Settlement**: a debit under way is tracked (`stripe_ach = 'processing'`) by the hourly `recurring-charges` job,
   the same tracking as the phone line's Stripe debits: settled when it succeeds, returned (Task Sheet) if the bank
   returns it.
6. **Recurring payments**: `recurring-charges` bills the kept account off session through Stripe (`chargeSaved`); the
   debit is "processing" for days, so it's recorded as under way and tracked like the first (`stripe_ach_track`).
   The office's Charge on a saved account does the same.
7. **Never finished** (the reply was lost or the page closed): the hourly job reads each such gift from Stripe after
   10 minutes (`stripe_bank_unfinished`) and records it, or closes it after a day if the login was never completed.

## Deploying (when approved)

Apply `20261222011400_web_stripe_bank.sql` (additive), redeploy `give`, `recurring-charges` and `payments`, and deploy
the site. Then enter the publishable key in Settings > Payments > Stripe. Test in Stripe test mode with its test
bank (Financial Connections test institutions) before going live: a one-time gift, a recurring gift and its next
payment, one starting later, a closed bank login, and a gift under $651 (Sola).
