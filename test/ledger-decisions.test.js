'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { addAccount, addAlias, setEconomicType, setIncluded } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const { classifyMonth } = require('../lib/ledger/classify');
const { report } = require('../lib/ledger/match');
const { reference } = require('../lib/ledger/relations');
const { statistics } = require('../lib/ledger/statistics');
const { save, cancel, history } = require('../lib/ledger/decisions');
const { inbox, detail } = require('../lib/ledger/review');
const managed = require('../lib/ledger/managed-assets');
const balances = require('../lib/ledger/asset-balances');

const month = '2032-04';
const day = month + '-01';
const debit = { occurred_kst: day + 'T10:00:00', transaction_type: '출금', description: '가상', amount: -120 };
const credit = { ...debit, transaction_type: '입금', amount: 120 };
const card = { ...debit, transaction_type: '체크카드결제' };
const bank = { ...debit, payment_method: 'A', transaction_type: '지출', currency: 'KRW', category: '원본' };
const label = { ...bank, payment_method: '토스 간편결제', description: '다른 이름', occurred_kst: day + 'T11:01:00' };

function fixture(t, toss, salad = []) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  for (const m of migrations.filter(m => m.version >= 50)) m.up(db);
  const ids = {};
  for (const name of ['A', 'B']) {
    ids[name] = addAccount(db, 'account', name).id;
    addAlias(db, 'banksalad', name, 'account', ids[name]);
  }
  addAlias(db, 'toss', 'A', 'account', ids.A);
  let seq = 0;
  function select(source, list, replace = true) {
    const rows = list.map((r, i) => ({ ...r, sheet: source, number: i + 1, raw: '[]', kind: 'transaction' }));
    const { id } = saveImport(db, { source, account: source === 'toss' ? 'A' : null, rows,
      digest: String(++seq).padStart(64, '0'), start: day, end: month + '-30' });
    selectMonth(db, replace, month, id);
  }
  select('toss', toss, false);
  select('banksalad', salad, false);
  const read = routes => classifyMonth(db, month, routes);
  const ref = (source, n = 1) => reference(read().rows.find(r => r.primary.source === source && r.primary.row_number === n));
  const write = db.transaction((kind, data) => save(db, kind, { month, ...data }, classifyMonth)).immediate;
  const classify = (classification, data = {}) => write('classify', { target: data.target ?? ref('toss'), classification, ...data });
  const link = (n = 1) => write('link', { target: ref('banksalad', n), partner: ref('toss') });
  return { db, ids, select, read, ref, classify, link, write };
}

test('classification history, replay, sign checks, categories and cancellation preserve raw results', t => {
  const { db, read, ref, classify } = fixture(t, [debit, credit]);
  const raw = report(db, month);
  assert.equal(inbox(read()).items.length, 2);
  assert.throws(() => classify('income'));
  assert.throws(() => classify('refund'));
  const a = classify('expense', { category: '식비', note: '확인' });
  assert.equal(classify('expense', { category: '식비', note: '확인' }).id, a.id);
  assert.equal(history(db, month).length, 1);
  assert.throws(() => classify('savings'));
  classify('income', { target: ref('toss', 2) });
  assert.equal(inbox(read()).items.length, 0);
  assert.equal(statistics(read()).total.income, 120);
  assert.equal(statistics(read()).total.gross_expense, 120);
  classify('savings', { id: a.id });
  const row = detail(read(), ref('toss'));
  assert.equal(row.manual.previous.category, '식비');
  assert.equal(row.automatic.classification, 'unclassified');
  assert.equal(statistics(read()).total.savings, 120);
  assert.deepEqual(balances.links(db, month), []);
  cancel(db, a);
  cancel(db, a);
  assert.deepEqual(history(db, month).filter(d => d.id === a.id).map(d => d.action), ['create','change','cancel']);
  assert.equal(statistics(read()).total.unclassified.count, 1);
  assert.deepEqual(report(db, month), raw);
});

