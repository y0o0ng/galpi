'use strict';

const { spending } = require('./notifications/combined-spending');
const { periodsAt, kst } = require('./notifications/reconcile');
const { targetKey } = require('./notifications/decisions');
const { readMonth } = require('./notifications/provisional');
const { normalizeMerchant } = require('./notifications/categories');
const { capture, resolver, key } = require('./decision-identity');
const { history, resolve, append } = require('./recurring-expenses');

// Keep the raw stem intact. Normalization alone also strips unrelated routes.
function alternateDescription(description) {
  const parts = /^(.+?)_(KCP|KICC)$/.exec(description);
  if (!parts || !parts[1].trim()) return null;
  const alternate = parts[1] + (parts[2] === 'KCP' ? '_KICC' : '_KCP');
  return normalizeMerchant(description) === normalizeMerchant(alternate) ? alternate : null;
}

function providerClaims(plans, pool, claims, view) {
  if (!plans.length) return;
  const disputed = new Set(view.notifications.filter(n => ['suggested','conflict'].includes(n.reconciliation_status))
    .flatMap(n => n.candidates.map(c => key(c.reference))));
  const alternates = new Map();
  for (const plan of plans) {
    const { item, expected } = plan;
    if (plan.reason || plan.candidates.length || item.link || item.skipped ||
        item.kind !== 'fixed' || !item.account_id || !item.rule) continue;
    const alternate = alternateDescription(item.rule.description);
    if (!alternate) continue;
    const due = Number(item.due_date.slice(8));
    const possible = pool.filter(p => p.row && (p.account == null || p.account === item.account_id) &&
      p.amount === expected && p.description === alternate);
    if (!possible.length) continue;
    const matches = possible.filter(p => Math.abs(Number(p.date.slice(8, 10)) - due) <= 5);
    if (!matches.length) {
      plan.reason = 'outside_due_window';
      continue;
    }
    if (matches.some(p => p.account == null)) plan.reason = 'account_unknown';
    plan.candidates = matches;
    plan.swapped = true;
    for (const p of matches) {
      if (p.blocked || disputed.has(key(p.row.primary))) plan.reason = 'protected';
      if (claims.has(p)) plan.reason = 'occupied';
      if (!alternates.has(p)) alternates.set(p, []);
      alternates.get(p).push(item);
    }
  }
  // Reserve all alternatives together, without competing with prior claims.
  for (const [p, items] of alternates) if (!claims.has(p)) claims.set(p, items);
}

