'use strict';

const { timing } = require('./managed-assets');
const { current } = require('./decisions');
const { key, resolver } = require('./decision-identity');
const { reference } = require('./relations');

function conflict(row, decision) {
  const value = decision.classification;
  if (row.classification === 'excluded') return 'excluded_account';
  if (decision.kind === 'classify' && value !== 'excluded'
      && (row.economic_type === 'points') !== (value === 'points')) {
    return 'economic_type_conflict';
  }
  if (row.payment?.status === 'confirmed') return 'automatic_payment';
  if (row.savings?.status === 'confirmed' && value !== 'savings') return 'managed_savings';
  if (decision.kind === 'link' && row.related) return 'protected_relation';
  if (row.related && row.reason !== 'excluded_counterparty' && value !== row.classification) return 'protected_relation';
  if (decision.kind === 'link') {
    if (row.reason === 'excluded_counterparty') return 'excluded_counterparty';
    if (row.payment?.role !== 'auxiliary' && (row.status === 'review' || row.economic_type !== 'money'
        || !['expense', 'unclassified'].includes(row.classification))) return 'invalid_withdrawal';
  } else if (row.payment?.role === 'auxiliary' && value !== 'excluded') return 'payment_requires_link';
  return null;
}

function apply(row, decision, partner) {
  const auxiliary = partner && row.payment?.role === 'auxiliary';
  row.automatic = { classification: row.classification, reason: row.reason, payment: row.payment };
  row.manual = { id: decision.id, revision: decision.revision, kind: decision.kind,
    classification: decision.classification, category: decision.category, note: decision.note,
    previous: decision.previous, partner: partner && reference(partner) };
  if (partner) {
    const source = auxiliary ? partner : row;
    const label = auxiliary ? row : partner;
    const added = (source.automatic?.classification ?? source.classification) !== 'expense';
    row.payment = { ...row.payment, status: 'confirmed', stage: 'manual', reason: 'manual_link', added,
      ...(auxiliary ? { source: reference(source) } : { role: 'source', auxiliary: reference(label),
        payment_method: label.primary.payment_method, category: label.primary.category, subcategory: label.primary.subcategory }) };
  }
  if (!auxiliary) {
    row.classification = decision.classification;
    row.reason = partner ? 'manual_link' : 'manual_classification';
  }
}

function applyDecisions(db, period, cutoff) {
  const decisions = current(db, period.month).filter(d => !cutoff || [d.target, d.partner]
    .every(s => !s || timing(s.fields.occurred_kst, cutoff) !== 'future'));
  if (!decisions.length) return;
  period.decisions = decisions;
  const resolve = resolver(db, period);
  const claims = new Map();
  const plans = decisions.map(d => {
    const left = resolve(d.target);
    const right = d.partner && resolve(d.partner);
    if (left.row) d.current_target = reference(left.row);
    if (right?.row) d.current_partner = reference(right.row);
    d.restored = !left.reason && !right?.reason && Boolean(left.restored || right?.restored);
    d.reason = left.reason || right?.reason || null;
    d.candidates = [...(left.candidates || []), ...(right?.candidates || [])];
    const rows = [left.row, right?.row].filter(Boolean);
    for (const row of rows) {
      if (cutoff && d.partner && timing(row.primary.occurred_kst, cutoff) === 'uncertain') d.reason ||= 'uncertain_time';
      d.reason ||= conflict(row, d);
      if (claims.has(row)) {
        claims.get(row).reason = 'decision_collision';
        d.reason = 'decision_collision';
      }
      claims.set(row, d);
    }
    return { d, rows };
  });
  // Validate both endpoints and all competing claims before changing any projection.
  for (const { d, rows } of plans) {
    d.status = d.reason ? 'review' : 'applied';
    if (d.reason) continue;
    apply(rows[0], d, rows[1]);
    if (rows[1]) apply(rows[1], d, rows[0]);
  }
}

function detail(period, ref) {
  const row = period.rows.find(r => key(r.primary) === key(ref) || (r.counterpart && key(r.counterpart) === key(ref)));
  if (!row) throw new Error('현재 정본의 거래 참조를 확인해 줘.');
  return describe(period, row);
}

function describe(period, row) {
  const decisions = (period.decisions || []).filter(d =>
    [d.current_target, d.current_partner, ...d.candidates].some(r => r && key(r) === key(row.primary)));
  const reasons = decisions.filter(d => d.reason).map(d => d.reason);
  const resolved = row.manual || row.payment?.status === 'confirmed';
  if (row.status === 'review' && (!resolved || row.review_reason !== 'unmapped')) {
    reasons.push(row.review_reason);
  }
  if (row.payment?.status === 'held') reasons.push(row.payment.reason);
  if (!resolved && row.classification === 'unclassified') reasons.push(row.reason);
  if (row.match_review_reason) reasons.push(row.match_review_reason);
  if (row.savings?.status === 'review') reasons.push(row.savings.reason);
  if (row.relation_candidates?.length) reasons.push('relation_collision');
  const candidates = [row.counterpart, row.related, row.payment?.source, row.payment?.auxiliary,
    ...(row.relation_candidates || []),
    ...decisions.flatMap(d => [d.current_target, d.current_partner, ...d.candidates]),
    ...(row.payment?.candidates || []).map(c => c.reference), ...(row.payment?.refund_candidates || [])];
  if (row.match_review_reason || ['second_collision', 'minute_collision', 'multiple_methods', 'inside_toss_period'].includes(row.review_reason)) {
    const p = row.primary;
    for (const other of period.rows) {
      const o = other.primary;
      if (row !== other && o.account_id === p.account_id && o.amount === p.amount
          && p.occurred_kst.length >= 16 && p.occurred_kst.slice(0, 16) === o.occurred_kst.slice(0, 16)) {
        candidates.push(reference(other));
      }
    }
  }
  return { ...row, decisions, reasons: [...new Set(reasons)],
    candidates: [...new Map(candidates.filter(r => r && key(r) !== key(row.primary)).map(r => [key(r), r])).values()] };
}

function inbox(period) {
  const items = [];
  for (const row of period.rows) {
    if (row.classification === 'excluded' || (row.payment?.role === 'auxiliary' && row.payment.status === 'confirmed')) continue;
    if (row.status !== 'review' && row.classification !== 'unclassified' && !row.match_review_reason
        && !row.payment && !row.relation_candidates && !row.savings && !period.decisions) continue;
    const item = describe(period, row);
    if (item.reasons.length) items.push(item);
  }
  return { month: period.month, items, decision_reviews: (period.decisions || []).filter(d => d.status === 'review') };
}

module.exports = { applyDecisions, detail, inbox };
