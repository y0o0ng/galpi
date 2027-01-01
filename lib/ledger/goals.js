'use strict';

const { monthKey } = require('./months');
const { kst } = require('./notifications/reconcile');
const { asset } = require('./managed-assets');
const { observe, metrics, plan, progress } = require('./goal-progress');

function check(value) {
  if (!value) throw new TypeError('목표 설정과 적용 월을 확인해 줘.');
}

function clock({ now = Date.now(), cutoff } = {}) {
  const at = cutoff === undefined ? now : Date.parse(cutoff + '+09:00');
  check(Number.isSafeInteger(at) && (cutoff === undefined || kst(at) === cutoff));
  return { now, at: Math.min(now, at) };
}

function history(db, options) {
  return db.prepare('SELECT * FROM ledger_goal_events WHERE recorded_at<=? ORDER BY recorded_at,id')
    .all(clock(options).at).map(e => ({ ...e, data: JSON.parse(e.data) }));
}

function definition(db, input, previous) {
  const { name, type, asset_id = null, target_amount, deadline = null, mode = 'automatic',
    monthly_amount = null, include_in_budget = false, memo = '' } = { ...previous, ...input };
  check(typeof name === 'string' && name.trim() && typeof memo === 'string' && typeof include_in_budget === 'boolean');
  check(Number.isSafeInteger(target_amount) && target_amount > 0);
  check(type === 'net_worth' ? asset_id === null : type === 'managed_asset' && Number.isSafeInteger(asset_id));
  if (asset_id !== null) asset(db, asset_id);
  check(!previous || previous.type === type && previous.asset_id === asset_id);
  const start_month = previous?.start_month ?? monthKey(input.month);
  check(deadline === null || monthKey(deadline) >= start_month);
  const amount = input.mode === 'automatic' && input.monthly_amount === undefined ? null : monthly_amount;
  check(mode === 'automatic' ? amount === null :
    mode === 'manual' && Number.isSafeInteger(monthly_amount) && monthly_amount >= 0);
  return { name, type, asset_id, target_amount, start_month, deadline, mode, monthly_amount: amount, include_in_budget, memo };
}

function resolve(events, month) {
  const first = events[0];
  const effective = events.filter(e => e.month <= month);
  const version = effective.findLast(e => e.action === 'set') ?? first;
  const closed = effective.some(e => e.action === 'close');
  const goal = version.data.definition;
  return { ...goal, goal_id: first.goal_id, version_id: version.id, effective_month: version.month,
    closed, scheduled: goal.start_month > month, recorded_at: version.recorded_at };
}

function groups(events) {
  const result = new Map();
  for (const e of events) {
    if (!result.has(e.goal_id)) result.set(e.goal_id, []);
    result.get(e.goal_id).push(e);
  }
  return [...result.values()];
}

