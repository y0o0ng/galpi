'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { addAccount, addAlias, setEconomicType, setIncluded } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const { classifyMonth, classifyThrough } = require('../lib/ledger/classify');
const { report } = require('../lib/ledger/match');
const { diagnostics } = require('../lib/ledger/payments');
const { statistics } = require('../lib/ledger/statistics');
const managed = require('../lib/ledger/managed-assets');

const month = '2031-01';
const day = month + '-01';
const toss = '토스 간편결제';
const naver = '네이버페이 간편결제';
const routes = [{ service: toss, field: 'institution', value: '가상 경로 A' }];
const base = { amount: -12000, description: '가상 매장', occurred_kst: day + 'T10:00:10' };
const debit = { ...base, transaction_type: '출금', institution: routes[0].value };
const card = { ...base, transaction_type: '체크카드결제' };
const label = { ...base, transaction_type: '지출', payment_method: toss, currency: 'KRW', category: '식비' };

function fixture(t, outgoing, bank) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  for (const m of migrations.filter(m => m.version >= 50 && m.version <= 57)) m.up(db);
  const ids = {};
  for (const [name, type] of [['A','money'], ['B','money'], ['W','wallet'], ['P','points']]) {
    ids[name] = addAccount(db, 'account', name).id;
    setEconomicType(db, ids[name], type);
    addAlias(db, 'banksalad', name, 'account', ids[name]);
  }
  addAlias(db, 'toss', 'A', 'account', ids.A);
  let sequence = 0;
  function select(source, entries, replace = false, period = month) {
    const rows = entries.map((r, i) => ({ sheet: source, number: i + 1, raw: '[]', kind: 'transaction', ...r }));
    const { id } = saveImport(db, { source, account: source === 'toss' ? 'A' : null,
      digest: String(++sequence).padStart(64, '0'), start: period + '-01', end: period + '-28', rows });
    selectMonth(db, replace, period, id);
  }
  select('toss', outgoing);
  select('banksalad', bank);
  const read = () => classifyMonth(db, month, routes);
  return { db, ids, select, read, info: () => diagnostics(read()).payments[0] };
}

test('second route, minute full name and split tender count only the primary and wallet', t => {
  const later = day + 'T10:00:58';
  const { db, read } = fixture(t, [debit, { ...card, amount: -17, description: ' Shop   A ' }], [
    { ...label, description: '다른 이름' }, { ...label, payment_method: naver, amount: -17, description: 'shop a', occurred_kst: later },
    { ...label, payment_method: 'W', amount: -5000 }, { ...label, payment_method: 'P', amount: -3000 },
  ]);
  const raw = report(db, month);
  const result = read();
  const d = diagnostics(result);
  assert.deepEqual(d.payments.map(p => p.stage), ['second', 'minute']);
  assert.deepEqual([d.confirmed, d.held, d.new_expense, d.existing_expense], [2, 0, 12000, 17]);
  assert.equal(statistics(result).total.gross_expense, 17017);
  assert.equal(statistics(result).total.points_used, 3000);
  assert.equal(statistics(result).review.count, 0);
  const primary = result.rows.find(r => r.reason === 'linked_payment');
  assert.equal(primary.payment.original_reason, 'insufficient_evidence');
  assert.equal(primary.payment.category, '식비');
  assert.deepEqual(primary.payment.auxiliary, d.payments[0].reference);
  assert.equal(d.payments[0].source.row_number, primary.primary.row_number);
  assert.deepEqual(report(db, month), raw);
  assert.equal(raw.counts.review, 2);
});

test('no time-only, partial-name, conflicting route, date-only or uncertain matches', t => {
  const { db, info } = fixture(t, [debit], [{ ...label, description: '가상' }]);
  assert.equal(diagnostics(classifyMonth(db, month)).held, 1);
  assert.throws(() => classifyMonth(db, month, [{ ...routes[0], value: '토스' }]));
  assert.equal(info().stage, 'second');
  for (const change of [{ payment_method: naver }, { occurred_kst: day }, { currency: 'USD' },
    { transaction_type: '이체' }, { category: '머니충전' }, { description: '결제취소' }, { amount: 12000 }]) {
    assert.equal(fixture(t, [debit], [{ ...label, ...change }]).info().status, 'held');
  }
  const minute = fixture(t, [card], [{ ...label, occurred_kst: day + 'T10:00' }]);
  assert.equal(diagnostics(classifyThrough(minute.db, month, base.occurred_kst).at(-1)).payments[0].reason, 'uncertain_time');
});

