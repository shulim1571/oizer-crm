# Donor phone line

Donors give by phone. The caller answers every question the campaign's web payment page asks, hears it all read
back, then enters the card through Twilio `<Pay>` with the organization's **Stripe Pay Connector**. Built on branch
`feat/donor-phone-line` (Shulim, 2026-12-16; payment route changed from Enigma Vault and Sola to Stripe the same day).
Not deployed, migration not applied: the Stripe account isn't connected in Twilio yet.

## How a call goes

1. **Organization.** From the number called. If organizations share a number, the caller enters the organization's code.
2. **Campaign** number (keypad), then its **team** if the page lists teams (a numbered list; 0 for the whole campaign).
3. **Amount** in dollars (star for cents), or one of the page's amounts when the page takes no other amount. The page's
   minimum and the line's largest phone gift apply.
4. **Processing fee**, when the page offers it (1 yes, 2 no).
5. **One time or recurring**: monthly, weekly, every three months, yearly; then how many payments, or until cancelled.
   Recurring gifts start today.
6. **Donor details**: first and last name (spoken), phone (the caller's number or keyed), email (spoken, optional),
   street (spoken, optional), ZIP (keyed, required), each of the page's own questions (a dedication and the like:
   spoken text, keyed number or date, 1/2 for a checkbox), and a message (spoken, optional). Each spoken answer is read
   back to confirm; emails are spelled out.
7. **Read-back** of the whole gift: 1 to go on to paying, 2 to start over.
7a. **How to pay** (when the page takes charity cards; otherwise straight to the card): 1 credit or debit card, 2 a
   charity card. Only the funds the organization takes (Settings > Payments) are offered, by name.
