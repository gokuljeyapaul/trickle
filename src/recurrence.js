// Trickle — finding what repeats, and what is only unsure.
//
// One classification step sits between the joined payments and the results.
// It works from what the reader and the join give back ({ date, description,
// amount, currency }) and knows no bank, no layout and no fixture.
//
// Three answers, in this order:
//
//   * ordinary shopping is told from a subscription by its wording, before any
//     rhythm is claimed (assumption 18). It is a small best-effort word list,
//     and it never yields a repeating payment — not even a steady weekly
//     grocery run with almost fixed amounts;
//   * a payment repeats when it comes back on one rhythm (weekly, monthly,
//     quarterly, yearly) with dates within seven days of their place and
//     amounts that hold one level or settle at a new one;
//   * everything else is "Not sure", with one honest reason: irregular gaps,
//     amounts that vary by more than 25%, or seen only twice.
//
// Money in is never a payment (assumption 20): credits are read with their
// signed amounts and used by the balance check, but no credit ever becomes a
// repeating payment.

// The periods fixed for the whole product, with the least sightings each
// needs before it can be called certain.
const PERIODS = [
  { frequency: 'weekly', days: 7, least: 4 },
  { frequency: 'monthly', days: 30.44, least: 3 },
  { frequency: 'quarterly', days: 91.31, least: 3 },
  { frequency: 'yearly', days: 365.25, least: 2 },
];

// Dates may move by up to seven days from their place in the rhythm, for
// every period, weekly included. More than that is "Not sure".
const DATE_WOBBLE = 7;

// A level holds while each payment sits within 25% of it. One change that
// settles at a new level is a rise or a cheap first month; more than that,
// moving by more than 25% without settling, is "Not sure".
const AMOUNT_WOBBLE = 0.25;

// The reason strings the rest of the product speaks.
const IRREGULAR_GAPS = 'irregular gaps';
const AMOUNTS_VARY = 'amounts vary by more than 25%';
const AMOUNTS_CHANGING = 'amounts keep changing without settling';
const SEEN_TWICE = 'seen only twice';
const ORDINARY_SHOPPING = 'ordinary shopping';

// Ordinary shopping: supermarkets, groceries, markets, restaurants, cafés,
// fuel and general retail (assumption 18). A small word list, matched on the
// words of the description, and best effort: an oddly named shop can look
// like a subscription, and the page says so.
const SHOPPING_WORDS = [
  'supermarket', 'super market', 'supermarkt', 'grocery', 'groceries', 'grocer',
  'market', 'markthalle', 'lebensmittel', 'restaurant', 'restaurante', 'cafe',
  'café', 'caffè', 'coffee', 'bistro', 'pizzeria', 'imbiss', 'takeaway',
  'fuel', 'petrol', 'gas station', 'filling station', 'tankstelle', 'diesel',
  'shop', 'bookshop', 'store', 'mall', 'boutique', 'bakery', 'bäckerei',
  'butcher', 'metzgerei', 'pharmacy', 'apotheke', 'kiosk', 'drugstore',
  'superstore', 'department store',
];

const shoppingPattern = new RegExp(
  `(?:^|[^\\p{L}])(${SHOPPING_WORDS.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}])`,
  'iu',
);

// The kinds of service two payments may share (assumption 19). A small word
// map over the readable name, best effort, and the same rule for every kind:
// streaming is not special, it is one row in this table.
const KIND_WORDS = [
  { kind: 'streaming', words: ['stream', 'streaming', 'streamflix', 'netflix', 'hulu', 'disney', 'video'] },
  { kind: 'cloud storage', words: ['cloud', 'cloudstore', 'drive', 'dropbox', 'onedrive', 'storage', 'backup'] },
  { kind: 'music', words: ['music', 'spotify', 'deezer', 'tidal', 'soundcloud'] },
  { kind: 'gaming', words: ['game', 'gaming', 'playstation', 'xbox', 'nintendo', 'steam'] },
  { kind: 'news', words: ['news', 'newspaper', 'times', 'journal', 'gazette'] },
  { kind: 'fitness', words: ['fitness', 'gym', 'workout', 'swim', 'sport'] },
  { kind: 'telecom', words: ['telecom', 'mobile', 'phone', 'broadband', 'internet', 'sim'] },
];

const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

function countWord(count) {
  return COUNT_WORDS[count] ?? String(count);
}

