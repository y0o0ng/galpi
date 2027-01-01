'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations, runDatabaseMigrations } = require('../lib/database-migrations');
const { addAccount, addAlias, setEconomicType, setIncluded } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const { report } = require('../lib/ledger/match');
const { classifyMonth, classifyThrough } = require('../lib/ledger/classify');
const { statistics } = require('../lib/ledger/statistics');
const managed = require('../lib/ledger/managed-assets');
const balances = require('../lib/ledger/asset-balances');
const snapshots = require('../lib/ledger/assets');
const links = require('../lib/ledger/snapshot-links');

const month = '2030-04';
const day = month + '-01';
const issued = day + 'T12:00:00';

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations.filter(m => m.version <= 55)) {
    if (m.version >= 50) m.up(db);
    db.prepare('INSERT INTO schema_version VALUES (?,?)').run(m.version, m.name);
  }
  const ids = {};
  for (const name of ['A', 'B', 'C', 'W']) {
    const id = addAccount(db, 'account', name).id;
    ids[name] = id;
    for (const source of ['toss', 'banksalad']) addAlias(db, source, name, 'account', id);
  }
  setEconomicType(db, ids.W, 'wallet');
  addAlias(db, 'banksalad', 'card', 'debit', ids.B, '--confirm-debit');
  function select(source, data, account = null) {
    const rows = data.map(([method, amount, type, time, dest, description = '가상'], i) => ({
      sheet: source, number: i + 1, raw: '[]', kind: 'transaction', amount, description,
      occurred_kst: day + 'T' + time, payment_method: method, transaction_type: type,
      counterparty_account: dest, category: type === '이체' ? '내계좌이체' : null,
    }));
    const result = saveImport(db, { source, account, digest: (account || 'b').repeat(64),
      start: day, end: month + '-30', rows });
    selectMonth(db, false, month, result.id);
    return result.id;
  }
  return { db, ids, select };
}

test('v55 upgrade, aliases, Phase 2 review and matching survive exclusion and re-inclusion', t => {
  const { db, ids, select } = fixture(t);
  select('toss', [['B', -11, '체크카드결제', '09:00:00']], 'B');
  select('banksalad', [['card', -11, '지출', '09:00:00'], ['B', 18, '수입', '09:01:00'],
    ['B', -25, '지출', '09:02:00'], ['card', 25, '지출', '09:03:00']]);
  const raw = report(db, month);
  const before = classifyMonth(db, month);
  assert.deepEqual(runDatabaseMigrations(db).applied.map(m => m.version), [56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67]);
  assert.equal(db.prepare('SELECT sum(included) FROM ledger_accounts').pluck().get(), 4);
  assert.deepEqual(classifyMonth(db, month), before);
  assert.deepEqual(setIncluded(db, ids.B, false), setIncluded(db, ids.B, false));
  const result = classifyMonth(db, month);
  assert.deepEqual(report(db, month), raw);
  assert.equal(result.rows[0].status, 'review');
  assert.equal(result.rows.find(r => r.status === 'matched').counterpart.row_number, 1);
  assert.ok(result.rows.every(r => r.classification === 'excluded' && r.reason === 'excluded_account'));
  assert.deepEqual(statistics(result), statistics({ month, rows: [] }));
  setIncluded(db, ids.B, true);
  assert.deepEqual(classifyMonth(db, month), before);
});

test('cross-boundary transfers keep references and only count the included side as unclassified', t => {
  const { db, ids, select } = fixture(t);
  runDatabaseMigrations(db);
  select('banksalad', [
    ['A', -10, '이체', '09:00:00'], ['B', 10, '이체', '09:00:00'],
    ['card', -20, '이체', '09:01:00'], ['A', 20, '이체', '09:01:00'],
    ['A', -30, '이체', '09:02:00'], ['W', 30, '이체', '09:02:00'],
    ['A', -40, '이체', '09:03:00'], ['C', 40, '이체', '09:03:00'],
    ['B', -50, '지출', '09:04:00'], ['card', 50, '지출', '09:05:00'],
    ['B', 60, '수입', '09:06:00'],
  ]);
  setIncluded(db, ids.B, false);
  const result = classifyMonth(db, month);
  const { total } = statistics(result);
  assert.deepEqual(total.unclassified, { count: 2, outflow: 10, inflow: 20 });
  assert.deepEqual([total.transfer, total.charge, total.income, total.refund, total.gross_expense], [40, 30, 0, 0, 0]);
  assert.deepEqual(result.rows.filter(r => r.reason === 'excluded_counterparty').map(r => r.related.row_number), [2, 3]);
  assert.equal(result.rows.filter(r => r.classification === 'excluded').length, 5);
  setIncluded(db, ids.A, false);
  assert.ok(classifyMonth(db, month).rows.slice(0, 4).every(r => r.classification === 'excluded'));
  setIncluded(db, ids.W, false);
  assert.equal(db.prepare('SELECT economic_type FROM ledger_accounts WHERE id=?').pluck().get(ids.W), 'wallet');
});

