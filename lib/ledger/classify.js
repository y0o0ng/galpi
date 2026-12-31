'use strict';

const { savingsContext, linkSavings } = require('./savings');
const { validateRoutes, linkPayments } = require('./payments');
const { applyDecisions } = require('./review');
const { report } = require('./match');
const { linkTransfers, linkRefunds } = require('./relations');

function decide(item, type, bank) {
  const { amount, source, transaction_type } = item.primary;
  const toss = source === 'toss' ? transaction_type.trim() : null;
  const card = toss === '체크카드결제';
  const bankType = bank?.transaction_type.trim();
  const own = [bank?.category, bank?.subcategory].some(value => ['내계좌이체', '저축'].includes(value?.trim()));
  const transfer = bankType === '이체';

  if (item.status === 'review') return ['unclassified', 'phase2_review'];
  if (!amount) return ['neutral', 'zero'];
  if (type === 'unknown') return ['unclassified', 'unknown_account'];
  if (type === 'points') return ['points', 'points_account'];
  if (toss === '프로모션입금' || toss === '이자입금') {
    if (amount < 0) return ['unclassified', 'source_sign_conflict'];
    return ['income', toss === '프로모션입금' ? 'reward' : 'interest'];
  }
  if (transfer) {
    const evidence = { own, card };
    if (card) return ['unclassified', 'card_conflict', evidence];
    return own ? ['transfer_estimated', 'own_transfer_hint', evidence] : ['unclassified', 'transfer_type', evidence];
  }
  if (card && (own || bankType === '수입')) return ['unclassified', 'card_conflict'];
  if (own) return ['unclassified', 'category_conflict'];
  if (card && amount < 0) return ['expense', 'card_payment'];
  if (bankType === '지출') return amount < 0 ? ['expense', 'bank_expense'] : ['refund', 'bank_refund'];
  if (bankType === '수입') return amount > 0 ? ['income', 'bank_income'] : ['unclassified', 'bank_sign_conflict'];
  if (card) return ['unclassified', 'positive_card'];
  return ['unclassified', 'insufficient_evidence'];
}

function classifyThrough(db, month, cutoff, routes = [], availableAt) {
  validateRoutes(routes);
  return db.transaction(() => {
    const accounts = db.prepare('SELECT * FROM ledger_accounts').all();
    const types = new Map(accounts.map(a => [a.id, a.economic_type]));
    const excluded = new Set(accounts.filter(a => a.included === 0).map(a => a.id));
    const numbers = new Map(excluded.size ? db.prepare(
      "SELECT alias, account_id FROM ledger_account_aliases WHERE source='toss' AND method='account'"
    ).all().map(a => [a.alias, a.account_id]) : []);
    // Phase 2 exposes categories but keeps the matched payment type on the original row.
    const lookup = db.prepare(`SELECT transaction_type, category, subcategory, description FROM ledger_source_rows
      WHERE import_id=@import_id AND sheet=@sheet AND row_number=@row_number AND kind='transaction'`);
    const prior = db.prepare('SELECT DISTINCT month FROM ledger_month_sources WHERE month < ? ORDER BY month')
      .pluck().all(month);
    const context = savingsContext(db, cutoff);
    const periods = [];
    const history = [];
    const conflicts = new Set();
    for (const period of [...prior, month]) {
      const { selected, results } = report(db, period, cutoff, availableAt);
      const transferEvidence = new Map();
      const banks = new Map();
      const rows = results.map(item => {
        const bank = item.counterpart ? lookup.get(item.counterpart)
          : item.primary.source === 'banksalad' ? item.primary : null;
        const economic_type = types.get(item.primary.account_id) ?? 'unknown';
        const [classification, reason, evidence] = decide(item, economic_type, bank);
        const row = { ...item, review_reason: item.reason, economic_type, bank_type: bank?.transaction_type ?? null,
          classification, reason };
        if (context && item.counterpart) banks.set(row, bank);
        if (evidence) transferEvidence.set(row, evidence);
        return row;
      });
      linkTransfers(transferEvidence, conflicts, rows, excluded, numbers);
      const eligible = rows.filter(r => r.classification !== 'excluded' && r.reason !== 'excluded_counterparty');
      linkRefunds(history, eligible, conflicts);
      linkSavings(eligible, context, banks, conflicts);
      periods.push({ month: period, selected, rows });
      history.push(...rows.filter(r => r.classification === 'expense' && !r.related));
    }
    // Later refunds can still reserve earlier expenses. Do not feed new payments back into history.
    linkPayments(periods.flatMap(period => period.rows), routes, conflicts, cutoff);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ledger_decisions'").get()) {
      for (const period of periods) applyDecisions(db, period, cutoff);
    }
    return periods;
  })();
}

function classifyMonth(db, month, routes) {
  return classifyThrough(db, month, undefined, routes).at(-1);
}

module.exports = { classifyMonth, classifyThrough };
