# Donor phone line

Donors give by phone. The caller answers every question the campaign's web payment page asks, hears it all read
back, then enters the card through Twilio `<Pay>` with the organization's **Stripe Pay Connector**. Built on branch
`feat/donor-phone-line` (Shulim, 2026-12-16; payment route changed from Enigma Vault and Sola to Stripe the same day).
Not deployed, migration not applied: the Stripe account isn't connected in Twilio yet.

## How a call goes

Streamlined 2026-12-28 (Moshe Henig's request, approved by Shulim): four steps before paying, one time, no other
questions. Every `<Say>`, and `<Pay>`'s own prompts, use one male voice (`Polly.Matthew-Neural`).

1. **Organization.** From the number called. If organizations share a number, the caller enters the organization's code.
2. **Campaign** number (keypad). Teams aren't asked: the gift goes to the campaign itself.
3. **Amount** in dollars (star for cents), or one of the page's amounts when the page takes no other amount. The page's
   minimum and the line's largest phone gift apply. No processing-fee question; always one time.
4. **How to pay**: 1 credit or debit card, 2 charity card (only when the page takes charity cards; otherwise straight to
   the card). No bank account option and no "not sure" option.
   - **Card**: the gift is opened (`donor_line_begin_quick`, with the page's rules), then `<Pay chargeAmount="0"
     tokenType="payment-method">` takes the card on Twilio's PCI account and sends it to Stripe through the
     organization's Stripe Pay Connector; Twilio hands back only a PaymentMethod id. `donate-line` marks the attempt as
     sent (`donor_line_claim`) and charges it with the organization's Stripe key (a PaymentIntent, idempotency key from
     the invoice). A card that would need extra verification counts as declined.
   - **Charity card** (OJC, Pledger, Matbia or Donors Fund, those the organization takes): the caller keys in the card
     number. Its program comes from the organization's **charity card prefixes** (longest match); a Visa, Mastercard,
     American Express or Discover number (4, 51–55, 2221–2720, 34/37, 6011, 644–649) is turned away before Sola and not
     kept (Discover's 65 range is the exception, because charity cards sit in it). An unknown number gets the program
     menu (just Pledger or Donors Fund when it starts with their shared 6599). Then the expiry and CVV as that fund needs
     them (`fundCards.ts`). The parts are held encrypted between steps (`donor_line_fund_put`, never in the call's
     answers), taken once (`donor_line_fund_take`), and sent to Sola as the web page sends them (`grant:Recommendation`,
     the organization's Sola key). A refusal is read out with the web page's friendly fund message.
5. **The donor.** The caller's number (caller ID, `From`) is the donor's phone. `donor_line_begin_quick` matches it to
   a donor on file (last ten digits) and makes that donor the gift's donor; otherwise the gift keeps the number and a
   donor with just that phone (no name) is added when it's approved, and the gift reads "Phone donor". With no caller
   ID, the gift has no donor until a receipt is asked for. A required question on the campaign page isn't asked by
   phone; its answer reads "Not asked (phone)". The gift is recorded by `record_gateway_result`, like a web gift,
   marked "Phone donation line".
6. **Receipt (optional).** After "Thank you. Your gift of ... went through", the caller hears "Would you like a receipt
   for this donation? Press 1 for yes, or press 2 for no." 2 or no answer: thanks and goodbye (the gift is already
   saved). 1: first name, last name and email, each spoken and read back to confirm (emails spelled out). They go on the
   gift (`donor_line_receipt`); on the donor they only fill blanks (a donor's details on file are never replaced); a
   gift with no donor gets one, found or added by the email. Then the receipt is requested for the office
   (`request_receipt`, on the Task Sheet), as from the web page's thank-you. If nothing is heard three times, or the
   save fails, the caller is told the gift is saved and to call the office for the receipt.

Card data never reaches FundBase: only Stripe's ids and the card's brand, last four and expiry. If Stripe's answer
doesn't come back, nothing is recorded as declined: the attempt stays sent, and the office checks it in Stripe.

(Before 2026-12-28 the line asked every question of the web page, read the gift back, and offered recurring gifts, bank
accounts and a "not sure" option. Those steps are gone; their server functions stay in place, unused by calls.)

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

**Twilio Pay fee on the gift** (Shulim, 2026-12-27): each phone card gift taken through `<Pay>` has the organization's
Twilio Pay fee added to its processing fee, on top of the online card fee, so its net shows what's left
(`donor_line_record_card`: `record_gateway_result`, then the fee added once, on the first approval, with a note on the
gift). $0.15 unless changed under Settings > Messaging > Donor Phone Line (`donor_line_settings.pay_fee`, Super Admin;
0 for none). Not added to charity card gifts (Sola, no `<Pay>`), web gifts, declines, or gifts recorded before this.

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
`20261222011100_phone_line_prefixes_ach.sql`, `20261222011300_phone_line_bank_sola.sql`,
`20261222011500_phone_donation_transfer.sql`, `20261222011600_phone_line_quick.sql`, `20261222011700_phone_campaign_as_ids.sql`,
`20261222011800_phone_donation_source.sql` and `20261222011900_twilio_pay_fee.sql` (all additive), then
redeploy `donate-line` (`--no-verify-jwt`) and `recurring-charges`, and deploy the site (Charity Card Prefixes
settings). Test with the connector and Stripe in test mode, and Sola's sandbox, before going live.
