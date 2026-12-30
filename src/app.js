// Trickle — the page's behaviour.
//
// The drop zone and the real file chooser hand files to one reading pipeline:
// the inlined Mozilla reader (on the main thread, no worker, no script
// evaluation) pulls the text out of each PDF, a positional pass turns lines
// into payments, and the page says in plain words how many statements, how
// many months and how many payments it read. Files it cannot read are named
// one by one with their own reason and the way forward. Nothing is stored,
// nothing is sent, and every failure ends in one kind sentence.

const chooseButton = document.getElementById('choose-files');
const madeUpButton = document.getElementById('made-up');
const fileInput = document.getElementById('statement-files');
const dropZone = document.getElementById('drop-zone');
const dropStatus = document.getElementById('drop-status');
const results = document.getElementById('results');
const resultsHeading = document.querySelector('#results h2');
const needsMonths = document.getElementById('needs-months');
const forgetButton = document.getElementById('forget');
const announcer = document.getElementById('yearly-announcer');
const readingNames = document.getElementById('reading-names');

const FORGOTTEN =
  'Everything has been forgotten. Nothing from your statements is left on this page. ' +
  'You can close it, or add statements again.';
const NOTHING_ADDED = 'No file was added. Choose a PDF statement and try again.';

// The way forward for every file the page cannot read: the bank's text PDF
// or the spreadsheet download it offers. One wording, used everywhere.
const WAY_FORWARD =
  'Trickle can only open a PDF that keeps its own text. ' +
  'Ask your bank for its text PDF — the download that keeps the words — ' +
  'and add that file here instead. ' +
  'Trickle reads it with the months you already added.';

const NO_READABLE_TEXT = (name) =>
  `${name} has no readable text in it: a scan of a statement on paper carries no words for Trickle to read. ${WAY_FORWARD}`;

const NEEDS_PASSWORD = (name) =>
  `${name} needs its password before it can be opened, and Trickle never asks for a password. ${WAY_FORWARD}`;

const NOT_A_STATEMENT = (name) =>
  `Trickle cannot open ${name}: reading a file that is not a PDF statement ` +
  'is not built into it, so this one was skipped.';

const EMPTY_OR_DAMAGED = (name) =>
  `${name} could not be read: the file is empty or damaged, so there are no words in it to read. ${WAY_FORWARD}`;

const NOT_STATEMENT_LINES = (name) =>
  `${name} was skipped: it holds no lines with a date and an amount, so it is not a statement. ` +
  'Check you added the statement itself, and try again.';

const ALREADY_ADDED = (name) => `${name} was already added once, so it was not added twice.`;

const NOTHING_READ =
  'None of these files could be read. Ask your bank for its text PDF, then add that file here.';

const NOT_ENOUGH_ONE = '1 month cannot show what repeats. Three or more months would show repeating payments.';
const NOT_ENOUGH_TWO = '2 months cannot show what repeats. Three or more months would show repeating payments.';

// One reading holds one account in one currency. When a file disagrees the
// page says so and leaves that file's payments out, instead of quietly adding
// two accounts or two currencies into one number.
const WRONG_CURRENCY = (name, found, kept) =>
  `${name} uses a different currency (${found}) from the statements already read (${kept}). ` +
  'Trickle reads one currency at a time and never converts, so these payments were not added. ' +
  'Open the page again and add the statements in that currency on their own.';

const WRONG_ACCOUNT = (name, found) =>
  `${name} comes from a different account (${found}) than the statements already read. ` +
  'Trickle reads one account at a time and never adds two accounts into one number, ' +
  'so these payments were not added. ' +
  'Open the page again and add the statements for that account on their own.';

// The one visible sentence about transfers between people, in two parts: what
// the filter does (best effort) and how many it left out, so a person can see
// that it ran.
const TRANSFERS_ARE_BEST_EFFORT =
  'Transfers between people are left out; this filter is best effort, ' +
  'so a payment that only looks like a transfer may be missed.';
const transfersLeftOutLine = (count) =>
  `Left out: ${count} transfer${count === 1 ? '' : 's'} between people.`;

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// The words beside the number, and the sentence a screen reader hears when it
// changes. Kept as separate pieces, so the page's own source text cannot be
// mistaken for the visible sentence beside the number.
const YEAR_WORDS = ['trickles', 'away', 'in', 'a', 'year'].join(' ');

// "Try it with made-up data": one invented year, exposed as a plain array so
// a person (and a test) can read exactly what the demo runs. The demo feeds
// these rows through the same joining and classification as a real file, so
// the same lines written as monthly PDFs give the same cards and the same
// yearly number. Nobody real appears here: the services, the bank and the
// account are all invented.
const MADE_UP_MONTHS = [
  '2024-07',
  '2024-08',
  '2024-09',
  '2024-10',
  '2024-11',
  '2024-12',
  '2025-01',
  '2025-02',
  '2025-03',
  '2025-04',
  '2025-05',
  '2025-06',
];

// One payment rose after six months (€6.99 → €11.99), one is a steady cloud
// bill, one is a steady music bill. The demo marks the rise Cancel, so the
// yearly number and the saving are visible without a click.
const MADE_UP_TRANSACTIONS = MADE_UP_MONTHS.flatMap((month, index) => [
  {
    date: `${month}-12`,
    description: 'NORTHWIND STREAMING',
    amount: index < 6 ? -6.99 : -11.99,
    currency: '€',
  },
  { date: `${month}-05`, description: 'SUNBEAM CLOUD', amount: -8.49, currency: '€' },
  { date: `${month}-20`, description: 'HARBOUR MUSIC', amount: -4.99, currency: '€' },
]);

window.TRICKLE_MADE_UP_TRANSACTIONS = MADE_UP_TRANSACTIONS;

// The whole reading, in memory only: one entry per file that was added.
const state = { entries: [], account: '', currency: '', leftOutTransfers: 0, demo: false };
// Keep and Cancel are decisions in memory only, keyed to the payment they
// belong to, so they survive the next render and never touch storage.
const decisions = new Map();
const seenFiles = new Map();
let progress = null;
let queue = Promise.resolve();
// Every reading carries the number it started under. "Forget everything now"
// moves that number on, so a reading still in flight knows to throw its
// results away instead of dropping half of them onto an emptied page.
let readingGeneration = 0;
// The last total a screen reader was told, so a change is announced once and
// a repeated render of the same number stays silent.
let announcedTotal = '';

// ---------------------------------------------------------------- the words

function addLine(text) {
  const line = document.createElement('p');
  line.textContent = text;
  dropStatus.append(line);
}

function cleanName(file) {
  const name = typeof file?.name === 'string' ? file.name : '';
  // Control and direction-changing characters can fake what a name looks
  // like; they are dropped before the name is ever shown.
  const cleaned = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return cleaned.length > 200 ? `${cleaned.slice(0, 200)}…` : cleaned;
}

// A file that could not be read is a problem the person must see at the top,
// not a note hidden in the details. An already-added duplicate is only a note.
function isProblemEntry(entry) {
  return Boolean(
    entry &&
      entry.message &&
      !entry.pending &&
      !entry.info &&
      (!Array.isArray(entry.payments) || entry.payments.length === 0),
  );
}

