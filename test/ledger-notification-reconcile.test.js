'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { addAccount, addAlias, setIncluded } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const { classifyMonth } = require('../lib/ledger/classify');
const { save } = require('../lib/ledger/decisions');
const { importLines } = require('../lib/ledger/notifications/import');
const { collect } = require('../lib/ledger/notifications/store');
const { readMonth } = require('../lib/ledger/notifications/provisional');
const { reconcile, output } = require('../lib/ledger/notifications/reconcile');

const month = '2032-04';
const at = '2032-04-01T12:00:00';
const now = Date.parse(at + '+09:00');
const shift = s => new Date(Date.parse(at + 'Z') + s * 1000).toISOString().slice(0, 19);
const card = { transaction_type: '체크카드결제', description: '가상점', amount: -1200, balance: 0 };
const body = '1,200원 결제 | 가상점_KCP 잔액 0원(토스뱅크 체크카드)';
const credit = { transaction_type: '프로모션입금', description: '카드 캐시백', amount: 7, balance: 7 };
const transit = '10일 대중교통 이용 (토스뱅크 체크카드)';
const salad = { transaction_type: '지출', payment_method: 'A', currency: 'KRW', amount: -1200 };

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  for (const m of migrations.filter(m => m.version >= 50)) m.up(db);
  const account = addAccount(db, 'account', 'A').id;
  for (const src of ['toss', 'banksalad']) addAlias(db, src, 'A', 'account', account);
  let seq = 0;
  function select(list, source = 'toss', period = month, end = '30', replace = false) {
    const rows = list.map((r, i) => ({ occurred_kst: at, ...r, sheet: '비공개', number: i + 1, raw: '[]', kind: 'transaction' }));
    const { id } = saveImport(db, { source, account: source === 'toss' ? 'A' : null, rows,
      digest: String(++seq).padStart(64, '0'), start: period + '-01', end: period + '-' + end });
    selectMonth(db, replace, period, id);
    return id;
  }
  function notify(title = '1,200원 결제', content = body, time = at, received = shift(2000), stored = now) {
    const result = collect(db, { title, body: content, app: '토스', subtitle: '',
      notification_at: time + '+09:00', received_at: received + '+09:00',
      event_id: '20320401120000-' + (100000000 + ++seq) }, { now: stored });
    assert.equal(result.status, 'stored');
  }
  const read = options => reconcile(db, month, { now, ...options }).transactions;
  const states = options => read(options).map(tx => tx.reconciliation_status);
  return { db, account, select, notify, read, states };
}

