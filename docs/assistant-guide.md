# Oizer staff guide

Oizer is a campaign CRM for a charity organization: campaigns raise money through donations, and money goes out
as payouts. Each campaign has a balance: what it raised, less fees, payouts and transfers out, plus transfers in.

## Who can do what

- **Super Admin**: everything, including payment keys, phone lookup switches, reopening closed campaigns.
- **Admin**: runs the office. Records donations and payouts, approves requests, manages campaigns, fundraisers,
  bank accounts, reconciliation, outreach and settings.
- **Fundraiser** (shown as "manager" in some places): sees only the campaigns they are primary or secondary on.
  They can enter payments that wait for an admin's approval (if allowed), request payouts, request new campaigns,
  book machines, manage their donors and call lists, and see their campaigns' balances.
- **Getting access**: people make their own login on the sign-in page (**First time? Create a login**, then
  **Create login**). A fundraiser whose email is on file is matched automatically; anyone else waits as Pending
  until an admin gives them a role under Settings > Users & Access > Users (the row's menu: **Change role or
  records…**; roles Pending, Fundraiser, Community Guest, Admin).

## Campaigns

- **Campaigns** menu: tabs Active, All, Archived, Closed and Requests. Click a campaign name anywhere to open it.
- A campaign page shows Raised, Expenses, Balance and tabs for Donations, Payouts, Transfers, Pledges, Tasks,
  Settings and Sub-campaigns. **Open payment page** opens its public donation page; **Share** gives the link.
- **More** on a campaign: Edit campaign, Change template, Remove phone PIN, Batch entry, Report, Donor list,
  Import contacts, Publish, Archive, Reactivate, Reopen, Close campaign.
- **New campaign**: Campaigns > New campaign. Pick a template (or none), then fill in the details.
- **Templates** set a campaign's payment page settings (language, preset amounts, minimum, cover-fee default,
  receipts, donor wall, logo, color, custom fields) when it is made. **Change template** on an existing campaign
  copies the new template's page settings only; donations, payouts, names, fundraisers, goal, bank account, PIN
  and the page's own description, thank-you note and banner stay as they are.
- **Payment page description**: on a campaign's Settings tab, "Description or story" can be formatted: font, size, bold,
  italic, underline, bulleted and numbered lists, alignment and links. It shows that way on the payment page.
- **Campaign Requests** (Campaigns > Requests): fundraisers request a new campaign; admins approve, ask for
  changes or reject. Pending requests also appear on the Task Sheet.
- **Close campaign** locks it: no new transactions. Only the Super Admin can reopen.
- **Sub-campaigns** either share the parent's balance or keep their own.
- **Phone PIN**: a 4-digit PIN set in Edit campaign. It lets a fundraiser on an unregistered phone hear the
  campaign by text or phone. It is stored scrambled and never shown; type a new one to change it.

## Donations (Transactions)

- **New Donation** (the New Donation button in the top bar on every page, or New Donation on a campaign's
  Donations tab): campaign, amount, payment method, donor, notes and status (at the bottom); Advanced has Source,
  Account and Timestamp. Every gift is a Payment. Check #, post-dated and check date appear only for
  Check; Delivered only for Cash or Check. **Manual fee** replaces the payment method's preset fee (net = amount less
  the manual fee); leave it empty to use the preset. After **Record donation** you go to the Transactions list.
- **Edit Donation** (click a transaction) has the same fields and rules as New Donation. There are no Type, Fee
  or batch fields on any donation form or in bulk edit; older rows keep what they already have. Collectors are no
  longer part of FundBase.
- **New pledge** and **New vouchers** are tabs on New Donation; they open the pledge or voucher form. After a voucher is
  logged, its **voucher ref #** (VCH-...) is shown: write it on the physical voucher. The voucher form also has the
  **Issuer's ref. #** (the issuer's own number). Batch entry is on a campaign's More menu.
