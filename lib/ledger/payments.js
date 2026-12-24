'use strict';

const { reference } = require('./relations');
const { timing } = require('./managed-assets');

const services = new Set(['토스 간편결제', '네이버페이 간편결제']);

function validateRoutes(routes) {
  if (!Array.isArray(routes) || routes.some(r => !services.has(r?.service)
    || !['description', 'institution'].includes(r.field)
    || typeof r.value !== 'string' || !r.value.trim() || r.value !== r.value.trim()
    || ['토스', '네이버'].includes(r.value))) {
    throw new Error('결제 서비스와 정확한 경로 식별값을 확인해 줘.');
  }
  return routes;
}

function name(row) {
  return row.description?.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function suspect(p) {
  return [p.transaction_type, p.category, p.subcategory, p.description, p.memo]
    .some(value => /충전|이체|송금|취소|환불|환급|저축|적금|반환/.test(value || ''));
}

function blocked(row, conflicts, cutoff) {
  const p = row.primary;
  if (cutoff && timing(p.occurred_kst, cutoff) !== 'included') return 'uncertain_time';
  if (row.status === 'matched') return 'already_matched';
  if (row.match_review_reason) return row.match_review_reason;
  if (row.classification === 'excluded' || row.reason === 'excluded_counterparty') return row.reason;
  if (row.related || row.savings || conflicts.has(row)) return 'relation_conflict';
  if (row.status !== 'toss_only' || row.economic_type !== 'money') return 'ineligible_account';
  // Phase 1 stores native Toss won amounts without a currency column value.
  if (p.currency != null && p.currency !== 'KRW') return 'currency';
  if (suspect(p)) return 'suspect_payment';
  if (row.classification !== 'expense' && row.reason !== 'insufficient_evidence') return 'classification_conflict';
  return null;
}

function evidence(payment, source, routes) {
  const fields = routes.filter(r => source[r.field] === r.value);
  if (fields.some(r => r.service !== payment.payment_method)) return { reason: 'route_conflict' };
  if (fields.length && source.occurred_kst.length === 19 && source.occurred_kst === payment.occurred_kst) {
    return { stage: 'second', reason: 'exact_route', field: fields[0].field };
  }
  if (name(payment) && name(payment) === name(source)) return { stage: 'minute', reason: 'exact_name' };
  return { reason: 'insufficient_evidence' };
}

function poolKey(p) {
  return p.occurred_kst.slice(0, 16) + '/' + p.amount;
}

function refundKey(p) {
  return JSON.stringify([p.payment_method, name(p), Math.abs(p.amount)]);
}

function linkPayments(rows, routes, conflicts, cutoff) {
  const payments = rows.filter(({ primary: p }) => p.source === 'banksalad' && services.has(p.payment_method));
  if (!payments.length) return;
  // Positive hints span selected months. Never consume one to resolve competing purchases.
  const positives = new Map();
  for (const row of payments) {
    const p = row.primary;
    if (p.amount <= 0 || !name(p)) continue;
    const key = refundKey(p);
    if (!positives.has(key)) positives.set(key, []);
    positives.get(key).push(row);
  }

  // Freeze the entire signed-amount/minute pool before testing eligibility or assigning either service.
  const groups = new Map();
  for (const row of rows) {
    const p = row.primary;
    if (p.amount >= 0 || p.occurred_kst.length < 16) continue;
    const key = poolKey(p);
    if (!groups.has(key)) groups.set(key, { labels: [], sources: [] });
    const group = groups.get(key);
    if (p.source === 'banksalad' && services.has(p.payment_method)) group.labels.push(row);
    else group.sources.push(row);
  }

  for (const row of payments) {
    const p = row.primary;
    const info = row.payment = { role: 'auxiliary', status: 'held', candidates: [] };
    if (p.amount >= 0) { info.reason = 'not_withdrawal'; continue; }
    const refunds = (positives.get(refundKey(p)) || []).filter(({ primary: other }) => {
      const n = Math.min(p.occurred_kst.length, other.occurred_kst.length);
      return p.occurred_kst.slice(0, n) <= other.occurred_kst.slice(0, n);
    });
    if (refunds.length) {
      info.refund_candidates = refunds.map(reference);
      info.reason = 'refund_candidate';
    }
    if (p.occurred_kst.length < 16) { info.reason ??= 'date_only'; continue; }
    const { labels, sources } = groups.get(poolKey(p));
    info.candidates = sources.map(s => ({
      reference: reference(s), status: s.status, economic_type: s.economic_type,
      ...(s.primary.source === 'toss' ? evidence(p, s.primary, routes) : { reason: 'diagnostic_only' }),
      blocked: s.primary.source === 'toss' ? blocked(s, conflicts, cutoff) : null,
    }));
    if (refunds.length) continue;
    const candidate = info.candidates[0];
    if (row.status !== 'review' || row.review_reason !== 'unmapped') info.reason = 'mapped_method';
    else if (cutoff && timing(p.occurred_kst, cutoff) !== 'included') info.reason = 'uncertain_time';
    else if (p.currency !== 'KRW' || p.transaction_type !== '지출' || suspect(p) || row.savings) info.reason = 'not_clear_expense';
    else if (!sources.length) info.reason = 'no_candidate';
    else if (sources.length > 1) info.reason = 'multiple_sources';
    else if (labels.length > 1) info.reason = 'shared_source';
    else if (candidate.blocked || !candidate.stage) info.reason = candidate.blocked || candidate.reason;
    else {
      const source = sources[0];
      const added = source.classification !== 'expense';
      const decision = { status: 'confirmed', stage: candidate.stage, reason: candidate.reason, added };
      Object.assign(info, decision, { source: candidate.reference });
      source.payment = { ...decision, role: 'source', auxiliary: reference(row),
        original_classification: source.classification, original_reason: source.reason,
        payment_method: p.payment_method, category: p.category, subcategory: p.subcategory };
      if (added) {
        source.classification = 'expense';
        source.reason = 'linked_payment';
      }
    }
  }
}

function diagnostics({ month, rows }) {
  const payments = rows.filter(r => r.payment?.role === 'auxiliary').map(r => ({
    reference: reference(r), service: r.primary.payment_method, amount: r.primary.amount, ...r.payment,
  }));
  const result = { month, confirmed: 0, held: 0, existing_expense: 0, new_expense: 0, payments };
  for (const p of payments) {
    result[p.status]++;
    if (p.status === 'confirmed') result[p.added ? 'new_expense' : 'existing_expense'] -= p.amount;
  }
  return result;
}

module.exports = { validateRoutes, linkPayments, diagnostics };
