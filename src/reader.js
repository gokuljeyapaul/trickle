// Trickle — the positional statement reader.
//
// One reader reads every statement without a branch for any bank, layout or
// file name. It works from where the words sit on the page:
//
//   * a row is the text on one line; a column is an x position;
//   * a date is a day-first day, wherever it sits in the row;
//   * an amount is a number with a decimal mark or a currency sign, and when
//     a layout has its own money-in and money-out columns an unsigned number
//     takes its sign from the column it sits in.
//
// What comes back is only { payments, balance }. Every payment has exactly
// date, description, amount and currency. Descriptions are masked on the way
// in, before anything is kept. Opening and closing balances are used for the
// check and then dropped: the balance carries a verdict and a difference only.

const SYMBOLS = '€$£';
const CODE_SYMBOLS = { eur: '€', usd: '$', gbp: '£' };
// One currency rule for every way a statement can name its money: a symbol
// stays itself, a known code becomes its symbol, any other code is kept in
// capitals. The reader, the CSV reader and the made-up set all use this, so
// the same invented lines give the same cards whichever way they arrive.
function currencyMark(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (SYMBOLS.includes(text)) return text;
  return CODE_SYMBOLS[text.toLowerCase()] ?? text.toUpperCase();
}
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

// ---------------------------------------------------------------- rows

function rowsOf(items) {
  const rows = [];
  let current = null;
  for (const item of Array.isArray(items) ? items : []) {
    const text = typeof item?.str === 'string' ? item.str : '';
    const transform = Array.isArray(item?.transform) ? item.transform : [];
    const x = Number.isFinite(transform[4]) ? transform[4] : 0;
    const y = Number.isFinite(transform[5]) ? transform[5] : 0;
    const width = Number.isFinite(item?.width) && item.width > 0 ? item.width : null;
    if (text.trim()) {
      if (current && Math.abs(current.y - y) <= 4) {
        current.parts.push({ x, text, width });
      } else {
        if (current) rows.push(current);
        current = { y, parts: [{ x, text, width }] };
      }
    }
    if (item?.hasEOL && current) {
      rows.push(current);
      current = null;
    }
  }
  if (current) rows.push(current);

  return rows.map((row) => {
    const parts = [...row.parts].sort((a, b) => a.x - b.x);
    let text = '';
    let endX = null;
    for (const part of parts) {
      // Two runs on one line are separate pieces of text, never one word
      // unless they physically continue it. A gap between them is a space; so
      // is a real overlap, where a long name has run into the next column —
      // gluing those together would hide the date that follows the name.
      // Where the PDF reader gives a run's width, that width is the truth;
      // only a text run without one falls back to an estimate.
      if (endX !== null && (part.x - endX > 1.5 || part.x < endX - 2)) text += ' ';
      part.start = text.length;
      text += part.text;
      endX = part.x + (part.width ?? part.text.length * 5);
    }
    return { y: row.y, parts, text: text.trim() };
  });
}

function xAt(row, offset) {
  let found = row.parts[0]?.x ?? 0;
  for (const part of row.parts) {
    if (part.start <= offset) found = part.x;
    else break;
  }
  return found;
}

// Where the name of a row begins: the leftmost x of the text that is neither
// the date nor the amount. Every statement indents its names past the margin
// the paper speaks from, so this is the same question for any layout.
function nameXOf(row, spans) {
  let x = Infinity;
  for (const part of row.parts) {
    const end = part.start + part.text.length;
    const taken = (spans ?? []).some((span) => span && part.start < span.end && end > span.start);
    if (!taken && part.text.trim()) x = Math.min(x, part.x);
  }
  return Number.isFinite(x) ? x : null;
}

// Money is found from where numbers stand in many rows, never from words. A
// money number is one whole word with exactly two decimals ("25,89",
// "-4.99", "2.400,00 €"); a run of digits inside a name ("800-555-0199",
// "20260501", a year) has no two decimals and is never money. Where such
// numbers stand in many rows their edges line up: those places are the money
// columns, and nothing above or below the table's rows makes one.
//
// Words never make a column — a bank called "Northvale Credit Union" prints
// the word "Credit" too, and a name is not a column. A word can only say what
// a column of numbers already means, and only the label row nearest above the
// column speaks. A column named as a balance holds the running balance and is
// never read as a payment amount.
const MONEY_OUT_WORDS = new Set([
  'out', 'outgoing', 'outgoings', 'debit', 'debits', 'withdrawal', 'withdrawals',
  'soll', 'payment', 'payments', 'expenses', 'expense', 'ausgaben', 'belastung',
]);
const MONEY_IN_WORDS = new Set([
  'in', 'incoming', 'credit', 'credits', 'deposit', 'deposits', 'haben',
  'receipt', 'receipts', 'income', 'einnahmen', 'gutschrift',
]);
// A column that holds the running balance, never a payment amount.
const MONEY_SKIP_WORDS = new Set([
  'balance', 'balances', 'saldo', 'running', 'kontostand', 'kontostandes',
  'outstanding', 'bilanz',
]);
// Words a column label may carry that say neither direction.
const MONEY_LABEL_EXTRA = new Set(['money', 'paid', 'eur', 'usd', 'gbp', 'betrag', 'amount', 'value', 'sum']);

// The money numbers of one row, with where they stand. Only a whole word with
// exactly two decimals is money: a card number, an account number, a phone
// number, a reference or a year inside a name never is.
const SIGN_WORD = /^[-\u2010-\u2014\u2212+]$/;
const MARK_WORD = /^(?:[\u20ac$\u00a3]|(?:EUR|USD|GBP|CHF|JPY|CAD|AUD|SEK|NOK|DKK|PLN|CZK)\b\.?)$/i;

function moneyTokens(row, hidden) {
  const spans = Array.isArray(hidden) ? hidden : hidden ? [hidden] : [];
  const tokens = [];
  const words = [];
  for (const part of row.parts) {
    const wordRe = /\S+/g;
    let match;
    while ((match = wordRe.exec(part.text))) {
      words.push({ text: match[0], start: part.start + match.index, used: false });
    }
  }
  words.forEach((word, index) => {
    // A money number is one whole word with exactly two decimals — a phone
    // number, a reference or a year in a name is never one.
    const core = word.text.replace(/(?:[\u20ac$\u00a3]|[-\u2010-\u2014\u2212+])+$/, '');
    const coreEnd = word.start + core.length;
    if (spans.some((range) => range && range.hasYear !== false && word.start < range.end && coreEnd > range.start)) return;
    const found = amountCandidates(core, null).filter((c) => c.start === 0 && c.end === core.length);
    if (found.length === 0) return;
    if (!/\d[.,]\d{2}$/.test(core.replace(/[^0-9.,]/g, ''))) return;
    word.used = true;
    const made = { ...found[0], start: word.start, end: word.start + word.text.length };
    // A mark or a sign printed inside the word right after the number
    // ("12,99€", "25,89-") belongs to the amount.
    const suffix = word.text.slice(core.length);
    const mark = /[\u20ac$\u00a3]/.exec(suffix);
    if (mark && !made.symbol) made.symbol = mark[0];
    if (!made.explicit && SIGN_WORD.test(suffix)) {
      made.sign = /[-\u2010-\u2014\u2212]/.test(suffix) ? '-' : '+';
      made.explicit = true;
    }
    // And one printed as its own word belongs to the single number it stands
    // next to ("25,89 -", "+ 2.400,00", "12,99 €"), never to a name and never
    // to a second number on the same row.
    const take = (other) => {
      if (!other || other.used) return false;
      if (MARK_WORD.test(other.text)) {
        if (made.symbol) return false;
        made.symbol = currencyMark(other.text.replace(/\.$/, ''));
      } else if (SIGN_WORD.test(other.text)) {
        if (made.explicit) return false;
        made.sign = /[-\u2010-\u2014\u2212]/.test(other.text) ? '-' : '+';
        made.explicit = true;
      } else {
        return false;
      }
      other.used = true;
      made.start = Math.min(made.start, other.start);
      made.end = Math.max(made.end, other.start + other.text.length);
      return true;
    };
    if (take(words[index + 1])) take(words[index + 2]);
    if (take(words[index - 1])) take(words[index - 2]);
    const x = xAt(row, made.start);
    const token = { ...made, x, endX: x + (made.end - made.start) * 5 };
    token.strong = Boolean(token.symbol || token.explicit);
    token.dated = spans.some((range) => range && word.start < range.end && coreEnd > range.start);
    tokens.push(token);
  });
  return tokens;
}