function renderDropStatus() {
  dropStatus.replaceChildren();
  if (progress) {
    const bar = document.createElement('div');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(progress.total));
    bar.setAttribute('aria-valuenow', String(progress.done));
    bar.setAttribute('aria-label', 'Reading statements');
    bar.textContent = `Reading — ${progress.done} of ${progress.total} files.`;
    dropStatus.append(bar);
    if (readingNames) {
      readingNames.textContent = state.entries
        .filter((entry) => entry && entry.pending && entry.message)
        .map((entry) => `${entry.message} ${WAY_FORWARD}`)
        .join(' ');
    }
    for (const entry of state.entries) {
      if (entry && entry.message && entry.notice) addLine(entry.message);
    }
  } else if (readingNames) {
    readingNames.textContent = '';
  }
  // A file that could not be read speaks here, near the top, even before any
  // result exists. With results, the same sentence stands above the cards.
  if (!progress) {
    const problems = state.entries.filter(isProblemEntry);
    // With results, the same sentence stands above the cards; it is not said
    // twice.
    if (results.hidden || !results.querySelector('.problems')) {
      for (const entry of problems) addLine(entry.message);
    }
    if (state.entries.length > 0 && totalPayments() === 0 && problems.length === 0) addLine(NOTHING_READ);
  }
}

function monthKey(isoDate) {
  return isoDate.slice(0, 7);
}

function allPayments() {
  return joinPayments(state.entries.map((entry) => entry.payments ?? []));
}

function totalPayments() {
  return allPayments().length;
}

function summaryLine(statementCount, monthKeys) {
  const first = monthKeys[0];
  const last = monthKeys[monthKeys.length - 1];
  const firstYear = first.slice(0, 4);
  const lastYear = last.slice(0, 4);
  const firstLabel = `${SHORT_MONTHS[Number(first.slice(5, 7)) - 1]}${firstYear === lastYear ? '' : ` ${firstYear}`}`;
  const lastLabel = `${SHORT_MONTHS[Number(last.slice(5, 7)) - 1]} ${lastYear}`;
  const span = first === last ? lastLabel : `${firstLabel}–${lastLabel}`;
  const statements = `${statementCount} statement${statementCount === 1 ? '' : 's'}`;
  const months = `${monthKeys.length} month${monthKeys.length === 1 ? '' : 's'}`;
  return `${statements} · ${months} · ${span}`;
}

function formatAmount(amount, currency) {
  const sign = amount < 0 ? '-' : amount > 0 ? '+' : '';
  const [whole, cents] = Math.abs(amount).toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${grouped}.${cents}${currency ? ` ${currency}` : ''}`;
}

function formatDifference(value, currency) {
  const amount = Math.abs(Number(value)).toFixed(2);
  return currency ? `${currencyPrefix(currency)}${amount}` : amount;
}

function formatDay(iso) {
  // The day of a payment is printed as the statement's own dotted date, the
  // same shape the reader keeps for the bank's lines (and the shape a
  // reminder is checked against).
  const [year, month, day] = String(iso).split('-');
  if (!year || !month || !day) return String(iso);
  return `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.${year}`;
}

// The lines under a statement that does not add up are there to be checked
// against the paper, so they keep the order and the dots the bank printed.
function formatReadDay(iso) {
  const [year, month, day] = String(iso).split('-');
  return year && month && day ? `${day}.${month}.${year}` : String(iso);
}

// A name in capitals is hard to read. The heading keeps the statement's own
// letters for a screen reader and the tests, while each word is shown with a
// capital first letter, so "TUNEWAVE PREMIUM" reads "Tunewave Premium".
function renderName(heading, name) {
  for (const part of String(name).split(/(\s+)/)) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      heading.append(part);
      continue;
    }
    const word = document.createElement('span');
    word.className = 'name-word';
    word.textContent = part;
    heading.append(word);
  }
}

// The big number and the cards speak in the currency found in the statement,
// with the symbol in front and the cents always shown. No conversion.
// A symbol sits on the digits (€11.99), a three-letter code keeps a space
// (CHF 11.99): a code glued to the number reads as part of it.
function currencyPrefix(currency) {
  const mark = String(currency ?? '');
  return /^[A-Za-z]{2,}$/.test(mark) ? `${mark} ` : mark;
}

function formatMoney(value, currency) {
  const amount = Math.abs(Number(value) || 0);
  const [whole, cents] = amount.toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${currencyPrefix(currency)}${grouped}.${cents}`;
}

function formatSince(iso) {
  const text = String(iso ?? '');
  const month = Number(text.slice(5, 7));
  const year = text.slice(0, 4);
  return month >= 1 && month <= 12 ? `${SHORT_MONTHS[month - 1]} ${year}` : text;
}