test('exact account evidence, cutoff, tracked savings and unrelated refunds stay separate', t => {
  const { db, ids, select } = fixture(t);
  runDatabaseMigrations(db);
  const asset_id = managed.register(db, { name: '예제', mode: 'transaction_tracked' }).id;
  managed.rule(db, { asset_id, field: 'description', value: '납입', unique: true });
  managed.record(db, { asset_id, kind: 'deposit', at: '2030-03', amount: 9 });
  managed.record(db, { asset_id, kind: 'check', at: month, amount: 39 });
  select('toss', [['A', -10, '체크카드결제', '10:00:10', 'B', '납입'],
    ['A', -30, '체크카드결제', '10:01:00', 'BB', '납입'],
    ['A', -40, '체크카드결제', '10:02:00'], ['A', 40, '체크카드결제', '10:03:00']], 'A');
  select('banksalad', [['B', 10, '수입', '10:00:50'], ['card', -20, '지출', '10:00:55', null, '납입'],
    ['B', -40, '지출', '10:02:00']]);
  const before = balances.history(db, asset_id, month);
  assert.equal(before.amount, 69);
  setIncluded(db, ids.B, false);
  const early = classifyThrough(db, month, day + 'T10:00:10').at(-1).rows;
  assert.equal(early.length, 1);
  assert.equal(early[0].reason, 'excluded_counterparty');
  assert.equal(early[0].related, undefined);
  const result = classifyMonth(db, month);
  const a = result.rows.filter(r => r.primary.account_id === ids.A);
  assert.deepEqual(a.map(r => r.classification), ['unclassified', 'savings', 'expense', 'refund']);
  assert.equal(a[0].related.row_number, 1);
  assert.equal(a[3].related.row_number, 3);
  assert.deepEqual(balances.links(db, month).map(l => l.amount), [30]);
  assert.equal(balances.checks(db, asset_id)[0].difference, 0);
  setIncluded(db, ids.B, true);
  assert.deepEqual(balances.history(db, asset_id, month), before);
});

test('excluded transfers still participate in collision detection without forcing a pair', t => {
  const { db, ids, select } = fixture(t);
  runDatabaseMigrations(db);
  select('banksalad', [['A', -7, '이체', '10:00:10'], ['C', 7, '이체', '10:00:10'],
    ['B', 7, '이체', '10:00:10']]);
  setIncluded(db, ids.B, false);
  const { rows } = classifyMonth(db, month);
  assert.equal(rows[0].reason, 'transfer_collision_second');
  assert.ok(rows.every(r => !r.related));
  assert.equal(rows[2].classification, 'excluded');
});