// The money columns: the places where money numbers stand in many rows. A
// column is named only by the label row nearest above it, and only a part
// that is nothing but column words names it.
function moneyColumns(rows, tokensOf) {
  const columns = [];
  tokensOf.forEach((tokens, rowIndex) => {
    for (const token of tokens) {
      let column = columns.find((c) => Math.abs(c.start - token.x) <= 8 || Math.abs(c.end - token.endX) <= 8);
      if (!column) {
        column = { start: token.x, end: token.endX, firstRow: rowIndex, rows: new Set(), direction: 0, skip: false, named: false };
        columns.push(column);
      }
      column.rows.add(rowIndex);
      column.firstRow = Math.min(column.firstRow, rowIndex);
      column.start = Math.min(column.start, token.x);
      column.end = Math.max(column.end, token.endX);
      token.column = column;
    }
  });
  for (const column of columns) {
    column.valid = column.rows.size >= 2;
    let named = false;
    // Only the label row nearest above the column may name it — a name like
    // "Northvale Credit Union" sits rows above and speaks for nothing. When
    // nothing above names it, the nearest label row just below may (a
    // statement can print its opening balance before the header row).
    for (const [from, to, step] of [
      [column.firstRow - 1, -1, -1],
      [column.firstRow + 1, Math.min(rows.length, column.firstRow + 3), 1],
    ]) {
      for (let r = from; r !== to; r += step) {
        const row = rows[r];
        // Browser print splits "Money in" into its own text items, so the
        // words of the label row are read together — and only words of a
        // label row with no numbers in it may name a column at all.
        const band = row.parts.filter(
          (part) => part.x >= column.start - 12 && part.x <= column.end + 12 && part.text.trim() && !/\d/.test(part.text),
        );
        const words = band
          .flatMap((part) => part.text.toLowerCase().split(/[^a-z]+/).filter(Boolean))
          .slice(0, 4);
        if (words.length === 0 || words.length > 4) continue;
        if (!words.every((word) => MONEY_OUT_WORDS.has(word) || MONEY_IN_WORDS.has(word) || MONEY_SKIP_WORDS.has(word) || MONEY_LABEL_EXTRA.has(word))) continue;
        const saysOut = words.some((word) => MONEY_OUT_WORDS.has(word));
        const saysIn = words.some((word) => MONEY_IN_WORDS.has(word));
        const saysSkip = words.some((word) => MONEY_SKIP_WORDS.has(word));
        if (Number(saysOut) + Number(saysIn) + Number(saysSkip) !== 1) {
          if (saysOut || saysIn || saysSkip) continue;
          // A label that names no direction still says: money stands here.
          column.named = true;
          named = true;
          break;
        }
        if (saysSkip) column.skip = true;
        else if (saysOut) column.direction = -1;
        else column.direction = 1;
        column.named = true;
        named = true;
        break;
      }
      if (named) break;
    }
  }
  return columns;
}

// Which of a row's money numbers is the payment. A number with its own sign
// or a named column behind it beats a bare one; when two bare numbers stand
// in one row the one nearer the money side of the row (the right) wins, and a
// number a date already claimed never wins.
function pickToken(tokens) {
  let best = null;
  let bestScore = -Infinity;
  for (const token of tokens) {
    const score = (token.explicit ? 8 : 0) + (token.column?.direction ? 4 : 0) + (token.symbol ? 2 : 0) + (token.dated ? -16 : 0);
    if (score >= bestScore) {
      best = token;
      bestScore = score;
    }
  }
  return best;
}

// ---------------------------------------------------------------- dates
//
// Real statements name the day in many ways and often leave the year to the
// top of the page ("Jun 04", "4 June", "04 JUN 26", "06/04", "04.06."). So a
// statement is read as a whole first: which field is the day and which years
// its rows fall in come from the statement's own evidence — a day above
// twelve, the period printed at the top, the order of the rows, the currency.
// When the order cannot be known from that evidence, the note says so and the
// dates are read day-first, this product's documented rule — never silently
// guessed. A statement may span New Year; a year-less row is placed at the
// year nearest the rows around it.

const MONTHS = new Map();
for (const [month, names] of [
  [1, 'jan january januar enero janvier gennaio januari ene'],
  [2, 'feb february februar febrero fevrier febbraio februari'],
  [3, 'mar march marz marzo mars marec'],
  [4, 'apr april aprile abril aprila abr'],
  [5, 'may mai mayo maggio mei maio'],
  [6, 'jun june juni juin giugno junho'],
  [7, 'jul july juli juillet luglio julho'],
  [8, 'aug august agosto aout augusztus ago'],
  [9, 'sep sept september settembre septiembre'],
  [10, 'oct october oktober ottobre octubre okt ott out'],
  [11, 'nov november november novembre novembro'],
  [12, 'dec december dezember diciembre dicembre dezembro dez'],
]) {
  for (const name of names.split(' ')) MONTHS.set(name, month);
}

function monthOf(word) {
  const flat = String(word ?? '')
    .toLowerCase()
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z]/g, '');
  if (MONTHS.has(flat)) return MONTHS.get(flat);
  if (flat.length <= 4 && MONTHS.has(flat.slice(0, 3))) return MONTHS.get(flat.slice(0, 3));
  return null;
}

function isoDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1) return null;
  const monthDays = [31, (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day > monthDays[month - 1]) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// The ways a row writes a day. A number kept as the year is two or four
// digits; a month may be a name in the statement's language.
// A date written hard against a name is still a date: a long description that
// runs into the next column must not hide the row's date. Only a date-like run
// inside a longer run of digits is refused.
const YMD_RE = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
const NUM_RE = /(?<!\d)(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})(?!\d)/g;
const DAY_MON_RE = /(?<!\d)(\d{1,2})(?:st|nd|rd|th)?\.?\s+([A-Za-z]{3,9})\.?(?:\s*,?\s*(\d{4}|\d{2})(?!\d))?/g;
const MON_DAY_RE = /(?<!\d)([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?!\d)(?:\s*,?\s*(\d{4}|\d{2})(?!\d))?/g;
const BARE_RE = /(?:^|[^\d])(\d{1,2})[./](\d{1,2})\.?(?![\d./])(?!\s*[€$£]|\s*\b(?:EUR|USD|GBP)\b)/g;
const MONTH_YEAR_RE = /\b(\d{1,2})[./](\d{4})\b/g;
// A header can name the year as a month word with a year ("statement May
// 2026", "Kontoauszug Juni 2026"). That names the year as plainly as digits.
const MON_YEAR_RE = /\b([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g;

function shortYear(raw) {
  const year = Number(raw);
  if (raw.length === 4) return year;
  return year < 80 ? 2000 + year : 1900 + year;
}

// Which of two readings of "a/b" is a real day and month at all: 06/21 can
// only be month-first, 25/04 only day-first. Both real means neither is ruled
// out here.
function validDayMonth(day, month) {
  return isoDate(2000, month, day) !== null;
}

// Read one "a/b" the way that lands inside the statement it is printed in.
// The statement's own period is the strongest evidence there is: a row of a
// June statement that reads "06/04" is 4 June, not 6 April. Only when the
// period says nothing does the statement-wide order spoken for by the rest of
// the page decide. No bank is known here, only the statement in hand.
function orderFor(a, b, months, fallback) {
  const dayFirst = validDayMonth(a, b);
  const monthFirst = validDayMonth(b, a);
  if (dayFirst && !monthFirst) return 'dmy';
  if (monthFirst && !dayFirst) return 'mdy';
  if (dayFirst && monthFirst && months && months.size > 0) {
    const dmyFits = months.has(b);
    const mdyFits = months.has(a);
    if (dmyFits && !mdyFits) return 'dmy';
    if (mdyFits && !dmyFits) return 'mdy';
  }
  return fallback;
}

const DATE_MARKS = [YMD_RE, NUM_RE, DAY_MON_RE, MON_DAY_RE, BARE_RE];

function mentionsDate(text) {
  for (const re of DATE_MARKS) {
    re.lastIndex = 0;
    if (re.test(text)) return true;
  }
  return false;
}

// The months a statement says it covers, taken from the words above its table:
// "statement May 2026", "Kontoauszug 06/2026", "Zeitraum 01.05.2026 bis
// 31.05.2026". Only rows above the first dated payment speak for the whole
// statement, so no single row can decide the order of every other row.
function periodOf(rows) {
  const months = new Set();
  const years = new Set();
  for (const row of rows) {
    const text = row.text;
    if (!text) continue;
    if (mentionsDate(text) && amountCandidates(text, null).length > 0) break;
    MON_YEAR_RE.lastIndex = 0;
    for (const match of text.matchAll(MON_YEAR_RE)) {
      const month = monthOf(match[1]);
      if (!month) continue;
      months.add(month);
      years.add(Number(match[2]));
    }
    MONTH_YEAR_RE.lastIndex = 0;
    for (const match of text.matchAll(MONTH_YEAR_RE)) {
      const month = Number(match[1]);
      if (month < 1 || month > 12) continue;
      months.add(month);
      years.add(Number(match[2]));
    }
    YMD_RE.lastIndex = 0;
    for (const match of text.matchAll(YMD_RE)) months.add(Number(match[2]));
    NUM_RE.lastIndex = 0;
    for (const match of text.matchAll(NUM_RE)) {
      const a = Number(match[1]);
      const b = Number(match[2]);
      // A dotted date is day-first by this product's rule, even in a header
      // period; only a slash date is read by the order the header proves.
      const order = match[0].includes('.') ? 'dmy' : orderFor(a, b, months, 'dmy');
      months.add(order === 'mdy' ? a : b);
    }
  }
  return { months, years };
}

// What the statement as a whole says about its dates: which field is the day
// (dotted dates, a day above twelve, "4 June" wording and the order of the
// rows say day-first; slash dates with a day above twelve in the second
// field, "June 4" wording and a dollar sign say month-first) and which years
// its rows fall in.
function dateContext(rows) {
  const notes = [];
  const years = new Set();
  const period = periodOf(rows);
  const months = period.months;
  for (const year of period.years) years.add(year);
  let dmy = 0;
  let mdy = 0;
  const ambiguous = [];
  let sawDollar = false;
  let sawEuro = false;
  const dated = [];

  for (const row of rows) {
    const text = row.text;
    if (!text) continue;
    if (text.includes('$')) sawDollar = true;
    if (text.includes('€') || text.includes('£')) sawEuro = true;

    YMD_RE.lastIndex = 0;
    for (const match of text.matchAll(YMD_RE)) {
      years.add(Number(match[1]));
      dated.push(isoDate(Number(match[1]), Number(match[2]), Number(match[3])));
    }

    NUM_RE.lastIndex = 0;
    for (const match of text.matchAll(NUM_RE)) {
      const a = Number(match[1]);
      const b = Number(match[2]);
      const year = shortYear(match[3]);
      const full = match[3].length === 4;
      years.add(year);
      // A dotted date is DD.MM.YYYY by this product's rule, and a full date is
      // never decided row by row by a month named in the header: the header
      // says which month the statement covers, not which field of a row is
      // the day. Year-less slash dates still use the header's month.
      const pick = match[0].includes('.') ? 'dmy' : orderFor(a, b, full ? null : months, null);
      if (pick === 'dmy') dmy += 1;
      else if (pick === 'mdy') mdy += 1;
      else if (a > 12 && b <= 12) dmy += 1;
      else if (b > 12 && a <= 12) mdy += 1;
      else {
        ambiguous.push([year * 10000 + b * 100 + a, year * 10000 + a * 100 + b]);
      }
      dated.push(isoDate(year, b, a) ?? isoDate(year, a, b));
    }

    DAY_MON_RE.lastIndex = 0;
    for (const match of text.matchAll(DAY_MON_RE)) {
      if (!monthOf(match[2])) continue;
      dmy += 1;
      if (match[3]) {
        years.add(shortYear(match[3]));
        dated.push(isoDate(shortYear(match[3]), monthOf(match[2]), Number(match[1])));
      }
    }

    MON_DAY_RE.lastIndex = 0;
    for (const match of text.matchAll(MON_DAY_RE)) {
      if (!monthOf(match[1])) continue;
      // "04 JUN 26" is a day-first date; its tail must not also vote
      // month-first. A number just before the month name says so.
      let look = match.index - 1;
      if (look >= 0 && text[look] === ' ') look -= 1;
      if (look >= 0 && /\d/.test(text[look])) continue;
      mdy += 1;
      if (match[3]) {
        years.add(shortYear(match[3]));
        dated.push(isoDate(shortYear(match[3]), monthOf(match[1]), Number(match[2])));
      }
    }

    MONTH_YEAR_RE.lastIndex = 0;
    for (const match of text.matchAll(MONTH_YEAR_RE)) years.add(Number(match[2]));

    MON_YEAR_RE.lastIndex = 0;
    for (const match of text.matchAll(MON_YEAR_RE)) {
      if (!monthOf(match[1])) continue;
      years.add(Number(match[2]));
    }
  }

  // The order of the rows is evidence too: whichever reading keeps the dates
  // in order wins, but only when it is strictly the better reading.
  if (ambiguous.length >= 3) {
    const cost = (index) => {
      let up = 0;
      let down = 0;
      for (let at = 1; at < ambiguous.length; at += 1) {
        if (ambiguous[at][index] < ambiguous[at - 1][index]) down += 1;
        if (ambiguous[at][index] > ambiguous[at - 1][index]) up += 1;
      }
      return Math.min(up, down);
    };
    const dmyCost = cost(0);
    const mdyCost = cost(1);
    if (dmyCost < mdyCost) dmy += 1;
    else if (mdyCost < dmyCost) mdy += 1;
  }

  if (sawDollar && !sawEuro) mdy += 1;
  if (sawEuro && !sawDollar) dmy += 1;

  let order = 'dmy';
  if (mdy > dmy) order = 'mdy';
  else if (dmy === mdy) {
    if (months.size === 0) {
      notes.push(
        'This statement does not say whether the day or the month comes first, so its dates were read day-first.',
      );
    } else {
      notes.push(
        'This statement does not say in its rows whether the day or the month comes first, so the months it names were used to decide the dates.',
      );
    }
  }
  if (years.size === 0) notes.push('This statement never names a year, so its rows could not be dated.');

  const stamps = dated.filter(Boolean).map((iso) => Date.parse(iso)).filter(Number.isFinite);
  const mid = stamps.length > 0 ? (Math.min(...stamps) + Math.max(...stamps)) / 2 : 0;
  return { order, notes, years: [...years].sort((a, b) => a - b), months, mid };
}

// One date reader per statement. A row that names no year is placed at the
// year nearest the rows around it, so a statement that runs over New Year
// keeps December and January apart.
function makeDateReader(context) {
  let anchor = context.mid;

  const place = (month, day) => {
    let best = null;
    let bestDistance = Infinity;
    for (const year of context.years) {
      const iso = isoDate(year, month, day);
      if (!iso) continue;
      const distance = Math.abs(Date.parse(iso) - anchor);
      if (distance < bestDistance) {
        best = iso;
        bestDistance = distance;
      }
    }
    return best;
  };

  const candidates = (text) => {
    const found = [];
    const push = (match, index, build) => {
      const built = build(match);
      if (built) found.push({ start: match.index, end: match.index + match[0].trim().length, ...built });
    };
    YMD_RE.lastIndex = 0;
    for (const match of text.matchAll(YMD_RE)) {
      push(match, 0, (m) => {
        const iso = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
        return iso ? { date: iso, hasYear: true } : null;
      });
    }
    NUM_RE.lastIndex = 0;
    for (const match of text.matchAll(NUM_RE)) {
      push(match, 0, (m) => {
        const a = Number(m[1]);
        const b = Number(m[2]);
        const year = shortYear(m[3]);
        const full = m[3].length === 4;
        // Dotted dates are DD.MM.YYYY. A slash date that prints its own year
        // follows the order the statement as a whole proves; only a year-less
        // slash date may take its month from the statement's header.
        const order = m[0].includes('.') ? 'dmy' : orderFor(a, b, full ? null : context.months, context.order);
        const month = order === 'mdy' ? a : b;
        const day = order === 'mdy' ? b : a;
        const iso = isoDate(year, month, day);
        return iso ? { date: iso, hasYear: true } : null;
      });
    }
    DAY_MON_RE.lastIndex = 0;
    for (const match of text.matchAll(DAY_MON_RE)) {
      push(match, 0, (m) => {
        const month = monthOf(m[2]);
        if (!month) return null;
        const day = Number(m[1]);
        if (m[3]) {
          const iso = isoDate(shortYear(m[3]), month, day);
          return iso ? { date: iso, hasYear: true } : null;
        }
        const iso = place(month, day);
        return iso ? { date: iso, hasYear: false } : null;
      });
    }
    MON_DAY_RE.lastIndex = 0;
    for (const match of text.matchAll(MON_DAY_RE)) {
      let look = match.index - 1;
      if (look >= 0 && text[look] === ' ') look -= 1;
      if (look >= 0 && /\d/.test(text[look])) continue;
      push(match, 0, (m) => {
        const month = monthOf(m[1]);
        if (!month) return null;
        const day = Number(m[2]);
        if (m[3]) {
          const iso = isoDate(shortYear(m[3]), month, day);
          return iso ? { date: iso, hasYear: true } : null;
        }
        const iso = place(month, day);
        return iso ? { date: iso, hasYear: false } : null;
      });
    }
    BARE_RE.lastIndex = 0;
    for (const match of text.matchAll(BARE_RE)) {
      push(match, 0, (m) => {
        const a = Number(m[1]);
        const b = Number(m[2]);
        const order = m[0].includes('.') ? 'dmy' : orderFor(a, b, context.months, context.order);
        const month = order === 'mdy' ? a : b;
        const day = order === 'mdy' ? b : a;
        const iso = place(month, day);
        return iso ? { date: iso, hasYear: false } : null;
      });
    }
    return found;
  };

  function find(text) {
    const found = candidates(String(text ?? ''));
    if (found.length === 0) return null;
    found.sort((a, b) => a.start - b.start || Number(b.hasYear) - Number(a.hasYear) || b.end - b.start - (a.end - a.start));
    const best = found[0];
    anchor = Date.parse(best.date);
    return { date: best.date, start: best.start, end: best.end, hasYear: best.hasYear };
  }

  // Every date written on one row, so that numbers inside any of them are
  // never read as money ("Zeitraum 01.05.2026 bis 31.05.2026" carries no
  // amount of 31.05). Only a date that carries its own year hides numbers: a
  // year-less guess like "8.10" is as much an amount as a date.
  find.spans = (text) => candidates(String(text ?? '')).map(({ start, end, hasYear }) => ({ start, end, hasYear }));
  return find;
}

function findDate(text) {
  return makeDateReader(dateContext([{ text: String(text ?? '') }]))(text);
}

// ---------------------------------------------------------------- amounts

// A number with a decimal mark (comma or point) and optional thousands marks.
// A currency symbol or a three-letter code may sit before or after it, and a
// sign either way round, so "2.400,00+" and "12,99 EUR" both read.
const MINUS = '\\u2010\\u2011\\u2012\\u2212\\u2013\\u2014-';
const SIGN = `[+${MINUS}]`;
// A sign that follows a number belongs to it only when no number follows it:
// in "4242 4242 -25.89" the minus belongs to 25.89, not to the card digits
// before it. A sign between two numbers always starts the next number, and a
// trailing sign is the last thing on the row ("25,89 -" already reads).
const AMOUNT_RE = new RegExp(
  `(?:([${SYMBOLS}])\\s*)?(${SIGN})?\\s*(\\d{1,3}(?:[.\\u00a0, ]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)` +
    `(?:\\s*(?:([${SYMBOLS}])|\\b(EUR|USD|GBP|CHF|JPY|CAD|AUD|SEK|NOK|DKK|PLN|CZK)))?` +
    `(?:\\s*(${SIGN})(?!\\s*\\d))?`,
  'gi',
);

function parseNumber(raw) {
  const text = raw.replace(/[\u00a0 ]/g, '');
  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  let decimal = null;
  if (lastComma >= 0 && lastDot >= 0) {
    decimal = lastComma > lastDot ? ',' : '.';
  } else if (lastComma >= 0) {
    decimal = text.length - lastComma - 1 <= 2 ? ',' : null;
  } else if (lastDot >= 0) {
    decimal = text.length - lastDot - 1 <= 2 ? '.' : null;
  }
  let cleaned;
  if (decimal) {
    const at = text.lastIndexOf(decimal);
    cleaned = `${text.slice(0, at).replace(/[.,]/g, '')}.${text.slice(at + 1)}`;
  } else {
    cleaned = text.replace(/[.,]/g, '');
  }
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function amountCandidates(text, spans) {
  // Numbers inside a date are part of the date, never money.
  const hidden = Array.isArray(spans) ? spans : spans ? [spans] : [];
  AMOUNT_RE.lastIndex = 0;
  const found = [];
  let match;
  while ((match = AMOUNT_RE.exec(text))) {
    const leading = match[0].length - match[0].trimStart().length;
    const start = match.index + leading;
    const end = start + match[0].trim().length;
    if (hidden.some((range) => range && range.hasYear !== false && start < range.end && end > range.start)) continue;
    const rawNumber = match[3];
    const code = match[5] ? match[5].toUpperCase() : '';
    const symbol = match[1] ?? match[4] ?? (code ? currencyMark(code) : '') ?? '';
    const rawSign = match[2] ?? match[6] ?? '';
    // A minus may be printed as a hyphen or as a typographic minus; either way
    // it belongs to the amount and must not leak into the description.
    const sign = rawSign ? (/[-\u2010\u2011\u2012\u2212\u2013\u2014]/.test(rawSign) ? '-' : '+') : '';
    // A plain run of digits (a card, an account, a customer number) is not
    // money: money here always carries a decimal mark, a sign or a symbol —
    // and a run too long to be an amount is an identifier, whatever sign
    // follows it.
    const looksLikeMoney = Boolean(symbol || sign) || /[.,]\d{1,3}/.test(rawNumber);
    if (!looksLikeMoney) continue;
    if (!symbol && !/[.,]\d{1,2}$/.test(rawNumber) && rawNumber.replace(/\D/g, '').length >= 7) continue;
    const value = parseNumber(rawNumber);
    if (value === null) continue;
    let score = 0;
    if (symbol) score += 100;
    if (sign) score += 50;
    if (/[.,]\d{2}$/.test(rawNumber)) score += 10;
    found.push({ value, symbol, sign, explicit: Boolean(sign), start, end, raw: match[0].trim(), score });
  }
  return found;
}

function bestAmount(text, spans) {
  const found = amountCandidates(text, spans);
  if (found.length === 0) return null;
  return found.reduce((best, candidate) => (candidate.score >= best.score ? candidate : best));
}

// ---------------------------------------------------------------- masking

// How long a country's IBAN is (the standard lengths). Only the length is
// used: a statement can print an IBAN and a card number next to each other,
// and the length tells where one value ends and the next begins. A shortened
// invented IBAN shorter than its country's length is still masked whole.
const IBAN_LENGTHS = {
  al: 28, ad: 24, at: 20, az: 28, bh: 22, be: 16, ba: 20, br: 29, bg: 22, cr: 22,
  hr: 21, cy: 28, cz: 24, dk: 18, do: 28, ee: 20, fo: 18, fi: 18, fr: 27, ge: 22,
  de: 22, gi: 23, gr: 27, gl: 18, gt: 28, hu: 28, is: 26, ie: 22, il: 23, it: 27,
  jo: 30, kz: 20, xk: 20, kw: 30, lv: 21, lb: 28, li: 21, lt: 20, lu: 20, mt: 31,
  mr: 27, mu: 30, md: 24, mc: 27, me: 22, nl: 18, mk: 19, no: 15, pk: 24, ps: 29,
  pl: 28, pt: 25, qa: 29, ro: 24, lc: 32, sm: 27, st: 25, sa: 24, rs: 22, sc: 31,
  sk: 24, si: 19, es: 24, se: 24, ch: 21, tl: 23, tn: 24, tr: 26, ua: 29, ae: 23,
  gb: 22, va: 22, vg: 24,
};

// A run that starts like an IBAN: two letters, two check digits, then letters
// and digits, spaced or flat.
const IBAN_RUN = /\b([A-Z]{2}\d{2})((?:[ -]?[A-Z0-9])+)/gi;

// How much of a run after the head belongs to the IBAN. Whole groups of four
// are taken; a shorter last group only when it holds a digit, so an ordinary
// word printed after the number ("... 6789 card") is not swallowed.
function ibanBody(rest) {
  const runs = [];
  const token = /[A-Za-z0-9]+/g;
  let match;
  while ((match = token.exec(rest))) runs.push({ text: match[0], index: match.index });
  let flat = '';
  let cut = 0;
  for (const run of runs) {
    if (run.text.length === 4) {
      if (!/\d/.test(run.text) && flat.length >= 12) break;
    } else if (!/\d/.test(run.text)) {
      break;
    }
    flat += run.text;
    cut = run.index + run.text.length;
  }
  return { flat, cut };
}

// Where in the run the IBAN ends: after `wanted` letters or digits.
function cutAfter(rest, wanted) {
  let seen = 0;
  for (let index = 0; index < rest.length; index += 1) {
    if (/[A-Za-z0-9]/.test(rest[index])) {
      seen += 1;
      if (seen === wanted) return index + 1;
    }
  }
  return rest.length;
}

function maskIbans(text) {
  return text.replace(IBAN_RUN, (whole, head, rest) => {
    const { flat, cut: end } = ibanBody(rest);
    const total = 4 + flat.length;
    if (total < 12) return whole;
    const known = IBAN_LENGTHS[head.slice(0, 2).toLowerCase()];
    let length;
    if (total <= 34) {
      length = total;
    } else if (known) {
      // Longer than one IBAN can be: keep the group-aligned part that still
      // fits the country's length, so the number printed after it is masked
      // as its own value and the kept last four stay the IBAN's.
      length = 4 + Math.floor(Math.max(0, Math.min(known, 34) - 4) / 4) * 4;
      length = Math.max(length, 12);
    } else {
      length = 4 + Math.floor((34 - 4) / 4) * 4;
    }
    const at = Math.max(0, length - 4);
    const keepsAll = at >= flat.length;
    const kept = flat.slice(0, at);
    const cut = keepsAll ? end : cutAfter(rest, at);
    const after = rest.slice(cut).replace(/^[\s-]+/, '').trim();
    const masked = `${head.toUpperCase()} •••• •••• ${kept.slice(-4)}`;
    return after ? `${masked} ${maskLongNumbers(after)}` : masked;
  });
}

function maskLongNumbers(text) {
  // No upper bound: a run printed after an IBAN can be longer than a card, and
  // leaving its middle raw would be a leak. A run of eight digits or more is a
  // number to hide, however long it is.
  return text.replace(/\b\d(?:[ -]?\d){7,}\b/g, (whole) => {
    const digits = whole.replace(/\D/g, '');
    if (digits.length < 8) return whole;
    return `•••• ${digits.slice(-4)}`;
  });
}

export function maskPrivate(value) {
  let text = String(value ?? '').replace(CONTROL, ' ');

  text = maskIbans(text);

  // Long card and account numbers: keep the last four.
  text = maskLongNumbers(text);

  // E-mail addresses: keep the first character and the domain.
  text = text.replace(
    /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g,
    (_whole, first, domain) => `${first}•••@${domain}`,
  );

  return text.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------- the reader

function joins(parts) {
  return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

function descriptionOf(text, ranges) {
  let rest = '';
  let at = 0;
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    rest += ` ${text.slice(at, range.start)} `;
    at = Math.max(at, range.end);
  }
  rest += ` ${text.slice(at)} `;
  return tidy(maskPrivate(rest));
}

// Punctuation left over from the amount column ("... 6789 - ·") is the
// paper's, not the payee's: a dash or a middle dot that stands alone between
// spaces is dropped. A dash inside a word ("SEPA-Überweisung") is kept, and
// so is the mask's own "••••" (a bullet, not a middle dot).
function tidy(text) {
  return text
    .replace(/(^|\s)[-\u2010-\u2015]+(?=\s|$)/g, '$1')
    .replace(/(^|\s)[\u00b7]+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

// A statement says its opening and closing balance in many wordings: "Opening
// balance", "Starting balance", "Beginning balance", "Balance brought forward",
// "Anfangssaldo", "Endsaldo", "Ending balance". The stems of the words are all
// that is read; nothing here knows a bank. Returns 'opening', 'closing' or null.
const OPENING_WORDS =
  /\bopen\w*\b|\bstart\w*\b|\bbegin\w*\b|\binitial\w*\b|\bprevious\w*\b|\bprior\w*\b|\bbrought\w*\b|\bbalance forward\b|\bvortrag\w*\b|\banfang\w*\b|\banfangsbestand\b|\bubertrag\w*\b|\binicial\w*\b|\balter kontostand\b|\bbf\b/;
const CLOSING_WORDS =
  /\bclos\w*\b|\bend\w*\b|\bfinal\w*\b|\blast balance\b|\bnew balance\b|\bbalance after\b|\bcarried\w*\b|\bendsaldo\b|\bschluss\w*\b|\bneuer saldo\b|\bsaldo ende\b|\bneuer kontostand\b|\bendkontostand\b|\bcf\b/;

function balanceKind(text) {
  const flat = ` ${String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u00e4\u00f6\u00fc\u00df]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
  const balanceWord =
    /\b(?:balance|balances|saldo|kontostand)\b/.test(flat) ||
    /anfangs?saldo|endsaldo|schlusssaldo|anfangsbestand|endkontostand|kontostand/.test(flat);
  if (!balanceWord) return null;
  const closing = CLOSING_WORDS.exec(flat);
  const opening = OPENING_WORDS.exec(flat);
  if (closing && opening) return opening.index > closing.index ? 'opening' : 'closing';
  if (closing) return 'closing';
  if (opening) return 'opening';
  // A balance word with neither an opening nor a closing word ("Saldo per
  // 01.04.2025") is still a balance line. Which balance it is comes from where
  // it sits: the first one is the opening, a later one the closing.
  return 'balance';
}

function isBalanceLine(text) {
  return balanceKind(text) !== null;
}

// What is left of a row when the words a balance label may use are taken away.
// A real statement row can mention a balance in passing ("Direct Debit — new
// balance", "Previous balance correction"); only a row that says nothing but
// a balance label and a number is the statement's own balance line.
const BALANCE_LABEL_WORDS = new Set([
  'opening',
  'closing',
  'start',
  'starting',
  'started',
  'end',
  'ending',
  'ended',
  'begin',
  'beginning',
  'initial',
  'inicial',
  'previous',
  'prior',
  'last',
  'final',
  'new',
  'after',
  'of',
  'the',
  'per',
  'am',
  'an',
  'as',
  'at',
  'on',
  'to',
  'zum',
  'zur',
  'vom',
  'von',
  'des',
  'im',
  'ab',
  'bis',
  'cum',
  'period',
  'balance',
  'balances',
  'saldo',
  'forward',
  'brought',
  'carried',
  'anfang',
  'anfangs',
  'anfangssaldo',
  'anfangsbestand',
  'ende',
  'ends',
  'endsaldo',
  'schlusssaldo',
  'schluss',
  'neuer',
  'neue',
  'vortrag',
  'ubertrag',
  'übertrag',
  'alter',
  'altere',
  'ältere',
  'old',
  'kontostand',
  'kontostandes',
  'b',
  'c',
  'f',
  'bf',
  'cf',
]);

function isLabelOnly(text) {
  const words = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u00e4\u00f6\u00fc\u00df]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  if (words.length === 0) return false;
  return words.every((word) => BALANCE_LABEL_WORDS.has(word));
}

// A balance line carries a label and a number, and usually no transaction date.
// A row that carries a date and a signed amount is a payment, whatever words it
// contains: banks put "new balance" and "balance correction" on ordinary rows.
function isBalanceRow(text, date, amount) {
  if (date && amount) {
    if (amount.explicit) return false;
    return isLabelOnly(descriptionOf(text, [date, amount]));
  }
  if (date) {
    // A dated row whose amount is on the next line is a wrapped payment unless
    // the row says nothing but a balance label. "Previous balance correction"
    // and "New balance transfer" are payments; "Closing balance" is not.
    return isLabelOnly(descriptionOf(text, [date]));
  }
  return true;
}

function isHeaderLine(text) {
  return (
    /\b(?:date|datum|booked|booking)\b/i.test(text) &&
    /\b(?:description|particulars|text|details|payee|amount|value|betrag|money)\b/i.test(text)
  );
}

// Small helpers shared with the CSV path: one cell is one date, and one cell
// is one amount. They use the same rules as the rows above.
function readDate(word) {
  const text = String(word ?? '').trim();
  const found = findDate(text);
  if (!found) return null;
  return found.start === 0 && found.end === text.length ? found.date : null;
}

function readAmount(text) {
  const amount = bestAmount(String(text ?? ''), null);
  if (!amount) return null;
  // The sign a cell prints is part of the amount: "-4,99" is money out even
  // in a column that names no direction.
  return { amount: amount.value, symbol: amount.symbol || '', sign: amount.sign || '' };
}

// A dollar statement can print "Balance at start $1,240.50 … Balance at end
// $1,300.25" or "Starting balance $2,000.00 and closing balance $1,891.52" on
// one line: both balances, first and last number on the row.
function bothBalanceValues(text, spans) {
  const flat = ` ${String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
  if (!OPENING_WORDS.test(flat) || !CLOSING_WORDS.test(flat)) return null;
  const amounts = amountCandidates(String(text ?? ''), spans);
  if (amounts.length < 2) return null;
  return { opening: amounts[0].value, closing: amounts[amounts.length - 1].value };
}

// A row that is only a page marker ("Page 2 of 10", "Seite 2/10") belongs to
// the paper, not to any payment.
const PAGE_MARK = /^\s*(?:page|seite|p\.?)\s*\d+\s*(?:of|von|\/)\s*\d+\s*$/i;
// Small print under a table is the paper's, not the last payment's name.
// Two pieces of evidence, both from shape and position, never from wording:
// a footer written as a sentence (it ends a sentence, carries a sentence
// mark, or reads as prose with many lower-case words), and a line that speaks
// from the margin, left of where this statement's names sit. Any bank can
// print any footer wording, so a word list would always miss the next one.
function isSmallPrint(text) {
  const value = String(text ?? '').trim();
  if (!value) return false;
  const words = value.split(/\s+/).filter(Boolean);
  const lower = words.filter((word) => /^[a-z\u00e4\u00f6\u00fc\u00df]/.test(word)).length;
  // A question, a sentence break or an ellipsis is prose. A final full stop
  // is prose only when the row also has a lower-case word, so a name ending
  // in an abbreviation ("ACME SERVICES LTD.") is still a name.
  if (/[!?;…]/.test(value)) return true;
  // A full stop inside an all-capitals name is an abbreviation ("VERS."),
  // not the end of a sentence: only prose with a lower-case word is small
  // print by its punctuation.
  if (/\.\s/.test(value) && lower >= 1) return true;
  if (/\.["')\]]*$/.test(value) && lower >= 1) return true;
  // With no punctuation at all, only a row long enough to read as a sentence
  // and largely lower-case is prose.
  if (words.length < 5) return false;
  return lower >= Math.max(2, Math.ceil(words.length / 3));
}

// Transaction wording ("Lastschrift", "Umsatz", "Kartenzahlung") says what
// kind of line it is, not who was paid. It is dropped only when it is only a
// prefix to a real name — two such words in a row, or one followed by a slash
// — so a name printed under a single generic word keeps that word as printed.
const TRANSACTION_WORD =
  /^(?:(?:sepa[\s-]*)?lastschrift|umsatz|kartenzahlung(?:en)?|bargeld(?:auszahlung|abhebung)?|zahlung(?:seingang)?|payment|purchase|debit|direct debit)(?=$|[\s/\u00b7,;.\u2013\u2014-])/i;

function withoutTransactionPrefix(text) {
  const whole = String(text ?? '').trim();
  let rest = whole;
  let count = 0;
  let sawSlash = false;
  for (;;) {
    const match = TRANSACTION_WORD.exec(rest);
    if (!match) break;
    const after = rest.slice(match[0].length);
    const separator = /^\s*([/\u00b7,;.\u2013\u2014-])\s*/.exec(after);
    if (separator && /[/\u00b7]/.test(separator[1])) sawSlash = true;
    rest = after.replace(/^[\s/\u00b7,;.\u2013\u2014-]+/, '');
    count += 1;
  }
  if (count > 0 && (count >= 2 || sawSlash)) {
    const letters = rest.replace(/[^A-Za-z\u00c4\u00d6\u00dc\u00e4\u00f6\u00fc\u00df]/g, '');
    if (letters.length >= 2) return withoutTransactionSuffix(rest);
  }
  return withoutTransactionSuffix(whole);
}

// The same generic wording may follow the name on the line, as in
// "SICHERHEIT VERS. BEITRAG VERTRAG Lastschrift / Umsatz". A tail of bank
// words never names the payee, so it is dropped when a real name remains.
function withoutTransactionSuffix(text) {
  const tokens = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  let removed = 0;
  let rest = tokens;
  for (;;) {
    if (rest.length === 0) break;
    const last = rest[rest.length - 1].replace(/^[\/\u00b7,;.\u2013\u2014-]+|[\/\u00b7,;.\u2013\u2014-]+$/g, '');
    if (last && TRANSACTION_WORD.test(last)) {
      rest = rest.slice(0, -1);
      removed += 1;
      continue;
    }
    if (removed > 0 && /^[\/\u00b7,;.\u2013\u2014-]+$/.test(rest[rest.length - 1])) {
      rest = rest.slice(0, -1);
      continue;
    }
    break;
  }
  if (removed === 0) return text;
  const kept = rest.join(' ').replace(/[\s\/\u00b7,;.\u2013\u2014-]+$/, '').trim();
  return kept.length >= 2 ? kept : text;
}

function blankSpans(text, spans) {
  if (!Array.isArray(spans) || spans.length === 0) return text;
  let out = '';
  let at = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    out += text.slice(at, span.start) + ' '.repeat(Math.max(0, span.end - span.start));
    at = Math.max(at, span.end);
  }
  return out + text.slice(at);
}

export function readStatement(items) {
  const rows = rowsOf(items);
  const statementCurrency = firstCurrency(rows);
  let context = dateContext(rows);
  let find = makeDateReader(context);

  // Every row is scanned once first: the money columns can only be known once
  // every number has stood where it stands. The row's original text is kept
  // for its description; date shapes are found on the text passed in.
  const scanRows = (reader, texts) =>
    rows.map((row, index) => {
      const text = row.text;
      const dateText = texts ? texts[index] : text;
      const date = reader(dateText);
      const spans = reader.spans(dateText);
      const dated = spans.filter((span) => span.hasYear);
      // Numbers inside the row's own date are part of the date, and so are
      // numbers inside any date that carries its year. A year-less guess on the
      // same row ("8.10") is as much an amount as a date and hides nothing.
      const hidden = date ? [date, ...dated] : dated;
      return { row, text, date, dated, hidden, tokens: moneyTokens(row, hidden) };
    });
  let scanned = scanRows(find);
  moneyColumns(rows, scanned.map((entry) => entry.tokens));

  // A money amount must never be taken for a date, in any layout, with or
  // without a currency sign, with a point or a comma. Only year-less date
  // shapes can be mistaken for money ("11.21"); where such a shape sits in a
  // money column, the column says it is money. Those shapes are blanked for
  // date reading and everything is scanned again, while the amount itself is
  // still read from the row's own text runs.
  const moneyColumnsOf = (entry) =>
    entry.tokens.filter(
      (token) =>
        token.symbol ||
        token.explicit ||
        token.strong ||
        token.column?.named ||
        token.column?.skip ||
        token.column?.direction,
    );
  const blocked = rows.map((row, index) => {
    const entry = scanned[index];
    const money = moneyColumnsOf(entry);
    if (money.length === 0) return [];
    return find
      .spans(row.text)
      .filter((span) => !span.hasYear && money.some((token) => span.start < token.end && span.end > token.start));
  });
  if (blocked.some((spans) => spans.length > 0)) {
    const dateTexts = rows.map((row, index) => blankSpans(row.text, blocked[index]));
    context = dateContext(dateTexts.map((text) => ({ text })));
    find = makeDateReader(context);
    scanned = scanRows(find, dateTexts);
    moneyColumns(rows, scanned.map((entry) => entry.tokens));
  }

  // The signs the statement prints with its own hands. When a column prints a
  // minus on the rows where money leaves and no sign where it enters, an
  // unsigned number in that column is money in — and the other way round.
  // Only a column that prints no sign at all has no evidence either way; then
  // the way is guessed and a note says so at the end.
  const columnSigns = new Map();
  const printedSigns = { minus: 0, plus: 0 };
  for (const entry of scanned) {
    for (const token of entry.tokens) {
      if (!token.explicit) continue;
      const kind = token.sign === '-' ? 'minus' : 'plus';
      printedSigns[kind] += 1;
      if (!token.column) continue;
      const marks = columnSigns.get(token.column) ?? { minus: 0, plus: 0 };
      marks[kind] += 1;
      columnSigns.set(token.column, marks);
    }
  }
  let signGuessed = false;
  const wayOf = (amount) => {
    if (amount.explicit) return amount.sign === '-' ? -1 : 1;
    if (amount.column?.direction) return amount.column.direction;
    const marks = (amount.column && columnSigns.get(amount.column)) || printedSigns;
    // One sign kind printed and never the other: the unsigned rows are the
    // other kind — the statement's own evidence, not a default.
    if (marks.minus > 0 && marks.plus === 0) return 1;
    if (marks.plus > 0 && marks.minus === 0) return -1;
    signGuessed = true;
    return -1;
  };

  const payments = [];
  const signs = [];
  const seenRows = new Set();
  // Where this statement's names begin — the leftmost x any name has stood
  // at. A text-only line that begins left of that is the paper talking at the
  // margin (small print, a fee note), never a name: a name printed under its
  // payment lines up with the names above it. This is one rule from where
  // things sit, with no wording to recognise and nothing per bank.
  let namesX = Infinity;
  const noteNameX = (row, spans, description) => {
    if (!description) return;
    const x = nameXOf(row, spans);
    if (x !== null) namesX = Math.min(namesX, x);
  };
  const speaksFromMargin = (row) => {
    const at = row.parts[0]?.x ?? 0;
    return Number.isFinite(namesX) && at < namesX - 2;
  };
  let opening = null;
  let closing = null;
  let pending = null;
  let pendingBalance = null;
  let lastDate = null;
  let lastPayment = null;

  const addPayment = (date, description, amount) => {
    const payment = paymentFrom(date, description, amount, statementCurrency, wayOf(amount));
    if (payment) {
      payments.push(payment);
      signs.push({ explicit: Boolean(amount.explicit), directed: Boolean(amount.column?.direction), column: amount.column ?? null });
      lastPayment = payment;
    }
    return payment;
  };

  const keepBalance = (kind, value) => {
    const isOpening = kind === 'opening' || (kind === 'balance' && opening === null);
    if (isOpening) {
      if (opening === null) opening = value;
    } else {
      closing = value;
    }
  };

  for (const entry of scanned) {
    const { row, text, date, dated, hidden } = entry;
    if (!text) continue;

    // Only a number in the table's money columns is money, never digits inside
    // a name. A number in a column named as a balance is the running balance,
    // never a price — and never part of the name either.
    const balanceNumbers = entry.tokens.filter((token) => token.column?.skip);
    const all = entry.tokens.filter((token) => !token.column?.skip);
    const tokens = all.filter((token) => token.column?.valid || token.column?.named || token.strong || all.length === 1);
    const amount = pickToken(tokens);
    const cut = [...balanceNumbers, ...(amount ? [amount] : [])];
    // A balance line reads its number wherever it stands: it is the
    // statement's own bookkeeping, not a row of the table.
    const labelAmount = bestAmount(text, hidden);
    const kind = balanceKind(text);
    if (kind && isBalanceRow(text, date, labelAmount)) {
      const pair = bothBalanceValues(text, hidden);
      if (pair) {
        keepBalance('opening', pair.opening);
        keepBalance('closing', pair.closing);
        pendingBalance = null;
        pending = null;
        continue;
      }
      if (labelAmount) {
        keepBalance(kind, labelAmount.value);
        pendingBalance = null;
      } else if (date) {
        // The label and its amount are on separate lines.
        pendingBalance = kind;
      }
      pending = null;
      continue;
    }

    if (!date && isHeaderLine(text)) {
      pending = null;
      continue;
    }

    if (date) {
      if (pending) pending = null;
      pendingBalance = null;
      // A period printed at the top ("Zeitraum 01.05.2026 bis 31.05.2026")
      // names two dates and no money. One row is one payment, so this is the
      // statement talking about itself, not a line of the table.
      if (!amount && dated.length >= 2) continue;
      lastDate = date.date;
      const spans = [date, ...cut].filter(Boolean);
      const description = descriptionOf(text, spans);
      noteNameX(row, spans, description);
      if (amount) {
        addPayment(date.date, description, amount);
      } else if (description) {
        pending = { date: date.date, description };
      }
      seenRows.add(text);
      continue;
    }

    if (pendingBalance) {
      if (amount) {
        keepBalance(pendingBalance, amount.value);
        pendingBalance = null;
        pending = null;
        continue;
      }
      pendingBalance = null;
    }

    if (pending) {
      if (amount) {
        const extra = descriptionOf(text, cut);
        noteNameX(row, cut, extra);
        const description = joins([pending.description, extra]);
        addPayment(pending.date, description, amount);
        pending = null;
      } else if (
        !isHeaderLine(text) &&
        !isBalanceLine(text) &&
        !isSmallPrint(text) &&
        !speaksFromMargin(row)
      ) {
        const extra = descriptionOf(text, cut);
        if (extra) pending.description = joins([pending.description, extra]);
      }
      seenRows.add(text);
      continue;
    }

    // A date printed only on the first row of a day: the rows under it carry
    // their own amounts and share that day.
    if (lastDate && amount && !isHeaderLine(text) && !isBalanceLine(text)) {
      const description = descriptionOf(text, cut);
      noteNameX(row, cut, description);
      addPayment(lastDate, description, amount);
      seenRows.add(text);
      continue;
    }

    // A payment whose words are printed under its line ("Lastschrift —
    // -25.89" then "Stadtwerke Licht und Wasser") keeps its name: a text-only
    // row continues the payment above it. A running title printed again on
    // the next page and a page marker are the paper, not the payment.
    if (
      lastPayment &&
      !isHeaderLine(text) &&
      !isBalanceLine(text) &&
      !PAGE_MARK.test(text) &&
      !isSmallPrint(text) &&
      !speaksFromMargin(row) &&
      !seenRows.has(text)
    ) {
      const extra = descriptionOf(text, cut);
      if (extra) lastPayment.description = joins([lastPayment.description, extra]);
    }
    seenRows.add(text);
  }

  // Generic transaction wording is not the payee's name: "Lastschrift /
  // Umsatz BAECKEREI AM ECK" names the bakery. Only a run of two generic
  // words, or one followed by a slash, is dropped; a name under a single
  // "Lastschrift" keeps the word the statement printed above it.
  for (const payment of payments) payment.description = withoutTransactionPrefix(payment.description);

  // Rows that began with a date but never found an amount are not payments.
  // The sums have the last word on the signs and the columns: the reading for
  // which they are exact is kept, and when no reading is exact the prices are
  // said to be not certain — never shown as sure.
  let balance = balanceOf(opening, closing, payments);
  if (balance.verdict === 'does not add up') {
    const otherReadings = [(sign) => !sign.explicit];
    // The possible roles of the columns: each unnamed column may hold the
    // money in and the other the money out.
    const roleColumns = [];
    for (const sign of signs) {
      if (!sign.explicit && sign.column && !roleColumns.includes(sign.column)) roleColumns.push(sign.column);
    }
    for (const column of roleColumns) otherReadings.push((sign) => sign.column === column);
    otherReadings.push((sign) => sign.directed);
    let exact = false;
    for (const takes of otherReadings) {
      const touched = [];
      payments.forEach((payment, index) => {
        if (takes(signs[index])) {
          payment.amount = -payment.amount;
          touched.push(payment);
        }
      });
      const again = balanceOf(opening, closing, payments);
      if (again.verdict === 'adds up') {
        balance = again;
        exact = true;
        break;
      }
      for (const payment of touched) payment.amount = -payment.amount;
    }
    if (!exact) {
      context.notes.push('The sums do not work out under any reading of its numbers, so these prices are not certain.');
    }
  }
  // A sign the statement never printed was guessed as money going out. When
  // the sums settled it the guess is proven; when they could not, the note
  // says the way is not certain — never silent.
  if (signGuessed && balance.verdict !== 'adds up') {
    context.notes.push(
      'This statement does not print a sign on every amount, so the rows without one were read as money going out. The page cannot be sure which way they go.',
    );
  }
  return { payments, balance, notes: context.notes };
}

// The statement's own account label, when it prints one as a label with a
// name beside it ("Account: Everyday"). A long run of digits is a number, not
// a name, and is never used as an identity; whatever is used is masked first.
// This is only ever compared with the label of another statement, so the page
// can say that the files come from different accounts instead of adding them.
const ACCOUNT_LABEL = /^\s*(?:account|account name|konto|kontoname)\b\s*[:#-]?\s*(.{1,80})$/i;

export function readAccount(items) {
  for (const row of rowsOf(items)) {
    const match = ACCOUNT_LABEL.exec(row.text);
    if (!match) continue;
    const raw = match[1].trim();
    if (!raw) continue;
    const digits = raw.replace(/[^0-9]/g, '');
    const letters = raw.replace(/[^A-Za-z\u00c4\u00d6\u00dc\u00e4\u00f6\u00fc\u00df]/g, '');
    if (digits.length >= 4 && letters.length < 2) continue;
    const label = maskPrivate(raw);
    if (label.length < 2 || label.length > 60) continue;
    if ((label.match(/[A-Za-z\u00c4\u00d6\u00dc\u00e4\u00f6\u00fc\u00df]/g) ?? []).length < 2) continue;
    return label;
  }
  return '';
}

// The statement's own currency: the first symbol or code printed anywhere in
// it. It is only a fallback for a line whose amount carries no mark, so a
// dollar or pound statement keeps its own currency and nothing is converted.
const CURRENCY_MARK = /(?:[\u20ac$\u00a3]|\b(?:EUR|USD|GBP|CHF|JPY|CAD|AUD|SEK|NOK|DKK|PLN|CZK)\b)/i;

function firstCurrency(rows) {
  // A symbol printed with a number speaks first.
  for (const row of rows) {
    for (const candidate of amountCandidates(row.text, null)) {
      if (candidate.symbol) return candidate.symbol;
    }
  }
  // Many statements print their currency only in a column heading ("Betrag
  // EUR"). That heading names the currency as plainly as a symbol does, so
  // amounts whose own line carries no mark still keep it.
  for (const row of rows) {
    const found = CURRENCY_MARK.exec(row.text);
    if (found) return currencyMark(found[0]);
  }
  return '';
}

function paymentFrom(date, description, amount, fallback, direction) {
  if (!date || !description) return null;
  return {
    date,
    description,
    amount: direction * Math.abs(amount.value),
    currency: amount.symbol || fallback || '',
  };
}

function balanceOf(opening, closing, payments) {
  if (opening === null || closing === null) {
    return { verdict: 'could not check', difference: null };
  }
  const moved = payments.reduce((sum, payment) => sum + payment.amount, 0);
  const difference = Math.round((closing - (opening + moved)) * 100) / 100;
  return {
    verdict: Math.abs(difference) <= 0.01 ? 'adds up' : 'does not add up',
    difference,
  };
}