test('matched primary supports edits and additional manual payment without losing counterpart', t => {
  const { db, read, ref, classify, link, ids } = fixture(t, [card], [bank, label, label]);
  const raw = report(db, month);
  const d = classify('transfer');
  assert.equal(statistics(read()).total.transfer, 120);
  cancel(db, d);
  assert.equal(classify('expense', { target: ref('banksalad', 2) }).reason, 'payment_requires_link');
  cancel(db, { id: 2 });
  const l = link(2);
  assert.equal(l.status, 'applied');
  assert.equal(link(2).id, l.id);
  assert.throws(() => link(3));
  const row = detail(read(), ref('toss'));
  assert.equal(row.status, 'matched');
  assert.equal(row.counterpart.row_number, 1);
  assert.equal(row.auxiliary.category, '원본');
  assert.equal(row.payment.auxiliary.row_number, 2);
  assert.equal(statistics(read()).total.gross_expense, 120);
  assert.equal(statistics(read()).review.count, 1);
  assert.equal(inbox(read()).items.length, 1);
  assert.deepEqual(report(db, month), raw);
  setIncluded(db, ids.A, false);
  assert.equal(read().decisions[0].reason, 'excluded_account');
  assert.equal(statistics(read()).total.gross_expense, 0);
  assert.equal(inbox(read()).items.some(r => r.primary.account_id === ids.A), false);
});

test('restore only unique identities, including precision, nulls, balance and original multiplicity', t => {
  const { classify, select, read } = fixture(t, [debit]);
  classify('expense');
  select('toss', [credit, debit]);
  assert.equal(read().decisions[0].restored, true);
  assert.equal(read().decisions[0].current_target.row_number, 2);
  assert.equal(statistics(read()).total.gross_expense, 120);
  select('toss', [debit, debit]);
  assert.equal(read().decisions[0].reason, 'ambiguous_current');
  assert.equal(inbox(read()).items.length, 2);
  for (const change of [{ balance: 0 }, { institution: '' }, { occurred_kst: day }, { description: '변경' }]) {
    select('toss', [{ ...debit, ...change }]);
    assert.equal(read().decisions[0].reason, 'missing_or_changed');
    assert.equal(statistics(read()).total.gross_expense, 0);
  }
  select('toss', []);
  assert.equal(inbox(read()).decision_reviews.length, 1);
  const dup = fixture(t, [debit, debit]);
  dup.classify('expense');
  assert.equal(statistics(dup.read()).total.gross_expense, 120);
  dup.select('toss', [debit]);
  assert.equal(dup.read().decisions[0].reason, 'ambiguous_original');
});

test('link requires both current endpoints and matching signed won amounts', t => {
  for (const change of [{ amount: -100 }, { amount: 120 }, { currency: 'USD' }]) {
    assert.throws(() => fixture(t, [debit], [{ ...label, ...change }]).link());
  }
  const { read, link, select } = fixture(t, [debit], [label]);
  link();
  select('banksalad', [label]);
  select('toss', [debit]);
  assert.equal(read().decisions[0].restored, true);
  assert.equal(statistics(read()).total.gross_expense, 120);
  select('banksalad', []);
  assert.equal(statistics(read()).total.gross_expense, 0);
  assert.equal(read().decisions[0].status, 'review');
});

test('automatic relations and managed principal are protected', t => {
  const move = { ...bank, transaction_type: '이체', category: '내계좌이체' };
  for (const type of ['money','wallet']) {
    const f = fixture(t, [debit], [move, { ...move, payment_method: 'B', amount: 120 }]);
    setEconomicType(f.db, f.ids.B, type);
    assert.equal(f.classify('expense').reason, 'protected_relation');
    assert.equal(statistics(f.read()).total[type === 'money' ? 'transfer' : 'charge'], 120);
  }
  const refund = fixture(t, [card, { ...card, amount: 120, occurred_kst: day + 'T12:00:00' }]);
  assert.equal(refund.classify('excluded').reason, 'protected_relation');
  assert.equal(statistics(refund.read()).total.refund, 120);
  const f = fixture(t, [debit]);
  const { id } = managed.register(f.db, { name: '가상', mode: 'transaction_tracked' });
  managed.rule(f.db, { asset_id: id, field: 'description', value: debit.description, unique: true });
  managed.record(f.db, { asset_id: id, kind: 'check', at: month, amount: 120 });
  assert.equal(f.classify('expense').reason, 'managed_savings');
  assert.equal(balances.checks(f.db, id)[0].difference, 0);
  assert.equal(statistics(f.read()).total.savings, 120);
});