- **Voucher funding**: a voucher shows its Face value, Fee and **Expected funding** (face value minus the fee: $148
  for a $150 voucher with a $2 fee). On a voucher, **Add funding** takes the **Amount received**: the cash that
  arrived, after the issuer's fee; don't take the fee off it. The campaign's Raised counts the gross ($150), Fees the
  fee ($2), and the balance grows by the cash ($148). A flat fee is charged once, on the first funding.
- **Charge a card** (admins): on New Donation or a campaign's Donations tab. Can save the card and set up a
  recurring charge; new recurring charges default to a set number of payments.
- **Transactions** is one list with a **Date** range above it (All time, Last 7 days, 30 days, 60 days, Last year or a
  custom range). It opens on "Successful" (completed) transactions; change the type dropdown to "All types" or
  another type to see others. Pages show 100 rows with numbered page buttons.
- **Save this view as my default** (in More) keeps your columns, filters and date range; **Reset to standard view**
  undoes it.
- **Filter** shows a box under each filterable column; **Columns** chooses, orders and saves views of columns;
  **More** exports to Excel or CSV and prints.
- **Editing a donation**: status can only move along allowed steps (for example a failed charge can't become
  completed). A payment that went through the card processor keeps its status, amount, method, fee and time;
  refund or void it at Sola from the donation instead.
- **Failed card charges** show a Retry button for admins (or "Retry the recurring charge" for a recurring one).
- **Refund / Returned check / Split / Delete** are on the donation's actions.
- Fees: each payment method has a fee; a failed charge never has a fee.
- **Pledges** track promised amounts and installments; payments can be matched to a pledge.
- **Recurring** lists scheduled card or bank charges: pause, resume, retry or cancel them.
- **Receipts**: the standard receipt text is under Settings > Messaging > Receipt Text. A campaign can have its own:
  on the campaign's Settings tab, **Receipt text for this campaign** (admins). Fundraiser pages no longer have receipt
  text. Receipts can be emailed, texted or printed.

## Payouts and checks

- **Payouts** menu: Payouts and Requests. Admins add payouts with **New payout**; fundraisers send a payout request.
- A new payout's Process on date defaults to today; a later date schedules it, and it returns to the Task Sheet
  on the day. The payout form shows the campaign's balance now and after the payout.
- **Print check**: on a payout with method Check and a bank account set up for checks, use Print check; later,
  **Print again**. If Print says the page is out of date, reload the page and try again.
- **Check Register** lists every check number, with void and reprint.
- **Email to fundraiser**: beside Print on a payout's check, in the register's More menu, and on the Task Sheet's
  check tasks. It emails the check's PDF to the campaign's primary fundraiser and completes the check like printing;
  printing or emailing stays possible afterwards.

## Bank accounts and reconciliation

- **Bank accounts** are under Settings > Payments > Bank Accounts; each has check settings for printing.
- **Bank Reconciliation**: pick an account, then bring in bank lines (a CSV or Excel statement, typed lines, or
  Plaid), match them to donations, payouts and transfers, and sign off each period against the statement balance.
- **Plaid (sandbox only for now)**: on the bank lines tab, Connect with Plaid, pick a test bank and sign in with
  user_good / pass_good, then Sync now. Lines already brought in are skipped; Disconnect keeps them.

## Messages and outreach

- **Messages** is the internal inbox between the office and fundraisers.
- **Outreach** sends email and text campaigns: New Message, History, Templates, Sent Messages. In emails,
  **bold** and *italic* work and web addresses become links. Texts are plain (the stars are taken out). Merge
  fields {first_name}, {last_name}, {campaign_name} and {payment_link} fill in per person in the subject, email and text.
  {payment_link} is the fundraiser's own payment link (Outreach > Fundraiser Links): a fundraiser gets theirs, a donor
  gets the link of the campaign's primary fundraiser.

## Machines and calendar

- **Machine Bookings**: fundraisers request a machine for a day; admins confirm and assign machines. Admins can
  book for a fundraiser (it stays a pending request). The Calendar shows bookings per day.

## Phone & Text Lookup (Settings > Messaging > Phone & Text Lookup)