function kindOf(name) {
  const text = safeText(name).toLowerCase();
  for (const entry of KIND_WORDS) {
    if (entry.words.some((word) => text.includes(word))) return entry.kind;
  }
  return '';
}

function safeText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try {
    return String(value);
  } catch {
    return '';
  }
}

function isOrdinaryShopping(description) {
  const text = safeText(description).replace(/\s+/g, ' ').trim();
  return shoppingPattern.test(text);
}

// ------------------------------------------------------------ the name

// The words a person reads: the description without the reference code or
// card tail that changes every month ("STREAMFLIX 1234-X" -> "STREAMFLIX"),
// and without the punctuation a statement prints around its fields.
function readableWords(description) {
  const text = safeText(description)
    // An e-mail address, whole or masked, is not part of the merchant's name.
    // It is removed before the dots split words, so its "com" cannot become
    // a word on its own and split one payment into several.
    .replace(/\S*[@•\u2022]\S*/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text
    // A statement may print a space as '*', '.' or '/': "TUNEWAVE*PREMIUM"
    // is two words, and the card says "Tunewave Premium".
    .split(/[\s*./]+/)
    .filter((word) => word && !/\d/.test(word))
    // An e-mail address or a masked one is part of who was paid, not of the
    // merchant's readable name: "STREAMFLIX a...@example..." is Streamflix.
    .filter((word) => !/@|•|\u2022/.test(word))
    .map((word) => word.replace(/[^\p{L}'&]/gu, '').replace(/^['&]+|['&]+$/g, ''))
    .filter(Boolean);
}

function readableName(description) {
  const words = readableWords(description);
  const chosen = words.length > 0 ? words : [safeText(description).replace(/[\d\p{P}]+/gu, ' ').trim()];
  // Keep the merchant's own spelling and capitals: "STREAMFLIX" stays
  // "STREAMFLIX" on the card, so the heading reads like the statement did.
  const name = chosen
    .slice(0, 8)
    .filter(Boolean)
    .join(' ');
  return (name || 'Payment').slice(0, 80);
}

function groupKey(description) {
  const words = readableWords(description);
  const key = words.join(' ').toLowerCase();
  return key || safeText(description).toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// ------------------------------------------------------------- the dates

function dayNumber(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(safeText(date));
  if (!match) return NaN;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000;
}

// The month a date falls in, counted from year zero, and the day of that
// month. A monthly, quarterly or yearly rhythm is a calendar rhythm: its
// place is the same day of every month, not a fixed number of days, because
// months differ in length while the wobble is measured in days.
function monthIndex(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(safeText(date));
  if (!match) return NaN;
  return Number(match[1]) * 12 + Number(match[2]) - 1;
}

function dayOfMonth(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(safeText(date));
  if (!match) return NaN;
  return Number(match[3]);
}

// Does every date sit within the wobble of one rhythm? The place in the
// rhythm is fitted to the sightings, not nailed to the first one: a run whose
// first payment is a week early and whose last is a week late is still one
// weekly rhythm, and the same holds for the longer periods.
function weeklyFit(sightings) {
  const days = sightings.map((sighting) => sighting.day);
  const places = days.map((day, index) => day - index * PERIODS[0].days);
  const deviation = (Math.max(...places) - Math.min(...places)) / 2;
  if (deviation > DATE_WOBBLE) return null;
  // A weekly rhythm keeps a weekly distance: one gap of more than a week plus
  // the wobble is a sighting out of the run, not a weekly rhythm that wobbled.
  for (let index = 1; index < days.length; index += 1) {
    const gap = days[index] - days[index - 1];
    if (gap < 1 || gap > PERIODS[0].days + DATE_WOBBLE) return null;
  }
  return { period: PERIODS[0], deviation };
}

function calendarFit(sightings, period, months) {
  const monthNumbers = sightings.map((sighting) => monthIndex(sighting.payment.date));
  for (let index = 1; index < monthNumbers.length; index += 1) {
    if (monthNumbers[index] - monthNumbers[index - 1] !== months) return null;
  }
  const days = sightings.map((sighting) => dayOfMonth(sighting.payment.date));
  const deviation = (Math.max(...days) - Math.min(...days)) / 2;
  if (deviation > DATE_WOBBLE) return null;
  return { period, deviation };
}

// ------------------------------------------------------- the amount levels

// Walk the amounts in date order and start a new level only when a payment
// leaves the 25% band around the level it sits in. One level is steady; two
// levels are a change that settles (a price rise, or a cheap first month);
// more than that is variation that never settles.
function amountLevels(amounts) {
  const levels = [];
  for (const amount of amounts) {
    const level = levels[levels.length - 1];
    if (level && Math.abs(amount - level.reference) <= level.reference * AMOUNT_WOBBLE) {
      level.values.push(amount);
    } else {
      levels.push({ reference: amount, values: [amount] });
    }
  }
  return levels;
}

// What one settled change means for the card. Two levels are a change that
// holds; a single cheap sighting at the start is a cheap first month, anything
// else that rises is a price rise. A fall is named the same honest way.
function amountChange(amounts) {
  const levels = amountLevels(amounts);
  if (levels.length !== 2) return null;
  const from = levels[0].reference;
  const to = levels[1].reference;
  if (to > from) {
    return {
      kind: levels[0].values.length === 1 ? 'trial' : 'rise',
      from,
      to,
    };
  }
  if (to < from) return { kind: 'fall', from, to };
  return null;
}

function amountIsSteady(amounts) {
  const levels = amountLevels(amounts);
  if (levels.length <= 1) return true;
  if (levels.length > 2) return false;
  // A change must settle: every level after the first one lasts at least two
  // sightings. A single cheap first month is the one sighting that may stand
  // alone, at the start.
  return levels.slice(1).every((level) => level.values.length >= 2);
}

// Do two neighbouring amounts jump by more than 25%? The reason "amounts vary
// by more than 25%" is only true when they do; a slow ramp that never settles
// reaches the same verdict for a different cause and is named differently.
function amountsJumpOverQuarter(amounts) {
  for (let index = 1; index < amounts.length; index += 1) {
    const previous = amounts[index - 1];
    const current = amounts[index];
    if (previous > 0 && Math.abs(current - previous) / previous > AMOUNT_WOBBLE) return true;
  }
  return false;
}

// ---------------------------------------------------- the days between

// The median distance between neighbouring sightings, the same measure the
// page uses for "the likely next payment": the last sighting plus this many
// days. An even number of gaps takes the later of the two middle ones, so the
// answer is a whole number of days.
function medianGapDays(sightings) {
  const gaps = [];
  for (let index = 1; index < sightings.length; index += 1) {
    gaps.push(sightings[index].day - sightings[index - 1].day);
  }
  gaps.sort((left, right) => left - right);
  return gaps[Math.floor(gaps.length / 2)] ?? 0;
}

function dayToIso(day) {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

// ---------------------------------------------------- classifying one group

function classifyGroup(sightings, newestDay) {
  const amounts = sightings.map((sighting) => Math.abs(sighting.amount));

  // Which rhythm, if any, does every sighting sit on? The weekly rhythm is
  // measured in days and a calendar rhythm in months and days of the month.
  // The closest rhythm wins, so a run that happens to fit two periods is read
  // as the tidier of them.
  let fit = null;
  let fitDeviation = Infinity;
  if (sightings.length >= 2) {
    const candidates = [
      weeklyFit(sightings),
      calendarFit(sightings, PERIODS[1], 1),
      calendarFit(sightings, PERIODS[2], 3),
      calendarFit(sightings, PERIODS[3], 12),
    ];
    for (const candidate of candidates) {
      if (candidate && candidate.deviation < fitDeviation) {
        fit = candidate.period;
        fitDeviation = candidate.deviation;
      }
    }
  }

  if (!fit) {
    // No rhythm holds these sightings. Even two sightings can be irregular
    // when the gap fits no period at all, and then "irregular gaps" is the
    // honest reason; "seen only twice" is kept for a rhythm that is real but
    // cut short (A16.5: two sightings about a month apart).
    return { unsure: IRREGULAR_GAPS };
  }
  if (sightings.length < fit.least) {
    // The sightings sit on a rhythm, but there are too few to be certain.
    // "irregular gaps" would be false when every gap is exact, so the reason
    // names what is actually missing: one more sighting.
    const reason = sightings.length === 2 ? SEEN_TWICE : `seen only ${sightings.length} times`;
    return { unsure: reason };
  }
  if (!amountIsSteady(amounts)) {
    return { unsure: amountsJumpOverQuarter(amounts) ? AMOUNTS_VARY : AMOUNTS_CHANGING };
  }

  const payments = sightings.map((sighting) => sighting.payment);
  const last = sightings[sightings.length - 1];
  const gapDays = medianGapDays(sightings);
  const lastDay = last.day;
  // A payment has stopped when nothing has come for more than 1.5 of its
  // periods and at least 45 days before the newest statement. The card then
  // shows its last payment date, not a date that pretends it is coming back.
  const daysSinceLast = newestDay - lastDay;
  const stopped =
    Number.isFinite(daysSinceLast) &&
    daysSinceLast >= 45 &&
    daysSinceLast > fit.days * 1.5;
  return {
    certain: {
      name: readableName(last.payment.description),
      frequency: fit.frequency,
      period: fit.days,
      // The price now is the last amount; the start is the first sighting.
      currentAmount: Math.abs(last.amount),
      startDate: sightings[0].payment.date,
      payments,
      paidTotal: amounts.reduce((total, amount) => total + amount, 0),
      lastDate: last.payment.date,
      nextDate: dayToIso(lastDay + gapDays),
      medianGap: gapDays,
      stopped,
      amountChange: amountChange(amounts),
    },
  };
}

// ------------------------------------------------------------ the whole step

// findRepeatingPayments(payments) takes the joined, already filtered payments
// and gives back the certain repeating payments, the unsure ones with their
// reason, and the ordinary shopping it left out (with what it was left out
// for). Nothing is changed in the payments themselves.
export function findRepeatingPayments(payments) {
  const groups = new Map();
  const shopping = [];
  // The newest line of any kind tells when the statements end, so a payment
  // can be called stopped without a bank name or a fixture in sight.
  let newestDay = -Infinity;
  for (const payment of Array.isArray(payments) ? payments : []) {
    // One odd line may never stop the whole classification: a line whose
    // fields throw when read is skipped, not turned into a card or an error.
    let amount;
    let day;
    let description;
    try {
      if (!payment || typeof payment !== 'object') continue;
      amount = Number(payment.amount);
      day = dayNumber(payment.date);
      description = safeText(payment.description);
    } catch {
      continue;
    }
    // Payments are outgoings only: money in never becomes a card. A line with
    // no readable date or amount cannot be judged and is not claimed.
    if (!Number.isFinite(day)) continue;
    if (day > newestDay) newestDay = day;
    if (!Number.isFinite(amount) || amount >= 0) continue;
    if (isOrdinaryShopping(description)) {
      shopping.push(payment);
      continue;
    }
    const key = groupKey(description);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ payment, day, amount });
  }

  const certain = [];
  const unsure = [];
  for (const sightings of groups.values()) {
    // One sighting says nothing about a rhythm, so it is not claimed at all.
    if (sightings.length < 2) continue;
    sightings.sort((left, right) => left.day - right.day);
    const answer = classifyGroup(sightings, newestDay);
    if (answer.certain) certain.push(answer.certain);
    else if (answer.unsure) {
      const first = sightings[0].payment;
      unsure.push({
        name: readableName(first.description),
        reason: answer.unsure,
        payments: sightings.map((sighting) => sighting.payment),
      });
    }
  }

  // The biggest yearly cost first, so the page has one steady order.
  certain.sort((left, right) => {
    const leftYear = left.currentAmount * (365.25 / left.period);
    const rightYear = right.currentAmount * (365.25 / right.period);
    return rightYear - leftYear || left.name.localeCompare(right.name);
  });

  const ordinaryShopping = shopping.length > 0 ? [{ reason: ORDINARY_SHOPPING, payments: shopping }] : [];

  // The same-kind calls, worked out from the names of the certain payments.
  // Any kind holding two or more is called out with the right number word and
  // plural; one rule serves streaming, cloud storage and every other kind.
  const kinds = new Map();
  for (const card of certain) {
    const kind = kindOf(card.name);
    if (!kind) continue;
    if (!kinds.has(kind)) kinds.set(kind, []);
    kinds.get(kind).push(card);
  }
  const sameKind = [...kinds.entries()]
    .filter(([, cards]) => cards.length >= 2)
    .map(([kind, cards]) => ({
      kind,
      count: cards.length,
      names: cards.map((card) => card.name),
      sentence: `${countWord(cards.length)} ${kind} services`,
    }))
    .sort((left, right) => right.count - left.count || left.kind.localeCompare(right.kind));

  return {
    certain,
    unsure,
    ordinaryShopping,
    ordinaryShoppingCount: shopping.length,
    sameKind,
  };
}