test('both services share one frozen pool, including blocked sources, other banks and wallets', t => {
  const second = { ...label, payment_method: naver, occurred_kst: day + 'T10:00:50' };
  const { db, read } = fixture(t, [debit], [label, second]);
  assert.deepEqual(diagnostics(read()).payments.map(p => p.reason), ['shared_source','shared_source']);
  const past = classifyThrough(db, month, base.occurred_kst, routes).at(-1);
  assert.equal(diagnostics(past).confirmed, 1);
  assert.equal(diagnostics(past).payments.length, 1);
  assert.equal(fixture(t, [debit, card], [label]).info().reason, 'multiple_sources');
  for (const payment_method of ['B','W']) {
    const other = { ...label, payment_method };
    assert.equal(fixture(t, [], [label, other]).info().reason, 'diagnostic_only');
    assert.equal(fixture(t, [debit], [label, other]).info().reason, 'multiple_sources');
  }
  const bank = { ...label, payment_method: 'A' };
  assert.equal(fixture(t, [debit], [bank, label]).info().reason, 'already_matched');
  const collision = fixture(t, [debit], [bank, bank, label]).info();
  assert.equal(collision.reason, 'multiple_sources');
  assert.ok(collision.candidates.some(c => c.blocked === 'second_collision'));
});

test('excluded, savings and refund reservations block promotion; current selection controls links', t => {
  const { db, ids, info, select, read } = fixture(t, [debit], [label]);
  setIncluded(db, ids.A, false);
  assert.equal(info().reason, 'excluded_account');
  setIncluded(db, ids.A, true);
  assert.equal(info().status, 'confirmed');
  select('toss', [], true);
  assert.equal(info().reason, 'no_candidate');
  assert.equal(statistics(read()).total.gross_expense, 0);
  select('toss', [card, { ...card, amount: 12000, occurred_kst: day + 'T11:00:00' }], true);
  assert.equal(info().reason, 'relation_conflict');
  assert.equal(statistics(read()).total.refund, 12000);
  select('toss', [debit], true);
  const asset = managed.register(db, { name: '가상저축', mode: 'transaction_tracked' });
  managed.rule(db, { asset_id: asset.id, field: 'description', value: base.description, unique: true });
  assert.equal(info().status, 'held');
  assert.equal(statistics(read()).total.savings, 12000);
});

test('transfers and charges remain intact and a promoted withdrawal cannot seed a later refund', t => {
  for (const method of ['B', 'W']) {
    const bank = { ...label, payment_method: 'A', transaction_type: '이체', category: '저축' };
    const { read, info } = fixture(t, [debit], [label, bank, { ...bank, payment_method: method, amount: 12000 }]);
    assert.equal(info().status, 'held');
    assert.equal(statistics(read()).total[method === 'B' ? 'transfer' : 'charge'], 12000);
  }
  for (const original of [card, debit]) {
    const { db, select } = fixture(t, [original], [label]);
    select('toss', [{ ...card, amount: 12000, occurred_kst: '2031-02-01T10:00:10' }], false, '2031-02');
    const [jan, feb] = classifyThrough(db, '2031-02', undefined, routes);
    assert.equal(diagnostics(jan).confirmed, original === card ? 0 : 1);
    assert.equal(statistics(feb).total.refund, original === card ? 12000 : 0);
  }
});

