'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { saveImport } = require('../lib/ledger/store');
const { addAccount, addAlias, unmapped } = require('../lib/ledger/accounts');
const { selectMonth, sources, candidate, compare } = require('../lib/ledger/months');
const { report } = require('../lib/ledger/match');

const jan = '2024-01';
const feb = '2024-02';
const start = '2024-01-01';
const end = '2024-02-29';

function setup(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  for (const version of [50, 51, 52]) migrations.find(m => m.version === version).up(db);
  const { id } = addAccount(db, 'account', 'A');
  addAlias(db, 'toss', '001', 'account', id);
  addAlias(db, 'banksalad', '통장', 'account', id);
  let serial = 0;
  function file(source, entries, account = '001', from = start, to = end) {
    const toss = source === 'toss';
    const rows = entries.map(([time, amount = -10, name = '가게', method = '통장'], i) => ({
      sheet: toss ? '토스뱅크 거래내역' : '가계부 내역', number: i + 2, raw: '[]', kind: 'transaction',
      occurred_kst: time.startsWith('2024') ? time : start + 'T' + time,
      description: name, transaction_type: '출금', amount,
      payment_method: toss ? null : method, category: toss ? null : '식사',
      subcategory: toss ? null : '점심', balance: toss ? null : 500,
    }));
    return saveImport(db, { source, account: toss ? account : null, rows,
      digest: String(++serial).padStart(64, '0'), start: toss ? from : null, end: toss ? to : null }).id;
  }
  function select(toss, bank) {
    if (toss) selectMonth(db, false, jan, file('toss', toss));
    if (bank) selectMonth(db, false, jan, file('banksalad', bank), start, end);
  }
  return { db, id, file, select };
}

test('explicit account mapping, confirmed debit and isolated credit', t => {
  const { db, id, select } = setup(t);
  assert.throws(() => addAlias(db, 'banksalad', '체크', 'debit', id));
  addAlias(db, 'banksalad', '체크', 'debit', id, '--confirm-debit');
  assert.throws(() => addAlias(db, 'banksalad', '신용', 'credit', id));
  addAlias(db, 'banksalad', '신용', 'credit', addAccount(db, 'credit', 'C').id);
  select([['10:00:00'], ['11:00:00']], [
    ['10:00:00', -10, '다름', '체크'], ['11:00:00', -10, '가게', '신용'],
    ['12:00:00', -10, '가게', '통장2'],
  ]);
  assert.deepEqual(unmapped(db), [{ source: 'banksalad', alias: '통장2', rows: 1 }]);
  const { results, counts } = report(db, jan);
  assert.deepEqual(counts, { matched: 1, unmatched: 3, review: 1 });
  assert.equal(results.find(r => r.reason === 'unmapped').primary.payment_method, '통장2');
  assert.equal(results.find(r => r.status === 'unverified').primary.payment_method, '신용');
});

test('second precedes normalized minute, signed amounts, no date-only or empty-name pairing', t => {
  const { db, select } = setup(t);
  select([['10:00:01'], ['10:00:02', -10, 'A  B'], ['11:00:00'], [start], ['12:00', -10, ' ']],
    [['10:00', -10, ' a b '], ['10:00:01', -10, '다름'], ['11:00:00', 10], [start], ['12:00', -10, ' ']]);
  db.pragma('query_only = ON');
  const result = report(db, jan);
  assert.deepEqual(result, report(db, jan));
  assert.deepEqual(result.counts, { matched: 2, unmatched: 6, review: 3 });
  const pairs = result.results.filter(r => r.status === 'matched');
  assert.deepEqual(pairs.map(p => [p.stage, p.primary.row_number, p.counterpart.row_number]),
    [['second', 2, 3], ['minute', 3, 2]]);
  assert.equal(pairs[0].primary.balance, null);
  assert.equal(pairs[0].primary.occurred_kst, '2024-01-01T10:00:01');
  assert.deepEqual(pairs[0].auxiliary, { category: '식사', subcategory: '점심', payment_method: '통장' });
});

