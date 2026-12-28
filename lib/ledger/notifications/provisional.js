'use strict';

const { parse, version } = require('./parser');
const { normalizeMerchant, recommend } = require('./categories');

const kst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit' });

function readMonth(db, month, now = Date.now()) {
  if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new TypeError('YYYY-MM');
  const diagnostics = [];
  const transactions = [];
  const reviews = [];
  const rows = db.prepare(`
    SELECT id, event_id, legacy_key, payload, server_received_at
    FROM ledger_notifications WHERE expires_at IS NULL OR expires_at > ? ORDER BY id
  `);
  for (const row of rows.iterate(now)) {
    const input = JSON.parse(row.payload);
    const { notification_at, received_at } = input;
    if (kst.format(Date.parse(notification_at)) !== month) continue;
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
    if (parsed.review_reasons.length) {
      reviews.push({ notification_id: row.id, transaction_id: null, reasons: parsed.review_reasons });
    }
    for (const tx of parsed.transactions) {
      const id = 'notification:' + row.id + ':' + tx.role;
      const merchant = normalizeMerchant(tx.merchant_raw);
      transactions.push({ id, ...source, ...tx, merchant, suggested_category: recommend(merchant) });
      if (tx.review_reasons.length) {
        reviews.push({ notification_id: row.id, transaction_id: id, reasons: tx.review_reasons });
        diagnostic.review_reasons.push(...tx.review_reasons);
      }
    }
    diagnostics.push(diagnostic);
  }
  transactions.sort((a, b) => Date.parse(a.notification_at) - Date.parse(b.notification_at));
  return { diagnostics, transactions, reviews };
}

// CLI에는 원문에서 임의 문자열을 복사한 필드를 내보내지 않는다.
function output(db, month, command) {
  const { diagnostics, transactions, reviews } = readMonth(db, month);
  if (command === 'notification-parse') return { month, diagnostics };
  if (command === 'notification-review') return { month, reviews };
  return { month, transactions: transactions.map(tx => ({
    id: tx.id, notification_id: tx.notification_id, role: tx.role, type: tx.type,
    amount: tx.amount, currency: tx.currency, notification_at: tx.notification_at,
    institution: tx.institution, payment_method: tx.payment_method, payment_route: tx.payment_route,
    suggested_category: tx.suggested_category, consumption: tx.consumption, income: tx.income,
    cashback_credited: tx.cashback_credited, evidence: tx.evidence,
    review_reasons: tx.review_reasons, parser_version: tx.parser_version,
  })) };
}

module.exports = { readMonth, output };
