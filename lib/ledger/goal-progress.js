'use strict';

const balances = require('./asset-balances');
const { decimal } = require('./snapshot-links');
const { kst } = require('./notifications/reconcile');

function unavailable(reason) {
  return { current_amount: null, known_amount: null, asset_as_of: null,
    asset_status: 'unknown', reasons: [reason] };
}

function observe(db, goal, at, now) {
  if (at < now && db.prepare('SELECT changed_at FROM ledger_goal_inputs').pluck().get() > at) {
    return unavailable('historical_inputs_unavailable');
  }
  const time = kst(at);
  if (goal.type === 'managed_asset') {
    const a = balances.history(db, goal.asset_id, time);
    const reasons = a.review.map(r => r.reason);
    if (!a.entries.length && !reasons.length) return unavailable('missing_records');
    return { current_amount: reasons.length ? null : a.amount,
      known_amount: a.entries.length ? a.amount : null, asset_as_of: a.last_record,
      asset_status: a.status, asset_mode: a.mode, reasons: [...new Set(reasons)] };
  }
  const issued = db.prepare(`SELECT max(i.issued_kst) FROM ledger_asset_issues i
    JOIN ledger_imports f ON f.id=i.import_id WHERE i.issued_kst<=? AND f.imported_at<=?`)
    .pluck().get(time, Math.floor(at / 1000));
  if (issued == null) return unavailable('missing_snapshot');
  const a = balances.combined(db, issued);
  const reasons = [a.reason, ...a.exclusion_review.map(r => r.reason),
    ...a.items.flatMap(i => i.review.map(r => r.reason))].filter(Boolean);
  return { current_amount: a.net_assets, known_amount: a.known_net, asset_as_of: issued,
    asset_status: a.status, reasons: [...new Set(reasons)] };
}

// Monetary values and percentages never pass through binary floating point.
function units(value) {
  const [integer, fraction = ''] = String(value).split('.');
  return [BigInt(integer + fraction), 10n ** BigInt(fraction.length)];
}

function metrics(current, target) {
  if (current == null) return { achieved: null, remaining_amount: null, excess_amount: null, progress_percent: null };
  const [n, scale] = units(current);
  const achieved = n >= BigInt(target) * scale;
  const diff = (a, b) => decimal(String(a), String(b), true);
  const percent = (n < 0n ? -n : n) * 100n * 1000000n / (scale * BigInt(target));
  const digits = String(percent).padStart(7, '0');
  return { achieved, remaining_amount: achieved ? '0' : diff(target, current),
    excess_amount: achieved ? diff(current, target) : '0',
    progress_percent: (n < 0n ? '-' : '') + digits.slice(0, -6) + '.' + digits.slice(-6) };
}

function monthNumber(month) {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5));
}

function plan(goal, month, basis_at, observation) {
  const months = goal.deadline ? Math.max(0, monthNumber(goal.deadline) - monthNumber(month) + 1) : null;
  const { remaining_amount, achieved } = metrics(observation.current_amount, goal.target_amount);
  let amount = null;
  if (goal.mode === 'manual') amount = goal.monthly_amount;
  else if (achieved) amount = 0;
  else if (months && remaining_amount !== null) {
    const [n, scale] = units(remaining_amount);
    const divisor = scale * BigInt(months);
    const rounded = (n + divisor - 1n) / divisor;
    amount = rounded <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(rounded) : String(rounded);
  }
  return { month, basis_at, observation, remaining_months: months, recommended_amount: amount };
}

function progress(goal, observation, monthly, month) {
  const values = metrics(observation.current_amount, goal.target_amount);
  let status = 'active';
  if (goal.closed) status = 'closed';
  else if (goal.scheduled) status = 'scheduled';
  else if (values.achieved) status = 'achieved';
  else if (values.achieved === false && goal.deadline && month > goal.deadline) status = 'overdue';
  // The opening plan stays intact even when a later observation meets the target.
  let recommended_amount = monthly?.recommended_amount ?? null;
  if (monthly && goal.mode === 'automatic') {
    if (values.achieved) recommended_amount = 0;
    if (values.achieved === null) recommended_amount = null;
  }
  return { ...goal, ...observation, ...values, status, recommended_amount, plan: monthly };
}

module.exports = { observe, metrics, plan, progress };