test('second and minute collisions keep mapped Toss rows authoritative and hold BankSalad rows', t => {
  const { db, select } = setup(t);
  select([['09:10:01'], ['09:10:01', -10, '다른곳'], ['10:20']],
    [['09:10:01'], ['10:20'], ['10:20']]);
  const { counts, results } = report(db, jan);
  assert.deepEqual(counts, { matched: 0, unmatched: 6, review: 3 });
  const toss = results.filter(r => r.primary.source === 'toss');
  assert.ok(toss.every(r => r.status === 'toss_only' && !r.reason));
  assert.deepEqual(toss.map(r => r.match_review_reason), ['second_collision', 'second_collision', 'minute_collision']);
  const bank = results.filter(r => r.primary.source === 'banksalad');
  assert.ok(bank.every(r => r.status === 'review'));
  assert.deepEqual(bank.map(r => r.reason), ['second_collision', 'minute_collision', 'minute_collision']);
});

test('outside Toss coverage is unverified, multiple payment labels held, same-label copies preserved', t => {
  const { db, id, select, file } = setup(t);
  addAlias(db, 'banksalad', '체크', 'debit', id, '--confirm-debit');
  selectMonth(db, false, jan, file('toss', [['2024-01-20T10:00']], '001', '2024-01-15', end));
  select(null, [['09:00:00'], ['09:00:00', -10, '기타', '체크'], ['10:00'], ['10:00'], ['2024-01-21']]);
  const { results } = report(db, jan);
  assert.equal(results.filter(r => r.reason === 'multiple_methods').length, 2);
  assert.equal(results.filter(r => r.status === 'unverified').length, 2);
  assert.equal(results.filter(r => r.reason === 'inside_toss_period').length, 1);
});

test('period required, month isolation, leap day, explicit partial replacement and multiplicity diff', t => {
  const { db, file } = setup(t);
  const old = file('banksalad', [['09:00'], ['09:00'], ['2024-02-29T09:00']]);
  const next = file('banksalad', [['09:00'], ['10:00']]);
  assert.throws(() => selectMonth(db, false, jan, old));
  assert.throws(() => selectMonth(db, false, jan, old, start, '2024-02-30'));
  assert.throws(() => selectMonth(db, false, '2024-03', old, start, end));
  selectMonth(db, false, jan, old, start, end);
  assert.equal(selectMonth(db, false, feb, old, start, end).partial, false);
  const args = [jan, next, start, '2024-01-15'];
  assert.throws(() => selectMonth(db, false, ...args));
  const diff = compare(db, candidate(db, ...args));
  assert.deepEqual(diff.changes.map(g => g.delta), [-1, 1]);
  assert.equal(diff.changes[0].before.length, 2);
  assert.equal(sources(db, jan)[0].import_id, old);
  assert.equal(selectMonth(db, true, ...args).partial, true);
  assert.equal(sources(db, feb)[0].import_id, old);
  assert.equal(report(db, feb).results.length, 1);
  assert.equal(report(db, jan).results.length, 2);
  assert.equal(db.prepare('SELECT count(*) FROM ledger_source_rows').pluck().get(), 5);
});

test('Toss monthly sources are independent by issuing account, unknown account is held', t => {
  const { db, file } = setup(t);
  for (const account of ['001', '002']) selectMonth(db, false, jan, file('toss', [['09:00']], account));
  assert.equal(sources(db, jan).length, 2);
  assert.deepEqual(report(db, jan).counts, { matched: 0, unmatched: 2, review: 1 });
  assert.deepEqual(unmapped(db), [{ source: 'toss', alias: '002', rows: 1 }]);
});