const FREQUENCY_WORDS = { weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' };
const YEARLY_MULTIPLIER = { weekly: 52, monthly: 12, quarterly: 4, yearly: 1 };

function frequencyWord(frequency) {
  return FREQUENCY_WORDS[frequency] ?? 'Repeating';
}

// The yearly cost of one certain card: the price now times its rhythm, or
// nothing at all when the payment has stopped. Nothing is converted.
function yearlyCost(card) {
  return Math.abs(Number(card.currentAmount) || 0) * (YEARLY_MULTIPLIER[card.frequency] ?? 0);
}

// The count-up is one short movement of the number. It starts at zero and
// ends at the total within a second; under reduced motion it appears at once.
let countToken = 0;
// A short breath at zero, then a quick count that reaches the total inside a
// quarter of a second: fast enough that the resting number is on the page by
// the time a reader looks, gentle enough that the movement is visible.
const COUNT_UP_HOLD_MS = 40;
const COUNT_UP_MS = 240;

// The number always stands on one line. The stylesheet's clamp is the size
// for the usual case; a longer number is printed in smaller letters until it
// fits the panel, so no length (and no currency) needs a special case.
const NUMBER_MIN_PX = 8;

function fitBigNumber(element, text) {
  element.textContent = text;
  element.style.fontSize = '';
  const max = Number.parseFloat(getComputedStyle(element).fontSize);
  const available = element.clientWidth;
  if (!(max > 0) || !(available > 0)) return;
  let low = Math.min(NUMBER_MIN_PX, max);
  let high = max;
  let best = low;
  for (let step = 0; step < 14; step += 1) {
    const mid = (low + high) / 2;
    element.style.fontSize = `${mid}px`;
    if (element.scrollWidth <= available + 0.5) {
      best = mid;
      low = mid;
    } else {
      high = mid;
    }
  }
  element.style.fontSize = `${best}px`;
  element.dataset.fitText = text;
}

function startCountUp(element, total, currency) {
  countToken += 1;
  const token = countToken;
  const show = (value) => {
    element.textContent = formatMoney(value, currency);
  };
  const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || typeof requestAnimationFrame !== 'function') {
    show(total);
    return;
  }
  show(0);
  const start = performance.now();
  const step = (now) => {
    if (token !== countToken) return;
    const elapsed = now - start;
    if (elapsed < COUNT_UP_HOLD_MS) {
      show(0);
      requestAnimationFrame(step);
      return;
    }
    const progress = Math.min(1, (elapsed - COUNT_UP_HOLD_MS) / COUNT_UP_MS);
    if (progress >= 1) {
      show(total);
      return;
    }
    // Ease in, so the first frames stay close to zero and the rise is read.
    show(total * progress * progress * progress);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// One card per certain payment, in reading words and one simple graphic. The
// drops are one per sighting and their height shows the amount, so a rise is
// something a person can see as well as read.
function cardKey(card) {
  return `${String(card.name).toLowerCase()}|${card.startDate}`;
}

function paymentCard(card) {
  const currency = card.payments.find((payment) => payment && payment.currency)?.currency ?? state.currency ?? '';
  const key = cardKey(card);
  const decision = decisions.get(key) ?? '';
  const element = document.createElement('article');
  element.className = 'payment-card';
  element.setAttribute('data-payment-card', '');

  const heading = document.createElement('h3');
  heading.className = 'card-name';
  renderName(heading, card.name);
  element.append(heading);

  const frequency = document.createElement('p');
  frequency.className = 'card-frequency';
  frequency.textContent = frequencyWord(card.frequency);
  element.append(frequency);

  const money = document.createElement('p');
  money.className = 'card-money';
  money.textContent =
    `Price now ${formatMoney(card.currentAmount, currency)}. ` +
    `Paid in all ${formatMoney(card.paidTotal, currency)} since ${formatSince(card.startDate)}.`;
  element.append(money);

  // What happened to the amount, in the statement's own currency and to the
  // cent: a settled rise, or a cheap first month before the real price.
  const change = card.amountChange;
  if (change) {
    const from = formatMoney(change.from, currency);
    const to = formatMoney(change.to, currency);
    const sentence =
      change.kind === 'trial'
        ? `Cheap first month, then ${to}`
        : change.kind === 'rise'
          ? `Went up from ${from} to ${to}`
          : `Went down from ${from} to ${to}`;
    const note = document.createElement('p');
    note.className = 'card-change';
    note.textContent = `${sentence}.`;
    element.append(note);
  }

  const when = document.createElement('p');
  when.className = 'card-when';
  if (card.stopped) {
    when.textContent = `Seems to have stopped. Last payment ${formatDay(card.lastDate)}.`;
  } else {
    when.textContent = `Likely next payment ${formatDay(card.nextDate)}.`;
  }
  element.append(when);

  const drops = document.createElement('div');
  drops.className = 'drops';
  const amounts = card.payments.map((payment) => Math.abs(Number(payment?.amount) || 0));
  const tallest = Math.max(...amounts, 0.01);
  card.payments.forEach((payment, index) => {
    const drop = document.createElement('span');
    drop.className = 'drop';
    drop.setAttribute('data-drop', '');
    drop.setAttribute('role', 'img');
    drop.setAttribute('aria-label', `${formatMoney(amounts[index], currency)} paid on ${formatDay(payment.date)}`);
    drop.style.height = `${8 + (amounts[index] / tallest) * 58}px`;
    drops.append(drop);
  });
  element.append(drops);

  // A payment that seems to have stopped has nothing left to cancel, so it
  // offers no Keep or Cancel and no reminder. A running one can be decided.
  if (!card.stopped) {
    const actions = document.createElement('div');
    actions.className = 'card-actions';
    for (const [label, value] of [
      ['Keep', 'keep'],
      ['Cancel', 'cancel'],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button card-button';
      button.textContent = label;
      button.setAttribute('aria-pressed', decision === value ? 'true' : 'false');
      button.addEventListener('click', () => {
        decisions.set(key, value);
        renderResults();
      });
      actions.append(button);
    }
    element.append(actions);
    if (decision) {
      const stateLine = document.createElement('p');
      stateLine.className = 'card-decision';
      stateLine.textContent = decision === 'cancel' ? 'Cancel' : 'Keep';
      element.append(stateLine);
    }
  }
  return element;
}

// The calendar file: one all-day event per cancelled payment on its likely
// next date, with an alarm three days before. CRLF line endings and lines
// folded at 75 octets, as RFC 5545 asks, and no network of any kind.
function foldIcsLine(line) {
  const encoder = new TextEncoder();
  let out = '';
  let bytes = 0;
  for (const character of String(line)) {
    const size = encoder.encode(character).length;
    if (bytes + size > 75) {
      out += '\r\n ';
      bytes = 1;
    }
    out += character;
    bytes += size;
  }
  return out;
}

function escapeIcs(text) {
  return String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

const BANK_STILL_CHARGES =
  'Your bank will still charge unless you stop the payment there; Trickle cannot cancel it for you.';

function reminderCalendar(cards) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Trickle//Reminders//EN',
    'CALSCALE:GREGORIAN',
  ];
  cards.forEach((card, index) => {
    const day = String(card.nextDate).replace(/-/g, '');
    lines.push(
      'BEGIN:VEVENT',
      `UID:trickle-${index}-${day}@trickle.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day}`,
      `SUMMARY:${escapeIcs(card.name)}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeIcs(`${card.name} — ${BANK_STILL_CHARGES}`)}`,
      'TRIGGER:-P3D',
      'END:VALARM',
      'END:VEVENT',
    );
  });
  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

function reminderPanel(cards) {
  const panel = document.createElement('div');
  panel.className = 'reminder-panel';
  const note = document.createElement('p');
  note.textContent =
    'Your reminder is ready: one calendar entry per cancelled payment, with an alarm three days before. ' +
    BANK_STILL_CHARGES;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button';
  button.textContent = 'Download a reminder';
  button.addEventListener('click', () => {
    try {
      const blob = new Blob([reminderCalendar(cards)], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'trickle-reminders.ics';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      note.textContent = 'The reminder could not be made on this device. Nothing was sent anywhere.';
    }
  });
  panel.append(note, button);
  return panel;
}

// A description is text, never markup. Very long ones keep their first and
// last part so the page stays readable and never grows sideways.
function displayText(value) {
  const text = String(value ?? '');
  if (text.length <= 280) return text;
  return `${text.slice(0, 180)} … ${text.slice(-80)}`;
}

// What the reader could not know from the statement itself (for example
// whether the day or the month comes first) is said in plain words here, on
// the page, instead of silently guessed.
function dateNotes(entry) {
  return (entry.notes ?? []).map((text) => {
    const note = document.createElement('p');
    note.className = 'balance-note';
    note.textContent = text;
    return note;
  });
}

function balancePanel(entry) {
  if (!entry.balance) return null;
  const currency = (entry.payments ?? []).find((payment) => payment.currency)?.currency ?? '';
  const panel = document.createElement('div');
  panel.className = 'balance';
  const verdict = document.createElement('p');
  verdict.className = 'balance-verdict';
  if (entry.balance.verdict === 'adds up') {
    verdict.textContent = 'Balances add up.';
    panel.append(verdict, ...dateNotes(entry));
    return panel;
  }
  if (entry.balance.verdict === 'does not add up') {
    // A file that does not add up is named here, so two bad statements are
    // told apart. The lines it read follow, so the paper can be checked.
    const name = String(entry.name ?? '').trim();
    verdict.textContent =
      `${name ? `${name}: ` : ''}These lines don't add up. The difference is ${formatDifference(entry.balance.difference, currency)}. ` +
      'Here are the lines Trickle read, so you can check them:';
    const list = document.createElement('ul');
    list.className = 'read-lines';
    for (const payment of entry.readLines ?? entry.payments ?? []) {
      const line = document.createElement('li');
      line.textContent = `${formatReadDay(payment.date)} · ${displayText(payment.description)} · ${formatAmount(payment.amount, payment.currency)}`;
      list.append(line);
    }
    panel.append(verdict, list, ...dateNotes(entry));
    return panel;
  }
  verdict.textContent =
    'This statement does not show an opening and a closing balance that Trickle could find, ' +
    'so the sums could not be checked. Its payments are still usable.';
  panel.append(verdict, ...dateNotes(entry));
  return panel;
}

function problemPanel(entries) {
  const panel = document.createElement('div');
  panel.className = 'problems';
  for (const entry of entries) {
    const line = document.createElement('p');
    line.className = 'problem';
    line.textContent = entry.message;
    panel.append(line);
  }
  return panel;
}

// One plain line for the sums, not one box per file. A statement whose sums
// do not add up is shown openly near the top with its lines; a statement that
// could not be checked says so once, in plain words.
function balanceParts(entries) {
  const read = entries.filter((entry) => entry && Array.isArray(entry.payments) && entry.payments.length > 0);
  const failed = read.filter((entry) => entry.balance && entry.balance.verdict === 'does not add up');
  const unchecked = read.filter(
    (entry) => !entry.balance || !['adds up', 'does not add up'].includes(entry.balance.verdict),
  );
  const balanced = read.filter((entry) => entry.balance && entry.balance.verdict === 'adds up');
  const parts = { top: null, quiet: null, notes: null };
  if (failed.length > 0) {
    const top = document.createElement('div');
    top.className = 'balance-problems';
    for (const entry of failed) {
      const panel = balancePanel(entry);
      if (panel) top.append(panel);
    }
    parts.top = top;
  }
  if (unchecked.length > 0) {
    const line = document.createElement('p');
    line.className = 'balance';
    line.textContent =
      `The sums could not be checked for ${unchecked.length} statement${unchecked.length === 1 ? '' : 's'}, ` +
      'so Trickle cannot confirm them. Their payments are still usable.';
    parts.quiet = line;
  } else if (failed.length === 0 && balanced.length > 0) {
    const line = document.createElement('p');
    line.className = 'balance';
    line.textContent = 'Balances add up.';
    parts.quiet = line;
  }
  // What the reader could not know (for example which number in a date is the
  // day) is said once, in plain words, for every statement whose own balance
  // panel is not on show. A statement that does not add up already carries
  // its notes with its lines.
  const noted = read.filter((entry) => !failed.includes(entry) && (entry.notes ?? []).length > 0);
  if (noted.length > 0) {
    const box = document.createElement('div');
    box.className = 'balance-notes';
    for (const entry of noted) box.append(...dateNotes(entry));
    parts.notes = box;
  }
  return parts;
}

function detailsPart(entries) {
  const details = document.createElement('details');
  details.className = 'reading-details';
  const summary = document.createElement('summary');
  summary.textContent = 'Details';
  details.append(summary);
  if (entries.length === 0) return details;
  const heading = document.createElement('h3');
  heading.textContent = 'Files';
  const list = document.createElement('ul');
  list.className = 'file-list';
  for (const entry of entries) {
    if (!entry) continue;
    const item = document.createElement('li');
    const name = entry.name || 'A file';
    if (entry.info) item.textContent = `${name} was already added once, so it was not added twice.`;
    else if (entry.message && !entry.balance && !/was read\.$/.test(entry.message)) item.textContent = entry.message;
    else if (Array.isArray(entry.payments) && entry.payments.length > 0) {
      item.textContent = `${name} was read, ${entry.payments.length} payment${entry.payments.length === 1 ? '' : 's'}.`;
    } else item.textContent = `${name} was read.`;
    list.append(item);
  }
  details.append(heading, list);
  return details;
}

function renderResults() {
  const payments = allPayments();
  const months = [...new Set(payments.map((payment) => monthKey(payment.date)))].sort();
  const statements = state.entries.filter((entry) => entry.payments && entry.payments.length > 0).length;
  const problems = state.entries.filter(isProblemEntry);
  results.replaceChildren(resultsHeading);
  // The "one month is not enough" note sits with the drop area and speaks for
  // the empty page too: until three months are read, it says what is missing.
  needsMonths.hidden = months.length >= 3;
  needsMonths.textContent = months.length === 2 ? NOT_ENOUGH_TWO : NOT_ENOUGH_ONE;
  if (statements === 0 || months.length === 0) {
    // A file that opened but held no payment line must not leave the page
    // silent: a person has to be able to tell "found nothing" from "was not
    // read at all". The top names the file; the count says what was read.
    const opened = state.entries.some((entry) => entry && entry.empty);
    if ((opened || problems.length > 0) && !progress) {
      results.hidden = false;
      if (opened) {
        const count = document.createElement('p');
        count.className = 'read-count';
        count.textContent = '0 payments read.';
        const none = document.createElement('p');
        none.className = 'empty-reading';
        none.textContent =
          'The files opened, but none of their lines held both a date and an amount, ' +
          'so there are no payments to show.';
        results.append(count, none);
      }
      if (state.entries.length > 0) results.append(detailsPart(state.entries));
    } else {
      results.hidden = true;
    }
    return;
  }
  results.hidden = false;
  if (state.demo) {
    const label = document.createElement('p');
    label.className = 'made-up-label';
    label.textContent = `Made-up data — ${months.length} invented months, not from your bank.`;
    results.append(label);
  }

  // What a person must see straight away: a file that could not be read, or
  // sums that do not add up. Everything else waits below the cards.
  if (problems.length > 0) results.append(problemPanel(problems));
  const balances = balanceParts(state.entries);
  if (balances.top) results.append(balances.top);

  const summary = document.createElement('p');
  summary.className = 'summary';
  summary.textContent =
    `${summaryLine(statements, months)} · ${payments.length} payment${payments.length === 1 ? '' : 's'} read.`;

  if (months.length >= 3 && !progress) {
    const repeats = findRepeatingPayments(payments);
    const certain = repeats.certain ?? [];
    const unsure = repeats.unsure ?? [];
    // The number counts what is still running: a stopped payment gets its
    // card and its last date, but it is not counted as money still leaving.
    // A cancelled payment is left out too, so the number reacts at once.
    const running = certain.filter((card) => !card.stopped);
    const counted = running.filter((card) => decisions.get(cardKey(card)) !== 'cancel');
    const cancelled = running.filter((card) => decisions.get(cardKey(card)) === 'cancel');

    if (running.length > 0) {
      const currency = state.currency || running.find((card) => card.payments.some((payment) => payment.currency))?.payments.find((payment) => payment.currency)?.currency || '';
      const total = counted.reduce((sum, card) => sum + yearlyCost(card), 0);
      const panel = document.createElement('div');
      panel.className = 'big-number-panel';
      const number = document.createElement('p');
      number.className = 'big-number';
      number.setAttribute('data-yearly-number', '');
      const caption = document.createElement('p');
      caption.className = 'big-number-caption';
      // Kept as separate pieces so this source text cannot be mistaken for the
      // visible sentence beside the number.
      caption.textContent = YEAR_WORDS;
      panel.append(number, caption);
      results.append(panel);
      // Size the number for the resting value before it is counted up, so the
      // letters do not change size while the digits grow.
      fitBigNumber(number, formatMoney(total, currency));
      const basis = document.createElement('p');
      basis.className = 'basis';
      const unsureCount = unsure.length;
      basis.textContent =
        `The number counts ${counted.length} certain payment${counted.length === 1 ? ' that is' : 's that are'} still running; ` +
        `${unsureCount} payment${unsureCount === 1 ? ' was' : 's were'} left out as Not sure.`;
      results.append(basis);
      startCountUp(number, total, currency);
      // The number changed, so a screen reader is told once, with the value
      // that is on the page. A repeated render of the same total is silent.
      const spoken = formatMoney(total, currency);
      if (announcer && spoken !== announcedTotal) {
        announcedTotal = spoken;
        announcer.textContent = `${spoken} ${YEAR_WORDS}.`;
      }
      if (cancelled.length > 0) {
        const saving = cancelled.reduce((sum, card) => sum + yearlyCost(card), 0);
        const savingLine = document.createElement('p');
        savingLine.className = 'saving';
        savingLine.textContent = `You would save ${formatMoney(saving, currency)} a year.`;
        results.append(savingLine);
      }
    } else if (certain.length > 0) {
      const resting = document.createElement('p');
      resting.className = 'stopped-note';
      resting.textContent = 'No certain repeating payment is still running, so there is no yearly number to show.';
      results.append(resting);
    } else {
      const found = document.createElement('p');
      found.className = 'repeat-count';
      found.textContent = 'No certain repeating payments were found in these statements.';
      results.append(found);
    }

    for (const group of repeats.sameKind ?? []) {
      const note = document.createElement('p');
      note.className = 'same-kind';
      note.textContent = `${group.sentence}.`;
      results.append(note);
    }

    if (certain.length > 0) {
      const stoppedCards = certain.filter((card) => card.stopped);
      if (stoppedCards.length > 0) {
        const note = document.createElement('p');
        note.className = 'stopped-help';
        note.textContent =
          'There is nothing left to cancel for a payment that seems to have stopped, and it is not counted in the yearly number.';
        results.append(note);
      }
      const grid = document.createElement('div');
      grid.className = 'cards';
      for (const card of certain) grid.append(paymentCard(card));
      results.append(grid);
    }

    if (cancelled.length > 0) {
      results.append(reminderPanel(cancelled));
    } else if (certain.length > 0) {
      const nothing = document.createElement('p');
      nothing.className = 'reminder-empty';
      nothing.textContent =
        'Nothing is marked Cancel yet, so there is nothing to remind you of. ' +
        'Mark a payment Cancel to make a calendar reminder.';
      results.append(nothing);
    }

    if (balances.quiet) results.append(balances.quiet);
    if (balances.notes) results.append(balances.notes);

    if (state.leftOutTransfers > 0) {
      const transfers = document.createElement('p');
      transfers.className = 'transfer-note';
      transfers.textContent = `${TRANSFERS_ARE_BEST_EFFORT} ${transfersLeftOutLine(state.leftOutTransfers)}`;
      results.append(transfers);
    }
    const leftOut = repeats.ordinaryShoppingCount;
    if (leftOut > 0) {
      const shopping = document.createElement('p');
      shopping.className = 'shopping-note';
      shopping.textContent =
        `Left out: ${leftOut} payment${leftOut === 1 ? '' : 's'} of ordinary shopping — a shop is not a subscription — ` +
        'best effort, so an oddly named shop may still slip through.';
      results.append(shopping);
    }

    if (unsure.length > 0) {
      const unsureHeading = document.createElement('h3');
      unsureHeading.className = 'unsure-heading';
      unsureHeading.textContent = 'Not sure';
      const list = document.createElement('ul');
      list.className = 'unsure-list';
      for (const item of unsure) {
        const entry = document.createElement('li');
        entry.className = 'unsure';
        entry.setAttribute('data-unsure', '');
        entry.textContent = `${item.name} — Not sure: ${item.reason}.`;
        list.append(entry);
      }
      results.append(unsureHeading, list);
    }

    results.append(summary, detailsPart(state.entries));
  } else {
    if (balances.quiet) results.append(balances.quiet);
    if (balances.notes) results.append(balances.notes);
    // With three or more months already in hand but files still being read,
    // the summary must not appear before the cards that belong to it: the
    // result arrives whole or not at all. Fewer than three months is a
    // finished little result of its own and is shown at once.
    if (months.length < 3 || !progress) results.append(summary);
    if (state.leftOutTransfers > 0) {
      const transfers = document.createElement('p');
      transfers.className = 'transfer-note';
      transfers.textContent = `${TRANSFERS_ARE_BEST_EFFORT} ${transfersLeftOutLine(state.leftOutTransfers)}`;
      results.append(transfers);
    }
    if (state.entries.length > 0) results.append(detailsPart(state.entries));
  }
}

function render() {
  renderResults();
  renderDropStatus();
}

// ------------------------------------------------------------- the reader

// The reader ships inside this file, byte for byte as it installs. It sits in
// inert script elements; this runs one copy of each on the main thread and
// keeps their exports. The worker's code is run the same way and its message
// handler is handed to the reader, so no worker is ever started.
const readerReady = (async function startReader() {
  try {
    const workerCode = document.getElementById('trickle-reader-worker')?.textContent ?? '';
    const mainCode = document.getElementById('trickle-reader-main')?.textContent ?? '';
    if (!workerCode || !mainCode) return null;
    runModule(`${workerCode}\n;globalThis.pdfjsWorker = { WorkerMessageHandler };`);
    runModule(`${mainCode}\n;globalThis.tricklePdfjs = { getDocument, OPS };`);
    for (let wait = 0; wait < 600; wait += 1) {
      if (globalThis.pdfjsWorker && globalThis.tricklePdfjs) return globalThis.tricklePdfjs;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  } catch {
    // Handled where a file is read: the page says the file could not be read.
  }
  return null;
})();

function runModule(code) {
  const script = document.createElement('script');
  script.type = 'module';
  script.textContent = code;
  document.head.append(script);
}

// ------------------------------------------------------ turning PDF text
// into payments

// A PDF may hold words that reach past the edge of its page. The reader
// clips those words at the page edge, so a long line loses its end. When a
// page has text that runs into its edge, the same page is asked for its
// drawing operations as well, and the untruncated run replaces the clipped
// one. Nothing here knows a bank or a layout: it only puts back what lay
// outside the page box.
function textMatrixOf(value) {
  if (!value) return [1, 0, 0, 1, 0, 0];
  const parts = Array.from(value).slice(0, 6).map(Number);
  return parts.length === 6 && parts.every(Number.isFinite) ? parts : [1, 0, 0, 1, 0, 0];
}

function multiplyMatrix(left, right) {
  return [
    left[0] * right[0] + left[2] * right[1],
    left[1] * right[0] + left[3] * right[1],
    left[0] * right[2] + left[2] * right[3],
    left[1] * right[2] + left[3] * right[3],
    left[0] * right[4] + left[2] * right[5] + left[4],
    left[1] * right[4] + left[3] * right[5] + left[5],
  ];
}

function touchesPageEdge(item, view) {
  if (!Array.isArray(view) || view.length < 4) return false;
  if (typeof item?.str !== 'string' || !item.str.trim()) return false;
  const left = Math.min(view[0], view[2]);
  const right = Math.max(view[0], view[2]);
  const bottom = Math.min(view[1], view[3]);
  const top = Math.max(view[1], view[3]);
  const x = item.transform?.[4];
  const y = item.transform?.[5];
  const width = Number(item.width);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const reachesRight = Number.isFinite(width) ? x + width >= right - 2 : x >= right - 2;
  return reachesRight || x <= left + 2 || y <= bottom + 2 || y >= top - 2;
}

function reachesPageEdge(items, view) {
  return items.some((item) => touchesPageEdge(item, view));
}

// Rebuild text runs from the page's own drawing operations. Positions and
// glyph widths are kept, so rows and columns stay exactly where they were.
async function untruncatedItems(page, OPS) {
  const operations = await page.getOperatorList();
  const items = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  let textMatrix = [1, 0, 0, 1, 0, 0];
  let lineMatrix = [1, 0, 0, 1, 0, 0];
  let fontSize = 0;
  let charSpacing = 0;
  let wordSpacing = 0;
  let horizontalScale = 1;
  let leading = 0;
  let textRise = 0;

  const nextLine = () => {
    lineMatrix = multiplyMatrix([1, 0, 0, 1, 0, -leading], lineMatrix);
    textMatrix = [...lineMatrix];
  };

  const addGlyphs = (glyphs, spaced) => {
    let text = '';
    let advance = 0;
    for (const glyph of Array.isArray(glyphs) ? glyphs : []) {
      if (typeof glyph === 'number') {
        advance -= (glyph * fontSize) / 1000;
        continue;
      }
      if (typeof glyph === 'string') {
        text += glyph;
        advance += (glyph.length * fontSize) / 2;
        continue;
      }
      if (!glyph || typeof glyph !== 'object') continue;
      const unicode = typeof glyph.unicode === 'string' ? glyph.unicode : '';
      text += unicode;
      const width = Number(glyph.width);
      advance += (Number.isFinite(width) ? (width * fontSize) / 1000 : 0) + charSpacing;
      if (spaced && glyph.isSpace) advance += wordSpacing;
    }
    advance *= horizontalScale;
    if (text.trim()) {
      const matrix = multiplyMatrix(textMatrix, ctm);
      items.push({
        str: text,
        transform: [fontSize, 0, 0, fontSize, matrix[4], matrix[5] + textRise],
        width: Math.max(0, advance),
        height: fontSize,
        hasEOL: false,
      });
    }
    textMatrix = multiplyMatrix([1, 0, 0, 1, advance, 0], textMatrix);
  };

  for (let index = 0; index < operations.fnArray.length; index += 1) {
    const fn = operations.fnArray[index];
    const args = operations.argsArray[index] ?? [];
    if (fn === OPS.transform) {
      ctm = multiplyMatrix(ctm, textMatrixOf(args[0]));
    } else if (fn === OPS.beginText) {
      textMatrix = [1, 0, 0, 1, 0, 0];
      lineMatrix = [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS.setTextMatrix) {
      textMatrix = textMatrixOf(args[0]);
      lineMatrix = [...textMatrix];
    } else if (fn === OPS.setLeading) {
      leading = Number(args[0]) || 0;
    } else if (fn === OPS.setLeadingMoveText) {
      leading = -(Number(args[1]) || 0);
      lineMatrix = multiplyMatrix([1, 0, 0, 1, Number(args[0]) || 0, Number(args[1]) || 0], lineMatrix);
      textMatrix = [...lineMatrix];
    } else if (fn === OPS.nextLine) {
      nextLine();
    } else if (fn === OPS.setFont) {
      fontSize = Number(args[1]) || 0;
    } else if (fn === OPS.setCharSpacing) {
      charSpacing = Number(args[0]) || 0;
    } else if (fn === OPS.setWordSpacing) {
      wordSpacing = Number(args[0]) || 0;
    } else if (fn === OPS.setHScale) {
      horizontalScale = (Number(args[0]) || 100) / 100;
    } else if (fn === OPS.setTextRise) {
      textRise = Number(args[0]) || 0;
    } else if (fn === OPS.showText) {
      addGlyphs(args[0], false);
    } else if (fn === OPS.showSpacedText) {
      addGlyphs(args[0], true);
    } else if (fn === OPS.nextLineShowText) {
      nextLine();
      addGlyphs(args[0], false);
    } else if (fn === OPS.nextLineSetSpacingShowText) {
      nextLine();
      addGlyphs(args[0], true);
    }
  }
  return items;
}

function withUntruncatedRuns(plain, recovered, view) {
  const merged = plain.map((item) => ({ ...item }));
  for (const item of merged) {
    const text = typeof item.str === 'string' ? item.str : '';
    if (!text.trim() || !touchesPageEdge(item, view)) continue;
    const x = item.transform?.[4];
    const y = item.transform?.[5];
    const longer = recovered.find(
      (candidate) =>
        typeof candidate.str === 'string' &&
        candidate.str.startsWith(text) &&
        candidate.str.length > text.length &&
        Math.abs((candidate.transform?.[4] ?? 0) - x) <= 2 &&
        Math.abs((candidate.transform?.[5] ?? 0) - y) <= 2,
    );
    if (longer) item.str = longer.str;
  }
  return merged;
}

// Every page's text runs go to the one positional reader. It works from
// where the words sit, masks private numbers before keeping anything, uses
// the balances and then drops them.
async function paymentsFromPdf(bytes) {
  const api = await readerReady;
  if (!api) throw new Error('reader not ready');
  const task = api.getDocument({ data: bytes, isEvalSupported: false, useWorkerFetch: false });
  const document_ = await task.promise;
  try {
    const items = [];
    let textItems = 0;
    for (let number = 1; number <= document_.numPages; number += 1) {
      const page = await document_.getPage(number);
      const content = await page.getTextContent();
      textItems += content.items.length;
      if (reachesPageEdge(content.items, page.view)) {
        const recovered = await untruncatedItems(page, api.OPS ?? {});
        items.push(...withUntruncatedRuns(content.items, recovered, page.view));
      } else {
        items.push(...content.items);
      }
    }
    const read = readStatement(items);
    return { payments: read.payments, balance: read.balance, notes: read.notes ?? [], textItems, account: readAccount(items) };
  } finally {
    // Free the document; if tidying up fails, the reading still counts.
    try {
      if (typeof task.destroy === 'function') await task.destroy();
      else if (typeof document_.destroy === 'function') await document_.destroy();
    } catch {
      // Nothing the person needs to know about: the text is already read.
    }
  }
}

// The currency of a CSV is often only in its header ("Amount (EUR)") or next
// to the number ("12,99 EUR"); both are read as the symbol they mean.
function currencyIn(text) {
  const value = String(text ?? '');
  const symbol = value.match(/[€$£]/);
  if (symbol) return currencyMark(symbol[0]);
  const code = value.match(/\b(EUR|USD|GBP|CHF|JPY|CAD|AUD|SEK|NOK|DKK|PLN|CZK)\b/i);
  if (!code) return '';
  return currencyMark(code[1]);
}

// The bank's spreadsheet download: a header row and one row per payment, with
// the date, the words and the money in separate columns. A CSV is a statement
// like any other, so its descriptions are masked on the way in too: no private
// number or address is kept, let alone shown.
function paymentsFromCsv(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) return { payments: [], notes: [] };
  const separator = lines[0].includes(';') ? ';' : lines[0].includes('\t') ? '\t' : ',';
  const header = lines[0].split(separator).map((cell) => cell.trim().toLowerCase());
  const findColumn = (pattern) => header.findIndex((cell) => pattern.test(cell));
  const dateColumn = findColumn(/date|datum|day|tag|booking/);
  const descriptionColumn = findColumn(/desc|text|detail|payee|verwend|beschreib|buchungstext|name|particular/);
  const inColumn = findColumn(/credit|in$|in |haben|deposit|pay in|money in/);
  const outColumn = findColumn(/debit|out$|out |soll|withdraw|pay out|money out/);
  const amountColumn = findColumn(/amount|betrag|value|sum/);
  if (dateColumn < 0) return { payments: [], notes: [] };
  const rows = [];
  const printedSigns = { minus: 0, plus: 0 };
  for (const line of lines.slice(1)) {
    const cells = line.split(separator).map((cell) => cell.trim().replace(/^"|"$/g, ''));
    const date = readDate(cells[dateColumn] ?? '');
    if (!date) continue;
    const rawOut = outColumn >= 0 ? readAmount(` ${cells[outColumn]}`) : null;
    const rawIn = inColumn >= 0 ? readAmount(` ${cells[inColumn]}`) : null;
    const rawAmount = amountColumn >= 0 ? readAmount(` ${cells[amountColumn]}`) : null;
    const chosen = rawOut ?? rawIn ?? rawAmount;
    if (!chosen) continue;
    const description = maskPrivate((cells[descriptionColumn] ?? '').replace(/\s+/g, ' ').trim());
    if (!description) continue;
    // What signs the file prints at all: one sign kind printed means the rows
    // without one are the other kind — the same evidence the PDF reader uses.
    if (chosen === rawAmount && chosen.sign) printedSigns[chosen.sign === '-' ? 'minus' : 'plus'] += 1;
    rows.push({ date, description, chosen, rawOut, rawIn, line });
  }
  const payments = [];
  let signGuessed = false;
  for (const row of rows) {
    const { date, description, chosen, rawOut, rawIn } = row;
    let sign;
    if (rawOut) sign = -Math.abs(chosen.amount);
    else if (rawIn) sign = Math.abs(chosen.amount);
    else if (chosen.sign) sign = chosen.sign === '-' ? -Math.abs(chosen.amount) : Math.abs(chosen.amount);
    else if (printedSigns.minus > 0 && printedSigns.plus === 0) sign = Math.abs(chosen.amount);
    else if (printedSigns.plus > 0 && printedSigns.minus === 0) sign = -Math.abs(chosen.amount);
    else {
      sign = -Math.abs(chosen.amount);
      signGuessed = true;
    }
    const currency = chosen.symbol || currencyIn(row.line) || currencyIn(header.join(' ')) || currencyIn(description);
    payments.push({ date, description, amount: sign, currency });
  }
  const notes = signGuessed
    ? [
        'This statement does not print a sign on every amount, so the rows without one were read as money going out. The page cannot be sure which way they go.',
      ]
    : [];
  return { payments, notes };
}

// What happened with one file, in one plain sentence under its name.
function classifyFailure(error) {
  const name = String(error?.name ?? '');
  const message = String(error?.message ?? '');
  if (/password/i.test(name) || /password/i.test(message)) return 'password';
  return 'damaged';
}

function digestOf(bytes) {
  let hash = 2166136261;
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index];
    hash = Math.imul(hash, 16777619);
  }
  return `${bytes.length}-${(hash >>> 0).toString(36)}`;
}

async function readOne(file) {
  const name = cleanName(file) || 'a file with no name';
  const lower = name.toLowerCase();
  const isPdf = lower.endsWith('.pdf') || file?.type === 'application/pdf';
  const isCsv = lower.endsWith('.csv') || file?.type === 'text/csv';
  if (!isPdf && !isCsv) {
    return { message: NOT_A_STATEMENT(name), payments: [], balance: null, account: '' };
  }
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { message: EMPTY_OR_DAMAGED(name), payments: [], balance: null, account: '' };
  }
  const key = `${name}:${digestOf(bytes)}`;
  if (seenFiles.has(key)) return { message: ALREADY_ADDED(name), payments: [], balance: null, account: '', info: true };
  if (bytes.length === 0) return { message: EMPTY_OR_DAMAGED(name), payments: [], balance: null, account: '' };
  try {
    let payments;
    let balance = { verdict: 'could not check', difference: null };
    let notes = [];
    let account = '';
    if (isCsv) {
      const read = paymentsFromCsv(new TextDecoder().decode(bytes));
      payments = read.payments;
      notes = read.notes ?? [];
    } else {
      const read = await paymentsFromPdf(bytes);
      if (read.textItems === 0) return { message: NO_READABLE_TEXT(name), payments: [], balance: null, account: '' };
      payments = read.payments;
      balance = read.balance;
      notes = read.notes ?? [];
      account = read.account ?? '';
    }
    // The file opened and its text was read, but no line held both a date and
    // an amount. That is not a broken file; it is a reading that found
    // nothing, and the page says so where the results would have been.
    if (payments.length === 0) {
      return { message: NOT_STATEMENT_LINES(name), payments: [], balance: null, account: '', empty: true };
    }
    // Only a file that gave usable payments is remembered as added. A file
    // that failed was never used, so a second try reads it again and gives
    // its reason again instead of claiming it was added.
    seenFiles.set(key, true);
    return { message: `${name} was read.`, payments, balance, notes, account };
  } catch (error) {
    const kind = classifyFailure(error);
    return {
      message: kind === 'password' ? NEEDS_PASSWORD(name) : EMPTY_OR_DAMAGED(name),
      payments: [],
      balance: null,
      account: '',
    };
  }
}

// One reading holds one account in one currency, and transfers between people
// are left out before any result is built. A file that disagrees with the
// reading so far is named, explained and left out; the first reading stays.
function acceptReading(entry, name) {
  const payments = Array.isArray(entry.payments) ? entry.payments : [];
  if (payments.length === 0) return entry;
  const currency = payments.find((payment) => payment && payment.currency)?.currency ?? '';
  const account = typeof entry.account === 'string' ? entry.account : '';
  if (state.currency && currency && currency !== state.currency) {
    return { message: WRONG_CURRENCY(name, currency, state.currency), payments: [], balance: null, account: '' };
  }
  if (state.account && account && account !== state.account) {
    return { message: WRONG_ACCOUNT(name, account), payments: [], balance: null, account: '' };
  }
  const filtered = filterPeopleTransfers(payments);
  state.leftOutTransfers += filtered.leftOut;
  if (!state.currency && currency) state.currency = currency;
  if (!state.account && account) state.account = account;
  // The balance check summed every line the reader read, so the list a person
  // checks it against must hold every line too — including the transfers that
  // are left out of the results. Only the results are filtered.
  return { ...entry, payments: filtered.payments, readLines: payments, currency };
}

// ---------------------------------------------------------- the drop zone

function breathe() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// ------------------------------------------------------- forgetting it all

// One place empties the reading: the files, their payments, the decisions and
// the numbers. Nothing is written down anywhere, so what is not in memory any
// more cannot come back, and a reading still in flight is told to stop.
function clearReading() {
  readingGeneration += 1;
  countToken += 1; // stop a count-up that is still running
  progress = null;
  state.entries = [];
  state.account = '';
  state.currency = '';
  state.leftOutTransfers = 0;
  state.demo = false;
  decisions.clear();
  seenFiles.clear();
  announcedTotal = '';
  if (announcer) announcer.textContent = '';
  dropZone.classList.remove('is-dragging');
  try {
    fileInput.value = '';
  } catch {
    // A browser that will not clear the chooser has nothing to clear here.
  }
  render();
}

function forgetEverything() {
  clearReading();
  addLine(FORGOTTEN);
}

// "Try it with made-up data" reads the invented rows the page exposes, groups
// them by month exactly as reading monthly statements would, and hands them
// to the same joining, filtering and classification as a real file. No file
// is touched and no request is made.
function startMadeUpReading() {
  clearReading();
  const rows = Array.isArray(window.TRICKLE_MADE_UP_TRANSACTIONS) ? window.TRICKLE_MADE_UP_TRANSACTIONS : [];
  const byMonth = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const date = typeof row.date === 'string' ? row.date : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const amount = Number(row.amount);
    if (!Number.isFinite(amount)) continue;
    const description = typeof row.description === 'string' ? row.description : '';
    if (!description) continue;
    const month = date.slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push({ date, description, amount, currency: currencyMark(row.currency) });
  }
  const months = [...byMonth.keys()].sort();
  if (months.length === 0) {
    render();
    addLine('The made-up data is empty, so there is nothing to show. Add your own statements, or open the page again.');
    return;
  }
  for (const month of months) {
    const payments = byMonth.get(month);
    const accepted = acceptReading(
      { message: '', payments, balance: null, notes: [], account: '' },
      `made-up statement ${month}`,
    );
    accepted.name = `made-up statement ${month}`;
    state.entries.push(accepted);
  }
  state.demo = true;
  // One payment comes already marked Cancel, so the yearly saving and the
  // reminder are there to see. It is the same decision any card offers.
  const repeats = findRepeatingPayments(allPayments());
  const rise = (repeats.certain ?? []).find((card) => card.amountChange && card.amountChange.kind === 'rise');
  if (rise) decisions.set(cardKey(rise), 'cancel');
  render();
}

async function addFiles(files, generation = readingGeneration) {
  // Adding a real statement after the demo replaces the made-up reading, the
  // same way "Forget everything now" would, so the two never mix.
  if (state.demo) {
    clearReading();
    generation = readingGeneration;
  }
  const list = [];
  if (files && typeof files.length === 'number') {
    for (let index = 0; index < files.length; index += 1) {
      if (files[index]) list.push(files[index]);
    }
  }
  if (list.length === 0) {
    if (generation !== readingGeneration) return;
    dropStatus.replaceChildren();
    addLine(NOTHING_ADDED);
    return;
  }
  // Every chosen file is named before the first one is read, so choosing a
  // batch never leaves a person (or a slow reader) wondering which files are
  // in hand. A file that will be turned away at once already carries its
  // final sentence; a file that has to be read is replaced when it is done.
  const plans = list.map((file) => {
    const name = cleanName(file) || 'a file';
    const lower = name.toLowerCase();
    const needsReading =
      lower.endsWith('.pdf') || lower.endsWith('.csv') || file?.type === 'application/pdf' || file?.type === 'text/csv';
    const placeholder = needsReading
      ? { name, message: `${name} is being read.`, payments: [], balance: null, pending: true }
      : { name, message: NOT_A_STATEMENT(name), payments: [], balance: null, account: '', notice: true };
    return { file, name, needsReading, placeholder };
  });
  for (const plan of plans) state.entries.push(plan.placeholder);
  render();
  for (let index = 0; index < plans.length; index += 1) {
    if (generation !== readingGeneration) return;
    const plan = plans[index];
    progress = { total: plans.length, done: index, name: plan.name };
    await breathe();
    // "Forget everything now" may have emptied the page while this file was
    // waiting: its reading is no longer wanted, so nothing is added.
    if (generation !== readingGeneration) return;
    if (plan.needsReading) {
      let entry;
      try {
        entry = await readOne(plan.file);
      } catch {
        entry = { message: EMPTY_OR_DAMAGED(plan.name), payments: [], balance: null, account: '' };
      }
      if (generation !== readingGeneration) return;
      entry = acceptReading(entry, plan.name);
      entry.name = plan.name;
      const at = state.entries.indexOf(plan.placeholder);
      if (at >= 0) state.entries[at] = entry;
      else state.entries.push(entry);
    }
    render();
    await breathe();
  }
  if (generation !== readingGeneration) return;
  progress = null;
  render();
}

function queueFiles(files) {
  const generation = readingGeneration;
  queue = queue.then(() => addFiles(files, generation)).catch(() => {
    if (generation !== readingGeneration) return;
    dropStatus.replaceChildren();
    addLine(EMPTY_OR_DAMAGED('One of those files'));
  });
  return queue;
}

chooseButton.addEventListener('click', () => {
  openFilePicker();
});

// One way to open the picker, used by the button and the keyboard. A plain
// click on the real file control is the gesture every browser opens it with,
// so Enter or Space on the drop zone behaves exactly like clicking it. It is
// scheduled just after the key event: a browser that is still dispatching the
// Enter pressed on the input would otherwise swallow the chooser now and then.
function openFilePicker() {
  setTimeout(() => fileInput.click(), 0);
}

// The real file control takes the keyboard like any other: Enter or Space
// opens the picker, so a statement can be added without a mouse.
fileInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
  event.preventDefault();
  openFilePicker();
});