test('explicit scope, missing institutions, exact decimals, debt and investment separation', t => {
  const { db, ids, select } = fixture(t);
  runDatabaseMigrations(db);
  const id = select('banksalad', []);
  const items = [
    { product: '예제', side: 'asset', type: '예금', amount: '0.100000000000000001' },
    { product: '예제', side: 'asset', type: '예금', amount: '0.2' },
    { product: '예제2', side: 'asset', type: '예금', amount: '1.00', institution: '기관' },
    { product: '예제', side: 'investment', valuation: '777' },
    { product: '예제', side: 'liability', amount: '2.50', institution: '기관' },
  ].map((v, i) => ({ ...v, sheet: '가상', row_number: i + 1 }));
  const raw = JSON.stringify({ total_assets: '1.300000000000000001', total_liabilities: '2.50',
    net_assets: '-1.199999999999999999', items });
  db.prepare('INSERT INTO ledger_asset_snapshots VALUES (?,?,NULL)').run(id, raw);
  db.prepare("INSERT INTO ledger_asset_issues VALUES (?,?,'manual')").run(id, issued);
  const original = snapshots.detail(db, issued);
  const summary = () => balances.combined(db, issued);
  const before = summary();
  setIncluded(db, ids.B, false);
  assert.equal(summary().exclusion_review[0].reason, 'missing_link');
  const input = { account_id: ids.B, product: '예제', side: 'asset' };
  assert.throws(() => links.register(db, input));
  const single = links.register(db, { ...input, scope: 'one' });
  assert.equal(summary().exclusion_review[0].reason, 'ambiguous_item');
  assert.equal(summary().total_assets, null);
  assert.equal(summary().excluded_assets, '0');
  links.remove(db, single.id);
  const unmatched = links.register(db, { ...input, institution: '기관', scope: 'one' });
  assert.equal(summary().exclusion_review[0].reason, 'missing_institution');
  links.remove(db, unmatched.id);
  const all = links.register(db, { ...input, scope: 'all' });
  assert.deepEqual(links.register(db, { ...input, scope: 'all' }), all);
  assert.equal(links.list(db).length, 1);
  const result = summary();
  assert.equal(result.excluded_assets, '0.300000000000000001');
  assert.equal(result.included_automatic.total_assets, '1.000000000000000000');
  assert.equal(result.net_assets, '-1.500000000000000000');
  assert.equal(result.status, 'confirmed');
  links.register(db, { ...input, side: 'liability', scope: 'one', institution: '기관' });
  const [trend] = balances.combinedTrend(db, month, month);
  assert.equal(trend.excluded_liabilities, '2.50');
  assert.equal(trend.net_assets, '1.000000000000000000');
  assert.equal(trend.automatic.total_assets, before.automatic.total_assets);
  const conflict = links.register(db, { ...input, account_id: ids.A, scope: 'all' });
  assert.equal(summary().exclusion_review[0].reason, 'link_conflict');
  assert.equal(summary().status, 'partial');
  links.remove(db, conflict.id);
  setIncluded(db, ids.B, true);
  assert.deepEqual(summary(), before);
  assert.deepEqual(snapshots.detail(db, issued), original);
  assert.equal(db.prepare('SELECT result_json FROM ledger_asset_snapshots').pluck().get(), raw);
});

test('CLI inclusion and private snapshot rule lifecycle on a v55 copy', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ledger-policy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { db, ids, select } = fixture(t);
  const id = select('banksalad', [['B', -11, '지출', '09:00:00']]);
  db.prepare("INSERT INTO ledger_asset_snapshots VALUES (?, '{}', NULL)").run(id);
  await db.backup(path.join(root, 'galpi.db'));
  const cli = (command, args = [], input = '') => {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/ledger.js'), command, ...args], {
      cwd: root, env: { ...process.env, GALPI_DATA_DIR: root }, input, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(cli('account-exclude', [ids.B]).included, 0);
  assert.equal(cli('account-inclusion').filter(a => !a.included).length, 1);
  assert.equal(cli('excluded', [month]).excluded, 1);
  const input = JSON.stringify({ account_id: ids.B, product: '가상상품', side: 'asset', scope: 'all' });
  const link = cli('snapshot-link', [], input);
  assert.deepEqual(Object.keys(link), ['id']);
  assert.equal(cli('snapshot-links').length, 1);
  assert.equal(cli('snapshot-unlink', [link.id]).removed, 1);
  const pair = [ids.B, id];
  const confirmation = cli('snapshot-absent', pair);
  assert.deepEqual(cli('snapshot-absent', pair), confirmation);
  assert.deepEqual(cli('snapshot-absences'), [{ account_id: ids.B, import_id: id }]);
  assert.equal(cli('snapshot-unconfirm', pair).removed, 1);
  assert.deepEqual(cli('snapshot-absences'), []);
  assert.equal(cli('account-include', [ids.B]).included, 1);
  assert.equal(cli('excluded', [month]).excluded, 0);
});

