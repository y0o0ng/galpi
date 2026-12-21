'use strict';

const { assertTossScopes } = require('./accounts');

function bounds(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('YYYY-MM 형식이 필요해.');
  const last = new Date(month + '-01T00:00:00Z');
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return [month + '-01', last.toISOString().slice(0, 10)];
}

function validDate(day) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !isNaN(Date.parse(day))
    && new Date(day).toISOString().slice(0, 10) === day;
}

function describe(selection) {
  const [first, last] = bounds(selection.month);
  return { ...selection, partial: selection.start > first || selection.end < last };
}

function sources(db, month) {
  bounds(month);
  return db.transaction(() => {
    assertTossScopes(db, { month });
    return db.prepare('SELECT * FROM ledger_month_sources WHERE month=? ORDER BY source, scope')
      .all(month).map(describe);
  })();
}

function candidate(db, month, id, start, end) {
  const [first, last] = bounds(month);
  const file = db.prepare('SELECT * FROM ledger_imports WHERE id=?').get(id);
  if (!file) throw new Error('가져오기 ID를 확인해 줘.');
  if (file.period_start || file.period_end) {
    if (start || end) throw new Error('발급 기간을 덮어쓸 수 없어.');
    start = file.period_start;
    end = file.period_end;
  }
  if (!validDate(start) || !validDate(end) || start > end || start > last || end < first) {
    throw new Error('해당 월과 겹치는 조회 시작일과 종료일이 필요해.');
  }
  const inconsistent = db.prepare(`SELECT 1 FROM ledger_month_sources WHERE import_id=?
    AND month<>? AND (start<>? OR end<>?)`).get(file.id, month, start, end);
  if (inconsistent) throw new Error('다른 달에 등록한 파일 조회 기간과 달라.');
  return describe({ month, source: file.source, scope: file.source === 'toss' ? file.account : '',
    import_id: file.id, start, end });
}

function transactions(db, selection) {
  return db.prepare(`
    SELECT r.import_id, r.sheet, r.row_number, r.occurred_kst, r.amount, r.balance,
      r.description, r.transaction_type, r.institution, r.counterparty_account, r.memo,
      r.category, r.subcategory, r.currency, r.payment_method
    FROM ledger_source_rows r WHERE import_id=? AND kind='transaction'
      AND substr(occurred_kst,1,7)=? AND substr(occurred_kst,1,10) BETWEEN ? AND ?
    ORDER BY sheet, row_number
  `).all(selection.import_id, selection.month, selection.start, selection.end);
}

function compare(db, next) {
  const prior = sources(db, next.month).find(s => s.source === next.source && s.scope === next.scope);
  const groups = new Map();
  for (const [side, selection] of [['before', prior], ['after', next]]) {
    if (!selection) continue;
    for (const { import_id, sheet, row_number, ...fields } of transactions(db, selection)) {
      const key = JSON.stringify(fields);
      if (!groups.has(key)) groups.set(key, { before: [], after: [] });
      groups.get(key)[side].push({ import_id, sheet, row_number });
    }
  }
  // Keep every reference in a changed group. Identical copies have no individual identity.
  const changes = [...groups.values()].filter(g => g.before.length !== g.after.length);
  return { prior: prior ?? null, next, changes: changes.map(g => ({ ...g, delta: g.after.length - g.before.length })) };
}

function selectMonth(db, replace, ...args) {
  return db.transaction(() => {
    const next = candidate(db, ...args);
    const exists = sources(db, next.month).some(s => s.source === next.source && s.scope === next.scope);
    if (exists !== replace) throw new Error(exists ? '기존 정본은 replace로 교체해 줘.' : '먼저 select로 등록해 줘.');
    db.prepare(`INSERT INTO ledger_month_sources(month,source,scope,import_id,start,end)
      VALUES (@month,@source,@scope,@import_id,@start,@end)
      ON CONFLICT(month,source,scope) DO UPDATE SET import_id=excluded.import_id,
        start=excluded.start, end=excluded.end`).run(next);
    if (next.source === 'toss') assertTossScopes(db, { month: next.month });
    return next;
  }).immediate();
}

module.exports = { sources, candidate, transactions, compare, selectMonth };