// Only spending determines inclusion and amount. The classified rows supply
// identity, account and relationship evidence, never additional charges.
function evaluate(db, events, month, options, view, includeUnclaimed = false) {
  const items = resolve(events, month);
  if (!items.length && !includeUnclaimed) return { items, pool: [] };
  view ??= spending(db, month, options);
  const period = periodsAt(db, month, view.cutoff, options.routes, options.cutoff ? undefined : options.now).at(-1);
  const rows = new Map(period.rows.map(r => [key(r.primary), r]));
  const restore = resolver(db, period);
  const excluded = new Set(db.prepare('SELECT id FROM ledger_accounts WHERE included=0').pluck().all());
  const failed = new Set((period.decisions || []).filter(d => d.status === 'review')
    .flatMap(d => [d.current_target, d.current_partner, d.target.ref, d.partner?.ref, ...d.candidates].filter(Boolean))
    .map(key));
  const pool = [];
  for (const c of view.canonical) {
    if (c.gross_expense <= 0) continue;
    const row = rows.get(key(c.reference));
    const p = row.primary;
    const blocked = row.related || row.relation_candidates?.length || row.savings || row.match_review_reason ||
      failed.has(key(p)) ||
      row.payment?.status === 'held' || (row.status === 'review' && !row.manual);
    pool.push({ target_key: targetKey(p), row, amount: c.gross_expense, date: c.occurred_kst,
      transaction_id: c.transaction_id, account: p.account_id, description: p.description,
      blocked: Boolean(blocked), category: c.category });
  }
  const provisional = view.notifications.filter(n => n.included);
  if (provisional.length) {
    const limit = options.cutoff ? Date.parse(options.cutoff + '+09:00') : options.now;
    const txs = readMonth(db, month, options.now, limit).transactions;
    for (const n of provisional) {
      const tx = txs.find(t => t.id === n.transaction_id);
      pool.push({ target_key: n.transaction_id, transaction_id: n.transaction_id,
        amount: -n.amount, date: kst(Date.parse(n.notification_at)), category: n.category, description: tx?.merchant });
    }
  }

  const claims = new Map();
  const plans = items.map(item => {
    const { link, rule, account_id } = item;
    const expected = item.override_amount ?? item.amount;
    let reason = null, restored = false, candidates = [], mismatches = [];
    if (!item.skipped && link) {
      const saved = link.data;
      if (saved.target) {
        const result = restore(saved.target);
        reason = result.reason;
        restored = result.restored;
        if (result.row) candidates = pool.filter(p => p.target_key === targetKey(result.row.primary));
        else if (result.candidates) {
          const keys = new Set(result.candidates.map(targetKey));
          candidates = pool.filter(p => keys.has(p.target_key));
        }
      } else {
        candidates = pool.filter(p => p.transaction_id === saved.transaction_id);
        restored = Boolean(candidates[0]?.row);
      }
      if (!reason && !candidates.length) reason = 'payment_missing';
      if (candidates[0] && candidates[0].amount !== saved.amount) reason = 'amount_changed';
    } else if (!item.skipped && rule) {
      candidates = pool.filter(p => p.description === rule.description &&
        (account_id == null || p.account == null || p.account === account_id));
      if (item.kind === 'fixed') {
        const exact = candidates.filter(p => p.amount === expected);
        if (!exact.length) mismatches = candidates;
        candidates = exact;
      }
      if (candidates.length && (account_id == null || candidates.some(p => p.account == null))) reason = 'account_unknown';
    }
    if (!item.skipped && excluded.has(account_id)) reason = 'excluded_account';
    for (const p of candidates) {
      if (p.blocked || (account_id != null && p.row && account_id !== p.account)) reason = 'protected';
      if (!claims.has(p)) claims.set(p, []);
      claims.get(p).push(item);
    }
    return { item, candidates, mismatches, reason, restored, expected };
  });

  providerClaims(plans, pool, claims, view);

  // A different amount may indicate a price change, but cannot claim a payment.
  for (const { item, candidates, mismatches, reason, restored, expected, swapped } of plans) {
    const unmatched = swapped ? [] : mismatches.filter(p => !claims.has(p));
    const p = candidates[0];
    let issue = reason;
    if (!issue && unmatched.length) issue = unmatched.length > 1 ? 'multiple_candidates' : 'amount_mismatch';
    if (candidates.length > 1 && !item.link) issue = 'multiple_candidates';
    if (!issue && p && claims.get(p).some(other => other !== item && (!item.link || other.link))) issue = 'occupied';
    const paid = p && !issue;
    const status = item.skipped ? 'skipped' : issue ? 'review' : paid ? 'paid'
      : view.cutoff.slice(0, 10) > item.due_date ? 'overdue' : 'scheduled';
    if (paid) {
      p.owner = item.recurring_id;
      p.service_name = item.name;
    }
    Object.assign(item, { status, reason: issue ?? null, paid_amount: paid ? p.amount : null,
      match_basis: paid && !item.link ? (swapped ? 'kcp_kicc' : 'exact') : null,
      source: paid ? (item.link ? 'manual' : 'automatic') : null, restored: Boolean(restored && paid),
      link_id: item.link?.id ?? null, candidates: candidates.map(c => c.target_key),
      amount_mismatches: unmatched.map(c => c.target_key),
      expected_amount: expected, estimate_source: item.override_amount !== null ? 'override'
        : item.amount !== null ? 'default' : 'unknown' });
    delete item.link;
  }
  return { items, pool };
}

