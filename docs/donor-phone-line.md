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
7a. **How to pay** (2026-12-27): only what the campaign's page takes is offered; with nothing but cards, straight to
   the card.
   - **1 Credit or debit card**: `<Pay>` to Stripe (steps 8–11).
   - **2 Charity card** (when the page takes any): see 7b.
   - **3 Bank account** (whenever the page takes bank payments, one time or recurring, no email needed): see 7d.
   - **4 Not sure if it's a credit card or a charity card** (when the page takes charity cards and the organization has
     prefixes for them): see 7c.
7b. **Charity (DAF) card**: OJC, Pledger, Matbia or Donors Fund (only those the organization takes, Settings >
   Payments). The caller keys in the card number. Its program comes from the organization's **charity card prefixes**
   (longest match). A Visa, Mastercard, American Express or Discover number (4, 51–55, 2221–2720, 34/37, 6011, 644–649)
   is turned away before Sola and not kept. Discover's 65 range is the exception, because charity cards sit in it
   (Pledger 659997, Donors Fund 659999); a 65 number that isn't on the list is treated as unknown. An unknown number
   (with more than one fund taken) gets the program menu: just Pledger or Donors Fund when it starts with their shared
   6599, otherwise every fund taken. Then the expiry and CVV as that fund needs them (OJC and
   Matbia: expiry; Pledger: expiry and CVV; Donors Fund: a 3-digit CVV, no expiry; `fundCards.ts`). The parts are held
   encrypted between steps (`donor_line_fund_put`, never in the call's answers), taken once (`donor_line_fund_take`),
   and sent straight to Sola as the web page sends them (`grant:Recommendation` with the organization's Sola key); the
   answer is recorded by `record_gateway_result`. A refusal is read out with the web page's friendly fund message, and
   the caller can try again or pay another way. Recurring works as on the web page: Sola's token is kept and the
   recurring job bills it. Charity cards aren't payment cards under PCI, so they don't go through `<Pay>`.
7c. **Not sure (option 4)**: the caller keys in **only the first four digits**. On a charity prefix, the caller keys in
   the rest of that card's number (then expiry and CVV as 7b). When a longer prefix starts with those four (6599 is
   both Pledger 659997 and Donors Fund 659999), two more digits are asked for; if the six match neither, the caller
   is asked: a Pledger card, a Donors Fund card, or a credit or debit card. Never more than six digits before the
   card is known to be a charity card (a card's first six digits aren't protected card data). Anything else goes to
   `<Pay>` as a credit or debit card, and the digits keyed in aren't kept. The first digits of a charity card are held
   encrypted like the rest of it.
7d. **Bank account (option 3, ACH, to Sola; 2026-12-28)**: offered whenever the campaign's page takes bank payments
   (Settings > Payments), for one-time and recurring gifts, with no email needed. The caller chooses checking or
   savings, then the organization's ACH authorization wording (the web page's) is read out, with the amount and, for a
   recurring gift, the schedule, and the caller presses 1 to agree (2 goes back to the payment menu). Then the
   **routing number** (9 digits, checked with the ABA checksum) and the **account number** (4 to 17 digits) by keypad.
   Both are held encrypted between steps in `donor_line_calls` (`donor_line_fund_put`, the charity card's holder;
   never in the call's answers) and taken once (`donor_line_fund_take`). The gift is opened with the page's rules
   (`donor_line_begin_bank`, through `begin_public_payment`), and the agreement is kept with it: the wording, the time,
   the number called from, how it was given, the account type and its last four digits (never the numbers). The
   account goes straight to Sola as the web page sends it, with the organization's Sola key: `check:sale` with the
   amount, or `check:save` for a recurring gift that starts later (`xRouting`, `xAccount`, `xAccountType`, `xName`).
   Sola's answer is recorded by `record_gateway_result` like a web bank gift (settles in 1–3 business days; returns
   come through Sola's webhook). For a recurring gift Sola's token is kept and the recurring job bills it like a web
   bank gift. A refusal is read out, and the caller can try again or pay another way.
   (The Stripe `<Pay ach-debit>` and micro-deposit route of 2026-12-27 isn't used any more; its functions and the
   `stripe_ach` column stay in place, and the hourly check finds nothing to do.)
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

## From the campaign balance line

When the organization's donor phone line is on, its campaign balance line (`voice`) opens with "To check a campaign
balance, press 1. To make a donation, press 2." Pressing 2 says "Transferring you to our donation line." and dials the
organization's donation number (`<Dial answerOnBridge>`), passing the caller's own number as the caller ID when it's a
real E.164 number, so the donation line still sees the donor's number. A wrong key or no key asks again (three
times); if the donation line doesn't answer, the caller is told and the call ends. The number comes from
`phone_donation_number` (the donor phone line's number, only while it's on, and never the number called). Without
the donor phone line on, the balance line opens straight on the campaign number, as before.