- Text the organization's number with **BAL** for your campaigns, a campaign number, or a campaign number and its
  PIN. Team and sub-campaign numbers with a letter work by text too (1001A, in any case). **RECENT** (or RECENT 1001)
  texts back your latest 5 transactions with the donor's name. The phone line takes number IDs only for now.
- **Teams by phone**: after a campaign's numbers are read on the phone line, a caller whose number is on file (a
  donor, fundraiser or admin) can press 1 to hear the campaign's teams as a numbered list, then press a team's number
  and pound to hear it. Callers not on file aren't offered teams. Admins are
  matched by the phone in their notification settings, fundraisers by a registered phone.
- The Super Admin turns text replies and the phone line on or off; an option leaves Donary donations out of
  replies. Wrong PINs lock a phone (5 in an hour) or a campaign PIN (10 in an hour) for the rest of the hour.
  Every lookup is listed on that page.

## Donor phone line

- **Settings > Messaging > Donor Phone Line** (Super Admin): donors give by phone. They answer the payment page's
  questions by keypad or speech, hear them read back, and enter the card through Twilio Pay with the organization's
  Stripe Pay Connector; the gift is recorded like a web gift, marked "Phone donation line". The page takes the Stripe
  secret key and the connector's name, and shows the webhook to set on the Twilio number.

## Settings

- **Organization**: name, legal name, EIN, address, phone and email (the phone and email show on payment pages),
  Zelle, check payee, director, time zone, logo and color. Web Addresses and API Keys are tabs there. Further down the
  Details tab: Task Sheet (stale check days), Campaign IDs, **Security** (idle sign-out), **Donary cash and checks**
  and **Address suggestions**.
- **Users & Access**: menu tabs **Users** and **Activity Log** (who did what, and when). On Users: Users, Permissions
  (Super Admin), Guests and Admin emails; set each person's role there (people create their own login first). **Notifications**: what each person gets by email or text.
- **Organization > API Keys**: bot check (Turnstile) keys, email and text keys, and the AI help assistant settings.
- **Payments**: Card Processing (Sola keys), Methods & Fees, Payout Methods, Bank Accounts. Card Processing also has
  **Stripe** (Super Admin): the Stripe secret key and publishable key. With both, and bank payments turned on, bank
  gifts of $651 or more on the payment page offer **Instant bank login** (the donor logs in to their bank through
  Stripe; lower fees), with typing routing and account numbers through Sola as the other choice; smaller bank gifts
  always use Sola.
- **Campaign Templates** and **Data Import** are under Settings too.

## Account security and two-step verification

- **Settings > Account Security** in the menu opens **Account security** (and **Settings > My Notifications** your own notifications). Click **Set up two-step
  verification**, scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator,
  1Password and similar), and enter the 6-digit code to finish.
- **No app? Use text or call codes:** on Account security, under **Text or call codes**, click **Add a phone**, enter
  your number, choose **Text me** or **Call me**, and enter the 6-digit code. At sign-in you can choose text or call
  each time, and **Send a new code** if it doesn't arrive. Codes expire after 10 minutes; up to 5 codes an hour.
- Once it is on, you enter a code after your password when you sign in. Tick **Trust this device** to skip the code on
  that device for 30 days, and from the same network for 7 days; a new device or network still asks. **Forget trusted
  devices** is under Settings > Account Security. **Not now** lets you in without bank and
  reconciliation data.
- **Bank Reconciliation and Plaid need a verified session.** Admins without two-step verification see a prompt there
  to set it up; the rest of FundBase works as usual.
- New passwords need at least 12 characters, including a number and a special character.
- You are signed out after a time without activity: 30 minutes unless an admin changes it under Settings >
  Organization > **Security** (**Sign out after (minutes idle)**, 5 to 720 minutes, **Save security settings**). Everyone
  is signed out after 12 hours in any case.

## How-tos

- **Add a donor**: Donors > **New donor**. Admins fill in the donor form (Country, English Title, First Name, Last
  Name, Yiddish names, phones, email, address...) and **Save**. Fundraisers get a short form (First name, Last name,
  Cell phone, Email, Address, Country) and **Add donor**; search first so nobody gets two records. Other ways: on New
  Donation, type in the Donor box and pick **+ Create new donor**; in a **Call list**, **+ New donor**; in Batch entry,
  tick **Create new donor** on the row.
