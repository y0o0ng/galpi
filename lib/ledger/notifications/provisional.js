'use strict';

const { parse, version } = require('./parser');
const { normalizeMerchant, recommend } = require('./categories');

const kst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit' });

const reconciliationReasons = new Set(['cashback_credit_unknown', 'original_transaction_unknown']);

function reviewStatus(reasons) {
  if (!reasons.length) return null;
  return reasons.every(reason => reconciliationReasons.has(reason)) ? 'pending_reconciliation' : 'needs_review';
}

function readMonth(db, month, now = Date.now(), cutoffMs = null, months = [month]) {
  if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new TypeError('YYYY-MM');
  const diagnostics = [];
  const transactions = [];
  const reviews = [];
  const pending_reconciliation = [];

  // 원본 또는 파생 거래 한 건의 모든 사유를 한 번에 판정한다.
  function addReview(notification_id, transaction_id, reasons) {
    const status = reviewStatus(reasons);
    if (status) {
      const list = status === 'needs_review' ? reviews : pending_reconciliation;
      list.push({ notification_id, transaction_id, reasons });
    }
    return status;
  }

  const rows = db.prepare(`
    SELECT id, event_id, legacy_key, payload, server_received_at
    FROM ledger_notifications WHERE expires_at IS NULL OR expires_at > ? ORDER BY id
  `);
  for (const row of rows.iterate(now)) {
    const input = JSON.parse(row.payload);
    const { notification_at, received_at } = input;
    const period = kst.format(Date.parse(notification_at));
    if (months && !months.includes(period)) continue;
    if (cutoffMs !== null && Math.max(Date.parse(notification_at), Date.parse(received_at),
      row.server_received_at) > cutoffMs) continue;
    const parsed = parse(input);
    const source = {
      notification_id: row.id, event_id: row.event_id, legacy_key: row.legacy_key,
      notification_at, received_at, server_received_at: row.server_received_at, parser_version: version,
    };
    const diagnostic = {
      notification_id: row.id, parser_version: version,
      roles: parsed.transactions.map(tx => tx.role),
      evidence: parsed.transactions.flatMap(tx => tx.evidence),
      review_reasons: [...parsed.review_reasons],
    };
    if (period === month) addReview(row.id, null, parsed.review_reasons);
    for (const tx of parsed.transactions) {
      const id = 'notification:' + row.id + ':' + tx.role;
      const merchant = normalizeMerchant(tx.merchant_raw);
      const review_status = addReview(row.id, id, tx.review_reasons);
      transactions.push({ id, ...source, ...tx, merchant, suggested_category: recommend(merchant), review_status });
      diagnostic.review_reasons.push(...tx.review_reasons);
    }
    diagnostics.push(diagnostic);
  }
  transactions.sort((a, b) => Date.parse(a.notification_at) - Date.parse(b.notification_at));
  const summary = {
    needs_review: reviews.length,
    pending_reconciliation: pending_reconciliation.length,
    total_unresolved: reviews.length + pending_reconciliation.length,
  };
  return { diagnostics, transactions, reviews, pending_reconciliation, summary };
}

// CLI에는 원문에서 임의 문자열을 복사한 필드를 내보내지 않는다.
function output(db, month, command) {
  const { diagnostics, transactions, reviews, pending_reconciliation, summary } = readMonth(db, month);
  if (command === 'notification-parse') return { month, diagnostics };
  if (command === 'notification-review') return { month, reviews, pending_reconciliation, summary };
  return { month, transactions: transactions.map(tx => ({
    id: tx.id, notification_id: tx.notification_id, role: tx.role, type: tx.type,
    amount: tx.amount, currency: tx.currency, notification_at: tx.notification_at,
    institution: tx.institution, payment_method: tx.payment_method, payment_route: tx.payment_route,
    suggested_category: tx.suggested_category, consumption: tx.consumption, income: tx.income,
    cashback_credited: tx.cashback_credited, evidence: tx.evidence,
    review_status: tx.review_status, review_reasons: tx.review_reasons, parser_version: tx.parser_version,
  })) };
}

module.exports = { readMonth, output, reviewStatus };
