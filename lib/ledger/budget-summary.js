'use strict';

const { list, monthKey } = require('./budgets');
const { spending } = require('./notifications/combined-spending');

function metrics(setting, net_expense) {
  const amount = setting?.amount ?? null;
  const remaining = amount === null ? null : amount - net_expense;
  if (remaining !== null && !Number.isSafeInteger(remaining)) throw new RangeError('예산 계산 범위 초과');
  return { amount, setting: setting ?? null, net_expense, remaining,
    over_budget: remaining === null ? null : Math.max(0, -remaining),
    usage_percent: amount > 0 ? net_expense / amount * 100 : null };
}

function summary(db, month, { now = Date.now(), cutoff, routes = [] } = {}) {
  monthKey(month);
  return db.transaction(() => {
    const settings = new Map(list(db, month, { now, cutoff }).map(s => [s.category, s]));
    const total = settings.get(null);
    settings.delete(null);
    const view = spending(db, month, { now, cutoff, routes });
    const overall = metrics(total, view.summary.net_expense);
    const expenses = new Map(view.summary.by_category.map(c => [c.category, c.net_expense]));
    const categories = Array.from(new Set([...settings.keys(), ...expenses.keys()]), category =>
      ({ category, ...metrics(settings.get(category), expenses.get(category) ?? 0) }));
    const allocated = categories.reduce((sum, c) => sum + (c.amount ?? 0), 0);
    const difference = total ? total.amount - allocated : null;
    if (total && !Number.isSafeInteger(difference)) throw new RangeError('예산 배정 범위 초과');
    const current = view.cutoff.slice(0, 7);
    const last = new Date(month + '-01T00:00:00Z');
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    const days = month < current ? 0 : last.getUTCDate() -
      (month === current ? Number(view.cutoff.slice(8, 10)) - 1 : 0);
    return { month, cutoff: view.cutoff, ...overall, categories, allocated, allocation_difference: difference,
      unallocated: total ? Math.max(0, difference) : null,
      overallocated: total ? Math.max(0, -difference) : null,
      remaining_days: days, daily_available: days && total ? Math.floor(Math.max(0, overall.remaining) / days) : null,
      recurring_expense_forecast: null };
  })();
}

module.exports = { summary };
