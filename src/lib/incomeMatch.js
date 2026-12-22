// Matching a bank deposit to one of the budget's income sources. Best-effort:
// shared digit runs (a PPD / account id in the source name and the bank
// description) are a strong signal, shared words a weaker one, and a near-match
// on the per-payment amount a tiebreaker. Shared by the monthly income
// reconciliation (incomeReview.js) and the cashflow forecast (cashflow.js),
// which uses it to avoid projecting a paycheck that already landed.

// Boilerplate that shows up in most bank/payroll descriptions (and in a couple
// of the source names), so it must never be what links a deposit to a source.
const STOPWORDS = new Set([
  'payroll', 'ppd', 'ccd', 'ppd id', 'id', 'the', 'and', 'for', 'from', 'with', 'inc', 'llc',
  'transfer', 'online', 'deposit', 'direct', 'dep', 'des', 'payment', 'pmt', 'ach', 'eft', 'via',
]);

export function tokenize(s) {
  const str = String(s || '').toLowerCase();
  const words = new Set(
    str.split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOPWORDS.has(w)),
  );
  const nums = new Set(str.match(/\d{4,}/g) || []);
  return { words, nums };
}

function matchScore(srcTok, depTok, perPayment, depAmt) {
  let sc = 0;
  for (const n of depTok.nums) if (srcTok.nums.has(n)) sc += 6; // shared PPD/account id
  for (const w of depTok.words) if (srcTok.words.has(w)) sc += 1;
  if (perPayment > 0 && Math.abs(Math.abs(depAmt) - perPayment) <= Math.max(3, perPayment * 0.12)) sc += 2;
  return sc;
}

// Pick the best-matching source for a deposit; null if nothing scores.
export function bestSourceFor(srcTok, d) {
  const depTok = tokenize(d.description);
  let best = null;
  let bestScore = 0;
  for (const s of srcTok) {
    const sc = matchScore(s.tok, depTok, s.perPayment, d.amount);
    if (sc > bestScore) {
      bestScore = sc;
      best = s;
    }
  }
  return best && bestScore >= 1 ? best : null;
}

// Prepared source tokens for repeated matching.
export function sourceTokens(sources) {
  return (sources || [])
    .filter((s) => Number(s.amount || 0) > 0)
    .map((s) => ({ name: s.name, perPayment: Number(s.amount), tok: tokenize(s.name) }));
}
