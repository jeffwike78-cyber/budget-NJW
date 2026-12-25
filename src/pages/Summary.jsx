import { useState } from 'react';
import { todayStr } from '../lib/storage';
import { netSpentByCategory, spendingCategoryIds, countsAsIncome, incomeBreakdown } from '../lib/spending';
import { monthlyIncomeTotal, computeCategoryBudgets, effectiveBudgetsForMonth } from '../lib/budgetMath';
import { findSplitDoubleCounts, findDuplicateCharges, findUncategorized } from '../lib/audit';
import { reconcileIncome } from '../lib/incomeReview';
import { printView } from '../lib/printView';
import BarChart from '../components/BarChart';
import TxList from '../components/TxList';
import Analysis from './Analysis';

const usd = (n) => `$${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const usd2 = (n) => `$${Math.abs(Number(n || 0)).toFixed(2)}`;

// Per-source income status → a glyph, a variance label, and a color class.
function incomeStatusIcon(s) {
  if (s === 'missing' || s === 'partial') return '⚠';
  if (s === 'over') return '▲';
  if (s === 'under') return '▼';
  return '✓';
}
function incomeStatusClass(s) {
  return s === 'missing' || s === 'partial' || s === 'under' ? 'bad' : 'good';
}
function incomeVarianceLabel(s) {
  if (s.status === 'missing') return 'missing';
  if (s.status === 'partial') return `${s.expectedCount - s.received.length} missing`;
  if (Math.abs(s.variance) < 1) return 'on plan';
  return s.variance > 0 ? `+${usd(s.variance)}` : `-${usd(-s.variance)}`;
}

// Merchant key for the "not income" learning list — same normalization the
// transactions page uses for its merchant memory.
const normDesc = (s) => String(s || '').trim().toLowerCase();

function monthKey(dateStr = todayStr()) {
  return dateStr.slice(0, 7);
}
function monthLabel(m) {
  return new Date(`${m}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}