test('a new automatic route holds manual changes without touching the original decision', t => {
  const f = fixture(t, [debit], [{ ...label, occurred_kst: debit.occurred_kst }]);
  f.classify('excluded');
  const routes = [{ service: label.payment_method, field: 'description', value: debit.description }];
  assert.equal(f.read(routes).decisions[0].reason, 'automatic_payment');
  assert.equal(statistics(f.read(routes)).total.gross_expense, 120);
  assert.equal(statistics(f.read()).total.gross_expense, 0);
});

test('a resolved Phase 2 review retains provenance and enters statistics only once', t => {
  const f = fixture(t, [], [{ ...bank, payment_method: '미등록' }]);
  const target = f.ref('banksalad');
  assert.equal(statistics(f.read()).review.count, 1);
  f.classify('expense', { target });
  const result = f.read();
  assert.equal(result.rows[0].status, 'review');
  assert.equal(result.rows[0].automatic.reason, 'phase2_review');
  assert.equal(statistics(result).review.count, 0);
  assert.equal(statistics(result).by_source.unverified.gross_expense, 120);
  assert.equal(inbox(result).items.length, 0);
});

test('future manual partner does not affect an earlier cutoff and a resolved link can be revoked', t => {
  const f = fixture(t, [debit], [label]);
  const past = () => require('../lib/ledger/classify').classifyThrough(f.db, month, debit.occurred_kst)[0];
  const before = past();
  const decision = f.link();
  assert.deepEqual(past(), before);
  assert.equal(statistics(f.read()).total.gross_expense, 120);
  cancel(f.db, decision);
  assert.equal(statistics(f.read()).total.gross_expense, 0);
  assert.equal(statistics(f.read()).review.count, 1);
});

test('CLI uses protected input, shares routes and reopens history in a separate process', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ledger-review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const f = fixture(t, [debit], [{ ...label, occurred_kst: debit.occurred_kst }]);
  f.db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations) f.db.prepare('INSERT INTO schema_version VALUES (?,?)').run(m.version, m.name);
  await f.db.backup(path.join(root, 'galpi.db'));
  function cli(command, input, args = []) {
    const result = require('node:child_process').spawnSync(process.execPath,
      [path.resolve(__dirname, '../scripts/ledger.js'), command, ...args], {
        cwd: root, env: { ...process.env, GALPI_DATA_DIR: root }, input: JSON.stringify(input), encoding: 'utf8',
      });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const target = f.ref('toss');
  const routes = [{ service: label.payment_method, field: 'description', value: debit.description }];
  const d = cli('decision-classify', { month, target, classification: 'excluded' });
  assert.equal(cli('transaction', { month, target }).classification, 'excluded');
  assert.equal(cli('review', routes, [month, '--routes-stdin']).decision_reviews[0].reason, 'automatic_payment');
  assert.equal(cli('stats', routes, [month, '--routes-stdin']).total.gross_expense, 120);
  cli('decision-cancel', { id: d.id });
  assert.equal(cli('decision-history', null, [month]).length, 2);
  cli('decision-link', { month, target: f.ref('banksalad'), partner: target });
  assert.equal(cli('decisions', null, [month])[0].status, 'applied');
  assert.equal(cli('review', null, [month]).items.length, 0);
});

test('review keeps every conflicting relation reference without duplicating the transaction', t => {
  const move = { ...bank, transaction_type: '이체', category: '내계좌이체' };
  const incoming = { ...move, payment_method: 'B', amount: 120 };
  const f = fixture(t, [debit], [move, incoming, incoming]);
  const rows = inbox(f.read()).items.filter(r => r.primary.source === 'toss');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].relation_candidates.map(r => r.row_number), [2, 3]);
  const g = fixture(t, [card, card, { ...card, amount: 120, occurred_kst: day + 'T13:00:00' }]);
  const refund = detail(g.read(), g.ref('toss', 3));
  assert.equal(refund.reason, 'refund_collision');
  assert.deepEqual(refund.candidates.map(r => r.row_number), [1, 2]);
});

test('points spending and earning cannot become cash expenses or income', t => {
  const f = fixture(t, [debit, credit]);
  setEconomicType(f.db, f.ids.A, 'points');
  const before = statistics(f.read());
  f.classify('expense');
  f.classify('income', { target: f.ref('toss', 2) });
  const result = f.read();
  assert.deepEqual(inbox(result).decision_reviews.map(d => d.reason),
    ['economic_type_conflict', 'economic_type_conflict']);
  assert.deepEqual(statistics(result), before);
  assert.equal(before.total.points_used, 120);
  assert.equal(before.total.points_earned, 120);
});

