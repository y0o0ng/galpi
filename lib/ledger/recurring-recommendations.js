'use strict';

const { createHash } = require('node:crypto');
const { normalizeMerchant } = require('./notifications/categories');
const { spending } = require('./notifications/combined-spending');
const { kst } = require('./notifications/reconcile');
const { key } = require('./decision-identity');
const { history, resolve } = require('./recurring-expenses');
const { evaluate, average } = require('./recurring-payments');

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function merchantName(raw) {
  const name = normalizeMerchant(raw);
  const compact = name?.replace(/\s|\(주\)/g, '').replace(/결제$/, '');
  if (!compact || !/\p{L}/u.test(compact)) return null;
  if (/^(?:토스(?:페이|뱅크|원클릭|페이먼츠)?|카카오(?:페이)?|네이버(?:페이)?|(?:NHN)?KCP|KICC|TOSS|PG|KG이니시스)$/i.test(compact) ||
      /^(?:간편|체크카드|카드|자동이체|출금|기타|미확인)$/.test(compact)) return null;
  // Only whole processing labels, never a substring of a merchant name.
  const label = name.replace(/[\s_·():-]/gu, '');
  if (label === '체크카드복권당첨취소') return null;
  if (/^(?:체크카드|신용카드|카드)?(?:결제|승인|매입|출금|캐시백|할인|혜택|적립|정산|포인트|금액|대금|부분|환불)*(?:취소|환수|정산조정)(?:관련|정산|처리|출금|금액|조정|대금|환수|분)*$/.test(label)) return null;
  return name;
}

function decisions(db, { now = Date.now(), cutoff } = {}) {
  const limit = cutoff === undefined ? now : Date.parse(cutoff + '+09:00');
  if (!Number.isFinite(limit) || (cutoff !== undefined && kst(limit) !== cutoff)) throw new TypeError();
  return db.prepare('SELECT * FROM ledger_recurring_decisions WHERE recorded_at<=? ORDER BY recorded_at,id').all(limit);
}

function dismissed(db, options) {
  const active = new Map();
  for (const e of decisions(db, options)) {
    if (e.action === 'reject') active.set(e.recommendation_id, e);
    if (e.action === 'restore') active.delete(e.recommendation_id);
  }
  return [...active.values()];
}

function groupsFor(db, months, events, options) {
  const groups = new Map();
  for (const month of months) {
    const view = spending(db, month, options);
    const { pool, items } = evaluate(db, events, month, options, view, true);
    const reserved = new Set(items.filter(i => i.link_id || i.status === 'paid').flatMap(i => i.candidates));
    const disputed = new Set(view.notifications.filter(n => ['suggested','conflict'].includes(n.reconciliation_status))
      .flatMap(n => n.candidates.map(c => key(c.reference))));
    const counts = new Map();
    for (const p of pool) {
      if (!p.row || !p.account) continue;
      const merchant = merchantName(p.description);
      if (!merchant) continue;
      const id = JSON.stringify([p.account, merchant]);
      // Exclusions must not turn a multi-charge month into variable evidence.
      counts.set(id, (counts.get(id) ?? 0) + 1);
      if (p.blocked || p.owner || reserved.has(p.target_key) ||
          p.row.classification !== 'expense' || p.row.status === 'review' || /conflict/.test(p.row.reason) ||
          disputed.has(key(p.row.primary)) || !Number.isSafeInteger(p.amount)) continue;
      if (!groups.has(id)) groups.set(id, new Map(months.map(m => [m, []])));
      groups.get(id).get(month).push({ month, merchant, account_id: p.account, amount: p.amount,
        day: Number(p.date.slice(8, 10)), description: p.description, category: p.category, target_key: p.target_key });
    }
    for (const [id, count] of counts) {
      for (const row of groups.get(id)?.get(month) ?? []) row.unique_in_month = count === 1;
    }
  }
  return groups;
}

function suggestedDays(rows, lastDays) {
  if (rows.every(p => p.day === lastDays.get(p.month))) return [31];
  const days = rows.map(p => p.day).sort((a, b) => a - b);
  const counts = new Map();
  for (const day of days) counts.set(day, (counts.get(day) ?? 0) + 1);
  const peak = Math.max(...counts.values());
  const modes = days.filter((d, i) => counts.get(d) === peak && d !== days[i - 1]);
  const mid = Math.floor(days.length / 2);
  const median = (days[mid] + days[Math.floor((days.length - 1) / 2)]) / 2;
  const nearest = Math.min(...modes.map(day => Math.abs(day - median)));
  return modes.filter(day => Math.abs(day - median) === nearest);
}