function monthClock(month, options) {
  const { now, at } = clock(options);
  const current = kst(at).slice(0, 7);
  monthKey(month);
  const end = new Date(month + '-01T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1);
  const asOf = month < current ? end.getTime() - 9 * 3600000 - 1 : at;
  return { now, current, asOf };
}

function list(db, month, options) {
  const { asOf } = monthClock(month, options);
  return groups(history(db, { now: asOf })).map(events => resolve(events, month));
}

function monthlyPlan(db, events, goal, month, at, now) {
  const version = events.find(e => e.id === goal.version_id);
  const anchor = version.data.plan_version ?? version.id;
  const records = events.filter(e => e.id >= anchor && e.data.plan?.month === month);
  // A later verified basis supersedes only an unavailable observation.
  const saved = records.find(e => e.data.plan.recommended_amount !== null) ?? records[0];
  if (saved) return { ...saved.data.plan, event_id: saved.id };
  const start = Date.parse(month + '-01T00:00:00+09:00');
  if (start > at || goal.scheduled || goal.closed) return null;
  const basis = Math.max(start, events.find(e => e.id === anchor).recorded_at);
  return { ...plan(goal, month, basis, observe(db, goal, basis, now)), event_id: null };
}

// Only the monthly plan is relevant to budgets. Never revalue a saved plan
// using the current balance or the live achievement indicator.
function budgetPlans(db, month, options) {
  const { now, current, asOf } = monthClock(month, options);
  const plans = [];
  for (const events of groups(history(db, { now: asOf }))) {
    const goal = resolve(events, month);
    if (!goal.include_in_budget || goal.closed || goal.scheduled || goal.start_month > current) continue;
    const monthly = monthlyPlan(db, events, goal, month, asOf, now);
    const amount = monthly?.recommended_amount ?? null;
    const reasons = [];
    if (!monthly) reasons.push('plan_not_available');
    else if (amount === null) {
      if (monthly.remaining_months === null) reasons.push('missing_deadline');
      if (monthly.remaining_months === 0) reasons.push('deadline_passed');
      reasons.push(...monthly.observation.reasons);
    }
    plans.push({ goal_id: goal.goal_id, version_id: goal.version_id, type: goal.type,
      asset_id: goal.asset_id, plan_event_id: monthly?.event_id ?? null,
      basis_at: monthly?.basis_at ?? null, amount, reasons });
  }
  return plans;
}

function summary(db, month, options = {}) {
  const { now, current, asOf } = monthClock(month, options);
  return db.transaction(() => {
    const items = groups(history(db, { now: asOf })).map(events => {
      const goal = resolve(events, month);
      const scheduled = goal.scheduled || goal.start_month > current;
      const saved = events.findLast(e => e.recorded_at === asOf && e.data.observation);
      const observation = saved && asOf < now ? saved.data.observation : observe(db, goal, asOf, now);
      const monthly = scheduled || goal.closed ? null : monthlyPlan(db, events, goal, month, asOf, now);
      const achieved_at = events.filter(e => e.data.achieved || e.data.previous_achieved_version)
        .map(e => e.recorded_at);
      return progress({ ...goal, scheduled, achieved_at }, observation, monthly, month);
    });
    return { month, as_of: asOf, items };
  })();
}

function write(db, action, input, options = {}) {
  return db.transaction(() => {
    // Sample after acquiring the write lock, including when another worker ran first.
    const { now = (options.clock ?? Date.now)() } = options;
    const { goal_id, month = kst(now).slice(0, 7) } = input;
    const current = kst(now).slice(0, 7);
    monthKey(month);
    check(['set','close','checkpoint'].includes(action));
    const allowed = ['goal_id','month'];
    if (action === 'set') allowed.push('name','type','asset_id','target_amount','deadline','mode',
      'monthly_amount','include_in_budget','memo');
    check(Object.keys(input).every(k => allowed.includes(k)));
    const all = action === 'checkpoint'
      ? db.prepare('SELECT * FROM ledger_goal_events WHERE goal_id=? AND recorded_at<=? ORDER BY recorded_at,id')
        .all(goal_id, now).map(e => ({ ...e, data: JSON.parse(e.data) }))
      : history(db, { now });
    const events = all.filter(e => e.goal_id === goal_id);
    if (action === 'set' && goal_id === undefined) check(input.month !== undefined);
    check(events.length || (goal_id === undefined && action === 'set'));
    const prior = events.findLast(e => e.action === 'set');
    const closed = events.find(e => e.action === 'close');
    const previous = prior?.data.definition;
    const data = {};
    if (action === 'close' && closed?.month === month) return closed;
    if (closed) check(action !== 'close' && current < closed.month && month < closed.month);
    if (action === 'set' && prior) check(month >= prior.month);
    if (action === 'set') {
      const next = definition(db, { ...input, month }, previous);
      const same = e => JSON.stringify(e.data.definition) === JSON.stringify(next);
      if (prior && same(prior)) return prior;
      if (!prior) {
        const duplicate = all.find(e => e.action === 'set' && same(e));
        if (duplicate) return duplicate;
      }
      data.definition = next;
      const unchanged = previous && ['target_amount','deadline','mode','monthly_amount'].every(k => previous[k] === next[k]);
      if (unchanged) data.plan_version = prior.data.plan_version ?? prior.id;
      if (month <= current) {
        data.observation = observe(db, next, now, now);
        if (previous && previous.target_amount !== next.target_amount &&
            metrics(data.observation.current_amount, previous.target_amount).achieved) {
          data.previous_achieved_version = prior.id;
        }
        if (!unchanged) data.plan = plan(next, current, now, data.observation);
      }
    } else if (action === 'checkpoint') {
      const goal = resolve(events, month);
      check(month === current && !goal.scheduled);
      data.observation = observe(db, goal, now, now);
      const monthly = monthlyPlan(db, events, goal, month, now, now);
      if (monthly.recommended_amount === null && monthly.observation.current_amount === null &&
          data.observation.current_amount !== null && monthly.remaining_months > 0) {
        data.plan = { ...plan(goal, month, now, data.observation),
          basis_reason: 'first_available_observation', opening_reasons: monthly.observation.reasons };
      } else if (!monthly.event_id) {
        data.plan = monthly;
      } else {
        const last = events.findLast(e => e.data.observation);
        if (last && JSON.stringify(last.data.observation) === JSON.stringify(data.observation)) return last;
      }
    } else if (month === current && previous.start_month <= current) {
      data.observation = observe(db, previous, now, now);
    }
    if (data.observation) {
      data.achieved = metrics(data.observation.current_amount,
        (data.definition ?? resolve(events, current)).target_amount).achieved;
    }
    const id = goal_id ?? db.prepare('SELECT coalesce(max(goal_id),0)+1 FROM ledger_goal_events').pluck().get();
    const result = db.prepare('INSERT INTO ledger_goal_events(goal_id,month,action,data,recorded_at) VALUES (?,?,?,?,?)')
      .run(id, month, action, JSON.stringify(data), now);
    return { id: result.lastInsertRowid, goal_id: id, action, month, recorded_at: now, data };
  }).immediate();
}

module.exports = { history, list, summary, budgetPlans, write };
