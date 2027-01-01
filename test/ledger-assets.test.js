'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations, runDatabaseMigrations } = require('../lib/database-migrations');
const { saveImport } = require('../lib/ledger/store');
const { extract, history, detail, latest, trend } = require('../lib/ledger/assets');

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations.filter(m => m.version <= 53)) {
    if (m.version >= 50) m.up(db);
    db.prepare('INSERT INTO schema_version VALUES (?,?)').run(m.version, m.name);
  }
  return db;
}

function add(db, key, amount = '0.100000000000000001', ending) {
  const rows = [
    ['기타'], ['7. 재무현황'], ['자산', null, null, '부채'],
    ['항목', '상품명', '금액', '항목', '상품명', '금액'],
    ['증권', '가상', amount, '대출', '가상대출', 1],
    [null, '가상', 0.2], ['현금', '빈통장', 0], ['기타'],
    ['총자산', null, '=SUM(C5:C7)', '총부채', null, 0], ['순자산'], [0],
    ['8.보험현황'], ['9.투자현황'],
    ['투자상품종류', '금융사', '상품명', '투자원금', '평가금액', '수익률'],
    ['주식', '예제', '가상', 100, 110, 0.1], ['총계'], ['=SUM(D15)'],
  ];
  if (ending) rows.splice(8, rows.length - 8, ...ending);
  const snapshots = rows.map((values, i) => ({ sheet: '뱅샐현황', number: i + 3, kind: 'snapshot', raw: JSON.stringify(values) }));
  return saveImport(db, { source: 'banksalad', digest: key.repeat(64), account: null,
    start: '2025-01-01', end: '2025-01-31', rows: snapshots }).id;
}

const stamp = '2026-02-01T00:00:00';
test('v53 imports stay intact, issuance is explicit and balance sheet amounts are exact', t => {
  const db = fixture(t);
  const id = add(db, 'a');
  const raw = () => db.prepare('SELECT * FROM ledger_source_rows').all();
  const before = raw();
  assert.deepEqual(runDatabaseMigrations(db).applied, [
    { version: 54, name: 'ledger_asset_snapshots' }, { version: 55, name: 'ledger_managed_assets' },
    { version: 56, name: 'ledger_account_inclusion' },
    { version: 57, name: 'ledger_snapshot_absences' },
    { version: 58, name: 'ledger_decisions' },
    { version: 59, name: 'ledger_notifications' },
    { version: 60, name: 'ledger_notification_decisions' },
    { version: 61, name: 'ledger_budget_events' },
    { version: 62, name: 'ledger_recurring_events' },
    { version: 63, name: 'ledger_recurring_decisions' },
    { version: 64, name: 'ledger_goals' },
    { version: 65, name: 'ledger_refreshes' },
    { version: 66, name: 'ledger_mail_reads' },
    { version: 67, name: 'ledger_mail_read_activation' },
  ]);
  assert.equal(history(db)[0].reason, 'missing_issued_at');
  assert.equal(extract(db, id).reason, 'missing_issued_at');
  assert.equal(latest(db), null);
  assert.throws(() => extract(db, id, '2026-02-30T12:00:00'));
  extract(db, id, stamp);
  extract(db, id, stamp);
  assert.equal(history(db).length, 1);
  const result = detail(db, stamp);
  assert.equal(result.total_assets, '0.300000000000000001');
  assert.equal(result.total_liabilities, '1');
  assert.equal(result.net_assets, '-0.699999999999999999');
  assert.deepEqual(result.items.map(i => i.row_number), [7, 7, 8, 9, 17]);
  assert.equal(result.items[2].type, '증권');
  assert.equal(result.items[3].amount, '0');
  assert.equal(result.items[4].valuation, '110');
  assert.equal(result.items[4].institution, '예제');
  assert.equal(result.items[4].rate, '0.1');
  assert.deepEqual(raw(), before);
});

test('latest complete issue per KST month, failed items and ambiguous timestamps', t => {
  const db = fixture(t);
  runDatabaseMigrations(db);
  const a = add(db, 'a'), b = add(db, 'b', 0), bad = add(db, 'c', null);
  extract(db, a, '2026-01-31T23:59:59');
  extract(db, a, stamp);
  const later = '2026-02-10T01:00:00';
  extract(db, b, later);
  assert.equal(extract(db, bad, '2026-02-11T00:00:00').status, 'failed');
  assert.equal(latest(db).import_id, b);
  assert.deepEqual(trend(db).map(r => r.import_id), [a, b]);
  extract(db, a, later);
  assert.equal(latest(db).reason, 'issued_at_conflict');
  assert.equal(trend(db)[1].reason, 'issued_at_conflict');
  assert.throws(() => detail(db, later));
  assert.equal(detail(db, later, b).import_id, b);
});

test('asset CLI reopens the same database and exposes details, pending issues and trends', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'asset-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const db = fixture(t);
  const id = add(db, 'a');
  await db.backup(path.join(root, 'galpi.db'));
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/ledger.js'), ...args], {
      cwd: root, env: { ...process.env, GALPI_DATA_DIR: root }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(cli('asset-extract', id).reason, 'missing_issued_at');
  assert.equal(cli('asset-issues').length, 1);
  assert.equal(cli('asset-extract', id, stamp).status, 'ready');
  assert.equal(cli('asset-history').length, 1);
  assert.equal(cli('asset-trend')[0].month, '2026-02');
  assert.equal(cli('asset-latest').import_id, id);
  assert.equal(cli('asset-detail', stamp).items.length, 5);
  assert.equal(cli('asset-investments', stamp).items.length, 1);
  assert.deepEqual(cli('asset-issues'), []);
});

test('truncated finance sections fail even on re-extraction and never replace a complete month', t => {
  const db = fixture(t);
  runDatabaseMigrations(db);
  const good = add(db, 'a');
  extract(db, good, stamp);
  const endings = [
    [], [['8.보험현황']], [['9.투자현황']], [['총자산']], [[null, null, null, '총부채']],
    [['순자산']], [['총계']], [['총자산', '총부채']], [['총자산'], [null, null, null, '총부채']],
  ];
  for (const [index, ending] of endings.entries()) {
    const id = add(db, String(index), 99, ending);
    const issued = '2026-02-02T00:00:0' + index;
    if (!index) {
      // A previous parser accepted this partial sheet.
      db.prepare("INSERT INTO ledger_asset_issues VALUES (?, ?, 'manual')").run(id, issued);
      db.prepare("INSERT INTO ledger_asset_snapshots VALUES (?, '{}', NULL)").run(id);
      assert.equal(latest(db).import_id, id);
    }
    const result = extract(db, id, issued);
    assert.equal(result.status, 'failed');
    assert.equal(result.reason, 'missing_finance_end');
    assert.equal(result.total_assets, null);
    assert.equal(latest(db).import_id, good);
  }
});