## Charity card prefixes

Settings > Messaging > Donor Phone Line > **Charity Card Prefixes**: each organization's own list (prefix → program),
in `charity_card_prefixes`. Admins see it; the Super Admin adds, edits and removes. Every organization starts with
Matbia 8628, OJC 6900, Pledger 659997 and Donors Fund 659999 (new organizations too); add others there, no code
change. Pledger's and Donors Fund's both start with 6599: six digits tell them apart, and when only the four match the
caller is asked which (a prefix is on the list once, so 6599 isn't a row of its own).
A prefix is 4 to 6 digits, and Visa, Mastercard, American Express and Discover ranges (except Discover's 65) are refused.
Only programs the organization takes (Settings > Payments) are used.

## Voids, refunds and cancelling (from FundBase)

A phone gift is voided or refunded from the donation in FundBase, like a web gift: the panel says **Stripe** and the
buttons **Void at Stripe** and **Refund at Stripe** (a gift is Stripe's when its charge's reference is a PaymentIntent,
`pi_...`). Nobody needs Stripe's dashboard.
- `begin_card_reversal` checks and records the request as the admin, exactly as for Sola (admins only, a completed
  payment, no void after a part refund, a part refund only up to what's left).
- The `payments` function then claims it with `claim_stripe_reversal` (marked as sent, so it can't be sent twice, to
  Stripe or to Sola; a Sola gift's reversal is passed by and goes to Sola as before) and calls Stripe with the
  organization's Stripe key:
  - **Void**: a charge not captured yet is cancelled; a captured one (phone gifts are captured at once) is refunded in
    full, as Sola's `cc:voidrefund` does. The donation becomes voided.
  - **Refund**: all of it (Stripe refunds what's left of the charge), or part (the amount, in cents). A part refund is
    its own negative donation, as for Sola.
  - Every call has an idempotency key from the reversal's own invoice (`<invoice>-refund` / `<invoice>-cancel`), so a
    resent request never refunds twice.
- Stripe's answer is recorded by `record_stripe_reversal`: `record_gateway_result` as for Sola, then the donation's
  notes say "Voided at Stripe" / "Refunded at Stripe, ref re_..." (in the same transaction). A refusal (already
  refunded, more than is left) is shown with Stripe's message and changes nothing. If Stripe's answer doesn't come back,
  the reversal stays pending and the office checks it in Stripe before trying again.
- A charge made later on a kept phone card (Charge on the donor's saved card) also goes to Stripe, never to Sola.

**Cancelling a recurring gift** (Recurring > Cancel) sets the schedule to cancelled with no next date; the recurring job
only bills active schedules, so nothing more is charged. Pausing works the same way until it's resumed. The card stays
on the Stripe customer, as a Sola token stays at Sola: FundBase charges it only for an active schedule or when the
office charges it, and deleting the saved card in FundBase ends any schedule it pays for. It isn't detached at Stripe
(that would need a call from the server when a card is deleted; it can be added if wanted).

## What each organization needs

| Where | What |
|---|---|
| Twilio, PCI account ("Fundbase PCI") | PCI Mode on (it is). The number donors call (+18456134801). Account SID and Auth Token. A Stripe Pay Connector connected to the organization's Stripe account. |
| Stripe | The account the connector is connected to. Its secret key, or a restricted key that can write Customers, PaymentIntents, SetupIntents and Refunds. |
| Sola | For charity cards and bank accounts by phone: the organization's Sola key (Settings > Payments), with ACH and each charity card turned on there, as for the web page. |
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
- A void, a part refund and a full refund from the donation in FundBase, and cancelling a recurring gift.
- Option 2 and 4 with each charity card the organization takes, and a credit card keyed into option 4.
- Option 3 with Sola's test bank account (sandbox key): a one-time gift, a recurring gift and its next payment billed
  by the recurring job, and a refused routing number.

## Bank accounts (ACH) by phone

Option 3 sends the account to Sola, like the web page (Shulim, 2026-12-28: no email or micro-deposits for donors).
The bank account numbers are keyed in on the call: they pass through `donate-line` once, are held encrypted for the
few seconds between keypad steps and are never logged or kept in the call's answers. The authorization the caller
agreed to (read out, pressed 1) is kept with each gift.

## Known limits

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

Done through `20261222011000` (22cadc6, deployed 2026-12-17). Next: apply
`20261222011100_phone_line_prefixes_ach.sql` and `20261222011300_phone_line_bank_sola.sql` (both additive), then
redeploy `donate-line` (`--no-verify-jwt`) and `recurring-charges`, and deploy the site (Charity Card Prefixes
settings). Test with the connector and Stripe in test mode, and Sola's sandbox, before going live.
