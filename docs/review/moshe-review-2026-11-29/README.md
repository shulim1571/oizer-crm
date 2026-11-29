# Moshe's site review fixes: before and after (sample data only)

Before is the live site's code (43f9d6c); after is branch `fix/moshe-review`. Both are local builds answering every
request with made-up sample data, so the figures are illustrations, not the real books.

| Pair | Shows |
|---|---|
| 01-campaigns | A campaign with a team: Raised, Fees and Expenses now include the team ("with teams"), so the row adds up to its Balance |
| 03-transactions | Heading names the type shown ("Transactions: Successful"); summary says "7 of 8 transactions counted" |
| 06-dashboard | Books health says which findings were dismissed on the Task Sheet and how many are waiting; below-zero label says "of every status" |
| p1/p2/p4 phone | Two-row top bar on a phone: search and Campaign ID have room, nothing past the edge |
| p3-calendar-phone | Booking calendar on a phone: "2/10" per day instead of "1 of 10 machin…" and cut-off names |
| r1-donors-quote | Searching donors for a lone quote mark finds nobody and says what to type (before: everyone) |
| r2-new-payout-over | A payout above the balance: a clear warning before saving; it can still be saved (the same warning shows when approving a request, and in the fundraiser's Request a payout) |

Not shown as pictures (tested instead): Dashboard and Reports agree on raised, payment methods grouped whatever their
case, sources that landed in Other shown where they belong (unregistered machines, DP_ device keys, Cartis, Scheduler),
"1 donor matches", Balance after on campaigns with over 1,000 lines, icon-button labels for screen readers.
