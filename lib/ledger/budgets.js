'use strict';

const { kst } = require('./notifications/reconcile');
const { monthKey } = require('./months');
const { budgetPlans } = require('./goals');

function check(ok) {
  if (!ok) throw new TypeError('예산 입력 또는 배정 한도를 확인해 줘.');
}

function history(db, { now = Date.now(), cutoff } = {}) {
  let limit = now;
  if (cutoff !== undefined) {
    limit = Date.parse(cutoff + '+09:00');
    check(Number.isFinite(limit) && kst(limit) === cutoff);
  }
  return db.prepare('SELECT * FROM ledger_budget_events WHERE recorded_at <= ? ORDER BY recorded_at, id').all(limit);
}

function won(n) {
  check(Number.isSafeInteger(n) && n >= 0);
  return n;
}

function label(s) {
  check(typeof s === 'string' && s.trim().length > 0);
  return s;
}

// Replay in registration order within each effective month. Later effective
// defaults take precedence even when an older month was edited afterwards.
function resolve(events, month) {
  monthKey(month);
  const defaults = new Map(), overrides = new Map(), moves = new Map();
  for (const e of events) {
    if (e.month > month) continue;
    if (e.scope === 'default') {
      if ((defaults.get(e.category)?.month ?? '') <= e.month) defaults.set(e.category, e);
    } else if (e.month === month) {
      if (e.scope === 'override') overrides.set(e.category, e);
      else {
        for (const [name, delta] of [[e.category, -e.amount], [e.destination, e.amount]]) {
          const move = moves.get(name) || { delta: 0, ids: [] };
          move.delta += delta;
          move.ids.push(e.id);
          moves.set(name, move);
        }
      }
    }
  }
  const result = new Map();
  for (const name of new Set([...defaults.keys(), ...overrides.keys(), ...moves.keys()])) {
    const override = overrides.get(name);
    const e = override?.action === 'set' ? override : defaults.get(name);
    const setting = e?.action === 'set' ? e : null;
    const move = moves.get(name);
    if (!setting && !move) continue;
    const base = setting?.mode === 'calculated' ? setting.expected_income - setting.savings_goal
      : setting?.amount ?? 0;
    const amount = base + (move?.delta ?? 0);
    if (name !== null) won(amount);
    result.set(name, { category: name, amount, source: setting?.scope ?? 'transfer',
      mode: setting?.mode ?? 'manual', effective_month: setting?.month ?? month,
      event_id: setting?.id ?? null, expected_income: setting?.expected_income ?? null,
      savings_goal: setting?.savings_goal ?? null, transfer_ids: move?.ids ?? [] });
  }
  return result;
}

function write(db, action, data, options = {}) {
  return db.transaction(() => {
    const { now = Date.now() } = options;
    check(Number.isSafeInteger(now));
    check(data && typeof data === 'object' && !Array.isArray(data));
    const month = monthKey(data.month);
    const events = history(db, { now });
    const row = { recorded_at: now, month, action, scope: null, category: null, mode: null,
      amount: null, expected_income: null, savings_goal: null, destination: null, request_id: null };
    const fields = (...names) => check(Object.keys(data).every(k => names.includes(k)));
    if (action === 'transfer') {
      fields('month', 'from', 'to', 'amount', 'request_id');
      row.category = label(data.from);
      row.destination = label(data.to);
      row.amount = won(data.amount);
      row.request_id = label(data.request_id);
      check(row.category !== row.destination && row.amount > 0);
      const prior = events.find(e => e.request_id === row.request_id);
      if (prior) {
        check(['month','category','destination','amount'].every(k => row[k] === prior[k]));
        return prior;
      }
    } else {
      check(['default','override'].includes(data.scope));
      row.scope = data.scope;
      if (data.category != null) row.category = label(data.category);
      const keys = ['scope','month','category'];
      if (action === 'set') {
        row.mode = data.mode;
        keys.push('mode');
        if (row.mode === 'manual') {
          keys.push('amount');
          row.amount = won(data.amount);
        } else {
          check(row.mode === 'calculated' && row.category === null);
          keys.push('expected_income','savings_goal');
          row.expected_income = won(data.expected_income);
          row.savings_goal = won(data.savings_goal);
        }
      } else check(action === 'cancel');
      fields(...keys);
      let prior;
      for (const e of events) {
        if (e.category !== row.category || e.scope !== row.scope) continue;
        if (e.month === month || (row.scope === 'default' && e.month < month &&
            (!prior || e.month >= prior.month))) prior = e;
      }
      if (prior && ['action','mode','amount','expected_income','savings_goal'].every(k => row[k] === prior[k])) return prior;
      if (!prior && action === 'cancel') return null;
    }
    const id = db.prepare(`INSERT INTO ledger_budget_events
      (recorded_at,month,action,scope,category,mode,amount,expected_income,savings_goal,destination,request_id)
      VALUES (@recorded_at,@month,@action,@scope,@category,@mode,@amount,@expected_income,@savings_goal,@destination,@request_id)`)
      .run(row).lastInsertRowid;
    const event = { id, ...row };
    events.push(event);
    // A retroactive edit must also leave subsequent monthly transfers funded.
    const affected = [month];
    if (row.scope === 'default') {
      for (const e of events) {
        if (e.month < month) continue;
        affected.push(e.month);
        // A one-month exception can hide an invalid recurring allocation.
        if (e.scope === 'override' && e.month < '9999-12') {
          const next = new Date(e.month + '-01T00:00:00Z');
          next.setUTCMonth(next.getUTCMonth() + 1);
          affected.push(next.toISOString().slice(0, 7));
        }
      }
    }
    for (const period of new Set(affected)) {
      let total = 0;
      const settings = resolve(events, period);
      for (const [name, budget] of settings) {
        if (name !== null) total = won(total + budget.amount);
      }
      check(Number.isSafeInteger((settings.get(null)?.amount ?? 0) - total));
    }
    return event;
  }).immediate();
}

function applySavings(setting, plans) {
  // The null asset key represents all net worth goals. An unknown plan
  // prevents a maximum for that group, even when other amounts are known.
  const maxima = new Map([[null, 0]]);
  const unknown = [];
  for (const { goal_id, asset_id, amount, reasons } of plans) {
    if (amount === null) unknown.push({ goal_id, reasons });
    else won(amount);
    const prior = maxima.has(asset_id) ? maxima.get(asset_id) : 0;
    maxima.set(asset_id, amount === null || prior === null ? null : Math.max(prior, amount));
  }
  const net_worth = maxima.get(null);
  maxima.delete(null);
  const assets = Array.from(maxima, ([asset_id, amount]) => ({ asset_id, amount }));
  const managed_assets = assets.some(a => a.amount === null) ? null :
    assets.reduce((sum, a) => won(sum + a.amount), 0);
  const minimum = setting.savings_goal;
  const effective_savings = unknown.length ? null : Math.max(minimum, net_worth, managed_assets);
  return { ...setting, effective_savings,
    amount: effective_savings === null ? null : setting.expected_income - effective_savings,
    savings_basis: { minimum, net_worth, managed_assets, assets, plans, unknown } };
}

function list(db, month, { now = Date.now(), cutoff } = {}) {
  return db.transaction(() => {
    const options = { now, cutoff };
    const settings = resolve(history(db, options), month);
    const total = settings.get(null);
    if (total?.mode === 'calculated') {
      settings.set(null, applySavings(total, budgetPlans(db, month, options)));
    }
    return [...settings.values()];
  })();
}

module.exports = { write, history, list, monthKey };