test('money, wallet and unknown accounts hold points until economic type is confirmed', t => {
  const f = fixture(t, [card]);
  const decision = f.classify('points');
  for (const type of ['money', 'wallet', 'unknown']) {
    setEconomicType(f.db, f.ids.A, type);
    const result = f.read();
    assert.equal(result.decisions[0].reason, 'economic_type_conflict');
    assert.equal(statistics(result).total.points_used, 0);
    assert.equal(statistics(result).total.gross_expense, type === 'unknown' ? 0 : 120);
  }
  setEconomicType(f.db, f.ids.A, 'points');
  const result = f.read();
  assert.equal(result.decisions[0].status, 'applied');
  assert.equal(result.rows[0].manual.id, decision.id);
  assert.equal(statistics(result).total.points_used, 120);
  assert.equal(history(f.db, month).length, 1);
  f.classify('excluded', { id: decision.id });
  assert.equal(f.read().decisions[0].status, 'applied');
  assert.equal(statistics(f.read()).total.points_used, 0);
});

test('manual payment resolves only the auxiliary and keeps the matched debit refund collision', t => {
  const refund = { ...card, amount: 120, occurred_kst: day + 'T12:00:00' };
  const f = fixture(t, [card, refund, refund], [bank, label]);
  const before = f.read();
  const original = inbox(before);
  const target = f.ref('toss');
  const debitItem = detail(before, target);
  assert.deepEqual(debitItem.reasons, ['relation_collision']);
  const decision = f.link(2);
  assert.equal(decision.status, 'applied');
  const after = f.read();
  const items = inbox(after).items;
  assert.deepEqual(items.map(reference), original.items.filter(r => r.primary.source !== 'banksalad').map(reference));
  const kept = detail(after, target);
  assert.deepEqual(kept.reasons, debitItem.reasons);
  assert.deepEqual(kept.relation_candidates, debitItem.relation_candidates);
  assert.deepEqual(kept.counterpart, debitItem.counterpart);
  assert.deepEqual(statistics(after).total, statistics(before).total);
  assert.equal(statistics(after).review.count, 0);
  cancel(f.db, decision);
  assert.deepEqual(inbox(f.read()), original);
});

test('manual expense keeps relation references even after the automatic reason is overwritten', t => {
  const move = { ...bank, transaction_type: '이체', category: '내계좌이체' };
  const incoming = { ...move, payment_method: 'B', amount: 120 };
  const f = fixture(t, [card], [move, incoming, incoming]);
  const before = detail(f.read(), f.ref('toss'));
  f.classify('expense');
  const kept = inbox(f.read()).items.filter(r => r.primary.source === 'toss');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].reason, 'manual_classification');
  assert.ok(kept[0].reasons.includes('relation_collision'));
  assert.deepEqual(kept[0].candidates, before.candidates);
});

test('both sides of Phase 2 collisions remain in review after manual classification', t => {
  const f = fixture(t, [debit], [bank, bank]);
  f.classify('expense');
  f.classify('expense', { target: f.ref('banksalad') });
  const { items } = inbox(f.read());
  assert.equal(items.length, 3);
  assert.equal(items.filter(r => r.manual && r.reasons.includes('second_collision')).length, 2);
  assert.equal(items.find(r => r.primary.source === 'toss').candidates.length, 2);
});

test('manual classification preserves independent savings review and managed principal', t => {
  const f = fixture(t, [card]);
  for (const name of ['가상1', '가상2']) {
    const { id } = managed.register(f.db, { name, mode: 'transaction_tracked' });
    managed.rule(f.db, { asset_id: id, field: 'description', value: card.description, unique: true });
  }
  const before = f.read();
  const principal = balances.history(f.db, 1, month);
  f.classify('expense', { category: '검증' });
  const after = f.read();
  assert.deepEqual(inbox(after).items.map(r => r.reasons), [['rule_conflict']]);
  assert.deepEqual(statistics(after), statistics(before));
  assert.deepEqual(balances.history(f.db, 1, month), principal);
});
