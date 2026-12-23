// Negative amounts (Plaid: negative = money in) are either a refund/return of
// a specific earlier purchase, or unrelated money landing in the account
// (payroll, wire transfers, self-transfers between the user's own accounts).
// Only the first kind should net against its category's spending — netting
// the second kind would make that category look like it has far more room
// than it actually does. There's no reliable signal from Plaid linking a
// credit back to the debit it reverses, so this is an explicit, known list
// (mirrors OVERRIDE_RULES in supabase/functions/_shared/syncTransactions.ts)
// rather than a fuzzy "same first word" guess — a guess like that would, for
// example, match "CASH APP*YOUR NAME" (a self-transfer) against "CASH APP*
// DOORDASH" (a real purchase) just because both start with "CASH".
//
// Starts empty — add your own merchant patterns here as you notice refunds
// that should net against their category (e.g. /whoop/i for a returned
// subscription charge, or a specific person's name for a shared-expense
// reimbursement), the same way this list started for the original build.
const REFUND_PATTERNS = [];

function isKnownRefund(description) {
  return REFUND_PATTERNS.some((pattern) => pattern.test(description || ''));
}

function asSet(ids) {
  if (ids == null) return null;
  return ids instanceof Set ? ids : new Set(ids);
}

// The spending-envelope ids (everything the user can budget to, minus the
// Needs-review bucket). Assigning a refund to one of these is the explicit
// signal that it reverses a purchase there.
export function spendingCategoryIds(budgetState) {
  return new Set((budgetState?.categories || []).map((c) => c.id).filter((id) => id && id !== 'needs-review'));
}

// A credit the user filed against a spending envelope — a refund/return that
// reverses a purchase there, not real income. `spendingIds` is the set (or
// list) from spendingCategoryIds.
export function isEnvelopeCredit(t, spendingIds) {
  if (!(Number(t.amount) < 0) || t.excluded) return false;
  const set = asSet(spendingIds);
  return !!set && set.has(t.categoryId);
}

// ---- Money moves: card payoffs and transfers between your own accounts ----
// Plaid sync never auto-hides anything (only the user may Ignore), so a card
// payoff or a savings transfer lands in Needs Review un-ignored. Until the user
// ignores it, it must NOT count as spending (the card purchases it pays for are
// already counted) or as earned income. These checks only apply to rows the
// user hasn't filed (Needs Review / uncategorized) — anything the user put in
// an envelope or income category is respected as-is.

// Paying off a credit card, seen from either side: the checking-account debit
// ("CHASE CREDIT CRD AUTOPAY", "Payment to Chase card ending in 8359") or the
// credit on the card itself ("AUTOMATIC PAYMENT - THANK YOU", "Payment Thank
// You-Mobile").
const CARD_PAYOFF_RE = /credit\s*crd\s*(autopay|epay|payment)|automatic payment\s*-?\s*thank|payment thank you|payment to [a-z ]*card ending in \d{4}/i;

// Moving money between your own bank accounts (checking ⇄ savings, overdraft
// sweeps). Deliberately narrow — Venmo/Zelle/brokerage moves are left alone.
const OWN_TRANSFER_RE = /online transfer (to|from) sav\b|odp transfer (to|from) savings|transfer (to|from) (sav|savings)\b/i;

// Pulling money out of your own savings into checking (a savings draw). Not
// earned income, even though it's a deposit.
const FROM_SAVINGS_RE = /online transfer from sav\b|odp transfer from savings|transfer from (sav|savings)\b|american\s*express transfer|americanexpress transfer/i;

function isUnfiled(t) {
  return !t?.categoryId || t.categoryId === 'needs-review';
}

export function isCardPayoff(t) {
  return CARD_PAYOFF_RE.test(String(t?.description || ''));
}

export function isOwnTransfer(t) {
  return OWN_TRANSFER_RE.test(String(t?.description || ''));
}

// An unfiled card payoff or own-account transfer: ignored by totals even
// before the user gets to it in Needs Review.
export function isUnfiledMoneyMove(t) {
  return !t?.excluded && isUnfiled(t) && (isCardPayoff(t) || isOwnTransfer(t));
}

// Income category ids the user named as savings draws (e.g. "Savings Draw").
export function savingsDrawCategoryIds(budgetState) {
  return new Set(
    (budgetState?.incomeCategories || []).filter((c) => /saving/i.test(c?.name || '')).map((c) => c.id),
  );
}

// Does this deposit count toward money received this month? Deposits only
// (negative amounts), not ignored, not business, not a family IOU, not a
// refund filed against a spending envelope, and not a card payoff.
export function countsAsIncome(t, creditIds) {
  if (!(Number(t?.amount) < 0) || t.excluded || t.business || t.reimburseFrom) return false;
  if (creditIds && asSet(creditIds).has(t.categoryId)) return false;
  if (isUnfiled(t) && isCardPayoff(t)) return false;
  return true;
}

// A counted deposit that's really your own money coming back out of savings.
export function isSavingsDraw(t, drawIds) {
  if (drawIds && drawIds.has(t?.categoryId)) return true;
  return FROM_SAVINGS_RE.test(String(t?.description || ''));
}

// Split a set of transactions' income into what was earned vs. what was moved
// in from your own savings. `total` = earned + fromSavings.
export function incomeBreakdown(transactions, budgetState, creditIds = spendingCategoryIds(budgetState)) {
  const drawIds = savingsDrawCategoryIds(budgetState);
  let earned = 0;
  let fromSavings = 0;
  const earnedRows = [];
  const savingsRows = [];
  for (const t of transactions || []) {
    if (!countsAsIncome(t, creditIds)) continue;
    const amt = Math.abs(Number(t.amount));
    if (isSavingsDraw(t, drawIds)) {
      fromSavings += amt;
      savingsRows.push(t);
    } else {
      earned += amt;
      earnedRows.push(t);
    }
  }
  return { earned, fromSavings, total: earned + fromSavings, earnedRows, savingsRows };
}

// A transaction tied to a family member for reimbursement: a purchase someone
// owes back, or a payback deposit from them. These are IOUs, not household
// spending or income — they're tracked per person on the Family Reimbursement
// page and must be left out of envelope spending and income totals.
export function isReimbursable(t) {
  return !!(t && t.reimburseFrom);
}

// Net spending per category: purchases add, refunds/returns subtract,
// everything else negative (income, transfers) is ignored — it was never
// spending in that category to begin with. A negative amount counts as a
// credit against its envelope when the user assigned it to a spending envelope
// (pass `spendingIds`); without that list it falls back to the known-pattern
// match, so older callers behave as before.
export function netSpentByCategory(transactions, spendingIds = null) {
  const set = asSet(spendingIds);
  const totals = {};
  for (const t of transactions) {
    // Not real household spending: ignored, an AI-flagged business expense, a
    // business tax bucket (tracked elsewhere), or a reimbursable IOU owed back
    // by a family member (tracked on the Family Reimbursement page).
    if (t.excluded || t.business || t.taxCategory === 'business-1' || t.taxCategory === 'business-2' || t.reimburseFrom) continue;
    // An unfiled card payoff / own-account transfer isn't spending: the card
    // purchases it pays for were already counted when they posted.
    if (isUnfiledMoneyMove(t)) continue;
    const amount = Number(t.amount);
    if (amount > 0) {
      totals[t.categoryId] = (totals[t.categoryId] || 0) + amount;
    } else if (amount < 0) {
      const credit = set ? set.has(t.categoryId) : isKnownRefund(t.description);
      if (credit) totals[t.categoryId] = (totals[t.categoryId] || 0) + amount; // negative, nets the total down
    }
  }
  return totals;
}
