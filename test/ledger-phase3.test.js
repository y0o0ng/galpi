'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { addAccount, addAlias, setEconomicType } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const { classifyMonth } = require('../lib/ledger/classify');
const { statistics } = require('../lib/ledger/statistics');

const jan = '2026-01';
const feb = '2026-02';

function database(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  for (const v of [50, 51]) migrations.find(m => m.version === v).up(db);
  return db;
}

function upgrade(db) {
  migrations.find(m => m.version === 52).up(db);
}

test('v52 initializes existing and new accounts by kind only and enforces explicit type', t => {
  const db = database(t);
  for (const kind of ['account', 'credit', 'debit', 'other']) {
    db.prepare('INSERT INTO ledger_accounts(name, kind) VALUES (?, ?)').run('포인트' + kind, kind);
  }
  upgrade(db);
  addAccount(db, 'other', '은행');
  addAccount(db, 'account', '전자지갑');
  assert.deepEqual(db.prepare('SELECT economic_type FROM ledger_accounts ORDER BY id').pluck().all(),
    ['money', 'money', 'unknown', 'unknown', 'unknown', 'money']);
  assert.throws(() => setEconomicType(db, 3, 'cash'), /CHECK/);
  assert.throws(() => setEconomicType(db, 99, 'money'));
  assert.equal(setEconomicType(db, 4, 'wallet').economic_type, 'wallet');
});

function fixture(t, toss, bank) {
  const db = database(t);
  upgrade(db);
  for (const [name, kind, type] of [['A', 'account'], ['B', 'account'], ['C', 'credit'],
    ['W', 'other', 'wallet'], ['P', 'other', 'points'], ['U', 'debit']]) {
    const { id } = addAccount(db, kind, name);
    if (type) setEconomicType(db, id, type);
    addAlias(db, 'banksalad', name, kind, id);
    if (name === 'A') addAlias(db, 'toss', name, 'account', id);
  }
  for (const [source, entries] of [['toss', toss], ['banksalad', bank]]) {
    if (!entries.length) continue;
    const rows = entries.map(([when, amount, transaction_type, method, category, description = '매장'], i) => ({
      sheet: source, number: i + 1, raw: '[]', kind: 'transaction', amount, transaction_type,
      occurred_kst: when.startsWith('2026') ? when : '2026-01-01T' + when,
      payment_method: method, category, description, balance: source === 'toss' ? 123 : null,
    }));
    const { id } = saveImport(db, { source, account: source === 'toss' ? 'A' : null, rows,
      digest: source.padEnd(64, '0'), start: '2026-01-01', end: '2026-02-28' });
    for (const month of [jan, feb]) selectMonth(db, false, month, id);
  }
  db.pragma('query_only = ON');
  return db;
}

test('paired second transfer and minute wallet charge preserve both sides and count outgoing once', t => {
  const db = fixture(t, [['10:00:01', -40, '출금'], ['11:00:10', -60, '출금']], [
    ['10:00:01', -40, '이체', 'A', '내계좌이체'], ['10:00:01', 40, '이체', 'B'],
    ['11:00:10', -60, '이체', 'A'], ['11:00', 60, '이체', 'W', '저축'],
  ]);
  const result = classifyMonth(db, jan);
  assert.deepEqual(result, classifyMonth(db, jan));
  assert.equal(result.rows.length, 4);
  for (const row of result.rows) {
    assert.ok(row.related);
    assert.equal(row.classification, Math.abs(row.primary.amount) === 40 ? 'transfer' : 'charge');
    assert.equal(row.reason, Math.abs(row.primary.amount) === 40 ? 'paired_transfer_second' : 'paired_transfer_minute');
    if (row.status === 'matched') {
      assert.equal(row.bank_type, '이체');
      assert.equal(row.primary.balance, 123);
      assert.equal(row.counterpart.source, 'banksalad');
    }
  }
  const { total, by_source } = statistics(result);
  assert.deepEqual([total.transfer, total.charge, total.income, total.gross_expense], [40, 60, 0, 0]);
  assert.equal(by_source.toss.charge, 60);
  assert.equal(by_source.unverified.charge, 0);
});

