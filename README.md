# Money Checker

Read your bank statement PDFs and see where your money went, month by month.

**Open it:** https://arringtonc.github.io/money-checker/

## Your data stays with you

- Money Checker runs entirely in your browser. Your PDFs, transactions and answers are never uploaded or sent anywhere.
- Everything is kept in this browser on this computer (localStorage and IndexedDB). Another browser or computer starts empty.
- To keep a copy, use **Save a copy** on your profile page. The copy holds checked bank statements, their transactions, paydays and bills. Card statements and recurring answers stay only in this browser for now.

## What it does

- **Statements folder.** Drop statement PDFs. Every account balance is checked against the PDF.
- **A month.** Money in, money withdrawn from bank accounts, card purchases, and money moved between your accounts, each kept apart so nothing is counted twice.
- **Find any charge.** Type part of a name, the bank's words, an amount or a date in **Find a charge** or on the **Transactions** tab. Every line read from your PDFs is there, whatever its category, and each opens its PDF line and every other time it was charged.
- **Recurring payments.** Under Bills: what repeated this month, roughly when it comes next, and what changed. Paid means found on a statement; anything ahead is an estimate. When the statements can't tell, it asks.
- **Compare spending.** The same days of this month and last month, on the accounts that cover both. Tap a line to see the entries behind it and the PDF line they came from.
- **Questions.** When a statement can't tell (a transfer to an account number, a card payment, a brokerage withdrawal), Money Checker asks instead of guessing. Every answer has Undo.
- **Paychecks.** Optional. Pick your paycheck deposit to compare paycheck periods.

## Statements it can read

- Redstone Federal Credit Union (every account in one PDF)
- Chase credit cards

Other banks: the PDF waits in the Statements folder as "Waiting for support". Use **Report this file** to say which bank. It opens a public report on this page. The report never includes the PDF, account numbers or balances.

Scanned PDFs and pictures of statements can't be read. Download the statement PDF from your bank's website.

## For developers

- Plain HTML and JavaScript, no build step. Open `index.html`, or serve the folder.
- Tests: `npm install && npm test`. They use the made-up statements in `fixtures/`.
- `tools/` writes the made-up fixture PDFs; `tools/make-samples.js` rebuilds `samples.js` for the "Try a sample" button.
- `vendor/` holds pdf.js 3.11.174 (Apache-2.0, see `vendor/pdfjs-LICENSE`).
