import { incomeEvents } from './cashflow';
import { tokenize, bestSourceFor } from './incomeMatch';

// Reconcile a month's budgeted income against the deposits that actually landed,
// per source — so you can confirm every paycheck came in and see over/under.
//
// Matching a deposit to a source is best-effort: shared digit runs (a PPD /
// account id in the source name and the bank description) are a strong signal,
// shared words a weaker one, and a near-match on the per-payment amount a
// tiebreaker. Anything that doesn't match a source is reported as "other income".

function lastDayOfMonth(month) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m, 0).getDate();
  return `${month}-${String(d).padStart(2, '0')}`;
}

// Reconcile a month's budgeted income against the deposits that landed.
// `deposits` are the deposits that count as income. `hiddenDeposits` are
// deposits that DON'T currently count — ones flagged business or ignored — so
// we can point out a paycheck that got mis-tagged and reads as "missing".
export function reconcileIncome(incomeSources, deposits, month, hiddenDeposits = []) {
  const sources = (incomeSources || []).filter((s) => Number(s.amount || 0) > 0);
  const from = `${month}-01`;
  const to = lastDayOfMonth(month);
  const events = incomeEvents(sources, from, to);

  const expected = new Map();
  for (const s of sources) {
    expected.set(s.name, { name: s.name, perPayment: Number(s.amount), expectedCount: 0, expectedTotal: 0, received: [], receivedTotal: 0, candidates: [] });
  }
  for (const e of events) {
    const x = expected.get(e.name);
    if (!x) continue;
    x.expectedCount += 1;
    x.expectedTotal += e.amount;
  }

  const srcTok = sources.map((s) => ({ name: s.name, perPayment: Number(s.amount), tok: tokenize(s.name) }));
  const other = [];
  for (const d of deposits || []) {
    const best = bestSourceFor(srcTok, d);
    if (best) {
      const x = expected.get(best.name);
      x.received.push(d);
      x.receivedTotal += Math.abs(Number(d.amount));
    } else {
      other.push(d);
    }
  }

  // Deposits that aren't counted as income (business-flagged or ignored): if
  // one matches a budgeted source, attach it so the UI can offer to count it.
  const hiddenUnmatched = [];
  for (const d of hiddenDeposits || []) {
    const best = bestSourceFor(srcTok, d);
    if (best) expected.get(best.name).candidates.push(d);
    else hiddenUnmatched.push(d);
  }

  const perSource = [...expected.values()]
    .map((x) => {
      const variance = x.receivedTotal - x.expectedTotal;
      let status;
      if (x.expectedCount === 0) status = x.receivedTotal > 0 ? 'extra' : 'none';
      else if (x.receivedTotal === 0) status = 'missing';
      else if (x.received.length < x.expectedCount) status = 'partial';
      else if (Math.abs(variance) <= Math.max(1, x.expectedTotal * 0.01)) status = 'ok';
      else status = variance > 0 ? 'over' : 'under';
      return { ...x, variance, status };
    })
    .filter((x) => x.expectedCount > 0 || x.receivedTotal > 0 || x.candidates.length > 0);

  const otherTotal = other.reduce((s, d) => s + Math.abs(Number(d.amount)), 0);
  return { perSource, other, otherTotal, hiddenUnmatched };
}
