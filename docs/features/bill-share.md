# Bill Share

Bill Share is a Lantern-only attribution ledger. Firefly III stays the system of record for transactions, categories, and balances. Bill Share never writes splits back to Firefly.

Every expense starts as 100% Self. A category fraction moves a standing share to other parties. A journal pin overrides one Firefly split when that bill differs from the category.

## Screens

The sidebar group **Bill Share** has three tabs:

| Tab | Purpose |
|---|---|
| Parties | Add, rename, reorder, and remove parties. Self can be renamed and cannot be removed. |
| Categories | Unanchored editor for a period: drag order, hide, fractions, and journal pins. Save rule highlights while a row’s fractions have unsaved edits. |
| Report | One statement. Pick a period and an anchor party. Issue a frozen PDF. |

Read permission opens Report and downloads issued PDFs. Write permission edits parties, fractions, pins, order, hide, and issues a PDF.

## Resolution

For each Firefly journal in the period:

1. A valid journal pin wins. A pin is valid when its dollar shares sum to the current Firefly amount.
2. Otherwise the category fraction, if one is set.
3. Otherwise 100% Self.

The leftover cent goes to Self. If Firefly later shows a different amount, the pin is stale and the category rule applies until the pin is entered again. Pins attach to the Firefly transaction journal id of the split line. A pin whose journal is gone stays listed as an orphan.

Loan-split principal, interest, and escrow are separate journals after a split. Set fractions on those post-split categories.

## Report

A line is included when the anchor party's share is greater than zero. Bill total stays the full bill even when a party column is off. Each party column shows the dollar share and the calculated percent of that row's bill total. The percent comes from the resolved dollars, so a pin or a mix of pins can differ from the standing category fraction. Column switches are stored per anchor. Show transactions lists the journals that add up to each category row. A range longer than one month prints month subtotals in a separate table; those rows are not categories.

Issued PDFs are stored under the Lantern data directory. Downloading a library row returns the same file after later fraction or pin edits. Issuing the same period again creates a new library row.

File name: `bill-share-<anchor>-<period>.pdf`, for example `bill-share-spouse-2026-03.pdf`.
