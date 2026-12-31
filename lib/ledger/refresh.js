'use strict';

const { validDay } = require('./mail/identity');
const { sources, candidate, selectMonth, transactions } = require('./months');
const { identity } = require('./decision-identity');
const { months } = require('./asset-balances');

function range(db, file, start, end) {
  const periods = db.prepare(`
    SELECT start,end FROM ledger_month_sources WHERE import_id=?
    UNION SELECT period_start,period_end FROM ledger_mail_history
      WHERE import_id=? AND authenticated=1 AND source=?
      AND period_source=CASE source WHEN 'toss' THEN 'xlsx' ELSE 'zip_and_member' END
      AND (status IN ('pending','duplicate','selected') OR
        (status='review' AND reason IN ('not_single_full_month','month_open','account_unmapped',
          'existing_source','multiple_candidates','selection_conflict','unresolved_candidate')))
  `).all(file.id, file.id, file.source);
  if (file.period_start || file.period_end) periods.push({ start: file.period_start, end: file.period_end });
  if (start !== undefined || end !== undefined) periods.push({ start, end });
  const period = periods[0];
  if (!period || !validDay(period.start) || !validDay(period.end) || period.start > period.end ||
      periods.some(p => p.start !== period.start || p.end !== period.end)) {
    throw new Error('발급 기간을 확인해 줘. 기간 정보가 없으면 시작일과 종료일이 필요해.');
  }
  if (db.prepare(`SELECT 1 FROM ledger_source_rows WHERE import_id=? AND kind='transaction'
    AND substr(occurred_kst,1,10) NOT BETWEEN ? AND ? LIMIT 1`).get(file.id, period.start, period.end)) {
    throw new Error('발급 기간에 포함되지 않는 거래가 있어.');
  }
  return period;
}

function ref({ import_id, sheet, row_number }) {
  return { import_id, sheet, row_number };
}

function possibleChange(source, old, row) {
  if (source === 'banksalad' && old.payment_method !== row.payment_method) return false;
  return old.occurred_kst === row.occurred_kst ||
    (old.amount === row.amount && old.description === row.description);
}

// Compare multiplicities. Identical copies have no stable individual pairing.
function compareRows(plans, period) {
  const missing = [], incoming = [];
  for (const { next, current, before, after, result } of plans) {
    const groups = new Map();
    for (const [side, rows] of [['old', before], ['fresh', after]]) {
      for (const row of rows) {
        const id = JSON.stringify(identity({ ...row, source: next.source }, next.scope));
        if (!groups.has(id)) groups.set(id, { old: [], fresh: [] });
        groups.get(id)[side].push(row);
      }
    }
    for (const { old, fresh } of groups.values()) {
      const copies = Math.min(old.length, fresh.length);
      const refs = old.map(ref);
      for (const row of fresh.slice(0, copies)) {
        result.duplicate.push({ ...ref(row), reason: 'same_identity', originals: refs });
      }
      for (const row of old.slice(copies)) {
        const day = row.occurred_kst.slice(0, 10);
        const covered = period.start <= day && day <= period.end;
        if (covered) missing.push(row);
        result.retained.push({ ...ref(row), reason: covered ? 'missing_in_issue' : 'outside_period' });
      }
      for (const row of fresh.slice(copies)) incoming.push({ row, result, copies, current, source: next.source });
    }
  }
  for (const { row, result, copies, current, source } of incoming) {
    // Incoming rows already belong to the new issue. Preserve gaps in prior coverage.
    const day = row.occurred_kst.slice(0, 10);
    const covered = current.some(s => s.start <= day && day <= s.end);
    const conflicts = covered ? missing.filter(old => possibleChange(source, old, row)) : [];
    if (conflicts.length) {
      result.held.push({ ...ref(row), reason: 'possible_change', originals: conflicts.map(ref) });
    } else {
      result.added.push({ ...ref(row), reason: copies ? 'additional_copy' : 'new_identity' });
    }
  }
}

function diagnostics(db, id) {
  const results = db.prepare(`SELECT month,start,end,active,contributes,recorded_at,result FROM ledger_refreshes
    WHERE import_id=? ORDER BY month`).all(id);
  if (!results.length) return null;
  const counts = { added: 0, duplicate: 0, held: 0, retained: 0 };
  const periods = results.map(({ result, ...meta }) => {
    const details = JSON.parse(result);
    for (const k of Object.keys(counts)) counts[k] += details[k].length;
    return { ...meta, ...details };
  });
  return { import_id: id, counts, periods };
}

function refresh(db, id, start, end, recordedAt) {
  return db.transaction(() => {
    const now = recordedAt ?? Date.now();
    const file = db.prepare('SELECT * FROM ledger_imports WHERE id=?').get(id);
    if (!file || !Number.isSafeInteger(id) || !Number.isSafeInteger(now)) throw new TypeError();
    const prior = diagnostics(db, id);
    if (prior) {
      if ((start !== undefined || end !== undefined) &&
          (prior.periods[0].start !== start || prior.periods[0].end !== end)) throw new TypeError();
      return prior;
    }
    const period = range(db, file, start, end);
    const dates = file.period_start ? [] : [period.start, period.end];
    const plans = months(period.start.slice(0, 7), period.end.slice(0, 7)).map(month => {
      const next = candidate(db, month, id, ...dates);
      const current = sources(db, month).filter(s => s.source === next.source && s.scope === next.scope);
      return { next, current, before: current.flatMap(s => transactions(db, s)), after: transactions(db, next),
        result: { added: [], duplicate: [], held: [], retained: [] } };
    });
    compareRows(plans, period);
    const insert = db.prepare(`INSERT INTO ledger_refreshes(import_id,month,start,end,anchor,contributes,recorded_at,result)
      VALUES (?,?,?,?,?,?,?,?)`);
    for (const { next, current, result } of plans) {
      if (!current.length) selectMonth(db, false, next.month, id, ...dates);
      // A redundant issue must not invalidate historical goal observations.
      const covered = current.some(s => !s.partial || (s.start <= next.start && s.end >= next.end));
      const contributes = result.added.length > 0 || !covered;
      insert.run(id, next.month, period.start, period.end, Number(!current.length),
        Number(contributes), now, JSON.stringify(result));
    }
    return diagnostics(db, id);
  }).immediate();
}

module.exports = { refresh, diagnostics };
