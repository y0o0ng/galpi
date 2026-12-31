'use strict';

const Database = require('better-sqlite3');
const decisions = require('./decisions');
const { hasRefreshes } = require('../months');
const { classifyThrough } = require('../classify');
const { reference, earlier } = require('../relations');
const { key } = require('../decision-identity');
const { readMonth, reviewStatus } = require('./provisional');
const { normalizeMerchant } = require('./categories');

const kst = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, 19);
const instant = time => Date.parse(time + '+09:00');
const text = s => s?.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const equal = (a, b) => a == null || b == null ? null : a === b;
const attached = tx => tx.evidence.includes('cashback_title');

// Phase 2 must never reserve a row using a file unavailable at the cutoff.
// Only historical reads with later material need an isolated ledger projection.
function periodsAt(db, month, cutoff, routes, availableAt = cutoff ? instant(cutoff) : undefined) {
  const read = source => classifyThrough(source, month, cutoff, routes, availableAt);
  if (!cutoff) return read(db);
  const seconds = instant(cutoff) / 1000;
  if (!db.prepare('SELECT 1 FROM ledger_imports WHERE imported_at > ? UNION ALL SELECT 1 FROM ledger_decisions WHERE recorded_at > ? LIMIT 1')
    .get(seconds, seconds)) return read(db);
  const memory = new Database(':memory:');
  try {
    memory.pragma('foreign_keys = OFF');
    const available = ' WHERE import_id IN (SELECT id FROM ledger_imports WHERE imported_at <= ?)';
    const tables = {
      ledger_accounts: '', ledger_account_aliases: '', ledger_asset_rules: '', ledger_asset_records: '',
      ledger_imports: ' WHERE imported_at <= ?', ledger_month_sources: available,
      ledger_source_rows: available + " AND kind='transaction'", ledger_decisions: ' WHERE recorded_at <= ?',
    };
    if (hasRefreshes(db)) tables.ledger_refreshes = available;
    for (const [name, filter] of Object.entries(tables)) {
      memory.exec(db.prepare('SELECT sql FROM sqlite_master WHERE name=?').pluck().get(name));
      const query = db.prepare('SELECT * FROM ' + name + filter).raw();
      const insert = memory.prepare('INSERT INTO ' + name + ' VALUES (' + query.columns().map(() => '?').join(',') + ')');
      for (const values of query.iterate(...(filter ? [seconds] : []))) insert.run(values);
    }
    return read(memory);
  } finally {
    memory.close();
  }
}

function delta(tx, p, window) {
  if (p.occurred_kst.length < 16) return null;
  const seconds = (Date.parse(tx.notification_at) - instant(p.occurred_kst)) / 1000;
  if (p.occurred_kst.length === 16) {
    return seconds >= -window && seconds < window + 60
      ? { delta_seconds: null, delta_interval: [seconds - 60, seconds] } : null;
  }
  return Math.abs(seconds) <= window ? { delta_seconds: seconds } : null;
}

function merchant(value) {
  const name = text(normalizeMerchant(value));
  return /^(?:카카오|토스|토스페이|네이버페이|kcp|kicc|toss|토스 간편결제|토스 원클릭결제|펌뱅킹출금)$/.test(name)
    ? null : name || null;
}

function paymentEvidence(tx, p) {
  const route = [p.description, p.institution, p.payment_method].map(text);
  const toss = route.some(v => v && /(?:^|_)토스(?: 원클릭결제|페이| 간편결제)$/.test(v));
  const other = route.some(v => v && /^(네이버페이|카카오페이)( 간편결제)?$/.test(v));
  return {
    merchant_match: equal(merchant(tx.merchant), merchant(p.description)),
    route_match: tx.payment_route ? (other ? false : toss || null) : null,
  };
}

function auxiliary(tx, row, ctx) {
  if (!tx.payment_route && tx.type !== 'charge') return [];
  const id = key(row.primary);
  return ctx.labels.flatMap(label => {
    const info = label.payment;
    const linked = info.source ? key(info.source) === id : info.candidates.some(c => key(c.reference) === id);
    const protectedLabel = label.manual || ctx.failed.has(key(label.primary)) || label.related || label.savings;
    const timing = delta(tx, label.primary, 60);
    // Phase 5 groups by clock minute. A label across the minute boundary
    // may still corroborate this transaction, but never reassign a reserved one.
    if (!linked && info.reason !== 'no_candidate') return [];
    if (!timing || label.primary.amount !== tx.amount) return [];
    return [{ reference: reference(label), status: info.status, reason: info.reason, phase5_candidate: linked,
      protected: Boolean(protectedLabel), expense: label.primary.transaction_type === '지출',
      ...timing, ...paymentEvidence(tx, label.primary), currency_match: equal(label.primary.currency, tx.currency) }];
  });
}

