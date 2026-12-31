'use strict';

const { statistics } = require('../statistics');
const { reference } = require('../relations');
const { key } = require('../decision-identity');
const { isKnownCategory } = require('./categories');
const { reviewStatus } = require('./provisional');
const { reconciliationView, periodsAt, maskSheets, kst } = require('./reconcile');

function coverage(period, tx) {
  const time = kst(Date.parse(tx.notification_at));
  const day = time.slice(0, 10);
  const files = period.selected.filter(s => s.source === 'toss' && s.start <= day && day <= s.end);
  if (!files.length) return 'uncovered';
  // v59 records a Banksalad asset issue time, not the exact end of Toss transactions.
  // A later observed transaction proves coverage up to it, never beyond it.
  if (files.some(s => !s.partial || day < s.end || period.rows.some(({ primary: p }) =>
    p.import_id === s.import_id && p.occurred_kst >= time))) return 'covered';
  return 'uncertain_boundary';
}

// Day-only rows and an incomplete cutoff minute cannot establish identity.
// They can still make adding a second expense unsafe.
function impreciseSource(period, tx, cutoff) {
  const time = kst(Date.parse(tx.notification_at));
  return period.rows.some(({ primary: p }) => p.amount === tx.amount &&
    (p.occurred_kst.length === 10 || (p.occurred_kst.length === 16 && cutoff.startsWith(p.occurred_kst))) &&
    time.startsWith(p.occurred_kst));
}

function canSupplement(row, tx) {
  const p = row.primary;
  // Confirmation already checks both ends, failed decisions and account inclusion.
  return row.classification === 'unclassified' && row.reason === 'insufficient_evidence'
    && row.economic_type === 'money' && row.status !== 'review' && !row.manual
    && !row.payment && !row.savings && !row.related && !row.relation_candidates
    && !row.match_review_reason && tx.amount === p.amount && tx.currency === 'KRW'
    && (p.currency === 'KRW' || (p.source === 'toss' && p.currency == null));
}

function pointsReason(tx, { subtitle, body }) {
  // Only inspect payment notes. The parser already identified the merchant.
  const details = tx.merchant_raw ? body.replace(tx.merchant_raw, '') : body;
  const note = (subtitle + '\n' + details).normalize('NFKC')
    .replace(/포인트(?:를|로)?\s*(?:사용|결제|차감)\s*(?:이\s*)?(?:가능|불가|예정)/g, '');
  if (!note.includes('포인트')) return null;
  const partial = /(?:복합|혼합)\s*결제|포인트(?:를|로)?\s*일부|일부\s*포인트/.test(note);
  const split = /(?:현금|카드)\s*(?:과|와|및|[+·/])\s*포인트|포인트\s*(?:와|및|[+·/])\s*(?:현금|카드)/.test(note);
  const spent = /포인트(?:로|를|가|에서)?\s*(?:전액\s*)?(?:[\d,]+\s*(?:원|P)\s*)?(?:사용|결제|차감)/i.test(note);
  const cashPart = /(?:현금|카드)\s*[\d,]+원/.test(note);
  if (partial || split || (cashPart && (spent || /포인트\s*[\d,]+/.test(note)))) return 'cash_amount_unknown';
  if (spent) return 'points';
  return null;
}

function accountRisk(db) {
  const accounts = db.prepare(`SELECT DISTINCT a.id, a.included, a.economic_type FROM ledger_accounts a
    JOIN ledger_account_aliases l ON l.account_id=a.id WHERE l.source='toss' AND l.method='account'`).all();
  if (accounts.some(a => !a.included || a.economic_type !== 'money')) return 'account_policy';
  if (!accounts.length && db.prepare('SELECT 1 FROM ledger_accounts WHERE included=0').get()) return 'account_unknown';
  return null;
}

function category(row, tx) {
  return row?.manual?.category || row?.payment?.category || row?.auxiliary?.category ||
    row?.primary.category || tx?.suggested_category || '미분류';
}