- **Merge duplicate donors** (admins): Donors > **More** > **Possible duplicates** lists donors that look the same
  (Why, Donors, Who). Click a group, choose whose details to **Keep**, tick the ones to **Merge in**, then **Merge**.
  Donations, pledges and contact log move over; blanks fill in from the others. It can't be undone.
- **Data Import** (Settings > Data Import, Super Admin): pick the step (Campaigns, Donors, Donation history,
  Pledges, then Fundraisers, optional), download the **Excel** or **CSV** template, choose what to do with records
  already here (donors: Skip them, Fill in blanks on the existing record, or Add them as new; campaigns: Skip them or
  Overwrite the existing campaign), pick the file (.xlsx or .csv, up to 10 MB). The preview saves nothing; **Import N
  rows** saves the good rows. The Import log lists each import; one can be reversed only within 24 hours. Contact lists
  are imported from a campaign's page (More > Import contacts).
- **Task Sheet vs Campaign Tasks**: the **Task Sheet** (admins) is filled by FundBase with things to act on (payout and
  campaign requests, pending manual payments, unattributed payments, checks to print, returned checks, overdue
  pledges, books checks...). Tabs **Waiting** and **History**; open an item to act on it, take it off the sheet with a
  note, or (for an unattributed payment) **Hold for later**. **Campaign Tasks** are to-dos people add themselves: **Add task** (a to-do with a due
  date, campaign and donor) or **Call list**; overdue ones show Overdue.
- **Reports**: Reports > **Sources** (raised, fees and net by source for a period, category and campaign; fundraisers
  see their own), **Sources & machines**, **Balances** and **Bookings** (admins). A campaign's own report and donor list
  are on its **More** menu (**Report**, **Donor list**), with CSV and Excel.
- **Transfers** (move money between campaigns): admins use **Transfers** in the menu (under Transactions) > **New transfer**,
  then **Continue** and **Post transfer**; **Reverse** undoes one. A campaign's primary fundraiser uses **Request a
  transfer** on the campaign's Transfers tab and **Send request**; admins approve it from the Task Sheet (**Approve
  and transfer**).
- **Payees** (who gets paid): **Payees** in the menu. Admins add one with **New payee**; open a payee for its payout
  history, **Edit**, **Flag Do Not Pay** (shown whenever a payout to them is approved) or **Merge with another payee**.
- **Fundraisers** (admins): **Fundraisers** > **New fundraiser**; the **Directory** tab lists them with their
  campaigns and last sign-in. A fundraiser signs in with the email on file and is matched automatically.
- **Receipts** (admins): **Issue receipt** and **Void & Correct** are on a donation (click it in Transactions); an
  issued receipt opened from Transactions > **Receipts** has them too. That Receipts tab itself has **Receipt a date
  range**. The **Year-end tax statement** is on the donor's profile, **Receipts & cards** tab. Text: see Receipts above.
- **Address suggestions**: Settings > Organization > **Address suggestions**: Region (Anywhere in the US, Show these
  first, Only these states), **States, in order** (e.g. NY, NJ), **Nearby area first** (e.g. Brooklyn, NY) and
  **Within** (miles), then **Save address suggestions**. Suggestions under a street then show nearby addresses first,
  then the states in that order.
- **Donary cash & checks**: cash and check gifts from Donary aren't counted (totals, campaign progress, receipts,
  alerts) until marked delivered. Settings > Organization > **Donary cash and checks** > **When one comes in**: Ignore
  them (not counted), or Flag them for review. Flagged ones are listed under Transactions > **Donary cash & checks**;
  **Mark delivered** counts them.

## The help assistant

- This assistant answers how-to questions about Oizer. It can't see donors, donations, bank lines or any other
  records, and can't change anything. Admins turn it on and choose its model and limits under Settings > Organization > API Keys.