// Promotion deposits also include lottery prizes. Require both fields.
function isCashback(source, row) {
  if (text(row.description) !== '카드 캐시백') return false;
  const type = text(row.transaction_type);
  return (source === 'toss' && type === '프로모션입금') || (source === 'banksalad' && type === '수입');
}

function inspect(tx, row, timing, ctx) {
  const p = row.primary;
  const conflicts = [], blockers = [];
  const card = tx.evidence.includes('card_body');
  const balance = card ? equal(tx.displayed_balance, p.balance) : null;
  const payment = tx.type === 'payment';
  const evidence = payment ? paymentEvidence(tx, p) : { merchant_match: null, route_match: null };
  const labels = auxiliary(tx, row, ctx);
  const account = p.account_id == null || !tx.institution || ctx.accounts.size !== 1
    ? null : ctx.accounts.has(p.account_id);
  const currency = equal(tx.currency, p.currency ?? (p.source === 'toss' ? 'KRW' : null));
  const peer = row.counterpart && ctx.peer.get(row.counterpart);
  const peerCurrency = equal(peer?.currency, tx.currency);
  if (peerCurrency === false) conflicts.push('counterpart_currency_mismatch');
  if (peer && ctx.cutoff && ctx.cutoff.startsWith(peer.occurred_kst) && peer.occurred_kst.length < 19)
    blockers.push('uncertain_counterpart_time');
  const partyName = tx.type === 'charge' ? value => text(value)?.replace(/\s+/gu, '') : text;
  const party = equal(partyName(tx.counterparty), partyName(p.description));
  const creditText = [p.transaction_type, p.description].join(' ');
  const cashback = isCashback(p.source, p);
  const method = card && p.source === 'toss' ? p.transaction_type.trim() === '체크카드결제' : null;
  if (row.bank_type === '이체' && payment) conflicts.push('transfer_type');
  if (account === false) conflicts.push('account_mismatch');
  if (account == null || row.economic_type !== 'money') blockers.push('account_unknown');
  if (currency === false) conflicts.push('currency_mismatch');
  if (currency == null) blockers.push('currency_unknown');
  if (timing.delta_seconds == null) blockers.push('minute_precision');
  else if (Math.abs(timing.delta_seconds) > 5) blockers.push('outside_auto_window');
  if (ctx.excluded.has(p.account_id) || row.classification === 'excluded' || row.reason === 'excluded_counterparty')
    conflicts.push('excluded');
  if (row.match_review_reason || (row.status === 'review' && row.review_reason !== 'unmapped'))
    conflicts.push('phase2_review');
  if (row.payment?.role === 'source' && !tx.payment_route) conflicts.push('existing_payment');
  if (row.related || row.relation_candidates || row.savings || /conflict/.test(row.reason))
    conflicts.push('protected_relation');
  if (ctx.failed.has(key(p)) || (row.counterpart && ctx.failed.has(key(row.counterpart))) ||
      (row.manual && !(payment && row.manual.classification === 'expense')))
    conflicts.push('manual_conflict');
  if (balance === false) conflicts.push('balance_mismatch');
  if (evidence.route_match === false || labels.some(l => l.route_match === false)) conflicts.push('route_mismatch');
  if (labels.length > 1 || labels.some(l => l.currency_match !== true || l.protected ||
      (l.status !== 'confirmed' && !['insufficient_evidence', 'no_candidate'].includes(l.reason)))) conflicts.push('auxiliary_conflict');
  if (payment && (evidence.merchant_match === false || labels.some(l => l.merchant_match === false)))
    conflicts.push('merchant_mismatch');
  if (tx.payment_route && (p.source !== 'toss' || !/출금|결제/.test(p.transaction_type))) blockers.push('withdrawal_type_missing');
  if (payment && /충전|송금|저축|적금|환불|취소/.test(p.description)) conflicts.push('payment_type_conflict');
  if (card) {
    if (method === false) conflicts.push('method_mismatch');
    if (method == null) blockers.push('card_method_unknown');
    if (balance !== true && !evidence.merchant_match) blockers.push('card_evidence_missing');
  } else if (tx.payment_route) {
    if (p.transaction_type === '체크카드결제') conflicts.push('method_mismatch');
    if (!evidence.merchant_match && !evidence.route_match &&
        !labels.some(l => l.merchant_match && l.route_match && l.delta_seconds != null && Math.abs(l.delta_seconds) <= 5))
      blockers.push('route_or_merchant_missing');
  } else if (tx.type === 'cashback') {
    if (!cashback) blockers.push('cashback_type_missing');
    if (peer && !isCashback(row.counterpart.source, peer))
      conflicts.push('counterpart_cashback_mismatch');
    if (/취소|환수|예정|반환/.test(creditText)) conflicts.push('credit_type_conflict');
    if (!attached(tx)) blockers.push('independent_cashback');
  } else if (tx.counterparty) {
    if (party === false) conflicts.push('counterparty_mismatch');
    if (!party) blockers.push('counterparty_missing');
    if (tx.type === 'charge' && (row.bank_type === '지출' || labels.some(l => l.expense))) conflicts.push('wallet_expense_conflict');
    if (p.source !== 'toss' || !p.transaction_type.includes(tx.amount < 0 ? '출금' : '입금'))
      blockers.push('direction_type_unknown');
  } else blockers.push('type_evidence_missing');
  return {
    target_key: decisions.targetKey(p), reference: reference(row), counterpart: row.counterpart ?? null, match_status: row.status,
    match_stage: row.stage ?? null, match_reason: row.match_review_reason ?? row.review_reason ?? null,
    related: row.related ?? null, relation_candidates: row.relation_candidates ?? [],
    manual_id: row.manual?.id ?? null, savings_status: row.savings?.status ?? null,
    payment_status: row.payment?.status ?? null, auxiliary: labels,
    counterpart_currency_match: peerCurrency, ...timing, amount_match: true, account_match: account, currency_match: currency,
    balance_match: balance, method_match: method, counterparty_match: party,
    cashback_type: cashback, ...evidence, conflicts, blockers,
  };
}

