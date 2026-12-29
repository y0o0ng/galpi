'use strict';

const { monthKey } = require('./budgets');
const { kst } = require('./notifications/reconcile');

function check(ok) {
  if (!ok) throw new TypeError('정기지출 입력을 확인해 줘.');
}

function history(db, { now = Date.now(), cutoff } = {}) {
  let limit = now;
  if (cutoff !== undefined) {
    limit = Date.parse(cutoff + '+09:00');
    check(Number.isFinite(limit) && kst(limit) === cutoff);
  }
  return db.prepare('SELECT * FROM ledger_recurring_events WHERE recorded_at <= ? ORDER BY recorded_at,id')
    .all(limit).map(e => ({ ...e, data: JSON.parse(e.data) }));
}

function append(db, recurring_id, month, action, data, recorded_at) {
  const result = db.prepare(`INSERT INTO ledger_recurring_events(recurring_id,month,action,data,recorded_at)
    VALUES (?,?,?,?,?)`).run(recurring_id, month, action, JSON.stringify(data), recorded_at);
  return { id: result.lastInsertRowid, recurring_id, month, action, data, recorded_at };
}

function resolve(events, month) {
  monthKey(month);
  const definitions = new Map(), overrides = new Map(), skips = new Map(), links = new Map();
  for (const e of events) {
    const id = e.recurring_id;
    if (e.month > month) continue;
    if (e.action === 'set' || e.action === 'end') {
      if ((definitions.get(id)?.month ?? '') <= e.month) definitions.set(id, e);
    } else if (e.month === month) {
      if (e.action === 'override') overrides.set(id, e);
      else if (e.action === 'skip') skips.set(id, e.data.skipped);
      else if (e.action === 'link') links.set(id, e);
      else links.delete(id);
    }
  }
  const last = new Date(month + '-01T00:00:00Z');
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const items = [];
  for (const [id, e] of definitions) {
    if (e.action === 'end' || (e.data.end_month && month > e.data.end_month)) continue;
    const override = overrides.get(id);
    const day = Math.min(override?.data.due_day ?? e.data.due_day, last.getUTCDate());
    items.push({ ...e.data, recurring_id: id, definition_id: e.id, start_month: e.month,
      due_date: month + '-' + String(day).padStart(2, '0'), skipped: skips.get(id) ?? false,
      override_amount: override?.data.amount ?? null, link: links.get(id) ?? null });
  }
  return items;
}

const text = v => typeof v === 'string' && v.trim().length > 0;
const validDay = n => Number.isInteger(n) && n >= 1 && n <= 31;
const won = n => Number.isSafeInteger(n) && n >= 0;

function write(db, action, input, options = {}) {
  return db.transaction(() => {
    const { now = Date.now() } = options;
    check(input && typeof input === 'object' && !Array.isArray(input));
    const { month, recurring_id, amount = null, due_day = null } = input;
    monthKey(month);
    const events = history(db, { now });
    let id = recurring_id;
    if (id === undefined && action === 'set') {
      id = db.prepare('SELECT coalesce(max(recurring_id),0)+1 FROM ledger_recurring_events').pluck().get();
    } else {
      check(events.some(e => e.recurring_id === id && e.action === 'set' && e.month <= month));
    }
    const fields = (...keys) => check(Object.keys(input).every(k => ['month','recurring_id',...keys].includes(k)));
    let data;
    if (action === 'set') {
      fields('name','kind','category','amount','due_day','end_month','account_id','rule','memo');
      const { name, kind, category, end_month = null, account_id = null, rule = null, memo = '' } = input;
      check(text(name) && text(category) && typeof memo === 'string' && validDay(due_day));
      check(['fixed','variable'].includes(kind) && (won(amount) || (kind === 'variable' && amount === null)));
      check(end_month === null || monthKey(end_month) >= month);
      check(account_id === null || (Number.isSafeInteger(account_id) &&
        db.prepare('SELECT 1 FROM ledger_accounts WHERE id=?').get(account_id)));
      check(rule === null || (text(rule.description) && Object.keys(rule).length === 1));
      data = { name, kind, category, amount, due_day, end_month, account_id, rule, memo };
    } else if (action === 'end') {
      fields();
      data = {};
    } else {
      check(resolve(events, month).some(e => e.recurring_id === id));
      if (action === 'override') {
        fields('amount','due_day');
        check((amount === null || won(amount)) && (due_day === null || validDay(due_day)));
        data = { amount, due_day };
      } else {
        check(action === 'skip');
        fields('skipped');
        const { skipped = true } = input;
        check(typeof skipped === 'boolean');
        data = { skipped };
      }
    }
    const previous = events.findLast(e => e.recurring_id === id && e.month === month &&
      (['set','end'].includes(action) ? ['set','end'].includes(e.action) : e.action === action));
    if (previous?.action === action && JSON.stringify(previous.data) === JSON.stringify(data)) return previous;
    return append(db, id, month, action, data, now);
  }).immediate();
}

function list(db, month, options) {
  return resolve(history(db, options), month).map(({ link, ...item }) => ({ ...item, link_id: link?.id ?? null }));
}

module.exports = { history, list, resolve, append, write };
