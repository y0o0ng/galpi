'use strict';

const { savingsContext, linkSavings } = require('./savings');
const { timing } = require('./managed-assets');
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

function classifyThrough(db, month, cutoff) {
  return db.transaction(() => {
    const types = new Map(db.prepare('SELECT id, economic_type FROM ledger_accounts').all()
      .map(a => [a.id, a.economic_type]));
    // Phase 2 exposes categories but keeps the matched payment type on the original row.
    const lookup = db.prepare(`SELECT transaction_type, category, subcategory, description, occurred_kst FROM ledger_source_rows
      WHERE import_id=@import_id AND sheet=@sheet AND row_number=@row_number AND kind='transaction'`);
    const prior = db.prepare('SELECT DISTINCT month FROM ledger_month_sources WHERE month < ? ORDER BY month')
      .pluck().all(month);
    const context = savingsContext(db, cutoff);
    const periods = [];
    const history = [];
    for (const period of [...prior, month]) {
      const { selected, results } = report(db, period);
      const transferEvidence = new Map();
      const banks = new Map();
      const conflicts = context ? new Set() : null;
      const visible = cutoff ? results.filter(r => timing(r.primary.occurred_kst, cutoff) !== 'future') : results;
      const rows = visible.map(item => {
        const bank = item.counterpart ? lookup.get(item.counterpart)
          : item.primary.source === 'banksalad' ? item.primary : null;
        const economic_type = types.get(item.primary.account_id) ?? 'unknown';
        const [classification, reason, evidence] = decide(item, economic_type, bank);
        const row = { ...item, review_reason: item.reason, economic_type, bank_type: bank?.transaction_type ?? null,
          classification, reason };
        if (context && item.counterpart && (!cutoff || timing(bank.occurred_kst, cutoff) !== 'future')) {
          banks.set(row, bank);
        }
        if (evidence) transferEvidence.set(row, evidence);
        return row;
      });
      linkTransfers(transferEvidence, conflicts);
      linkRefunds(history, rows, conflicts);
      linkSavings(rows, context, banks, conflicts);
      periods.push({ month: period, selected, rows });
      history.push(...rows.filter(r => r.classification === 'expense' && !r.related));
    }
    return periods;
  })();
}

function classifyMonth(db, month) {
  return classifyThrough(db, month).at(-1);
}

module.exports = { classifyMonth, classifyThrough };
