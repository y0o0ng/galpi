'use strict';

const { list, monthKey } = require('./budgets');
const recurring = require('./recurring-payments');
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
    const { forecast } = recurring.summary(db, month, { now, cutoff, routes }, view);
    const available = overall.remaining !== null && forecast.amount !== null ? overall.remaining - forecast.amount : null;
    if (available !== null && !Number.isSafeInteger(available)) throw new RangeError('예산 계산 범위 초과');
    const expenses = new Map(view.summary.by_category.map(c => [c.category, c.net_expense]));
    const categories = Array.from(new Set([...settings.keys(), ...expenses.keys()]), category =>
      ({ category, ...metrics(settings.get(category), expenses.get(category) ?? 0) }));
    const allocated = categories.reduce((sum, c) => sum + (c.amount ?? 0), 0);
    const difference = overall.amount === null ? null : overall.amount - allocated;
    if (difference !== null && !Number.isSafeInteger(difference)) throw new RangeError('예산 배정 범위 초과');
    const current = view.cutoff.slice(0, 7);
    const last = new Date(month + '-01T00:00:00Z');
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    const days = month < current ? 0 : last.getUTCDate() -
      (month === current ? Number(view.cutoff.slice(8, 10)) - 1 : 0);
    return { month, cutoff: view.cutoff, ...overall, categories, allocated, allocation_difference: difference,
      unallocated: difference === null ? null : Math.max(0, difference),
      overallocated: difference === null ? null : Math.max(0, -difference),
      remaining_days: days, daily_available: days && available !== null ? Math.floor(Math.max(0, available) / days) : null,
      recurring_expense_forecast: forecast.amount, recurring: forecast, available_after_recurring: available };
  })();
}

module.exports = { summary };