function shortMonthLabel(m) {
  return new Date(`${m}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short' });
}

// Money that actually landed as income this period — one shared rule
// (countsAsIncome): deposits that aren't ignored, business, family IOUs,
// envelope refunds, or credit-card payoffs.
function incomeOf(txns, creditIds) {
  return txns.filter((t) => countsAsIncome(t, creditIds)).reduce((s, t) => s + Math.abs(Number(t.amount)), 0);
}
function expensesOf(txns, creditIds) {
  return Object.values(netSpentByCategory(txns, creditIds)).reduce((a, b) => a + b, 0);
}

export default function Summary({
  budgetState,
  setBudgetState,
  transactions,
  recategorize,
  setExcluded,
  setBusiness,
  setNeedsReview,
  splitTransaction,
  deleteTransaction,
}) {
  const [mode, setMode] = useState('month'); // 'month' | 'year' | 'insights' | 'audit'
  const current = monthKey();
  const currentYear = current.slice(0, 4);

  // Which months/years actually have data, newest first, always including the
  // current one so a fresh month is selectable.
  const monthsWithData = [...new Set([current, ...transactions.map((t) => (t.date || '').slice(0, 7)).filter(Boolean)])]
    .sort()
    .reverse();
  const yearsWithData = [...new Set([currentYear, ...transactions.map((t) => (t.date || '').slice(0, 4)).filter(Boolean)])]
    .sort()
    .reverse();

  const [selMonth, setSelMonth] = useState(current);
  const [selYear, setSelYear] = useState(currentYear);
  const [openCat, setOpenCat] = useState(null);
  const [openIncome, setOpenIncome] = useState(null);
  // Income card: collapse the per-source detail (keeps printouts short), and a
  // separate drawer to review/edit every deposit for the month.
  const [incomeCollapsed, setIncomeCollapsed] = useState(false);
  const [showIncomeTx, setShowIncomeTx] = useState(false);

  // Refunds credited to a spending envelope net against it and aren't income.
  const creditIds = spendingCategoryIds(budgetState);

  const catName = (id) => {
    if (!id || id === 'needs-review') return 'Needs review / uncategorized';
    const c = (budgetState.categories || []).find((x) => x.id === id);
    return c?.name || 'Uncategorized';
  };

  // ---- Category breakdown for a set of transactions ----
  function categoryRows(txns) {
    const totals = netSpentByCategory(txns, creditIds);
    const total = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
    return Object.entries(totals)
      .map(([id, amount]) => ({ id, name: catName(id), amount, pct: (amount / total) * 100 }))
      .filter((r) => r.amount > 0.005)
      .sort((a, b) => b.amount - a.amount);
  }

  // The printed heading should name what's actually on screen, so a printed
  // spending summary and a printed AI analysis aren't both titled "Summary".
  const pageTitle = mode === 'insights' ? 'AI Analysis' : mode === 'audit' ? 'Audit' : 'Spending Summary';

  return (
    <>
      <h1 className="page-title">{pageTitle}</h1>
      <p className="page-intro no-print">
        A plain profit-and-loss view of your money: what came in, what went out, and where it went. Switch between a
        single month and a full year to spot patterns and learn from them. Built from every transaction on record.
      </p>

      <section className="card no-print">
        <div className="summary-controls">
          <div className="summary-mode" role="tablist" aria-label="Summary period">
            <button type="button" role="tab" aria-selected={mode === 'month'} className={`summary-mode-btn${mode === 'month' ? ' active' : ''}`} onClick={() => setMode('month')}>
              Month
            </button>
            <button type="button" role="tab" aria-selected={mode === 'year'} className={`summary-mode-btn${mode === 'year' ? ' active' : ''}`} onClick={() => setMode('year')}>
              Year
            </button>
            <button type="button" role="tab" aria-selected={mode === 'insights'} className={`summary-mode-btn${mode === 'insights' ? ' active' : ''}`} onClick={() => setMode('insights')}>
              Insights
            </button>
            <button type="button" role="tab" aria-selected={mode === 'audit'} className={`summary-mode-btn${mode === 'audit' ? ' active' : ''}`} onClick={() => setMode('audit')}>
              Audit
            </button>
          </div>
          {mode === 'month' && (
            <label className="analysis-month">
              <span>Month</span>
              <select value={selMonth} onChange={(e) => { setSelMonth(e.target.value); setOpenCat(null); }}>
                {monthsWithData.map((m) => (
                  <option key={m} value={m}>{monthLabel(m)}</option>
                ))}
              </select>
            </label>
          )}
          {mode === 'year' && (
            <label className="analysis-month">
              <span>Year</span>
              <select value={selYear} onChange={(e) => { setSelYear(e.target.value); setOpenCat(null); }}>
                {yearsWithData.map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </label>
          )}
          {mode !== 'insights' && (
            <button type="button" className="secondary-btn" onClick={() => printView({ title: pageTitle })}>🖨 Print / Save PDF</button>
          )}
        </div>
      </section>

      {mode === 'insights' ? (
        <Analysis budgetState={budgetState} setBudgetState={setBudgetState} transactions={transactions} embedded />
      ) : mode === 'month' ? (
        <MonthPnl />
      ) : mode === 'audit' ? (
        <Audit />
      ) : (
        <YearReview />
      )}
    </>
  );

  // ---------- Audit ----------
  function Audit() {
    const doubles = findSplitDoubleCounts(transactions);
    const dups = findDuplicateCharges(transactions);
    const uncategorized = findUncategorized(transactions).filter((t) => t.categoryId !== 'needs-review');
    const needsReview = transactions.filter((t) => t.categoryId === 'needs-review' && !t.excluded && Number(t.amount) > 0);
    const recon = monthsWithData.slice(0, 4).map((m) => {
      const tx = transactions.filter((t) => (t.date || '').slice(0, 7) === m);
      return { m, income: incomeOf(tx, creditIds), out: expensesOf(tx, creditIds) };
    });
    const issues = doubles.length + dups.length;

    return (
      <>
        <section className={`card summary-pnl ${issues === 0 ? 'summary-pos' : 'summary-neg'}`}>
          <div className="card-header">
            <h2>Audit</h2>
            <span className={`pill ${issues === 0 ? 'pill-good' : 'pill-bad'}`}>
              {issues === 0 ? 'Nothing double-counted' : `${issues} to check`}
            </span>
          </div>
          <p className="module-note">
            Automatic checks for money counted twice, duplicate imports, and anything still unsorted — so nothing slips
            through the cracks.
          </p>
        </section>

        <section className="card">
          <div className="card-header"><h2>Money in vs out</h2></div>
          <div className="bva-row bva-head">
            <span className="bva-name">Month</span>
            <span className="bva-num">In</span>
            <span className="bva-num">Out</span>
            <span className="bva-num">Net</span>
          </div>
          {recon.map((r) => {
            const net = r.income - r.out;
            return (
              <div className="bva-row" key={r.m}>
                <span className="bva-name">{monthLabel(r.m)}</span>
                <span className="bva-num good">{usd(r.income)}</span>
                <span className="bva-num">{usd(r.out)}</span>
                <span className={`bva-num ${net >= 0 ? 'good' : 'bad'}`}>{net >= 0 ? usd(net) : `-${usd(-net)}`}</span>
              </div>
            );
          })}
        </section>

        {doubles.length > 0 && (
          <section className="card">
            <div className="card-header">
              <h2>Possible double-count</h2>
              <span className="pill pill-bad">{doubles.length}</span>
            </div>
            <p className="module-note">
              A split purchase whose raw bank charge is still counted too. Ignore the raw charge so only the split pieces
              count toward your envelopes.
            </p>
            <ul className="audit-flag-list">
              {doubles.map((d) => (
                <li key={d.charge.id} className="audit-flag">
                  <span className="audit-flag-main">
                    {d.description} · {usd(d.total)}
                    <span className="audit-flag-sub">
                      split {d.pieces} way{d.pieces === 1 ? '' : 's'} on {(d.date || '').slice(5)}, and a{' '}
                      {usd(Math.abs(d.charge.amount))} charge on {(d.charge.date || '').slice(5)} is also counted
                    </span>
                  </span>
                  {setExcluded && (
                    <button type="button" className="secondary-btn" onClick={() => setExcluded(d.charge.id, true)}>
                      Ignore raw charge
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {dups.length > 0 && (
          <section className="card">
            <div className="card-header">
              <h2>Possible duplicate imports</h2>
              <span className="pill pill-warn">{dups.length}</span>
            </div>
            <p className="module-note">Same merchant, amount and card within a few days — likely imported twice.</p>
            <ul className="audit-flag-list">
              {dups.map((c, i) => (
                <li key={c[0].id || i} className="audit-flag">
                  <span className="audit-flag-main">
                    {c[0].description} · {usd(Math.abs(c[0].amount))}
                    <span className="audit-flag-sub">{c.length} charges on {c.map((x) => (x.date || '').slice(5)).join(', ')}</span>
                  </span>
                  {setExcluded && (
                    <button type="button" className="secondary-btn" onClick={() => setExcluded(c[c.length - 1].id, true)}>
                      Ignore one
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="card">
          <div className="card-header"><h2>Still to sort</h2></div>
          <div className="bva-row">
            <span className="bva-name">Needs review</span>
            <span className="bva-num">{needsReview.length}</span>
          </div>
          <div className="bva-row">
            <span className="bva-name">Uncategorized (money out)</span>
            <span className="bva-num">{uncategorized.length}</span>
          </div>
          {needsReview.length === 0 && uncategorized.length === 0 && (
            <p className="module-note">Everything's categorized ✓</p>
          )}
        </section>
      </>
    );
  }

  // ---------- Month P&L ----------
  function MonthPnl() {
    const monthTx = transactions.filter((t) => (t.date || '').slice(0, 7) === selMonth);
    const income = incomeOf(monthTx, creditIds);
    const fromSavings = incomeBreakdown(monthTx, budgetState, creditIds).fromSavings;
    const expenses = expensesOf(monthTx, creditIds);
    const net = income - expenses;
    // Surplus you've actively directed into envelopes this month — money moved
    // from cash (no "from" envelope) via the Move money / catch-up tools. Lets
    // the net surplus and the re-allocation show side by side.
    const directedToEnvelopes = (budgetState.adjustments || [])
      .filter((a) => a.month === selMonth && !a.from && Number(a.amount) > 0)
      .reduce((s, a) => s + Number(a.amount), 0);
    const cushionLeft = net - directedToEnvelopes;

    // Budgeted vs actual. For a PAST month, use the frozen snapshot of the plan
    // that month actually had (so editing a later month's budget can't change
    // this view). For the current month, use the live plan. Fall back to live
    // for any older month that has no snapshot yet (recorded going forward).
    const budgetable = (budgetState.categories || []).filter((c) => c.id !== 'needs-review');
    const snap = budgetState.budgetSnapshots?.[selMonth];
    const usingSnapshot = selMonth < current && snap && snap.budgets;
    let planIncome, effBudgets;
    if (usingSnapshot) {
      planIncome = Number(snap.income || 0);
      effBudgets = snap.budgets;
    } else {
      planIncome = monthlyIncomeTotal(budgetState);
      const baseBudgets = computeCategoryBudgets(budgetable, planIncome);
      effBudgets = effectiveBudgetsForMonth(budgetable, baseBudgets, selMonth);
    }
    const spentMap = netSpentByCategory(monthTx, creditIds);

    // One row per category that has a budget or any activity this month. diff =
    // budget − actual: positive is under budget (room left), negative is over.
    // Sort most-over first so the categories to adjust are right at the top.
    const bvaRows = budgetable
      .map((c) => ({ id: c.id, name: c.name, budget: Number(effBudgets[c.id] || 0), actual: Number(spentMap[c.id] || 0) }))
      .filter((r) => r.budget > 0.005 || Math.abs(r.actual) > 0.005)
      .map((r) => ({ ...r, diff: r.budget - r.actual }))
      .sort((a, b) => a.diff - b.diff);

    // Spending that didn't land in a budget category (uncategorized / needs
    // review), so the actual total still reconciles with "Money out".
    const budgetableIds = new Set(budgetable.map((c) => c.id));
    const otherActual = Object.entries(spentMap)
      .filter(([id]) => !budgetableIds.has(id))
      .reduce((s, [, v]) => s + v, 0);

    const totalBudget = bvaRows.reduce((s, r) => s + r.budget, 0);

    // Per-source income reconciliation: did every budgeted paycheck land?
    const incomeTx = monthTx.filter((t) => countsAsIncome(t, creditIds));
    // Deposits that don't count as income right now — flagged business or
    // ignored — so the reconciliation can flag a paycheck that got mis-tagged.
    // Descriptions the user has marked "not income" are left out so the prompt
    // doesn't keep coming back.
    const incomeDismissed = new Set((budgetState.incomeNotCounted || []).map(normDesc));
    const hiddenIncomeTx = monthTx
      .filter(
        (t) =>
          Number(t.amount) < 0 &&
          !creditIds.has(t.categoryId) &&
          (t.excluded || t.business) &&
          !incomeDismissed.has(normDesc(t.description)),
      )
      .map((t) => ({ ...t, _hiddenReason: t.business && t.excluded ? 'business & ignored' : t.business ? 'business' : 'ignored' }));
    const incomeRecon = reconcileIncome(budgetState.incomeSources, incomeTx, selMonth, hiddenIncomeTx);
    const incomeFlags = incomeRecon.perSource.filter(
      (s) => s.status === 'missing' || s.status === 'partial' || s.status === 'under' || s.candidates.length > 0,
    ).length;
    // Foot the totals to the per-source rows so the columns add up: budgeted is
    // the pay the schedule placed in THIS month (which can differ from the
    // smooth monthly plan, planIncome, when a biweekly/semimonthly source lands
    // a different number of times), and the variance is received − that.
    const incomeExpectedTotal = incomeRecon.perSource.reduce((s, x) => s + x.expectedTotal, 0);
    const incomeReceivedTotal =
      incomeRecon.perSource.reduce((s, x) => s + x.receivedTotal, 0) + incomeRecon.otherTotal;
    const incomeVariance = incomeReceivedTotal - incomeExpectedTotal;
    // Bring a mis-tagged deposit back into income: clear the business flag and
    // un-ignore it so it counts. Leaves its category alone.
    const countAsIncome = (tx) => {
      if (tx.business && setBusiness) setBusiness(tx.id, false);
      if (tx.excluded && setExcluded) setExcluded(tx.id, false);
    };
    // "Not income": remember this merchant so the prompt stops coming back for
    // it, this month and in future months. Leaves the transaction as-is.
    const dismissCandidate = (tx) => {
      const key = normDesc(tx.description);
      if (!key) return;
      setBudgetState((prev) => {
        const list = prev.incomeNotCounted || [];
        if (list.includes(key)) return prev;
        return { ...prev, incomeNotCounted: [...list, key] };
      });
    };
    // Every deposit that hit this month — including ones currently ignored or
    // filed under a spending category — so a misplaced paycheck can be found
    // and re-filed from here.
    const monthDeposits = monthTx
      .filter((t) => Number(t.amount) < 0)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    return (
      <>
        <section className={`card summary-pnl ${net >= 0 ? 'summary-pos' : 'summary-neg'}`}>
          <div className="card-header">
            <h2>{monthLabel(selMonth)}</h2>
            <span className={`pill ${net >= 0 ? 'pill-good' : 'pill-bad'}`}>
              {net >= 0 ? `${usd(net)} surplus` : `${usd(-net)} over`}
            </span>
          </div>
          <div className="pnl-figures">
            <div className="pnl-figure">
              <span className="pnl-label">Money in</span>
              <span className="pnl-value good">{usd(income)}</span>
            </div>
            <div className="pnl-figure">
              <span className="pnl-label">Money out</span>
              <span className="pnl-value">{usd(expenses)}</span>
            </div>
            <div className="pnl-figure">
              <span className="pnl-label">Net</span>
              <span className={`pnl-value ${net >= 0 ? 'good' : 'bad'}`}>{net >= 0 ? usd(net) : `-${usd(-net)}`}</span>
            </div>
          </div>
          {fromSavings > 0.5 && (
            <p className="module-note">
              Money in includes {usd(fromSavings)} moved from your own savings (a draw, not earned income) — earned
              income was {usd(income - fromSavings)}.
            </p>
          )}
          {directedToEnvelopes > 0.5 && (
            <p className="pnl-reallocation">
              <span>Net {net >= 0 ? usd(net) : `-${usd(-net)}`}</span>
              <span className="pnl-realloc-arrow">→</span>
              <span>{usd(directedToEnvelopes)} directed into envelopes</span>
              <span className="pnl-realloc-arrow">·</span>
              <span className={cushionLeft < -0.5 ? 'bad' : ''}>
                {cushionLeft >= 0
                  ? `${usd(cushionLeft)} left as free cushion`
                  : `${usd(-cushionLeft)} pulled from prior cushion`}
              </span>
            </p>
          )}
        </section>

        {/* Income: did every budgeted payment come in? */}
        <section className="card">
          <button
            type="button"
            className="card-header card-collapse"
            onClick={() => setIncomeCollapsed((c) => !c)}
            aria-expanded={!incomeCollapsed}
          >
            <h2>Income — did it all come in? <span className="bva-caret">{incomeCollapsed ? '▾' : '▴'}</span></h2>
            <span className={`pill ${incomeFlags === 0 ? 'pill-good' : 'pill-warn'}`}>
              {incomeFlags === 0 ? 'All received' : `${incomeFlags} to check`}
            </span>
          </button>
          {!incomeCollapsed && (
          <>
          <div className="bva-row bva-head">
            <span className="bva-name">Source</span>
            <span className="bva-num">Budgeted</span>
            <span className="bva-num">Received</span>
            <span className="bva-num">+ / −</span>
          </div>
          <ul className="bva-list">
            {incomeRecon.perSource.map((s) => {
              const open = openIncome === s.name;
              return (
                <li key={s.name} className="bva-item">
                  <button type="button" className="bva-row bva-click" onClick={() => setOpenIncome(open ? null : s.name)} aria-expanded={open}>
                    <span className="bva-name">
                      {incomeStatusIcon(s.status)} {s.name} <span className="bva-caret">{open ? '▴' : '▾'}</span>
                      <span className="bva-sub">{s.received.length} of {s.expectedCount} expected payment{s.expectedCount === 1 ? '' : 's'}</span>
                    </span>
                    <span className="bva-num">{usd(s.expectedTotal)}</span>
                    <span className="bva-num">{usd(s.receivedTotal)}</span>
                    <span className={`bva-num ${incomeStatusClass(s.status)}`}>{incomeVarianceLabel(s)}</span>
                  </button>
                  {open && (
                    <ul className="pnl-tx-list">
                      {s.received.length === 0 ? (
                        <li className="pnl-tx"><span className="pnl-tx-desc">No deposit matched this source for {monthLabel(selMonth)}.</span></li>
                      ) : (
                        s.received
                          .sort((a, b) => (a.date < b.date ? -1 : 1))
                          .map((d) => (
                            <li key={d.id} className="pnl-tx">
                              <span className="pnl-tx-date">{(d.date || '').slice(5)}</span>
                              <span className="pnl-tx-desc">{d.description}</span>
                              <span className="pnl-tx-amt good">+{usd2(d.amount)}</span>
                            </li>
                          ))
                      )}
                    </ul>
                  )}
                  {s.candidates.length > 0 && (
                    <div className="income-candidate no-print">
                      <p className="income-candidate-head">
                        ⚠ A deposit that looks like this source isn’t being counted as income:
                      </p>
                      {s.candidates
                        .sort((a, b) => (a.date < b.date ? -1 : 1))
                        .map((d) => (
                          <div key={d.id} className="income-candidate-row">
                            <span className="pnl-tx-date">{(d.date || '').slice(5)}</span>
                            <span className="pnl-tx-desc">
                              {d.description} <span className="income-candidate-tag">{d._hiddenReason}</span>
                            </span>
                            <span className="pnl-tx-amt">+{usd2(d.amount)}</span>
                            <span className="income-candidate-actions">
                              <button type="button" className="secondary-btn income-candidate-btn" onClick={() => countAsIncome(d)}>
                                Count as income
                              </button>
                              <button type="button" className="link-btn income-candidate-dismiss" onClick={() => dismissCandidate(d)}>
                                Not income
                              </button>
                            </span>
                          </div>
                        ))}
                    </div>
                  )}
                </li>
              );
            })}
            {incomeRecon.otherTotal > 0.005 && (
              <li className="bva-item">
                <button type="button" className="bva-row bva-click" onClick={() => setOpenIncome(openIncome === '__other__' ? null : '__other__')} aria-expanded={openIncome === '__other__'}>
                  <span className="bva-name">
                    Other income (not budgeted) <span className="bva-caret">{openIncome === '__other__' ? '▴' : '▾'}</span>
                  </span>
                  <span className="bva-num muted">—</span>
                  <span className="bva-num good">{usd(incomeRecon.otherTotal)}</span>
                  <span className="bva-num muted">extra</span>
                </button>
                {openIncome === '__other__' && (
                  <ul className="pnl-tx-list">
                    {incomeRecon.other
                      .sort((a, b) => (a.date < b.date ? -1 : 1))
                      .map((d) => (
                        <li key={d.id} className="pnl-tx">
                          <span className="pnl-tx-date">{(d.date || '').slice(5)}</span>
                          <span className="pnl-tx-desc">{d.description}</span>
                          <span className="pnl-tx-amt good">+{usd2(d.amount)}</span>
                        </li>
                      ))}
                  </ul>
                )}
              </li>
            )}
          </ul>
          </>
          )}
          <div className="bva-row bva-total">
            <span className="bva-name">Total income</span>
            <span className="bva-num">{usd(incomeExpectedTotal)}</span>
            <span className="bva-num">{usd(incomeReceivedTotal)}</span>
            <span className={`bva-num ${incomeVariance >= 0 ? 'good' : 'bad'}`}>
              {incomeVariance >= 0 ? `+${usd(incomeVariance)}` : `-${usd(-incomeVariance)}`}
            </span>
          </div>
          {!incomeCollapsed && (
            <p className="module-note">
              “Budgeted” is the pay your schedule places in {monthLabel(selMonth)} — so the column totals add up, and
              it can differ from your average monthly plan of {usd(planIncome)} when a biweekly or semimonthly source
              lands a different number of times this month. “Received” are the deposits that matched each source; a ⚠
              marks a source still missing a payment, and +/− shows any over/under. Tap a source to see the actual deposits.
            </p>
          )}

          {/* Review & edit every deposit for the month — find a paycheck that
              got ignored or filed under the wrong category and re-file it. */}
          {!incomeCollapsed && (
            <div className="no-print income-review">
              <button
                type="button"
                className="tx-section-toggle"
                onClick={() => setShowIncomeTx((s) => !s)}
                aria-expanded={showIncomeTx}
              >
                <span>Review all income payments</span>
                <span className="tx-section-count">{monthDeposits.length} {showIncomeTx ? '▴' : '▾'}</span>
              </button>
              {showIncomeTx && (
                <>
                  <p className="module-note">
                    Every deposit that landed in {monthLabel(selMonth)}. If a source above shows a payment missing,
                    look here — a paycheck that was accidentally ignored shows under <strong>Show ignored</strong>, and
                    one filed under the wrong category can be set back to the right income source. Edits here update the
                    review above instantly.
                  </p>
                  <TxList
                    transactions={monthDeposits}
                    categories={budgetState.categories}
                    incomeCategories={budgetState.incomeCategories}
                    accounts={budgetState.accounts}
                    onRecategorize={recategorize}
                    onToggleExcluded={setExcluded}
                    onSendToReview={setNeedsReview}
                    onSplit={splitTransaction}
                    onDelete={deleteTransaction}
                    emptyLabel={`No deposits recorded for ${monthLabel(selMonth)}.`}
                  />
                </>
              )}
            </div>
          )}
        </section>

        {/* Spending: budgeted vs actual, per category */}
        <section className="card">
          <div className="card-header">
            <h2>Spending — budgeted vs actual</h2>
            {bvaRows.length > 0 && <span className="pill">{bvaRows.length} categories</span>}
          </div>
          {usingSnapshot ? (
            <p className="module-note">Budgeted figures are the plan saved for {monthLabel(selMonth)}, frozen so later budget changes don’t alter this view.</p>
          ) : selMonth < current ? (
            <p className="module-note">No saved budget for {monthLabel(selMonth)} yet, so these reflect your current plan. Months from now on are frozen automatically as you use the app.</p>
          ) : null}
          {bvaRows.length === 0 ? (
            <p className="module-note">No budget or spending recorded for {monthLabel(selMonth)}.</p>
          ) : (
            <>
              <div className="bva-row bva-head">
                <span className="bva-name">Category</span>
                <span className="bva-num">Budgeted</span>
                <span className="bva-num">Actual</span>
                <span className="bva-num">Over / under</span>
              </div>
              <ul className="bva-list">
                {bvaRows.map((r) => {
                  const over = r.diff < -0.005;
                  const pct = r.budget > 0 ? Math.min(100, (r.actual / r.budget) * 100) : 100;
                  return (
                    <li key={r.id} className="bva-item">
                      <button type="button" className="bva-row bva-click" onClick={() => setOpenCat(openCat === r.id ? null : r.id)} aria-expanded={openCat === r.id}>
                        <span className="bva-name">{r.name} <span className="bva-caret">{openCat === r.id ? '▴' : '▾'}</span></span>
                        <span className="bva-num">{usd(r.budget)}</span>
                        <span className="bva-num">{usd(r.actual)}</span>
                        <span className={`bva-num ${over ? 'bad' : 'good'}`}>
                          {over ? `over ${usd(-r.diff)}` : `${usd(r.diff)} left`}
                        </span>
                      </button>
                      <div className={`bva-bar ${over ? 'over' : ''}`}><span style={{ width: `${pct}%` }} /></div>
                      {openCat === r.id && (
                        <div className="bva-tx-edit no-print">
                          <TxList
                            transactions={monthTx
                              .filter((t) => t.categoryId === r.id)
                              .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))}
                            categories={budgetState.categories}
                            incomeCategories={budgetState.incomeCategories}
                            accounts={budgetState.accounts}
                            onRecategorize={recategorize}
                            onToggleExcluded={setExcluded}
                            onSendToReview={setNeedsReview}
                            onSplit={splitTransaction}
                            onDelete={deleteTransaction}
                            emptyLabel="No transactions in this envelope this month."
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
                {Math.abs(otherActual) > 0.005 && (
                  <li className="bva-item">
                    <div className="bva-row">
                      <span className="bva-name">Uncategorized / needs review</span>
                      <span className="bva-num">—</span>
                      <span className="bva-num">{usd(otherActual)}</span>
                      <span className="bva-num muted">not budgeted</span>
                    </div>
                  </li>
                )}
              </ul>
              <div className="bva-row bva-total">
                <span className="bva-name">Total spending</span>
                <span className="bva-num">{usd(totalBudget)}</span>
                <span className="bva-num">{usd(expenses)}</span>
                <span className={`bva-num ${expenses <= totalBudget ? 'good' : 'bad'}`}>
                  {expenses <= totalBudget ? `${usd(totalBudget - expenses)} left` : `over ${usd(expenses - totalBudget)}`}
                </span>
              </div>
            </>
          )}
        </section>
      </>
    );
  }

  // ---------- Year review ----------
  function YearReview() {
    const yearTx = transactions.filter((t) => (t.date || '').slice(0, 4) === selYear);
    const months = Array.from({ length: 12 }, (_, i) => `${selYear}-${String(i + 1).padStart(2, '0')}`);
    const perMonth = months.map((m) => {
      const tx = transactions.filter((t) => (t.date || '').slice(0, 7) === m);
      return { m, income: incomeOf(tx, creditIds), expense: expensesOf(tx, creditIds) };
    });
    const totalIncome = perMonth.reduce((s, x) => s + x.income, 0);
    const totalExpense = perMonth.reduce((s, x) => s + x.expense, 0);
    const net = totalIncome - totalExpense;
    // Average spend over the months that actually have activity.
    const activeMonths = perMonth.filter((x) => x.income > 0 || x.expense > 0).length || 1;
    const avgSpend = totalExpense / activeMonths;
    const chartData = perMonth.map((x) => ({ label: shortMonthLabel(x.m), a: x.income, b: x.expense }));
    const rows = categoryRows(yearTx);

    return (
      <>
        <section className={`card summary-pnl ${net >= 0 ? 'summary-pos' : 'summary-neg'}`}>
          <div className="card-header">
            <h2>{selYear} in review</h2>
            <span className={`pill ${net >= 0 ? 'pill-good' : 'pill-bad'}`}>
              {net >= 0 ? `${usd(net)} saved` : `${usd(-net)} over`}
            </span>
          </div>
          <div className="pnl-figures">
            <div className="pnl-figure">
              <span className="pnl-label">Total in</span>
              <span className="pnl-value good">{usd(totalIncome)}</span>
            </div>
            <div className="pnl-figure">
              <span className="pnl-label">Total out</span>
              <span className="pnl-value">{usd(totalExpense)}</span>
            </div>
            <div className="pnl-figure">
              <span className="pnl-label">Net</span>
              <span className={`pnl-value ${net >= 0 ? 'good' : 'bad'}`}>{net >= 0 ? usd(net) : `-${usd(-net)}`}</span>
            </div>
            <div className="pnl-figure">
              <span className="pnl-label">Avg spend / mo</span>
              <span className="pnl-value">{usd(avgSpend)}</span>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card-header"><h2>Month by month</h2></div>
          <BarChart data={chartData} aLabel="In" bLabel="Out" />
        </section>

        <section className="card">
          <div className="card-header">
            <h2>Where it went in {selYear}</h2>
            {rows.length > 0 && <span className="pill">{rows.length} categories</span>}
          </div>
          {rows.length === 0 ? (
            <p className="module-note">No spending recorded for {selYear} yet.</p>
          ) : (
            <ul className="pnl-cat-list">
              {rows.map((r) => (
                <li key={r.id} className="pnl-cat">
                  <div className="pnl-cat-head static">
                    <span className="pnl-cat-name">{r.name}</span>
                    <span className="pnl-cat-amount">{usd(r.amount)}</span>
                    <span className="pnl-cat-pct">{r.pct.toFixed(0)}%</span>
                  </div>
                  <div className="pnl-cat-bar"><span style={{ width: `${Math.min(100, r.pct)}%` }} /></div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </>
    );
  }
}
