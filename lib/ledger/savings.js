'use strict';

const { timing } = require('./managed-assets');
const { reference } = require('./relations');

function savingsContext(db, cutoff) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='ledger_asset_rules'").get()) return null;
  const rules = db.prepare('SELECT * FROM ledger_asset_rules ORDER BY id').all();
  if (!rules.length) return null;
  const deposits = db.prepare("SELECT id, asset_id, at_kst, amount FROM ledger_asset_records WHERE kind='deposit' ORDER BY id")
    .all().filter(d => !cutoff || timing(d.at_kst, cutoff) !== 'future');
  return { rules, deposits };
}

function candidate(row, bank, { rules, deposits }, conflicts) {
  const p = row.primary;
  if (p.amount >= 0) return null;
  const evidence = [];
  for (const rule of rules) {
    const account = rule.field === 'account';
    const primary = rule.value === (account ? p.counterparty_account : p.description);
    const other = !account && rule.value === bank?.description;
    if (primary || other) evidence.push({ rule_id: rule.id, asset_id: rule.asset_id, field: rule.field,
      reference: primary ? reference(row) : row.counterpart });
  }
  if (!evidence.length) return null;
  const targets = [...new Set(evidence.map(e => e.asset_id))];
  const [id] = targets;
  const accounts = rules.filter(r => r.asset_id === id && r.field === 'account');
  const overlap = deposits.filter(d => d.asset_id === id && d.amount === -p.amount
    && (p.occurred_kst.startsWith(d.at_kst) || d.at_kst.startsWith(p.occurred_kst)));
  let reason;
  if (row.status === 'review') reason = row.review_reason;
  else if (row.match_review_reason) reason = row.match_review_reason;
  else if (row.related || conflicts.has(row)) reason = 'relation_conflict';
  else if (row.economic_type === 'points' || row.economic_type === 'unknown') reason = 'ineligible_account';
  else if (targets.length !== 1) reason = 'rule_conflict';
  else if (p.counterparty_account && accounts.length && !accounts.some(r => r.value === p.counterparty_account)) {
    reason = 'account_mismatch';
  } else if (overlap.length) reason = 'manual_overlap';
  return {
    status: reason ? 'review' : 'confirmed', reason: reason ?? 'exact_rule', targets, evidence,
    manual_ids: overlap.map(d => d.id), primary: reference(row), counterpart: row.counterpart ?? null,
    at_kst: p.occurred_kst, amount: -p.amount, match_status: row.status,
    original_classification: row.classification, original_reason: row.reason,
  };
}

function linkSavings(rows, context, banks, conflicts) {
  if (!context) return;
  for (const row of rows) {
    const link = candidate(row, banks.get(row), context, conflicts);
    if (!link) continue;
    row.savings = link;
    if (link.status === 'confirmed') {
      row.classification = 'savings';
      row.reason = link.reason;
    }
  }
}

module.exports = { savingsContext, linkSavings };