function checkCredit(tx, c, parentRef, ctx, { automatic = false } = {}) {
  if (!parentRef) {
    c.blockers.push('payment_unconfirmed');
    return;
  }
  const payment = ctx.rows.get(key(parentRef)).primary;
  const credit = ctx.rows.get(key(c.reference)).primary;
  c.payment_reference = parentRef;
  if (payment.account_id !== credit.account_id) c.conflicts.push('different_account');
  // Automatic matching keeps imprecise credits as suggestions. Manual checks
  // compare the source intervals, independent of the notification time delta.
  if (automatic && c.delta_seconds == null) return;
  if (earlier(credit.occurred_kst, payment.occurred_kst)) c.conflicts.push('credit_before_payment');
  const other = ctx.bankRows.some(({ primary: p }) =>
    p !== payment && p !== credit && p.account_id === payment.account_id &&
    !earlier(p.occurred_kst, payment.occurred_kst) && !earlier(credit.occurred_kst, p.occurred_kst));
  if (other) c.blockers.push('intervening_transaction');
  else if (credit.balance != null && (payment.balance ?? tx.displayed_balance) + credit.amount !== credit.balance)
    c.conflicts.push('credit_balance_mismatch');
}

function status(plan) {
  if (plan?.failed || (plan?.occupied && !plan.candidates.length)) return 'conflict';
  if (!plan?.candidates.length) return 'pending';
  if (plan.manual) {
    const c = plan.candidates[0];
    if (c.conflicts.some(r => r !== 'merchant_mismatch') || c.blockers.includes('payment_unconfirmed'))
      return 'conflict';
    return 'confirmed';
  }
  const [c] = plan.candidates;
  if (plan.candidates.length > 1 || c.conflicts.length) return 'conflict';
  if (c.blockers.some(b => ['account_unknown', 'currency_unknown', 'cashback_type_missing'].includes(b))) return 'pending';
  return c.blockers.length ? 'suggested' : 'confirmed';
}

function markClaims(plans) {
  const claims = new Map();
  for (const plan of plans) {
    for (const c of plan.candidates) {
      if (plan.candidates.length > 1 && !c.conflicts.includes('multiple_candidates')) c.conflicts.push('multiple_candidates');
      for (const ref of [c.reference, ...c.auxiliary.map(a => a.reference)]) {
        const id = key(ref);
        if (!claims.has(id)) claims.set(id, []);
        claims.get(id).push(c);
      }
    }
  }
  for (const group of claims.values()) {
    if (group.length > 1) for (const c of group) {
      if (!c.conflicts.includes('shared_source')) c.conflicts.push('shared_source');
    }
  }
}