7b. **Charity (DAF) card**: OJC, Pledger, Matbia or Donors Fund. The caller keys in the card number, then the expiry
   and CVV as that fund needs them (OJC and Matbia: expiry; Pledger: expiry and CVV; Donors Fund: a 3-digit CVV, no
   expiry; the same rules as the web page, `fundCards.ts`). The parts are held encrypted between steps
   (`donor_line_fund_put`, never in the call's answers), taken once (`donor_line_fund_take`), and sent straight to
   Sola as the web page sends them (`grant:Recommendation` with the organization's Sola key); the answer is recorded
   by `record_gateway_result`. A refusal is read out with the web page's friendly fund message, and the caller can try
   again or pay another way. Recurring works as on the web page: Sola's token is kept and the recurring job bills it.
   Charity cards aren't payment cards under PCI, so they don't go through `<Pay>`.
8. **Card.** The gift is opened with the page's own rules (`begin_public_payment`, through `donor_line_begin`), then
   `<Pay chargeAmount="0" tokenType="payment-method">` takes the card on Twilio's PCI account and sends it to Stripe
   through the organization's Stripe Pay Connector. Twilio hands back only a Stripe PaymentMethod id (`pm_...`).
9. **Charge.** The `donate-line` function marks the attempt as sent (`donor_line_claim`, so it can't be sent twice)
   and uses the organization's Stripe secret key:
   - one-time gift: a PaymentIntent charges the card now;
   - recurring, first payment today: a Stripe Customer is made, and a PaymentIntent charges the card and keeps it on
     that customer for later (`setup_future_usage: off_session`);
   - recurring starting later: a Customer and a SetupIntent keep the card; nothing is charged yet.
   Every Stripe request has an idempotency key, so a retry never charges twice. A card that would need extra
   verification counts as declined (nobody can verify on a phone call).
10. **Recorded** by `record_gateway_result`, the same function as the web page: the donation, the donor, the kept card
    and the recurring schedule. Stripe's answer is put in the fields it already reads: the PaymentIntent (or
    SetupIntent) id as the reference, the card's brand, last four and expiry, and, for a recurring gift, the kept card
    as `stripe:<customer id>:<payment method id>` (encrypted, like any saved card). The donation's `created_by` is
    "Phone donation line". The caller hears the confirmation number and can ask for a receipt (the web page's
    `request_receipt`). A declined card can be replaced (up to three cards a call).
11. **Later payments.** The hourly `recurring-charges` job bills a kept Stripe card with an off-session PaymentIntent
    (customer + payment method) using the organization's Stripe key. Its idempotency key is the schedule and the
    payment's number, the same for every retry of that payment. Cards saved on the web page still go to Sola as before.

Card data never reaches FundBase: only Stripe's ids and the card's brand, last four and expiry. If Stripe's answer
doesn't come back, nothing is recorded as declined: the attempt stays sent, and the office checks it in Stripe.

## What each organization needs

| Where | What |
|---|---|
| Twilio, PCI account ("Fundbase PCI") | PCI Mode on (it is). The number donors call (+18456134801). Account SID and Auth Token. A Stripe Pay Connector connected to the organization's Stripe account. |
| Stripe | The account the connector is connected to. Its secret key, or a restricted key that can write Customers, PaymentIntents and SetupIntents. |
| FundBase | Settings > Messaging > **Donor Phone Line** (Super Admin): number, organization code (only if shared), largest phone gift (default $5,000), Twilio SID and token, Stripe secret key and the Pay Connector's name. The Stripe key and connector name are kept in `integration_keys` with the organization's other keys; secrets are encrypted and the page only shows whether they're set (and test or live mode). |

Costs to know: Twilio about $0.10–$0.15 per card captured (`<Pay>`), plus voice minutes and speech recognition on each
spoken answer; Stripe's own fee on each charge.

## Twilio console steps (Fundbase PCI account)

1. **Voice > Settings > General**: PCI Mode is on (it can't be turned off).
2. **Voice > Manage > Pay Connectors > Stripe Connector > Install.** Accept the terms, give it a unique name (enter the
   same name in FundBase), then **Connect with Stripe** and sign in to the organization's Stripe account (this lets
   Twilio create tokens and charges on it). Start with the connector in **test mode** and Stripe test keys.
3. **Phone Numbers > Manage > Active numbers > +18456134801 > Voice configuration**: "A call comes in" → Webhook
   `https://wwaknikpdquwnphhwzsm.supabase.co/functions/v1/donate-line`, HTTP POST. (Shown on the FundBase settings page.)
4. **Account > API keys & tokens**: copy the Account SID and Auth Token into FundBase (Super Admin).

## To confirm in test mode before going live

- That `tokenType="payment-method"` with the Stripe connector returns a `pm_` id that the organization's own secret key
  can charge (Twilio's docs say it returns "a PaymentMethod object id" but not on which account the object lives).
- A one-time gift, a recurring gift (first charge today), a recurring gift starting later, and the next payment of a
  recurring gift billed by the recurring job.
- A declined test card and a card that asks for verification.

## Bank accounts (ACH) by phone: not offered

Checked 2026-12-17 against Twilio's and Stripe's documentation; phone ACH through `<Pay>` to Stripe isn't clean today:
- Twilio documents `paymentMethod="ach-debit"` for `<Pay>`, but not that its Stripe connector supports it, nor what
  id would come back for a bank account.
- Stripe only debits a **verified** bank account. Instant verification (Financial Connections) can't happen on a call,
  and microdeposits take 1–2 business days, so the first debit couldn't happen during the call.
- A phone (offline) ACH authorization needs its terms read to the donor and kept as evidence (Stripe asks for it in
  disputes), plus a confirmation sent to the donor; Stripe's docs for offline mandate fields are thin.
- Stripe lists off-session ACH (what recurring gifts need) as a private preview.
To revisit: test the Stripe connector's ACH in Twilio test mode, or send bank donors to the web payment page (ACH there
goes through Sola with the donor's consent).

## Known limits

- Refunds and voids of phone gifts are done in Stripe's dashboard for now: the donation's Refund and Void actions send
  to Sola, which doesn't know Stripe's ids, so they fail without moving money.
- The phone line uses the campaign page's rules, which need the page to be taking card donations (Settings > Payments).
- The recurring job picks up schedules for organizations with card processing set up (as before).

## Security

- Every request must carry a valid `X-Twilio-Signature` from the Twilio account of the organization at the number
  called (HMAC-SHA1, checked in constant time); anything else gets 401. JWT verification is off for this function, as
  for the other Twilio webhooks.
- What callers say is kept in `donor_line_calls` (not in Twilio's URLs), deleted when the call ends and after a day.
  The function logs only the step and the error's kind.
- The server-only functions (`donor_line_orgs`, `org_stripe_key`, `donor_line_claim`, `stripe_idempotency_key`,
  `donor_line_begin`, ...) can only be called with the server key.

## Deploying (when approved)

Apply `supabase/migrations/20261222010800_donor_phone_line.sql`; deploy the `donate-line` function with
`--no-verify-jwt`, and redeploy `recurring-charges` (it now bills kept Stripe cards); deploy the site; then enter the
settings and set the Twilio number's webhook. Test with the connector and Stripe in test mode before going live.
