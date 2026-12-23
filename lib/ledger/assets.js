'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validDay } = require('./mail/identity');

function timestamp(value) {
  const time = value.replace(' ', 'T');
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)
      || !validDay(time.slice(0, 10))) throw new Error('발급 시각은 KST YYYY-MM-DDTHH:mm:ss로 입력해 줘.');
  return time;
}

function extract(db, id, issued, origin = 'manual') {
  const time = issued === undefined ? null : timestamp(issued);
  const row = db.prepare("SELECT id FROM ledger_imports WHERE id=? AND source='banksalad'").get(id);
  if (!row) throw new Error('뱅크샐러드 import ID를 확인해 줘.');
  // Keep the verified timestamp even when the parser is interrupted.
  if (time) db.prepare(`INSERT INTO ledger_asset_issues (import_id, issued_kst, origin) VALUES (?,?,?)
    ON CONFLICT(import_id,issued_kst) DO UPDATE SET origin='mail' WHERE excluded.origin='mail'`)
    .run(row.id, time, origin);
  const rows = db.prepare(`SELECT sheet, row_number, raw_json FROM ledger_source_rows
    WHERE import_id=? AND kind='snapshot' AND sheet='뱅샐현황' ORDER BY row_number`).all(row.id);
  const child = spawnSync('python3', ['-I', path.join(__dirname, 'asset_rows.py')], {
    input: JSON.stringify(rows), encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024,
  });
  let result;
  try {
    result = child.status === 0 ? JSON.parse(child.stdout) : { reason: 'parser_unavailable' };
  } catch {
    result = { reason: 'invalid_snapshot' };
  }
  db.prepare(`INSERT INTO ledger_asset_snapshots (import_id, result_json, failure) VALUES (?,?,?)
    ON CONFLICT(import_id) DO UPDATE SET result_json=excluded.result_json, failure=excluded.failure
    WHERE excluded.failure IS NULL OR ledger_asset_snapshots.failure IS NOT NULL
       OR excluded.failure='missing_finance_end'`)
    .run(row.id, result.reason ? null : JSON.stringify(result), result.reason ?? null);
  return history(db).find(r => r.import_id === row.id && (!time || r.issued_kst === time));
}

function history(db) {
  return db.prepare(`SELECT i.source, i.id AS import_id, e.issued_kst, e.origin, s.failure,
    s.result_json IS NOT NULL AS parsed,
    json_extract(s.result_json,'$.total_assets') AS total_assets,
    json_extract(s.result_json,'$.total_liabilities') AS total_liabilities,
    json_extract(s.result_json,'$.net_assets') AS net_assets,
    count(e.import_id) OVER (PARTITION BY e.issued_kst) AS candidates
    FROM ledger_imports i LEFT JOIN ledger_asset_issues e ON e.import_id=i.id
    LEFT JOIN ledger_asset_snapshots s ON s.import_id=i.id
    WHERE i.source='banksalad' ORDER BY e.issued_kst DESC, i.id DESC`).all()
    .map(({ failure, parsed, candidates, ...row }) => {
      const reason = failure || (!row.issued_kst ? 'missing_issued_at'
        : candidates > 1 ? 'issued_at_conflict' : !parsed ? 'not_extracted' : null);
      return { ...row, status: failure ? 'failed' : reason ? 'review' : 'ready', reason };
    });
}

function detail(db, issued, id) {
  const time = timestamp(issued);
  const rows = history(db).filter(r => r.issued_kst === time && (id === undefined || r.import_id === Number(id)));
  if (rows.length !== 1) throw new Error('발급 시각과 import ID를 확인해 줘.');
  const row = rows[0];
  const data = db.prepare('SELECT result_json FROM ledger_asset_snapshots WHERE import_id=?').pluck().get(row.import_id);
  const items = JSON.parse(data)?.items ?? [];
  return { ...row, items: items.map(item => ({ source: row.source, import_id: row.import_id, ...item })) };
}

function trend(db) {
  const months = new Map();
  for (const row of history(db)) {
    if (!row.issued_kst || row.status === 'failed') continue;
    const month = row.issued_kst.slice(0, 7);
    if (months.has(month)) continue;
    months.set(month, row.status === 'ready' ? { month, ...row }
      : { month, issued_kst: row.issued_kst, status: row.status, reason: row.reason });
  }
  return [...months.values()].reverse();
}

function latest(db) {
  return trend(db).at(-1) ?? null;
}

module.exports = { extract, history, detail, latest, trend };