test('ambiguous seconds stay locked, same-account and ordinary external transfers do not pair', t => {
  const db = fixture(t, [], [
    ['10:00:01', -40, '이체', 'A', '저축'], ['10:00:01', 40, '이체', 'B'],
    ['10:00:01', 40, '이체', 'C'], ['10:00', 40, '이체', 'W'],
    ['11:00', -10, '이체', 'A'], ['11:00', 10, '이체', 'B'],
    ['12:00', -20, '이체', 'B', '내계좌이체'], ['12:00', 20, '이체', 'B'],
    ['2026-01-02', -25, '이체', 'A', '저축'], ['2026-01-02', 25, '이체', 'B'],
  ]);
  const result = classifyMonth(db, jan);
  assert.ok(result.rows.every(r => !r.related));
  assert.equal(result.rows.filter(r => r.reason === 'transfer_collision_second').length, 3);
  const { total } = statistics(result);
  assert.deepEqual(total.transfer_estimated, { count: 3, inflow: 0, outflow: 85 });
  assert.equal(total.unclassified.count, 7);
  assert.equal(total.gross_expense, 0);
});

test('Toss income overrides conflicting evidence, card conflicts and unsupported signs stay unresolved', t => {
  const db = fixture(t, [
    ['09:01:01', 10, '프로모션입금'], ['09:02:01', 20, '이자입금'],
    ['09:03:01', -30, '체크카드결제'], ['09:04:01', 40, '체크카드결제'],
    ['09:05:01', -50, '출금'], ['09:06:01', 60, '입금'],
  ], [
    ['09:01:01', 10, '지출', 'A'], ['09:02:01', 20, '이체', 'A', '저축'],
    ['09:02:01', -20, '이체', 'B'], ['09:03:01', -30, '이체', 'A', '내계좌이체'],
    ['09:04:01', 40, '수입', 'A'],
  ]);
  const result = classifyMonth(db, jan);
  const { total } = statistics(result);
  assert.deepEqual(result.rows.filter(r => r.classification === 'income').map(r => r.reason), ['reward', 'interest']);
  assert.equal(total.income, 30);
  assert.equal(total.transfer, 0);
  assert.deepEqual(total.unclassified, { count: 5, inflow: 100, outflow: 100 });
});

test('refund uses an earlier expense across months, never a future or reused payment', t => {
  const db = fixture(t, [
    ['2026-01-31T23:50', -70, '체크카드결제'], ['2026-02-01T00:10', 70, '체크카드결제'],
    ['2026-02-02T10:00', 10, '체크카드결제'], ['2026-02-02T10:01', -10, '체크카드결제'],
  ], []);
  const january = classifyMonth(db, jan);
  assert.equal(statistics(january).total.net_expense, 70);
  assert.equal(january.rows[0].related, undefined);
  const result = classifyMonth(db, feb);
  assert.equal(result.rows[0].related.row_number, 1);
  assert.equal(result.rows[1].classification, 'unclassified');
  assert.equal(statistics(result).total.net_expense, -60);
});

test('refund ambiguity in either direction and insufficient date precision block inference', t => {
  const db = fixture(t, [
    ['09:01', -10, '체크카드결제'], ['09:02', -10, '체크카드결제'], ['09:03', 10, '체크카드결제'],
    ['09:04', -20, '체크카드결제'], ['09:05', 20, '체크카드결제'], ['09:06', 20, '체크카드결제'],
    ['2026-01-01', -30, '체크카드결제'], ['10:00', 30, '체크카드결제'],
  ], []);
  assert.equal(statistics(classifyMonth(db, jan)).total.refund, 0);
});

test('unverified cash, direct refunds, points, unknown and held amounts remain separate', t => {
  const db = fixture(t, [], [
    ['09:00', 100, '수입', 'B'], ['09:10', -30, '지출', 'C'], ['09:20', 40, '지출', 'C'],
    ['10:00', 15, '이체', 'P', '저축'], ['10:00', -15, '이체', 'U', '저축'],
    ['11:00', -10, '지출', 'P'], ['12:00', 0, '지출', 'P'], ['13:00', -55, '지출', '미등록'],
  ]);
  const { total, by_source, review } = statistics(classifyMonth(db, jan));
  assert.deepEqual(by_source.unverified, total);
  assert.deepEqual([total.income, total.gross_expense, total.refund, total.net_expense], [100, 30, 40, -10]);
  assert.deepEqual([total.points_earned, total.points_used, total.neutral_count], [15, 10, 1]);
  assert.deepEqual(total.unclassified, { count: 1, inflow: 0, outflow: 15 });
  assert.deepEqual(review, { count: 1, inflow: 0, outflow: 55 });
});