test('an unrelated excluded credit cannot reserve a charge or a savings withdrawal by amount and time', t => {
  const { db, ids, select } = fixture(t);
  runDatabaseMigrations(db);
  const asset_id = managed.register(db, { name: '예시', mode: 'transaction_tracked' }).id;
  managed.rule(db, { asset_id, field: 'account', value: '외부' });
  select('toss', [['A', -10, '출금', '10:00:00', 'W'], ['A', -20, '출금', '10:01:00', '외부']], 'A');
  select('banksalad', [
    ['A', -10, '이체', '10:00:00'], ['B', 10, '이체', '10:00:00'], ['W', 10, '이체', '10:00:00'],
    ['B', 20, '수입', '10:01:00'], ['B', 5, '수입', '10:02:00'], ['A', -5, '지출', '10:02:00'],
  ]);
  setIncluded(db, ids.B, false);
  const result = classifyMonth(db, month);
  assert.equal(statistics(result).total.charge, 10);
  assert.equal(statistics(result).total.savings, 20);
  assert.equal(result.rows.find(r => r.primary.amount === -10).related.row_number, 3);
  assert.equal(result.rows.find(r => r.primary.amount === -5).status, 'review');
});

test('a later excluded transfer cannot affect an earlier cutoff, and excluded points are not counted', t => {
  const { db, ids, select } = fixture(t);
  runDatabaseMigrations(db);
  setEconomicType(db, ids.C, 'points');
  select('banksalad', [['A', -21, '이체', '10:00:10'], ['B', 21, '이체', '10:00:50'],
    ['C', -7, '지출', '10:01:00'], ['C', 9, '수입', '10:02:00']]);
  setIncluded(db, ids.B, false);
  setIncluded(db, ids.C, false);
  const early = classifyThrough(db, month, day + 'T10:00:20').at(-1);
  assert.equal(early.rows[0].classification, 'transfer_estimated');
  const result = classifyMonth(db, month);
  assert.equal(result.rows[0].reason, 'excluded_counterparty');
  assert.equal(result.rows[0].related.row_number, 2);
  assert.equal(statistics(result).total.points_used, 0);
  assert.equal(statistics(result).total.points_earned, 0);
  setIncluded(db, ids.C, true);
  const restored = statistics(classifyMonth(db, month)).total;
  assert.deepEqual([restored.points_used, restored.points_earned], [7, 9]);
});

test('absence only resolves missing links and items for the confirmed account and import', t => {
  const { db, ids } = fixture(t);
  runDatabaseMigrations(db);
  const raw = JSON.stringify({ total_assets: '5.01', total_liabilities: '0', net_assets: '5.01',
    items: [{ side: 'asset', product: '가상상품', amount: '5.01' }] });
  function snapshot(key, time) {
    const { id } = saveImport(db, { source: 'banksalad', digest: key.repeat(64), account: null,
      start: day, end: day, rows: [] });
    db.prepare('INSERT INTO ledger_asset_snapshots VALUES (?,?,NULL)').run(id, raw);
    db.prepare("INSERT INTO ledger_asset_issues VALUES (?,?,'manual')").run(id, time);
    return id;
  }
  const later = day + 'T13:00:00';
  const id = snapshot('a', issued);
  snapshot('b', later);
  const summary = (time = issued) => balances.combined(db, time);
  setIncluded(db, ids.B, false);
  assert.equal(summary().exclusion_review[0].reason, 'missing_link');
  links.confirmAbsence(db, ids.B, id);
  assert.equal(summary().status, 'confirmed');
  assert.equal(summary().excluded_assets, '0');
  assert.equal(summary().net_assets, '5.01');
  assert.equal(summary(later).status, 'partial');
  setIncluded(db, ids.C, false);
  assert.deepEqual(summary().exclusion_review, [{ account_id: ids.C, reason: 'missing_link' }]);
  setIncluded(db, ids.C, true);
  const rule = { account_id: ids.B, side: 'asset', scope: 'one' };
  links.register(db, { ...rule, product: '다른상품' });
  assert.equal(summary().status, 'confirmed');
  assert.equal(summary(later).exclusion_review[0].reason, 'missing_item');
  const link = links.register(db, { ...rule, product: '가상상품' });
  assert.equal(summary().status, 'partial');
  assert.equal(summary().exclusion_review[0].reason, 'absence_conflict');
  assert.equal(summary().excluded_assets, '0');
  links.remove(db, link.id);
  links.revokeAbsence(db, ids.B, id);
  assert.equal(summary().exclusion_review[0].reason, 'missing_item');
  assert.equal(db.prepare('SELECT result_json FROM ledger_asset_snapshots WHERE import_id=?').pluck().get(id), raw);
});