function average(amounts) {
  return Number((amounts.reduce((sum, n) => sum + BigInt(n), 0n) + 1n) / 3n);
}

function summary(db, month, { now = Date.now(), cutoff, routes = [] } = {}, view) {
  return db.transaction(() => {
    const options = { now, cutoff, routes };
    const events = history(db, options);
    view ??= spending(db, month, options);
    const { items, pool } = evaluate(db, events, month, options, view);
    const variable = items.filter(i => i.expected_amount === null && !i.skipped);
    if (variable.length && month <= view.cutoff.slice(0, 7)) {
      const date = new Date(month + '-01T00:00:00Z');
      const prior = [];
      for (let i = 0; i < 3; i++) {
        date.setUTCMonth(date.getUTCMonth() - 1);
        if (date.getUTCFullYear() < 1) break;
        prior.push(evaluate(db, events, date.toISOString().slice(0, 7), options).items);
      }
      for (const item of variable) {
        const amounts = prior.map(rows => rows.find(r => r.recurring_id === item.recurring_id)?.paid_amount);
        if (amounts.length !== 3 || amounts.some(a => a == null)) continue;
        item.expected_amount = average(amounts);
        item.estimate_source = 'three_month_average';
        item.previous_payments = amounts;
      }
    }
    const unpaid = items.filter(i => !['paid','skipped'].includes(i.status));
    const unknown = unpaid.filter(i => i.expected_amount == null).map(i => i.recurring_id);
    const review = unpaid.filter(i => i.status === 'review').map(i => i.recurring_id);
    const known = unpaid.reduce((sum, i) => sum + (i.expected_amount ?? 0), 0);
    if (!Number.isSafeInteger(known)) throw new RangeError('정기지출 합계 범위 초과');
    return { month, cutoff: view.cutoff, items,
      payments: pool.map(({ target_key, date, category, amount, owner, blocked, service_name, description }) =>
        ({ target_key, date, category, amount, owner: owner ?? null, blocked: Boolean(blocked),
          description: description ?? null, service_name: service_name ?? null })),
      forecast: { amount: unknown.length || review.length ? null : known, known, unknown, review } };
  })();
}

function write(db, action, input, options = {}) {
  return db.transaction(() => {
    const { now = Date.now() } = options;
    const { month, recurring_id, target_key, routes = [] } = input;
    if (!['link','unlink'].includes(action) || !Array.isArray(routes) ||
        Object.keys(input).some(k => !['month','recurring_id','routes', ...(action === 'link' ? ['target_key'] : [])].includes(k))) throw new TypeError();
    if (typeof month !== 'string' || !Number.isSafeInteger(recurring_id)) throw new TypeError();
    const events = history(db, { now });
    const current = events.findLast(e => e.month === month && e.recurring_id === recurring_id &&
      ['link','unlink'].includes(e.action));
    if (action === 'unlink') {
      if (!current) throw new TypeError();
      if (current.action === 'unlink') return current;
      return append(db, recurring_id, month, action, {}, now);
    }
    const opts = { now, routes };
    const { items, pool } = evaluate(db, events, month, opts);
    const item = items.find(i => i.recurring_id === recurring_id);
    const p = pool.find(c => c.target_key === target_key);
    if (!item || item.skipped || !p || p.blocked || (p.owner && p.owner !== recurring_id) ||
        (item.account_id != null && p.account != null && item.account_id !== p.account)) throw new TypeError();
    if (item.link_id) {
      if (p.owner === recurring_id) return current;
      throw new Error('기존 납부 연결을 먼저 해제해 줘.');
    }
    const data = p.row ? { target: capture(db, p.row), amount: p.amount }
      : { transaction_id: p.transaction_id, amount: p.amount };
    const event = append(db, recurring_id, month, action, data, now);
    const result = evaluate(db, [...events, event], month, opts);
    if (!result.pool.some(c => c.target_key === target_key && c.owner === recurring_id)) throw new TypeError();
    return event;
  }).immediate();
}

module.exports = { summary, write, evaluate, average };