function resolve(plans, ctx) {
  // Resolve primary claims simultaneously. Transit rewards cannot displace
  // independently verified credits belonging to a confirmed card payment.
  const payments = new Map(plans.filter(p => p.tx.type === 'payment').map(p => [p.tx.notification_id, p]));
  markClaims(plans.filter(p => !p.transit));
  const reserved = new Set();
  for (const plan of plans.filter(p => attached(p.tx))) {
    const parent = payments.get(plan.tx.notification_id);
    const parentRef = status(parent) === 'confirmed' ? parent.candidates[0].reference : null;
    for (const c of plan.candidates) {
      checkCredit(plan.tx, c, parentRef, ctx, { automatic: !plan.manual });
    }
    if (status(plan) === 'confirmed') reserved.add(key(plan.candidates[0].reference));
  }
  for (const plan of plans.filter(p => p.transit)) {
    plan.candidates = plan.candidates.filter(c => !reserved.has(key(c.reference)));
  }
  markClaims(plans.filter(p => p.tx.amount > 0));
}

function result(plan) {
  const { tx, candidates, coverage } = plan;
  const reconciliation_status = status(plan);
  const remaining = tx.review_reasons.filter(r =>
    !(r === 'cashback_credit_unknown' && reconciliation_status === 'confirmed'));
  const reasons = candidates.length ? [...new Set(candidates.flatMap(c => [...c.conflicts, ...c.blockers]))]
    : [coverage === 'covered' ? 'no_candidate' : coverage];
  if (plan.occupied) reasons.push('manual_owner');
  if (plan.rejected?.size && !candidates.length) reasons.push('rejected');
  if (plan.manual && reconciliation_status !== 'confirmed') plan.manual.reason = 'credit_relation_conflict';
  const manual = plan.manual && !plan.manual.reason;
  if (manual) reasons.splice(0, reasons.length, 'manual_' + plan.manual.kind);
  for (const d of plan.decisions || []) if (d.reason) reasons.push(d.reason);
  return {
    confirmation_source: reconciliation_status === 'confirmed' ? (manual ? 'manual' : 'automatic') : null,
    transaction_id: tx.id, notification_id: tx.notification_id, type: tx.type, amount: tx.amount,
    notification_at: tx.notification_at, coverage, reconciliation_status, candidates,
    reasons: reasons.length ? reasons : ['unique_verified_evidence'],
    review_status: tx.review_status, review_reasons: tx.review_reasons,
    post_review_status: reviewStatus(remaining), post_review_reasons: remaining,
  };
}

function summarize(transactions) {
  const counts = () => ({ total: 0, confirmed: 0, suggested: 0, pending: 0, conflict: 0 });
  const summary = counts(), by_type = {};
  for (const tx of transactions) {
    const type = by_type[tx.type] ??= counts();
    for (const item of [summary, type]) {
      item.total++;
      item[tx.reconciliation_status]++;
    }
  }
  return { summary, by_type };
}

