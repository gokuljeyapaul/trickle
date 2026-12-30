// Trickle — joining statements and leaving people out.
//
// Two plain steps sit between the reader and the results:
//
//   * joinPayments() joins the statements a person added so that a payment
//     printed on more than one statement is kept once, while a real double
//     charge inside one statement stays two payments. It works from what the
//     reader gives back ({ date, description, amount, currency }) and knows no
//     bank, no layout and no file name.
//
//   * filterPeopleTransfers() drops transfers between people. It reads the
//     wording of the description plus a personal-name pattern and a merchant
//     signal, and it says how many it left out. It is a best-effort word rule
//     (assumption 8), not a promise, and the page says so.

// ------------------------------------------------------------- joining

// What makes two printed lines the same payment. The reader has already
// masked descriptions and given an ISO date and a signed amount, so the key
// is exact: no fuzzy matching, no guessing.
function paymentKey(payment) {
  const date = String(payment?.date ?? '');
  const description = String(payment?.description ?? '').replace(/\s+/g, ' ').trim();
  const amount = Number(payment?.amount);
  const cents = Number.isFinite(amount) ? amount.toFixed(2) : String(payment?.amount);
  const currency = String(payment?.currency ?? '').trim();
  return `${date}\u0000${description}\u0000${cents}\u0000${currency}`;
}

// Join statement by statement. For each payment the kept number is the most
// copies any single statement printed: two overlapping statements that each
// print a payment once keep it once, while one statement that prints the same
// charge twice keeps it twice. A copy of a whole statement never doubles
// anything, because its lines are already covered.
export function joinPayments(statements) {
  const order = [];
  const firstSeen = new Map();
  const mostCopies = new Map();
  for (const payments of Array.isArray(statements) ? statements : []) {
    const copiesHere = new Map();
    for (const payment of Array.isArray(payments) ? payments : []) {
      if (!payment || typeof payment !== 'object') continue;
      const key = paymentKey(payment);
      copiesHere.set(key, (copiesHere.get(key) ?? 0) + 1);
      if (!firstSeen.has(key)) {
        firstSeen.set(key, payment);
        order.push(key);
      }
    }
    for (const [key, copies] of copiesHere) {
      if (!mostCopies.has(key) || copies > mostCopies.get(key)) mostCopies.set(key, copies);
    }
  }
  const joined = [];
  for (const key of order) {
    const copies = mostCopies.get(key) ?? 1;
    const payment = firstSeen.get(key);
    for (let index = 0; index < copies; index += 1) joined.push(payment);
  }
  return joined;
}

// --------------------------------------------------- transfers between people

// A transfer is recognised by its wording: the German word for a bank
// transfer, the English word, and the incoming credit wording. A plain
// merchant payment usually carries none of these.
const TRANSFER_WORDING =
  /(?:^|[^\p{L}])(?:überweisung|ueberweisung|transfer|credit transfer|gutschrift|dauerauftrag|standing order)(?![\p{L}])/iu;

// Money-movement apps carry money between people: Zelle, Venmo, Cash App and
// PayPal's "friends and family". Their names say person-to-person as clearly
// as a transfer wording does, so the same rule covers them.
const P2P_SERVICE =
  /(?:^|[^\p{L}])(?:zelle|venmo|cash ?app|cashapp|paypal\.?me|paypal (?:friends|freunde)|friends (?:and|&) family|f&f)(?![\p{L}])/iu;

// A merchant leaves a signal that a private person does not: a company form,
// a mandate or contract reference, or an invoice. When one is present the
// line is a merchant payment even if it is worded like a transfer.
const MERCHANT_SIGNAL =
  /\b(?:gmbh|mbh|ag|kg|ug|ohg|gbr|e\.?\s?v\.?|ltd|limited|llc|inc|corp|corporation|plc|co|company|bank|versicherung|insurance|telecom|mandat|kundennummer|kundennr|vertragsnummer|rechnung|invoice)\b/i;

// A personal name as statements print one: an initial and a surname
// ("A. Beispiel", "J. Smith") or a first name and a surname ("Anna Beispiel").
// A company form such as "GmbH" does not fit, because its last letter is
// uppercase and the word must end there.
const PERSON_NAME =
  /\b[A-ZÄÖÜ][a-zäöüß'’-]*\.?\s+(?:[A-ZÄÖÜ]\.\s*)*[A-ZÄÖÜ][a-zäöüß'’-]+\b/;
// Statements often print everything in capitals: "UEBERWEISUNG PETER
// MEIER" names a person just as plainly as "Transfer to J. Smith" does.
const PERSON_NAME_CAPITALS =
  /\b[A-ZÄÖÜ][A-ZÄÖÜ'’.-]*(?:\s+[A-ZÄÖÜ]\.)?\s+[A-ZÄÖÜ][A-ZÄÖÜ'’.-]+\b/;

function looksLikePersonTransfer(payment) {
  const description = String(payment?.description ?? '');
  const p2p = P2P_SERVICE.test(description);
  if (!TRANSFER_WORDING.test(description) && !p2p) return false;
  // "Bank transfer to J. Smith" names a bank without being a merchant; the
  // words "bank transfer" and the app name must not count as a merchant
  // signal against the person on the other end.
  const without = description
    .replace(/\bbank transfer\b/giu, ' ')
    .replace(/\btransfer(?: to| from)?\b/giu, ' ')
    .replace(P2P_SERVICE, ' ');
  if (MERCHANT_SIGNAL.test(without)) return false;
  if (p2p) return true;
  return PERSON_NAME.test(description) || PERSON_NAME_CAPITALS.test(without);
}

// The filter the page runs before results are built. It keeps the payments as
// they are (same objects, same order) and reports how many it left out, so
// the page can show that number and call the rule what it is: best effort.
export function filterPeopleTransfers(payments) {
  const kept = [];
  let leftOut = 0;
  for (const payment of Array.isArray(payments) ? payments : []) {
    if (looksLikePersonTransfer(payment)) leftOut += 1;
    else kept.push(payment);
  }
  return { payments: kept, leftOut };
}
