'use strict';

const recurring = require('./recurring-expenses');
const payments = require('./recurring-payments');
const { analyze, decisions, dismissed } = require('./recurring-recommendations');

function write(db, action, input, options = {}) {
  return db.transaction(() => {
    const { now = Date.now() } = options;
    const { recommendation_id, routes = [] } = input;
    const allowed = ['recommendation_id','routes'];
    if (action === 'approve') allowed.push('name','category','due_day','rule');
    if (!['approve','reject','restore'].includes(action) || !Array.isArray(routes) ||
        !/^[a-f0-9]{64}$/.test(recommendation_id) || Object.keys(input).some(k => !allowed.includes(k))) throw new TypeError();
    const prior = decisions(db, { now }).findLast(e => e.recommendation_id === recommendation_id);
    if (prior?.action === action) return prior;
    const item = action === 'restore'
      ? dismissed(db, { now }).find(e => e.recommendation_id === recommendation_id)
      : analyze(db, { now, routes }).recommendations.find(p => p.recommendation_id === recommendation_id);
    if (!item) throw new Error('현재 추천 또는 거절 이력을 다시 확인해 줘.');
    let recurring_id = null;
    if (action === 'approve') {
      const { name = item.merchant, category = item.category, due_day = item.due_day, rule = null } = input;
      if (rule !== null && !item.payments.some(p => p.description === rule.description)) throw new TypeError();
      const definition = recurring.write(db, 'set', {
        name, category, due_day, account_id: item.account_id, rule, kind: item.kind,
        month: item.first_month, amount: item.kind === 'fixed' ? item.expected_amount : null,
      }, { now });
      recurring_id = definition.recurring_id;
      for (const { month, target_key } of item.payments) {
        payments.write(db, 'link', { month, target_key, recurring_id, routes }, { now });
      }
    }
    return db.prepare(`INSERT INTO ledger_recurring_decisions
      (recommendation_id,pattern_key,first_day,last_day,action,recurring_id,recorded_at)
      VALUES (?,?,?,?,?,?,?) RETURNING *`).get(recommendation_id, item.pattern_key, item.first_day,
        item.last_day, action, recurring_id, now);
  }).immediate();
}

module.exports = { write };
