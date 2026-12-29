'use strict';

const { createHash } = require('node:crypto');
const { key, capture, resolver } = require('../decision-identity');

// Workbook sheet names never need to cross the CLI boundary.
function targetKey(ref) {
  return createHash('sha256').update(key(ref)).digest('hex');
}

function history(db, cutoffMs = null) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='ledger_notification_decisions'").get()) return [];
  return db.prepare('SELECT * FROM ledger_notification_decisions WHERE recorded_at <= ? ORDER BY id, revision')
    .all(cutoffMs ?? Number.MAX_SAFE_INTEGER).map(({ target, ...d }) => ({
      ...d, transaction_id: 'notification:' + d.notification_id + ':' + d.role, target: JSON.parse(target),
    }));
}

function current(db, cutoffMs) {
  const latest = new Map(history(db, cutoffMs).map(d => [d.id, d]));
  return [...latest.values()].filter(d => d.action !== 'cancel');
}

function summary(d) {
  return {
    id: d.id, revision: d.revision, transaction_id: d.transaction_id, kind: d.kind,
    action: d.action, recorded_at: d.recorded_at, target_key: targetKey(d.target.ref),
    current_key: d.current_key, restored: d.restored, status: d.status, reason: d.reason,
  };
}

function append(db, kind, tx, row, prior, now) {
  const id = prior?.id ?? db.prepare('SELECT coalesce(max(id),0)+1 FROM ledger_notification_decisions').pluck().get();
  const action = !prior ? 'create' : row ? 'change' : 'cancel';
  const revision = (prior?.revision ?? 0) + 1;
  const target = row ? capture(db, row) : prior.target;
  db.prepare('INSERT INTO ledger_notification_decisions (id,revision,notification_id,role,kind,action,target,recorded_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, revision, tx.notification_id, tx.role, kind, action, JSON.stringify(target), now);
  return { id, revision, action };
}

function protection(tx, row, candidate, ctx) {
  const p = row.primary;
  if (!tx.amount || p.amount !== tx.amount) return 'amount_or_direction';
  if ((tx.amount < 0 && /입금$/.test(p.transaction_type)) ||
      (tx.amount > 0 && /출금$/.test(p.transaction_type))) return 'direction_mismatch';
  if (row.payment?.role === 'auxiliary') return 'auxiliary';
  if (!candidate.currency_match || candidate.counterpart_currency_match === false) return 'currency';
  if (ctx.excluded.has(p.account_id) || row.classification === 'excluded') return 'excluded';
  if (row.economic_type !== 'money' || !ctx.accounts.has(p.account_id)) return 'account_mismatch';
  if (row.related || row.relation_candidates || row.savings || row.reason === 'excluded_counterparty')
    return 'protected_relation';
  if (row.manual && !(tx.type === 'payment' && row.manual.classification === 'expense')) return 'manual_conflict';
  const conflict = candidate.conflicts.find(reason => reason !== 'merchant_mismatch');
  if (conflict) return conflict;
  if (tx.type === 'cashback' && !candidate.cashback_type) return 'cashback_type_missing';
  if (tx.type === 'charge' && (!candidate.counterparty_match || p.source !== 'toss' ||
      !p.transaction_type.includes('출금') || row.classification === 'expense')) return 'wallet_charge_only';
  if (tx.type === 'payment' && ['charge','transfer','transfer_estimated','savings','refund'].includes(row.classification))
    return 'protected_classification';
  if (tx.type === 'withdrawal' && /체크카드결제|충전/.test(p.transaction_type + p.description)) return 'type_mismatch';
  if (tx.type === 'payment' && /충전|송금|저축|적금|환불|취소/.test(p.transaction_type)) return 'type_mismatch';
  if (tx.type !== 'cashback' && candidate.cashback_type) return 'type_mismatch';
  if (candidate.blockers.includes('uncertain_counterpart_time') ||
      (ctx.cutoff && p.occurred_kst.length < 19 && ctx.cutoff.startsWith(p.occurred_kst))) return 'uncertain_time';
  return null;
}

function claims(c) {
  return [c.reference, c.counterpart, ...c.auxiliary.map(a => a.reference)].filter(Boolean).map(key);
}

function owners(plans, status) {
  const occupied = new Map();
  for (const plan of plans) {
    if (status(plan) === 'confirmed') {
      for (const ref of claims(plan.candidates[0])) occupied.set(ref, plan.tx.id);
    }
  }
  return occupied;
}

function occupiedByOther(candidate, occupied, id) {
  return claims(candidate).some(k => occupied.has(k) && occupied.get(k) !== id);
}

// Resolve identities first, then reserve all endpoints together. Never choose
// a winner by decision order when two restored claims collide.
function apply(db, active, periods, plans, ctx, automatic) {
  const byId = new Map(plans.map(p => [p.tx.id, p]));
  const lookup = new Map(periods.map(p => [p.month, resolver(db, p)]));
  const requests = new Map();
  const pairs = [];
  for (const d of active) {
    const plan = byId.get(d.transaction_id);
    const resolve = lookup.get(d.target.fields.occurred_kst.slice(0, 7));
    const found = resolve?.(d.target);
    const row = found?.row;
    d.reason = !plan ? 'notification_or_role_missing' : found?.reason || (!row ? 'missing_or_changed' : null);
    if (row) {
      d.current_key = targetKey(row.primary);
      d.restored = found.restored ?? false;
      if (!d.reason && JSON.stringify(capture(db, row).fields) !== JSON.stringify(d.target.fields))
        d.reason = 'missing_or_changed';
    }
    if (!plan) continue;
    (plan.decisions ??= []).push(d);
    if (d.reason) continue;
    const id = key(row.primary);
    if (d.kind === 'reject') {
      (plan.rejected ??= new Set()).add(id);
      continue;
    }
    const c = ctx.inspect(plan.tx, row);
    d.reason = protection(plan.tx, row, c, ctx);
    if (d.reason) continue;
    pairs.push({ plan, d, c });
    for (const ref of [plan.tx.id, ...claims(c)]) {
      if (requests.has(ref)) {
        requests.get(ref).reason = 'decision_collision';
        d.reason = 'decision_collision';
      }
      requests.set(ref, d);
    }
  }
  // A rejection releases only the rejecting transaction's own automatic claim.
  for (const plan of plans) {
    if (!plan.rejected || plan.automatic.reconciliation_status !== 'confirmed') continue;
    const [original] = plan.automatic.candidates;
    if (!plan.rejected.has(key(original.reference))) continue;
    for (const ref of claims(original)) if (automatic.get(ref) === plan.tx.id) automatic.delete(ref);
  }
  const reserved = new Map();
  for (const { plan, d, c } of pairs) {
    if (occupiedByOther(c, automatic, plan.tx.id)) d.reason = 'automatic_owner';
    if (plan.rejected?.has(key(c.reference))) d.reason = 'rejected';
    if (d.reason) continue;
    plan.manual = d;
    plan.candidates = [c];
    for (const ref of claims(c)) reserved.set(ref, plan.tx.id);
  }
  for (const plan of plans) {
    if (plan.manual) continue;
    plan.candidates = plan.candidates.filter(c => {
      if (plan.rejected?.has(key(c.reference))) return false;
      if (!occupiedByOther(c, reserved, plan.tx.id)) return true;
      plan.occupied = true;
      return false;
    });
    if (plan.automatic.reconciliation_status === 'conflict' && plan.candidates.length === 1 &&
        !plan.candidates[0].conflicts.length)
      plan.candidates[0].blockers.push('prior_conflict');
    if (plan.decisions?.some(d => d.reason)) plan.failed = true;
  }
}

module.exports = { targetKey, history, current, summary, append, protection, owners, occupiedByOther, apply };