test('different payment labels colliding at the second cannot escape through minute matching', t => {
  const { db, id, select } = setup(t);
  addAlias(db, 'banksalad', '체크', 'debit', id, '--confirm-debit');
  select([['09:00']], [['09:00:12'], ['09:00:12', -10, '기타', '체크']]);
  const { results, counts } = report(db, jan);
  assert.equal(counts.matched, 0);
  assert.equal(results.filter(r => r.reason === 'multiple_methods').length, 2);
});

test('aliases first: a second Toss scope rolls back only in the same month', t => {
  const { db, id, file } = setup(t);
  addAlias(db, 'toss', '002', 'account', id);
  const first = file('toss', [['09:00']]);
  const second = file('toss', [['10:00']], '002');
  selectMonth(db, false, jan, first);
  assert.throws(() => selectMonth(db, false, jan, second), /토스 정본/);
  assert.deepEqual(sources(db, jan).map(s => s.import_id), [first]);
  assert.equal(selectMonth(db, false, feb, second).import_id, second);
  assert.equal(selectMonth(db, true, jan, file('toss', [['11:00']])).scope, '001');
});

test('sources first: adding a conflicting alias rolls back and leaves the scope unmapped', t => {
  const { db, id, file } = setup(t);
  for (const scope of ['001', '002']) selectMonth(db, false, jan, file('toss', [['09:00']], scope));
  assert.throws(() => addAlias(db, 'toss', '002', 'account', id), /토스 정본/);
  assert.equal(report(db, jan).counts.review, 1);
  addAlias(db, 'toss', '002', 'account', addAccount(db, 'account', 'B').id);
  assert.equal(report(db, jan).counts.review, 0);
});

test('existing conflicting scopes fail closed for that month only', t => {
  const { db, id, file } = setup(t);
  const first = file('toss', [['09:00']]);
  selectMonth(db, false, jan, first);
  selectMonth(db, false, jan, file('toss', [['10:00']], '002'));
  db.prepare("INSERT INTO ledger_account_aliases(source, alias, account_id, method) VALUES ('toss','002',?,'account')").run(id);
  db.pragma('query_only = ON');
  assert.throws(() => sources(db, jan), /토스 정본/);
  assert.throws(() => compare(db, candidate(db, jan, first)), /토스 정본/);
  assert.throws(() => report(db, jan), /토스 정본/);
  assert.equal(report(db, feb).results.length, 0);
});

test('CLI upgrades v50 and reports only selected monthly transactions', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-month-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const db = new Database(path.join(root, 'galpi.db'));
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const migration of migrations.filter(m => m.version <= 50)) {
    db.prepare('INSERT INTO schema_version VALUES (?, ?)').run(migration.version, migration.name);
    if (migration.version === 50) migration.up(db);
  }
  saveImport(db, { source: 'banksalad', digest: 'a'.repeat(64), account: null, start: null, end: null,
    rows: [
      { sheet: '가계부 내역', number: 2, raw: '[]', kind: 'transaction', occurred_kst: start,
        transaction_type: '지출', amount: -10, payment_method: '카드' },
      { sheet: '뱅샐현황', number: 1, raw: '[]', kind: 'snapshot' },
    ] });
  db.close();
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/ledger.js'), ...args], {
      cwd: root, env: { ...process.env, GALPI_DATA_DIR: root }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const account = cli('account', 'credit', '카드 A');
  assert.equal(cli('unmapped')[0].rows, 1);
  cli('alias', 'banksalad', '카드', 'credit', String(account.id));
  cli('select', jan, '1', start, end);
  assert.deepEqual(cli('summary', jan), { matched: 0, unmatched: 1, review: 0 });
  assert.equal(cli('report', jan).results[0].status, 'unverified');
  assert.equal(cli('stats', jan).total.gross_expense, 10);
  assert.equal(cli('economic-type', String(account.id), 'points').economic_type, 'points');
  assert.equal(cli('classify', jan).rows[0].classification, 'points');
  assert.equal(cli('stats', jan).total.points_used, 10);
  assert.equal(cli('stats', jan).total.gross_expense, 0);
});