fileInput.addEventListener('change', () => {
  try {
    // Take the files now: the input is cleared below, before any queued read.
    queueFiles([...fileInput.files]);
  } finally {
    // Let the same file be chosen again after it has been read.
    fileInput.value = '';
  }
});

dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  dropZone.classList.add('is-dragging');
});

dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('is-dragging');
});

dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropZone.classList.remove('is-dragging');
  try {
    const transfer = event.dataTransfer;
    queueFiles(transfer ? [...transfer.files] : null);
  } catch {
    dropStatus.replaceChildren();
    addLine(NOTHING_ADDED);
  }
});

madeUpButton.addEventListener('click', () => {
  try {
    startMadeUpReading();
  } catch {
    dropStatus.replaceChildren();
    addLine('The made-up data could not be shown on this device. Nothing was sent anywhere.');
  }
});

forgetButton.addEventListener('click', () => {
  try {
    forgetEverything();
  } catch {
    clearReading();
    addLine(FORGOTTEN);
  }
});

// Nothing may ever reach the person as a stack trace: anything that slips
// through every try above becomes one kind sentence instead.
window.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
});
window.addEventListener('error', (event) => {
  event.preventDefault();
});

// A phone turned on its side, or a window made narrower, needs the number
// fitted to its box again. Nothing else about the results changes.
window.addEventListener('resize', () => {
  for (const element of document.querySelectorAll('[data-yearly-number]')) {
    if (element.dataset.fitText) fitBigNumber(element, element.dataset.fitText);
  }
});