// Test every possible common due day. Never move the window from one charge
// to the next. A shorter prefix of the same series is not a separate plan.
function patterns(group, lastDays) {
  const months = [...group.values()];
  const found = new Map();
  const ambiguous = new Set();
  const collisions = new Map();
  function scan(kind, amount) {
    for (let due = 1; due <= 31; due++) {
      const rows = [];
      for (const month of months) {
        if (kind === 'variable' && (month.length !== 1 || !month[0].unique_in_month)) break;
        const matches = month.filter(p => (amount === null || p.amount === amount) &&
          Math.abs(p.day - Math.min(due, lastDays.get(p.month))) <= 5);
        if (matches.length !== 1) {
          if (matches.length > 1 && rows.length < 2) {
            const adjacent = rows.length ? rows : months[1]?.filter(p => p.amount === amount &&
              Math.abs(p.day - Math.min(due, lastDays.get(p.month))) <= 5);
            if (adjacent?.length) {
              const candidates = [...adjacent, ...matches];
              for (const p of candidates) ambiguous.add(p.target_key);
              const id = candidates.map(p => p.target_key).sort().join('/');
              collisions.set(id, candidates);
            }
          }
          break;
        }
        rows.push(matches[0]);
      }
      if (rows.length < (kind === 'fixed' ? 2 : 3)) continue;
      const id = rows.map(r => r.target_key).join('/');
      if (!found.has(id)) found.set(id, { kind, rows, days: [] });
      found.get(id).days.push(due);
    }
  }
  for (const amount of new Set(months[0].map(p => p.amount))) scan('fixed', amount);
  scan('variable', null);
  const all = [...found.values()];
  const series = all.filter(a => !all.some(b => b.kind === a.kind && b.rows.length > a.rows.length &&
    a.rows.every((p, i) => p === b.rows[i])));
  const proposals = [];
  for (const { kind, rows, days } of series) {
    const latest = rows[0];
    const { account_id, merchant, category } = latest;
    const amount = kind === 'fixed' ? latest.amount : average(rows.slice(0, 3).map(p => p.amount));
    const other = series.some(s => s.rows !== rows && s.rows.some(p => rows.includes(p)));
    const short = kind === 'fixed' && rows.length < 3 && rows.some(p => !p.unique_in_month);
    const reason = other ? 'shared_transaction' : rows.some(p => ambiguous.has(p.target_key)) ? 'ambiguous_month'
      : short ? 'multiple_payments_need_three_months' : null;
    // Preserve the original search anchor in the recommendation fingerprint.
    const observed = rows.map(p => p.day === lastDays.get(p.month) ? 31 : p.day).sort((a,b) => a-b);
    const median = observed[Math.floor(observed.length / 2)];
    const search_day = days.includes(median) ? median : days[Math.floor(days.length / 2)];
    const due_day_choices = suggestedDays(rows, lastDays);
    const due_day = due_day_choices.length === 1 ? due_day_choices[0] : null;
    proposals.push({ recommendation_id: digest([kind, rows, search_day]), search_day, due_day_choices, kind, merchant, account_id, category,
      pattern_key: digest([account_id, merchant, kind, kind === 'fixed' ? amount : null]),
      first_day: days[0], last_day: days.at(-1), due_day, expected_amount: amount,
      first_month: rows.at(-1).month, latest_month: latest.month, months: rows.length,
      payments: rows, reason, evidence: ['same_account','normalized_merchant','consecutive_months','common_due_day',
        kind === 'fixed' ? 'equal_amount' : 'one_per_month'] });
  }
  for (const candidates of collisions.values()) {
    if (proposals.some(p => p.payments.some(r => candidates.includes(r)))) continue;
    const { merchant, account_id, amount } = candidates[0];
    proposals.push({ kind: 'fixed', merchant, account_id, expected_amount: amount,
      reason: 'ambiguous_month', payments: candidates, recommendation_id: digest(['held', candidates]) });
  }
  return proposals;
}

function definitionOverlap(existing, pattern, lastDays) {
  let reason = null;
  for (const e of existing) {
    if (e.account_id !== null && e.account_id !== pattern.account_id) continue;
    if (merchantName(e.rule?.description) !== pattern.merchant) continue;
    if (e.kind === 'fixed' && e.amount !== pattern.expected_amount) continue;
    const matching = pattern.payments.filter(r =>
      Math.abs(r.day - Math.min(e.due_day, lastDays.get(r.month))) <= 5);
    if (matching.length === pattern.payments.length) return 'duplicate';
    if (e.kind === 'variable' && matching.length) reason = 'variable_date_overlap';
  }
  return reason;
}

function analyze(db, { now = Date.now(), cutoff, routes = [] } = {}) {
  return db.transaction(() => {
    const options = { now, cutoff, routes };
    const events = history(db, options);
    const current = (cutoff ?? kst(now)).slice(0, 7);
    const date = new Date(current + '-01T00:00:00Z');
    const lastDays = new Map();
    for (let i = 0; i < 6; i++) {
      date.setUTCDate(0);
      if (date.getUTCFullYear() < 1) break;
      lastDays.set(date.toISOString().slice(0, 7), date.getUTCDate());
    }
    const months = [...lastDays.keys()];
    const existing = resolve(events, current);
    const hidden = dismissed(db, options);
    const approved = decisions(db, options).filter(d => d.action === 'approve' &&
      existing.some(e => e.recurring_id === d.recurring_id));
    const suppressed = [...hidden, ...approved];
    const recommendations = [], held = [];
    for (const group of groupsFor(db, months, events, options).values()) {
      for (const p of patterns(group, lastDays)) {
        const overlap = definitionOverlap(existing, p, lastDays);
        if (overlap === 'duplicate') continue;
        if (overlap && !p.reason) p.reason = overlap;
        if (suppressed.some(d => d.pattern_key === p.pattern_key &&
            d.first_day <= p.last_day && p.first_day <= d.last_day)) continue;
        (p.reason ? held : recommendations).push(p);
      }
    }
    return { months, recommendations, held };
  })();
}

module.exports = { analyze, decisions, dismissed };
