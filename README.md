# Trickle

Trickle finds forgotten subscriptions and repeating payments in your bank
statements and shows what they cost you in a year. It works on ordinary bank
PDF statements. Everything
sits in one offline `index.html`: there is no account and no server, there is
no cost, and there is no network use — the page never connects anywhere.

## How to open it

**https://gokuljeyapaul.github.io/trickle/**

Trickle is a single page with nothing to install for the person using it.

- **From the disk.** Build the page once (see below), then open `index.html`
  from the disk by double-clicking it, or by dropping it into a browser window.
  It works the same with Wi-Fi switched off.
- **From GitHub Pages.** Put the repository on GitHub and turn on Pages for the
  branch that holds `index.html` at the top. GitHub then serves that same file;
  nothing else is needed and no build step runs on the host.

The page has one account and one currency per reading. It never converts money,
and it never adds two accounts into one number: if your files disagree it says
so instead of mixing them.

## What it does

- You drop in bank PDF statements (or pick them with "Choose files"), several
  months at once; Trickle joins them and counts each payment once.
- It finds what repeats — weekly, monthly, quarterly and yearly — with some
  wobble in the dates and small changes in the amount.
- It shows one large number: what those payments trickle away in a year. Each
  repeating payment gets a card with its name, how often it comes, the price
  now, what you have paid so far, and when the next payment is likely.
- It points out a price rise, a cheap first month, two services of the same
  kind, and a payment that seems to have stopped.
- You mark a payment "Keep" or "Cancel"; the yearly number reacts, and you can
  download `trickle-reminders.ics` with an all-day event and an alarm three
  days before the next payment.
- It checks each statement against its own opening and closing balance and
  shows the lines it read, with card and account numbers masked.
- Press "Try it with made-up data" to see the whole thing without a file.

Everything happens in your browser. Nothing is uploaded, nothing is stored:
there are no cookies, no browser storage, no analytics and no error reporting.
The page carries a Content-Security-Policy that makes the browser refuse every
connection, and "How can I be sure?" on the page tells you how to check that
yourself in a minute. If you open Trickle at its web address, GitHub delivers the
page and can see that someone opened it, as with any website; your statements
still never leave your device.

## What does not work yet

These are known limits, written down so you can judge whether Trickle fits your
statements:

- **Scanned statements.** A PDF that is only a picture — a scan or a photo with
  no text layer — cannot be read. Trickle has no OCR. It says so in plain words
  when you add such a file; download the bank's text PDF instead.
- **Private transfers.** Payments to and from private people are left out by a
  best-effort filter over transfer wording and personal names. It is a
  heuristic, not a guarantee: an oddly named merchant may be dropped, and a
  person who looks like a merchant may be shown. The page says how many
  transfers it left out.
- **Unknown bank layouts.** One positional reader reads the five layouts the
  tests prove, one of them generated in a layout the reader was never written
  against. That shows the method works; it does not mean it reads every bank.
  An unusual layout may need a new fixture and a fix.
- **Apple iPhone from a saved file.** Chrome from the disk on a desktop and a
  phone-sized window are proven. Opening the saved file from the iOS Files app
  may refuse to add files there; use a browser or a static host instead.
- **Small print.** In some layouts a line of small print under the table can end
  up in the name of the last payment on a page.
- **Other formats.** No CSV, OFX, QIF, XLS or e-mail forwarding.

Recurrence is a judgement: three sightings can also be a coincidence, so
payments that do not fit are marked "Not sure" with a reason rather than
counted, and "Not sure" and stopped payments never enter the yearly number.

## Working on the code

Trickle needs Node 20+ and `npm`, but only for development. The built page needs
neither.

```
npm ci          # install the exact dependencies from package-lock.json
npm run build   # write index.html at the repository root from src/
```

The build is a small Node script, not a bundler: it inlines `src/style.css`, our
JavaScript and the Mozilla PDF reader (pdf.js 6.5.438, Apache-2.0, unchanged
between markers that name its version and licence) into `index.html`. A rebuild
from the same sources gives the same bytes.

The test suite is not part of this repository yet.

No model and no paid service is used anywhere; every answer is deterministic.
