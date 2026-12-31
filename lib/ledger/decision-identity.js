'use strict';

const { reference } = require('./relations');

function key(ref) {
  return JSON.stringify([ref.source, ref.import_id, ref.sheet, ref.row_number]);
}

// Use the original scope, never the editable local account name or id.
function identity(p, scope) {
  return {
    source: p.source, scope: p.source === 'toss' ? scope : p.payment_method,
    occurred_kst: p.occurred_kst, amount: p.amount, currency: p.currency,
    description: p.description, transaction_type: p.transaction_type,
    counterparty_account: p.counterparty_account, institution: p.institution, balance: p.balance,
  };
}

function capture(db, row) {
  const p = row.primary;
  const scope = db.prepare('SELECT account FROM ledger_imports WHERE id=?').pluck().get(p.import_id);
  const fields = identity(p, scope);
  const copies = db.prepare(`SELECT count(*) FROM ledger_source_rows WHERE import_id=@import_id
    AND kind='transaction' AND occurred_kst IS @occurred_kst AND amount IS @amount
    AND currency IS @currency AND description IS @description AND transaction_type IS @transaction_type
    AND counterparty_account IS @counterparty_account AND institution IS @institution AND balance IS @balance
    AND (@source='toss' OR payment_method IS @scope)`).pluck().get({ ...fields, import_id: p.import_id });
  return { ref: reference(row), fields, account_id: p.account_id, unique: copies === 1 };
}

function resolver(db, period) {
  const current = new Map();
  const consumed = new Set();
  const scopes = new Map(period.selected.map(s => [s.import_id, s.scope]));
  for (const row of period.rows) {
    current.set(key(row.primary), row);
    if (row.counterpart) consumed.add(key(row.counterpart));
  }
  return saved => {
    let row = current.get(key(saved.ref));
    const restored = !row;
    if (!row) {
      if (consumed.has(key(saved.ref))) return { reason: 'phase2_counterpart' };
      if (!saved.unique) return { reason: 'ambiguous_original' };
      const expected = JSON.stringify(saved.fields);
      const matches = period.rows.filter(({ primary: p }) =>
        JSON.stringify(identity(p, scopes.get(p.import_id))) === expected);
      if (!matches.length) return { reason: 'missing_or_changed' };
      if (matches.length > 1) return { reason: 'ambiguous_current', candidates: matches.map(reference) };
      [row] = matches;
      if (!capture(db, row).unique) return { reason: 'ambiguous_current', candidates: matches.map(reference) };
    }
    if (row.primary.account_id !== saved.account_id) return { reason: 'account_changed', row };
    return { row, restored };
  };
}

module.exports = { key, identity, capture, resolver };