function reconciliationView(db, month, { cutoff, now = Date.now(), routes = [], asOfNow = false, global = false } = {}) {
  if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new TypeError('YYYY-MM');
  if (cutoff !== undefined && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(cutoff) ||
      !Number.isFinite(instant(cutoff)) || kst(instant(cutoff)) !== cutoff)) throw new TypeError('KST cutoff');
  // Bank rows use KST seconds. Notification availability and revisions retain milliseconds.
  const cutoffMs = asOfNow ? now : (cutoff ? instant(cutoff) : null);
  const start = instant(month + '-01T00:00:00');
  const previous = kst(start - 1).slice(0, 7);
  const next = month === '9999-12' ? null : kst(start + 32 * 86400000).slice(0, 7);
  return db.transaction(() => {
    const months = [previous, month, next].filter(m => /^(?!0000)\d{4}-/.test(m));
    const active = decisions.current(db, cutoffMs);
    const across = global || active.length > 0;
    const last = across ? db.prepare('SELECT max(month) FROM ledger_month_sources').pluck().get() : null;
    const through = last > months.at(-1) ? last : months.at(-1);
    const periods = periodsAt(db, through, cutoff, routes, cutoffMs ?? undefined).filter(p => across || months.includes(p.month));
    const selected = periods.flatMap(p => p.selected.filter(s => s.source === 'toss'));
    const rows = periods.flatMap(p => p.rows);
    const failed = periods.flatMap(p => (p.decisions || []).filter(d => d.status === 'review')
      .flatMap(d => [d.current_target, d.current_partner, d.target.ref, d.partner?.ref, ...d.candidates].filter(Boolean)));
    const ctx = {
      cutoff,
      peer: db.prepare('SELECT currency, occurred_kst, transaction_type, description FROM ledger_source_rows WHERE import_id=@import_id AND sheet=@sheet AND row_number=@row_number'),
      accounts: new Set(db.prepare("SELECT account_id FROM ledger_account_aliases WHERE source='toss' AND method='account'").pluck().all()),
      excluded: new Set(db.prepare('SELECT id FROM ledger_accounts WHERE included=0').pluck().all()),
      failed: new Set(failed.map(key)), labels: rows.filter(r => r.payment?.role === 'auxiliary'),
      rows: new Map(rows.filter(r => r.payment?.role !== 'auxiliary').map(r => [key(r.primary), r])),
    };
    ctx.bankRows = [...ctx.rows.values()];
    const byAmount = new Map();
    for (const row of ctx.bankRows) {
      const amount = row.primary.amount;
      if (!byAmount.has(amount)) byAmount.set(amount, []);
      byAmount.get(amount).push(row);
    }
    const transitBody = db.prepare("SELECT json_extract(payload,'$.body') FROM ledger_notifications WHERE id=?").pluck();
    const plans = [];
    ctx.inspect = (tx, row) => inspect(tx, row, delta(tx, row.primary, Infinity) || { delta_seconds: null }, ctx);
    const data = readMonth(db, month, now, cutoffMs, across ? null : months);
    const unparsed = data.reviews.filter(r => !r.transaction_id);
    for (const tx of data.transactions) {
      const day = kst(Date.parse(tx.notification_at)).slice(0, 10);
      const period = day.slice(0, 7);
      const files = selected.filter(s => s.month === period);
      const coverage = !files.length ? 'missing_source' : files.some(s => s.start <= day && s.end >= day)
        ? 'covered' : 'outside_partial_period';
      const transit = tx.type === 'cashback' && !attached(tx) && /대중교통\s*이용/.test(transitBody.get(tx.notification_id));
      const candidates = [];
      for (const row of byAmount.get(tx.amount) || []) {
        const p = row.primary;
        if (!tx.amount || (cutoff && cutoff.startsWith(p.occurred_kst) && p.occurred_kst !== cutoff)) continue;
        const timing = delta(tx, p, transit ? 900 : 60);
        if (timing) candidates.push(inspect(tx, row, timing, ctx));
      }
      plans.push({ period, tx, transit, coverage, candidates });
    }
    const automatic = active.length ? structuredClone(plans) : plans;
    resolve(automatic, ctx);
    const originalOwners = decisions.owners(automatic, status);
    if (active.length) {
      plans.forEach((plan, i) => { plan.automatic = result(automatic[i]); });
      decisions.apply(db, active, periods, plans, ctx, originalOwners);
      resolve(plans, ctx);
    }
    const entries = plans.map(plan => {
      const match = result(plan);
      if (plan.automatic && (plan.decisions || plan.occupied ||
          match.reconciliation_status !== plan.automatic.reconciliation_status)) match.automatic = plan.automatic;
      return { month: plan.period, tx: plan.tx, match };
    });
    for (const d of active) d.status = d.reason ? 'review' : 'applied';
    plans.forEach((plan, i) => {
      if (plan.decisions) entries[i].match.decisions = plan.decisions.map(decisions.summary);
    });
    return { periods, unparsed, entries, active, ctx, originalOwners, occupied: decisions.owners(plans, status) };
  })();
}

function reconcile(db, month, options) {
  const { entries } = reconciliationView(db, month, options);
  const transactions = entries.filter(e => e.month === month).map(e => e.match);
  return { month, ...summarize(transactions), transactions };
}

// Sheet names are user-controlled. Keep references distinct within each import.
function maskSheets(data) {
  const sheets = new Map();
  return JSON.parse(JSON.stringify(data, function (name, value) {
    if (name !== 'sheet') return value;
    if (!sheets.has(this.import_id)) sheets.set(this.import_id, new Map());
    const names = sheets.get(this.import_id);
    if (!names.has(value)) names.set(value, names.size + 1);
    return names.get(value);
  }));
}

function output(db, month) {
  return maskSheets(reconcile(db, month));
}

module.exports = { reconcile, output, checkCredit, reconciliationView, periodsAt, maskSheets, kst };