test('CLI uses the same optional stdin routes for diagnostics, classification and stats', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ledger-payments-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { db } = fixture(t, [debit], [{ ...label, description: '별도 매장' }]);
  await db.backup(path.join(root, 'galpi.db'));
  function cli(command, configured = true) {
    const args = [path.resolve(__dirname, '../scripts/ledger.js'), command, month];
    if (configured) args.push('--routes-stdin');
    const child = require('node:child_process').spawnSync(process.execPath, args, {
      cwd: root, env: { ...process.env, GALPI_DATA_DIR: root }, encoding: 'utf8', input: JSON.stringify(routes),
    });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  }
  assert.equal(cli('payments', false).held, 1);
  assert.equal(cli('payments').new_expense, 12000);
  assert.equal(cli('classify').rows.filter(r => r.payment?.status === 'confirmed').length, 2);
  assert.equal(cli('stats').total.gross_expense, 12000);
  assert.equal(cli('summary', false).review, 1);
});

test('a future source cannot reserve the cutoff pair, and removal restores the original result', t => {
  const { db, select, read } = fixture(t, [debit], [label]);
  const past = () => classifyThrough(db, month, base.occurred_kst, routes).at(-1);
  const original = past();
  assert.equal(diagnostics(original).confirmed, 1);
  select('toss', [debit, { ...card, occurred_kst: day + 'T10:00:50' }], true);
  const current = past();
  assert.equal(diagnostics(current).confirmed, 1);
  assert.deepEqual(statistics(current), statistics(original));
  assert.equal(diagnostics(read()).held, 1);
  select('toss', [debit], true);
  assert.equal(diagnostics(read()).confirmed, 1);
  assert.equal(statistics(read()).total.gross_expense, 12000);
});

const positive = { ...label, amount: 12000, transaction_type: '취소' };

test('simultaneous refund hint blocks promotion without reversing an existing expense', t => {
  for (const source of [debit, card]) {
    const { read } = fixture(t, [source], [label, positive]);
    const result = read();
    const [purchase, cancellation] = diagnostics(result).payments;
    assert.equal(purchase.reason, 'refund_candidate');
    assert.deepEqual(purchase.refund_candidates, [cancellation.reference]);
    assert.equal(purchase.candidates.length, 1);
    assert.equal(statistics(result).total.gross_expense, source === card ? 12000 : 0);
    assert.equal(statistics(result).total.refund, 0);
    assert.equal(statistics(result).review.count, 2);
  }
});

test('all prior purchases retain all cross-month positive references only through the cutoff', t => {
  const later = day + 'T11:00:00';
  const { db, select } = fixture(t, [debit, { ...debit, occurred_kst: later }],
    [label, { ...label, occurred_kst: later }]);
  const next = '2031-02';
  const at = next + '-01T10:00:10';
  const first = { ...positive, occurred_kst: at, description: '  가상   매장 ' };
  const through = cutoff => diagnostics(classifyThrough(db, next, cutoff, routes)[0]);
  const before = through(next + '-01T10:00:09');
  assert.equal(before.confirmed, 2);
  select('banksalad', [first, { ...first, occurred_kst: next + '-01T10:00:11' }], false, next);
  assert.deepEqual(through(next + '-01T10:00:09'), before);
  for (const purchase of through(at).payments) {
    assert.equal(purchase.reason, 'refund_candidate');
    assert.equal(purchase.refund_candidates.length, 1);
  }
  const [jan, feb] = classifyThrough(db, next, undefined, routes);
  const refs = diagnostics(feb).payments.map(p => p.reference);
  assert.equal(refs.length, 2);
  for (const p of diagnostics(jan).payments) assert.deepEqual(p.refund_candidates, refs);
  assert.equal(statistics(jan).total.gross_expense, 0);
});

test('earlier or unrelated positives do not block a purchase; shared minute precision does', t => {
  const { info } = fixture(t, [debit], [label, { ...positive, payment_method: naver },
    { ...positive, description: '가상 매장 2' }, { ...positive, amount: 11999 },
    { ...positive, occurred_kst: day + 'T10:00:09' }]);
  assert.equal(info().status, 'confirmed');
  const minute = fixture(t, [debit], [label, { ...positive, occurred_kst: day + 'T10:00' }]);
  assert.equal(minute.info().reason, 'refund_candidate');
});