test('matched pair is one payment, separate credit resolves only its own reason', t => {
  const { db, select, notify, read, states } = fixture(t);
  select([card, { ...credit, occurred_kst: shift(1) }]);
  select([salad, { ...salad, transaction_type: '수입', description: '카드 캐시백', amount: 7,
    occurred_kst: shift(1) }], 'banksalad');
  notify('7원 캐시백');
  const before = readMonth(db, month, now);
  db.pragma('query_only = ON');
  assert.deepEqual(states(), ['confirmed', 'confirmed']);
  const [p, c] = read();
  assert.equal(p.candidates.length, 1);
  assert.equal(p.candidates[0].counterpart.source, 'banksalad');
  assert.equal(c.candidates.length, 1);
  assert.equal(c.candidates[0].reference.row_number, 2);
  assert.equal(c.candidates[0].counterpart.row_number, 2);
  assert.equal(c.candidates[0].delta_seconds, -1);
  assert.equal(c.review_status, 'pending_reconciliation');
  assert.equal(c.post_review_status, null);
  assert.deepEqual(read(), [p, c]);
  assert.deepEqual(readMonth(db, month, now), before);
  assert.doesNotMatch(JSON.stringify(output(db, month)), /비공개|가상점/);
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

for (const seconds of [-61, -60, -6, -5, 0, 5, 6, 60, 61]) {
  test('signed inclusive payment window ' + seconds, t => {
    const { select, notify, states, read } = fixture(t);
    select([{ ...card, balance: null, occurred_kst: shift(-seconds) }]);
    notify();
    const n = Math.abs(seconds);
    assert.deepEqual(states(), [n <= 5 ? 'confirmed' : n <= 60 ? 'suggested' : 'pending']);
    if (n <= 60) assert.equal(read()[0].candidates[0].delta_seconds, seconds);
  });
}

for (const seconds of [-901, -900, 0, 900, 901]) {
  test('independent transit is never confirmed ' + seconds, t => {
    const { select, notify, states } = fixture(t);
    select([{ ...credit, occurred_kst: shift(seconds) }]);
    notify('7원 캐시백', transit);
    assert.deepEqual(states(), [Math.abs(seconds) > 900 ? 'pending' : 'suggested']);
  });
}

test('confirmed credit is unavailable to independent transit', t => {
  const { select, notify, states } = fixture(t);
  select([card, credit]);
  notify('7원 캐시백');
  notify('7원 캐시백', transit, shift(500));
  assert.deepEqual(states(), ['confirmed', 'confirmed', 'pending']);
});

test('intervening rows and contradictory balances block credit confirmation', t => {
  const { select, notify, states } = fixture(t);
  notify('7원 캐시백');
  const after = { ...credit, occurred_kst: shift(2), balance: 8 };
  select([card, { ...credit, amount: 1, occurred_kst: shift(1) }, after]);
  assert.deepEqual(states(), ['confirmed', 'suggested']);
  select([card, after], 'toss', month, '30', true);
  assert.deepEqual(states(), ['confirmed', 'conflict']);
});

test('multiple rows and competing notifications do not select the nearest', t => {
  const { select, notify, states } = fixture(t);
  select([card, card]);
  notify();
  assert.deepEqual(states(), ['conflict']);
  select([card], 'toss', month, '30', true);
  notify(undefined, undefined, shift(10));
  assert.deepEqual(states(), ['conflict', 'conflict']);
});

test('partial coverage, replacement, balance mismatch, minute precision and excluded account', t => {
  const { db, account, notify, select, states, read } = fixture(t);
  notify();
  notify(undefined, undefined, shift(86400));
  assert.equal(read()[0].coverage, 'missing_source');
  select([{ ...card, balance: 1 }], 'toss', month, '01');
  assert.deepEqual(states(), ['conflict', 'pending']);
  assert.equal(read()[1].coverage, 'outside_partial_period');
  select([{ ...card, occurred_kst: at.slice(0, 16) }], 'toss', month, '30', true);
  assert.equal(states()[0], 'suggested');
  assert.equal(read()[0].candidates[0].delta_seconds, null);
  select([card], 'toss', month, '30', true);
  assert.equal(states()[0], 'confirmed');
  setIncluded(db, account, false);
  assert.equal(states()[0], 'conflict');
});

test('adjacent KST bank rows and notification claims cross month boundaries', t => {
  const { select, notify, states } = fixture(t);
  select([{ ...card, occurred_kst: shift(-43201) }], 'toss', '2032-03', '31');
  notify(undefined, undefined, shift(-43200));
  assert.deepEqual(states(), ['confirmed']);
  notify(undefined, undefined, shift(-43202));
  assert.deepEqual(states(), ['conflict']);
});

test('cutoff excludes future transactions, notifications and imports before Phase 2', t => {
  const { db, notify, select, states } = fixture(t);
  notify(undefined, undefined, at, at);
  notify(undefined, undefined, shift(2), at);
  select([card, { ...card, occurred_kst: shift(1) }]);
  const id = select([{ ...salad, currency: 'USD' }], 'banksalad');
  db.prepare('UPDATE ledger_imports SET imported_at=? WHERE id=?').run(now / 1000 + 1, id);
  db.pragma('query_only = ON');
  assert.deepEqual(states({ cutoff: at }), ['confirmed']);
  assert.deepEqual(states({ cutoff: shift(-1) }), []);
  assert.deepEqual(states(), ['conflict', 'conflict']);
});

test('one click supplements held auxiliary without changing its decision', t => {
  const { db, notify, select, read } = fixture(t);
  select([{ amount: -1200, transaction_type: '펌뱅킹출금', description: '토스페이' }]);
  select([{ ...salad, description: '가상철도_토스 원클릭결제', payment_method: '토스 간편결제' }], 'banksalad');
  notify('1,200원 결제 완료', '토스뱅크 ・ 가상철도_토스 원클릭결제');
  const before = classifyMonth(db, month);
  const [p] = read();
  assert.equal(p.reconciliation_status, 'confirmed');
  const [label] = p.candidates[0].auxiliary;
  assert.equal(label.reason, 'insufficient_evidence');
  assert.equal(label.merchant_match, true);
  assert.deepEqual(classifyMonth(db, month), before);
});

test('personal, refund and wallet identities preserve economic questions and wallet conflicts', t => {
  const { notify, select, read, states } = fixture(t);
  const names = ['가상인', 'K-패스 환급금 입금', '네이버페이충전', '가상상대'];
  select(names.map((description, i) => ({ description, amount: [10, 11, -12, -13][i], transaction_type: i < 2 ? '입금' : '출금' })));
  for (const i of [0, 1]) notify((10 + i) + '원 입금', names[i] + ' → 내 토스뱅크 통장');
  for (const i of [2, 3]) notify((10 + i) + '원 출금', '내 토스뱅크 통장 → ' + names[i]);
  assert.deepEqual(states(), Array(4).fill('confirmed'));
  assert.deepEqual(read().map(p => p.post_review_status), ['needs_review', 'pending_reconciliation', null, 'needs_review']);
  select([{ ...salad, amount: -12 }], 'banksalad');
  assert.equal(states()[2], 'conflict');
  assert.equal(read()[2].candidates[0].counterpart.source, 'banksalad');
});

test('manual transfer and expired notification are protected', t => {
  const { db, notify, select, read, states } = fixture(t);
  select([card]);
  notify(undefined, body.replace('가상점', '가상이벤트점'));
  save(db, 'classify', { month, target: read()[0].candidates[0].reference, classification: 'transfer' }, classifyMonth);
  assert.ok(read()[0].candidates[0].conflicts.includes('manual_conflict'));
  assert.deepEqual(states({ now: now + 30 * 86400000 }), []);
});

test('counterpart currency, automatic refund relation and ambiguous account are protected', t => {
  const { db, select, notify, read, states } = fixture(t);
  select([card]);
  notify();
  select([{ ...salad, currency: 'USD' }], 'banksalad');
  assert.ok(read()[0].candidates[0].conflicts.includes('counterpart_currency_mismatch'));
  select([], 'banksalad', month, '30', true);
  select([card, { ...card, amount: 1200, occurred_kst: shift(100) }], 'toss', month, '30', true);
  assert.ok(read()[0].candidates[0].related);
  assert.deepEqual(states(), ['conflict']);
  select([card], 'toss', month, '30', true);
  addAlias(db, 'toss', 'B', 'account', addAccount(db, 'account', 'B').id);
  assert.deepEqual(states(), ['pending']);
});

test('PG alone and time plus amount cannot identify a payment', t => {
  const { select, notify, read } = fixture(t);
  select([{ ...card, description: '카카오', balance: null }]);
  notify(undefined, body.replace('가상점_KCP', '카카오_TOSS'));
  const [p] = read();
  assert.equal(p.candidates[0].merchant_match, null);
  assert.equal(p.reconciliation_status, 'suggested');
});

test('missing cashback receipt cannot reuse a deposit without cashback evidence', t => {
  const { select, notify, states } = fixture(t);
  select([card, { ...credit, transaction_type: '입금', description: '가상인' }]);
  notify('7원 캐시백');
  assert.deepEqual(states(), ['confirmed', 'pending']);
});

test('a label across a minute boundary can provide separate evidence', t => {
  const { select, notify, read } = fixture(t);
  select([{ amount: -1200, transaction_type: '펌뱅킹출금', description: null }]);
  select([{ ...salad, occurred_kst: shift(-1), description: '가상역_토스 원클릭결제', payment_method: '토스 간편결제' }], 'banksalad');
  notify('1,200원 결제 완료', '토스뱅크 ・ 가상역_토스 원클릭결제');
  const [p] = read();
  assert.equal(p.reconciliation_status, 'confirmed');
  assert.equal(p.candidates[0].auxiliary[0].phase5_candidate, false);
});

test('cashback substring in an ordinary sender name is insufficient', t => {
  const { select, notify, states } = fixture(t);
  select([card, { ...credit, transaction_type: '입금', description: '가상캐시백상점' }]);
  notify('7원 캐시백');
  assert.deepEqual(states(), ['confirmed', 'pending']);
});

for (const [field, occurred, received, stored] of [
  ['notification_at', at + '.001', at, now],
  ['received_at', at, at + '.001', now],
  ['server_received_at', at, at, now + 1],
]) {
  test('cutoff excludes late ' + field + ' before assigning claims', t => {
    const { select, notify, states } = fixture(t);
    select([card]);
    notify(undefined, undefined, shift(-1), shift(-1), now - 1);
    notify(undefined, undefined, occurred, received, stored);
    assert.deepEqual(states({ cutoff: at }), ['confirmed']);
    assert.deepEqual(states({ cutoff: shift(1) }), ['conflict', 'conflict']);
    assert.deepEqual(states(), ['conflict', 'conflict']);
  });
}

test('historical JSONL imports become available only at server storage time', t => {
  const { db } = fixture(t);
  const time = '2020-01-01T00:00:00+09:00';
  const original = { app: '토스', title: '1,200원 결제', 'subtitle ': '', body, notification_at: time, received_at: time };
  const before = Date.now();
  assert.equal(importLines(db, Buffer.from(JSON.stringify(original))).stored, 1);
  const stored = db.prepare('SELECT server_received_at FROM ledger_notifications').pluck().get();
  assert.ok(stored >= before && stored <= Date.now());
  const read = cutoff => reconcile(db, '2020-01', { cutoff }).summary.total;
  assert.equal(read('2020-01-01T00:00:00'), 0);
  assert.equal(read(), 1);
});

for (const description of ['캐시백', '카드 캐시백', '토스뱅크 캐시백']) {
  test('ordinary deposit cannot resolve cashback by label alone: ' + description, t => {
    const { select, notify, read } = fixture(t);
    select([card, { ...credit, transaction_type: '입금', description }]);
    notify('7원 캐시백');
    const [payment, cashback] = read();
    assert.equal(payment.reconciliation_status, 'confirmed');
    assert.equal(cashback.reconciliation_status, 'pending');
    assert.ok(cashback.reasons.includes('cashback_type_missing'));
    assert.deepEqual(cashback.post_review_reasons, ['cashback_credit_unknown']);
  });
}

test('promotion credit requires a card label for automatic confirmation', t => {
  const { select, notify, states } = fixture(t);
  select([card, { ...credit, description: '가상 복권 당첨금' }]);
  notify('7원 캐시백');
  assert.deepEqual(states(), ['confirmed', 'pending']);
  select([card, credit], 'toss', month, '30', true);
  assert.deepEqual(states(), ['confirmed', 'confirmed']);
});

test('transit promotion remains suggestion only', t => {
  const { select, notify, states } = fixture(t);
  select([credit]);
  select([{ ...salad, transaction_type: '수입', description: '카드 캐시백', amount: 7 }], 'banksalad');
  notify('7원 캐시백', transit);
  assert.deepEqual(states(), ['suggested']);
});

test('a matched income label cannot turn a generic deposit into cashback', t => {
  const { select, notify, states } = fixture(t);
  select([card, { ...credit, transaction_type: '입금' }]);
  select([{ ...salad, transaction_type: '수입', description: '카드 캐시백', amount: 7 }], 'banksalad');
  notify('7원 캐시백');
  assert.deepEqual(states(), ['confirmed', 'pending']);
});

test('contradictory promotion labels across sources block automatic credit', t => {
  const { select, notify, states } = fixture(t);
  select([card, credit]);
  select([{ ...salad, transaction_type: '수입', description: '가상 복권 당첨금', amount: 7 }], 'banksalad');
  notify('7원 캐시백');
  assert.deepEqual(states(), ['confirmed', 'conflict']);
});
