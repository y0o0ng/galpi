'use strict';

const { assertTossScopes } = require('./accounts');

function monthKey(month) {
  if (typeof month !== 'string' || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new TypeError('YYYY-MM 형식이 필요해.');
  }
  return month;
}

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

function hasRefreshes(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ledger_refreshes'").get();
}

function sources(db, month, availableAt = Number.MAX_SAFE_INTEGER) {
  bounds(month);
  return db.transaction(() => {
    assertTossScopes(db, { month });
    const base = db.prepare('SELECT * FROM ledger_month_sources WHERE month=? ORDER BY source, scope').all(month);
    if (!hasRefreshes(db)) return base.map(describe);
    const files = db.prepare(`SELECT r.month,i.source,CASE WHEN i.source='toss' THEN i.account ELSE '' END AS scope,r.import_id,
      r.start,r.end,r.anchor,r.recorded_at FROM ledger_refreshes r JOIN ledger_imports i ON i.id=r.import_id
      WHERE r.active=1 AND r.contributes=1 AND r.month=? ORDER BY r.recorded_at,r.import_id`).all(month);
    return base.flatMap(b => {
      const anchor = files.find(f => f.anchor && f.import_id === b.import_id);
      if (anchor && anchor.recorded_at > availableAt) return [];
      const extra = files.filter(f => !f.anchor && f.import_id !== b.import_id && f.source === b.source && f.scope === b.scope &&
        f.recorded_at <= availableAt).map(({ anchor, recorded_at, ...f }) => describe({ ...f, incremental: true }));
      return [describe(anchor ? { ...b, incremental: true } : b), ...extra];
    });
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
  const refreshed = hasRefreshes(db) && db.prepare(`SELECT 1 FROM ledger_refreshes WHERE import_id=?
    AND (start<>? OR end<>?) LIMIT 1`).get(file.id, start, end);
  if (inconsistent || refreshed) throw new Error('다른 달에 등록한 파일 조회 기간과 달라.');
  return describe({ month, source: file.source, scope: file.source === 'toss' ? file.account : '',
    import_id: file.id, start, end });
}

function transactions(db, selection) {
  const params = selection.incremental ? [selection.month, selection.import_id] : [];
  return db.prepare(`
    SELECT r.import_id, r.sheet, r.row_number, r.occurred_kst, r.amount, r.balance,
      r.description, r.transaction_type, r.institution, r.counterparty_account, r.memo,
      r.category, r.subcategory, r.currency, r.payment_method
    FROM ledger_source_rows r WHERE import_id=? AND kind='transaction'
      ${selection.incremental ? `AND (sheet,row_number) IN (
        SELECT j.value->>'$.sheet', j.value->>'$.row_number'
        FROM ledger_refreshes f,json_each(f.result,'$.added') j
        WHERE f.month=? AND f.import_id=? AND f.active=1)` : ''}
      AND substr(occurred_kst,1,7)=? AND substr(occurred_kst,1,10) BETWEEN ? AND ?
    ORDER BY sheet, row_number
  `).all(selection.import_id, ...params, selection.month, selection.start, selection.end);
}

function compare(db, next) {
  const current = sources(db, next.month).filter(s => s.source === next.source && s.scope === next.scope);
  const prior = current[0];
  const groups = new Map();
  for (const [side, selection] of [...current.map(s => ['before', s]), ['after', next]]) {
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
    if (replace && hasRefreshes(db)) {
      db.prepare(`UPDATE ledger_refreshes SET active=0 WHERE month=? AND active=1 AND import_id IN
        (SELECT id FROM ledger_imports WHERE source=? AND CASE WHEN source='toss' THEN account ELSE '' END=?)`)
        .run(next.month, next.source, next.scope);
    }
    db.prepare(`INSERT INTO ledger_month_sources(month,source,scope,import_id,start,end)
      VALUES (@month,@source,@scope,@import_id,@start,@end)
      ON CONFLICT(month,source,scope) DO UPDATE SET import_id=excluded.import_id,
        start=excluded.start, end=excluded.end`).run(next);
    if (next.source === 'toss') assertTossScopes(db, { month: next.month });
    return next;
  }).immediate();
}

module.exports = { monthKey, hasRefreshes, sources, candidate, transactions, compare, selectMonth };
