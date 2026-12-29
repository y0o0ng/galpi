'use strict';

const { validDay } = require('../mail/identity');
const { reconciliationView, checkCredit, kst } = require('./reconcile');
const { history, summary, append, targetKey, occupiedByOther, protection } = require('./decisions');

const writes = new Set(['approve', 'reject', 'link', 'decision-cancel']);
const commands = new Set([...writes, 'search', 'decisions', 'decision-history']);

function ensure(ok, code = 'INVALID_DECISION_INPUT') {
  if (!ok) throw new Error(code);
}

function fields(input, allowed) {
  ensure(input && typeof input === 'object' && !Array.isArray(input));
  for (const k of Object.keys(input)) ensure(allowed.includes(k));
  for (const k of ['id', 'revision', 'account_id']) {
    if (k in input) ensure(Number.isSafeInteger(input[k]) && input[k] > 0);
  }
  if ('transaction_id' in input) ensure(typeof input.transaction_id === 'string' && /^notification:[1-9]\d*:[a-z_]+$/.test(input.transaction_id));
  if ('routes' in input) ensure(Array.isArray(input.routes));
}

function blocked(view, entry, row) {
  const { tx, match } = entry;
  const id = targetKey(row.primary);
  const c = view.ctx.inspect(tx, row);
  const reason = protection(tx, row, c, view.ctx);
  if (reason) return reason;
  if (match.decisions?.some(d => d.kind === 'reject' && d.current_key === id && !d.reason)) return 'rejected';
  if (occupiedByOther(c, view.occupied, tx.id) || occupiedByOther(c, view.originalOwners, tx.id)) return 'occupied';
  if (match.confirmation_source === 'automatic' && match.candidates[0].target_key !== id) return 'automatic_link';
  if (tx.evidence.includes('cashback_title')) {
    const parent = view.entries.find(e => e.tx.notification_id === tx.notification_id && e.tx.type === 'payment');
    if (parent?.match.reconciliation_status !== 'confirmed') return 'payment_unconfirmed';
    checkCredit(tx, c, parent.match.candidates[0].reference, view.ctx);
    if (c.conflicts.length) return c.conflicts[0];
  }
  return null;
}

function search(view, entry, input) {
  const { from, to, amount, direction, account_id, description, transaction_type } = input;
  ensure(validDay(from) && validDay(to) && from <= to);
  if (amount !== undefined) ensure(Number.isSafeInteger(amount));
  if (direction !== undefined) ensure(['inflow', 'outflow'].includes(direction));
  for (const value of [description, transaction_type]) {
    if (value !== undefined) ensure(typeof value === 'string' && value.trim());
  }
  const results = [];
  for (const period of view.periods) for (const row of period.rows) {
    const p = row.primary, day = p.occurred_kst.slice(0, 10);
    if (day < from || day > to || (amount !== undefined && amount !== p.amount) ||
        (direction === 'inflow' && p.amount <= 0) || (direction === 'outflow' && p.amount >= 0) ||
        (account_id && account_id !== p.account_id) || (description && !p.description?.includes(description)) ||
        (transaction_type && p.transaction_type !== transaction_type)) continue;
    const reason = blocked(view, entry, row);
    results.push({ target_key: targetKey(p), source: p.source, occurred_kst: p.occurred_kst,
      amount: p.amount, match_status: row.status, classification: row.classification,
      linkable: !reason, reason });
  }
  return { results };
}

function run(db, command, input, { now } = {}) {
  ensure(commands.has(command));
  const write = writes.has(command);
  const execute = db.transaction(() => {
    const time = now ?? Date.now();
    if (command === 'decision-history' || command === 'decision-cancel') {
      fields(input, command === 'decision-history' ? ['id', 'transaction_id'] : ['id', 'revision']);
      const events = history(db).filter(d => (!input.id || d.id === input.id) &&
        (!input.transaction_id || d.transaction_id === input.transaction_id));
      if (command === 'decision-history') return events.map(summary);
      const last = events.at(-1);
      ensure(input.id && last, 'MISSING_DECISION');
      if (last.action === 'cancel') return summary(last);
      ensure(last.revision === input.revision, 'STALE_REVISION');
      return append(db, last.kind, last, null, last, time);
    }
    const allowed = ['transaction_id', 'routes'];
    if (command === 'search') allowed.push('from','to','amount','direction','account_id','description','transaction_type');
    if (write) allowed.push('target_key');
    if (command === 'link') allowed.push('id', 'revision');
    fields(input, allowed);
    const read = () => reconciliationView(db, kst(time).slice(0, 7), { global: true, now: time, routes: input.routes });
    const view = read();
    const active = view.active.filter(d => !input.transaction_id || d.transaction_id === input.transaction_id);
    if (command === 'decisions') return active.map(summary);
    const entry = view.entries.find(e => e.tx.id === input.transaction_id);
    ensure(entry, 'MISSING_NOTIFICATION_ROLE');
    if (command === 'search') return search(view, entry, input);
    const { target_key: id } = input;
    ensure(typeof id === 'string' && /^[a-f0-9]{64}$/.test(id));
    const row = view.ctx.bankRows.find(r => targetKey(r.primary) === id);
    ensure(row, 'STALE_TARGET');
    const same = active.find(d => !d.reason && d.kind === command && d.current_key === id);
    if (same && (!input.id || input.id === same.id)) return summary(same);
    const prior = active.find(d => d.id === input.id);
    if (input.id || input.revision) {
      ensure(prior && input.revision === prior.revision && command === 'link' && prior.kind !== 'reject', 'STALE_REVISION');
    }
    const { match, tx } = entry;
    const candidate = match.candidates.some(c => c.target_key === id);
    if (command === 'reject') {
      ensure(candidate && match.confirmation_source !== 'manual', 'STALE_CANDIDATE');
    } else {
      if (command === 'approve') ensure(candidate && match.reconciliation_status === 'suggested', 'STALE_SUGGESTION');
      ensure(!active.some(d => d.kind !== 'reject' && d !== prior), 'EXISTING_DECISION');
      const reason = blocked(view, entry, row);
      ensure(!reason, reason);
    }
    const saved = append(db, command, tx, row, prior, time);
    // Rebuild the entire claim graph under the same write lock, including dependent rewards.
    const checked = read().active.find(d => d.id === saved.id);
    ensure(checked?.status === 'applied', checked?.reason || 'DECISION_CONFLICT');
    return summary(checked);
  });
  return write ? execute.immediate() : execute();
}

module.exports = { run, commands, writes };