function spending(db, month, { now = Date.now(), cutoff: explicitCutoff, routes = [] } = {}) {
  const cutoff = explicitCutoff === undefined ? kst(now) : explicitCutoff;
  return db.transaction(() => {
    const { periods, entries, unparsed } = reconciliationView(db, month, {
      now, cutoff, routes, asOfNow: explicitCutoff === undefined,
    });
    // Classification of this month's stats must stop here even when reconciliation
    // inspected next month's refund or payment candidates.
    const period = periods.some(p => p.month > month && p.rows.length)
      ? periodsAt(db, month, cutoff, routes, explicitCutoff === undefined ? now : undefined).at(-1)
      : periods.find(p => p.month === month) || { month, selected: [], rows: [] };
    const { gross_expense, refund, net_expense } = statistics(period).total;
    const summary = {
      canonical: { gross_expense, refund, net_expense },
      supplemented: 0, provisional: 0, gross_expense, net_expense,
      duplicates_prevented: { count: 0, amount: 0 }, held: 0, conflicts: 0,
      supplement_evidence: {}, by_category: [],
      decisions: { approve: 0, link: 0, reject: 0, review: 0 },
    };
    const categories = new Map();
    function record(label, expense, returned) {
      if (!categories.has(label)) categories.set(label, { category: label, gross_expense: 0, refund: 0, net_expense: 0 });
      const item = categories.get(label);
      item.gross_expense += expense;
      item.refund += returned;
      item.net_expense = item.gross_expense - item.refund;
    }

    const notes = db.prepare(`SELECT json_extract(payload,'$.subtitle') AS subtitle,
      json_extract(payload,'$.body') AS body FROM ledger_notifications WHERE id=?`);
    const risk = accountRisk(db);
    const links = new Map();
    const sourceMonths = new Map();
    for (const p of periods) {
      for (const row of p.rows) sourceMonths.set(key(row.primary), p.month);
    }
    for (const entry of entries) {
      const { tx, match } = entry;
      if (match.reconciliation_status === 'confirmed') {
        entry.owner = sourceMonths.get(key(match.candidates[0].reference));
      }
      if (tx.type !== 'payment') continue;
      if (tx.currency !== 'KRW' || !Number.isSafeInteger(tx.amount) || tx.amount >= 0) entry.blocked = 'invalid_payment';
      else entry.blocked = pointsReason(tx, notes.get(tx.notification_id));
      if (entry.blocked || match.reconciliation_status !== 'confirmed') continue;
      const id = key(match.candidates[0].reference);
      links.set(id, entry);
    }

    const canonical = period.rows.map(row => {
      const { primary: p } = row;
      const link = links.get(key(p));
      const tx = link?.tx;
      const base = statistics({ month, rows: [row] }).total;
      const extra = tx && canSupplement(row, tx) ? -p.amount : 0;
      const expense = base.gross_expense + extra;
      const label = expense || base.refund ? category(row, tx) : null;
      if (label) record(label, expense, base.refund);
      if (extra) {
        summary.supplemented += extra;
        const evidence = tx.evidence[0];
        summary.supplement_evidence[evidence] = (summary.supplement_evidence[evidence] || 0) + 1;
      }
      if (link) link.effect = extra ? 'supplemented' : expense ? 'canonical_expense' : 'protected_classification';
      return {
        reference: reference(row), occurred_kst: p.occurred_kst, amount: p.amount,
        classification: row.classification, effective_classification: extra ? 'expense' : row.classification,
        reason: link?.effect || row.reason, canonical_reason: row.reason, category: label,
        transaction_id: tx?.id ?? null, included: Boolean(expense || base.refund),
        gross_expense: expense, refund: base.refund,
      };
    });

    const notifications = [], reviews = [];
    function review(item, reasons) {
      const unique = [...new Set(reasons)];
      const status = reviewStatus(unique);
      if (status) reviews.push({ ...item, reasons: unique, status });
    }
    for (const item of unparsed) review(item, item.reasons);

    for (const entry of entries) {
      const { tx, match } = entry;
      const owner = entry.owner;
      if ((owner || entry.month) !== month) continue;
      for (const d of match.decisions || []) {
        summary.decisions[d.status === 'applied' ? d.kind : 'review']++;
      }
      const state = match.reconciliation_status;
      const reasons = [...match.post_review_reasons];
      const scope = owner ? 'linked' : coverage(period, tx);
      if (state === 'conflict') summary.conflicts++;
      if (state === 'suggested' || state === 'conflict') reasons.push(state, ...match.reasons);
      let reason = 'non_payment';
      if (tx.type === 'payment') {
        if (entry.blocked) reason = entry.blocked;
        else if (state === 'confirmed') reason = entry.effect;
        else if (state !== 'pending') reason = state;
        else if (match.candidates.length) reason = 'unresolved_candidate';
        else if (scope === 'covered') reason = 'unmatched_in_coverage';
        else if (scope === 'uncertain_boundary') reason = scope;
        else if (impreciseSource(period, tx, cutoff)) reason = 'imprecise_source';
        else reason = risk || 'provisional';

        if (reason === 'provisional') {
          summary.provisional -= tx.amount;
          record(category(null, tx), -tx.amount, 0);
        } else if (reason === 'canonical_expense') {
          summary.duplicates_prevented.count++;
          summary.duplicates_prevented.amount -= tx.amount;
        } else if (!['supplemented', 'points', 'protected_classification'].includes(reason)) {
          reasons.push(reason);
        }
      } else if (state === 'pending' && match.candidates.length) {
        reasons.push('unresolved_candidate', ...match.reasons);
      } else if (state === 'pending' && scope !== 'uncovered') {
        reasons.push(scope === 'covered' ? 'unmatched_in_coverage' : scope);
      }
      const item = { ...match, coverage: scope, reason, evidence: tx.evidence,
        reconciliation_reasons: match.reasons, included: reason === 'provisional',
        attributed_month: owner || entry.month, category: reason === 'provisional' ? category(null, tx) : null };
      notifications.push(item);
      review(item, reasons);
    }
    summary.gross_expense += summary.supplemented + summary.provisional;
    summary.net_expense = summary.gross_expense - refund;
    summary.by_category = [...categories.values()];
    summary.held = reviews.length;
    summary.needs_review = reviews.filter(r => r.status === 'needs_review').length;
    summary.pending_reconciliation = reviews.length - summary.needs_review;
    return { month, cutoff, summary, canonical, notifications, reviews };
  })();
}

// Preserve groups without printing user-entered category names or workbook labels.
function output(db, month, command, options) {
  const { summary, canonical, notifications, reviews } = spending(db, month, options);
  const labels = new Map();
  const safe = label => {
    if (!label || label === '미분류' || isKnownCategory(label)) return label;
    if (!labels.has(label)) labels.set(label, '분류 ' + (labels.size + 1));
    return labels.get(label);
  };
  for (const item of [...summary.by_category, ...canonical, ...notifications, ...reviews]) {
    if (item.category) item.category = safe(item.category);
  }
  const data = { month, summary };
  if (command === 'spending-combined-detail') Object.assign(data, { canonical, notifications });
  if (command === 'spending-combined-review') data.reviews = reviews;
  return maskSheets(data);
}

module.exports = { spending, output };