test('Phase 2 collision keeps Toss expense and excludes held bank rows', t => {
  const db = fixture(t, [['09:00:01', -50, '체크카드결제']], [
    ['09:00:01', -50, '지출', 'A'], ['09:00:01', -50, '지출', 'A'],
  ]);
  const result = classifyMonth(db, jan);
  const { total, review } = statistics(result);
  assert.equal(total.gross_expense, 50);
  assert.equal(result.rows.find(r => r.status === 'toss_only').match_review_reason, 'second_collision');
  assert.deepEqual(review, { count: 2, inflow: 0, outflow: 100 });
});

test('a prior refund consumes its expense and a direct refund needs no matching purchase', t => {
  const db = fixture(t, [
    ['09:00:01', -50, '체크카드결제'], ['10:00:01', 50, '체크카드결제'],
    ['2026-02-01T09:00:00', 50, '체크카드결제'], ['2026-02-02T09:00:00', 80, '체크카드결제'],
  ], [['2026-02-02T09:00:00', 80, '지출', 'A']]);
  const january = classifyMonth(db, jan);
  assert.equal(january.rows[0].related.row_number, 2);
  assert.equal(january.rows[1].related.row_number, 1);
  const result = classifyMonth(db, feb);
  assert.deepEqual(result.rows.map(r => r.classification), ['unclassified', 'refund']);
  assert.equal(statistics(result).total.net_expense, -80);
});

test('card transfer evidence links both wallet legs and counts the charge once', t => {
  const db = fixture(t, [['10:00:01', -60, '체크카드결제']], [
    ['10:00:01', -60, '이체', 'A', '내계좌이체'], ['10:00:01', 60, '이체', 'W'],
  ]);
  const result = classifyMonth(db, jan);
  const card = result.rows.find(r => r.status === 'matched');
  const wallet = result.rows.find(r => r.status === 'unverified');
  assert.equal(result.rows.length, 2);
  for (const [row, other] of [[card, wallet], [wallet, card]]) {
    assert.equal(row.classification, 'charge');
    assert.equal(row.reason, 'paired_transfer_second');
    const { source, import_id, sheet, row_number } = other.primary;
    assert.deepEqual(row.related, { source, import_id, sheet, row_number });
  }
  const { total, by_source } = statistics(result);
  assert.deepEqual([total.charge, total.transfer, total.income, total.gross_expense], [60, 0, 0, 0]);
  assert.deepEqual([by_source.toss.charge, by_source.unverified.charge], [60, 0]);
});

test('card transfers accept a minute counterpart hint but keep missing and ambiguous cases on hold', t => {
  const db = fixture(t, [
    ['10:00:01', -10, '체크카드결제'], ['11:00:01', -20, '체크카드결제'], ['12:00:01', -30, '체크카드결제'],
  ], [
    ['10:00:01', -10, '이체', 'A'], ['10:00', 10, '이체', 'B', '저축'],
    ['11:00:01', -20, '이체', 'A', '저축'],
    ['12:00:01', -30, '이체', 'A', '내계좌이체'], ['12:00:01', 30, '이체', 'B'],
    ['12:00:01', 30, '이체', 'W'], ['12:00', 30, '이체', 'C', '저축'],
  ]);
  const cards = classifyMonth(db, jan).rows.filter(r => r.status === 'matched');
  assert.equal(cards[0].classification, 'transfer');
  assert.equal(cards[0].reason, 'paired_transfer_minute');
  for (const row of cards.slice(1)) {
    assert.equal(row.classification, 'unclassified');
    assert.equal(row.reason, 'card_conflict');
    assert.equal(row.related, undefined);
  }
});
