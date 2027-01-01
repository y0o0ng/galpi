'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations, runDatabaseMigrations } = require('../lib/database-migrations');
const { write, list, history } = require('../lib/ledger/budgets');
const { summary } = require('../lib/ledger/budget-summary');

const month = '2032-02';
const at = '2032-02-15T12:00:00';
const now = Date.parse(at + '+09:00');
const base = { scope: 'default', month, mode: 'manual', amount: 1000 };
const move = { month, from: '카페', to: '교통', amount: 300, request_id: 'move1' };

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  for (const m of migrations.filter(m => m.version >= 50)) m.up(db);
  return {
    db,
    set: (data, ms = 0) => write(db, 'set', data, { now: now + ms }),
    cancel: data => write(db, 'cancel', data, { now }),
    transfer: data => write(db, 'transfer', data, { now }),
    read: (period = month, options) => summary(db, period, { now, ...options }),
  };
}

test('effective defaults, overrides, cancellation and idempotence retain history', t => {
  const { db, set, cancel, read } = fixture(t);
  const first = set(base);
  assert.deepEqual(set(base), first);
  set({ ...base, month: '2032-04', amount: 500 });
  set({ ...base, month: '2032-03', amount: 750 });
  assert.equal(read().amount, 1000);
  assert.equal(read('2032-03').amount, 750);
  assert.equal(read('2032-04').amount, 500);
  set({ ...base, scope: 'override', amount: 0 });
  assert.equal(read().amount, 0);
  assert.equal(read().usage_percent, null);
  const clear = { month, scope: 'override' };
  assert.deepEqual(cancel(clear), cancel(clear));
  assert.equal(read().setting.event_id, first.id);
  cancel({ month: '2032-03', scope: 'default' });
  assert.equal(read('2032-03').amount, null);
  assert.equal(read('2032-04').amount, 500);
  assert.equal(history(db, { now }).length, 6);
});

test('calculated shortfall, unset and invalid input', t => {
  const { set, read } = fixture(t);
  assert.equal(read().remaining, null);
  assert.equal(read().daily_available, null);
  const calc = { month, scope: 'default', mode: 'calculated', expected_income: 10, savings_goal: 60 };
  set(calc);
  assert.equal(read().amount, -50);
  assert.equal(read().remaining, -50);
  assert.equal(read().over_budget, 50);
  assert.equal(read().daily_available, 0);
  set({ ...calc, expected_income: 1060 });
  assert.equal(read().amount, 1000);
  for (const amount of [-1, 0.2, Number.MAX_SAFE_INTEGER + 1, '100', null, true]) {
    assert.throws(() => set({ ...base, amount }));
    assert.throws(() => set({ ...calc, savings_goal: amount }));
  }
  assert.throws(() => set({ ...base, month: '2032-13' }));
  assert.throws(() => set({ ...calc, category: '교통' }));
  assert.throws(() => set({ ...base, now: 0 }));
});

test('same-second settings, moves and explicit historical cutoff use only available events', t => {
  const { db, set, read } = fixture(t);
  set(base);
  set({ ...base, category: move.from });
  set({ ...base, amount: 1500 }, 1);
  write(db, 'transfer', move, { now: now + 2 });
  assert.equal(read().amount, 1000);
  assert.equal(read(month, { now: now + 1 }).categories.length, 1);
  const later = read(month, { now: now + 2 });
  assert.equal(later.amount, 1500);
  assert.equal(later.categories.length, 2);
  assert.deepEqual(read(month, { now: now + 2000, cutoff: at }), read());
  assert.equal(history(db, { cutoff: at }).length, 2);
  assert.throws(() => read(month, { cutoff: at + '.999' }));
});

test('monthly transfers conserve total and roll back overdrafts and invalidating changes', t => {
  const { db, set, transfer, read, cancel } = fixture(t);
  set({ ...base, amount: 500 });
  set({ ...base, category: move.from });
  set({ ...base, category: move.to, amount: 0 });
  set({ ...base, category: move.from, amount: 700, scope: 'override' });
  assert.equal(read().allocated, 700);
  const item = transfer(move);
  assert.deepEqual(transfer(move), item);
  const result = read();
  assert.deepEqual(result.categories.map(c => c.amount), [400, 300]);
  assert.equal(result.allocated, 700);
  assert.equal(result.overallocated, 200);
  assert.equal(result.allocation_difference, -200);
  const before = history(db, { now });
  assert.throws(() => transfer({ ...move, amount: 10 }));
  assert.throws(() => transfer({ ...move, amount: 401, request_id: 'move2' }));
  assert.throws(() => set({ ...base, category: move.from, scope: 'override', amount: 299 }));
  assert.deepEqual(history(db, { now }), before);
  cancel({ month, scope: 'override', category: move.from });
  assert.deepEqual(read().categories.map(c => c.amount), [700, 300]);
  assert.deepEqual(read('2032-03').categories.map(c => c.amount), [1000, 0]);
  assert.deepEqual(list(db, month, { now })[1].transfer_ids, [item.id]);
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('KST leap day, month start, past and future use inclusive days', t => {
  const { set, read } = fixture(t);
  set(base, -40 * 86400000);
  const days = cutoff => read(month, { cutoff });
  assert.equal(days('2032-01-31T23:59:59').remaining_days, 29);
  assert.equal(days('2032-02-01T00:00:00').daily_available, 34);
  assert.equal(days('2032-02-29T23:59:59').daily_available, 1000);
  assert.equal(days('2032-03-01T00:00:00').remaining_days, 0);
  assert.equal(days('2032-03-01T00:00:00').daily_available, null);
  assert.equal(read().recurring_expense_forecast, 0);
});

test('CLI migrates, masks free labels and IDs, and queries without changing the file', t => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'budget-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'galpi.db');
  const db = new Database(file);
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations.filter(m => m.version <= 60)) {
    if (m.version >= 50) m.up(db);
    db.prepare('INSERT INTO schema_version VALUES (?,?)').run(m.version, m.name);
  }
  assert.equal(runDatabaseMigrations(db).currentVersion, 66);
  assert.deepEqual(runDatabaseMigrations(db).applied, []);
  db.close();
  function cli(name, input, ...args) {
    const r = require('node:child_process').spawnSync(process.execPath, ['scripts/ledger.js','budget-' + name,...args],
      { encoding: 'utf8', input: JSON.stringify(input), env: { ...process.env, GALPI_DATA_DIR: dir,
        DOTENV_CONFIG_PATH: path.join(dir, '.env') } });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /비공개|move1/);
    return JSON.parse(r.stdout);
  }
  cli('set', base);
  cli('set', { ...base, category: '비공개' });
  cli('transfer', { ...move, from: '비공개' });
  cli('cancel', { scope: 'default', month });
  const before = fs.readFileSync(file);
  assert.equal(cli('history', {}).length, 4);
  assert.equal(cli('list', {}, month).length, 2);
  assert.equal(cli('summary', [], month, '--routes-stdin').allocated, 1000);
  assert.equal(cli('summary', {}, month, '--cutoff', '2000-01-01T00:00:00').allocated, 0);
  assert.ok(before.equals(fs.readFileSync(file)));

  const active = require('../lib/ledger/notifications/reconcile').kst(Date.now()).slice(0,7);
  const local = new Database(file);
  goals.write(local, 'set', { name: '비공개', memo: '비공개', type: 'net_worth', month: active,
    mode: 'manual', monthly_amount: 400, include_in_budget: true, target_amount: 1000 });
  local.close();
  cli('set', { ...calculated, month: active, scope: 'override' });
  const saved = fs.readFileSync(file);
  const total = cli('list', {}, active).find(s => s.category === null);
  assert.equal(total.amount, 600);
  assert.deepEqual(cli('summary', {}, active).setting, total);
  assert.ok(saved.equals(fs.readFileSync(file)));
});

test('later transfers constrain retroactive defaults and unsafe aggregate allocations roll back', t => {
  const { set, transfer, read } = fixture(t);
  set({ ...base, category: move.from });
  transfer({ ...move, month: '2032-04' });
  assert.throws(() => set({ ...base, category: move.from, month: '2032-03', amount: 200 }));
  assert.equal(read('2032-04').categories[0].amount, 700);
  set({ ...base, category: move.from, scope: 'override', amount: 0 });
  assert.throws(() => set({ ...base, category: move.to, amount: Number.MAX_SAFE_INTEGER }));
  assert.equal(read().allocated, 0);
});

const goals = require('../lib/ledger/goals');
const managed = require('../lib/ledger/managed-assets');
const recurring = require('../lib/ledger/recurring-expenses');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const { addAccount, addAlias } = require('../lib/ledger/accounts');

const calculated = { month, scope: 'default', mode: 'calculated', expected_income: 1000, savings_goal: 100 };

function linked(t) {
  const f = fixture(t);
  const { db } = f;
  f.set(calculated);
  const asset = name => managed.register(db, { name, mode: 'transaction_tracked' }).id;
  let seq = 0;
  function goal(amount, asset_id = null, extra = {}, ms = 0) {
    return goals.write(db, 'set', { month, name: '가상 목표' + ++seq, target_amount: 1000,
      type: asset_id === null ? 'net_worth' : 'managed_asset', asset_id,
      mode: amount === null ? 'automatic' : 'manual', monthly_amount: amount,
      include_in_budget: true, ...extra }, { now: now + ms }).goal_id;
  }
  function check(period = month, options = {}) {
    const view = f.read(period, options);
    const setting = list(db, period, { now, ...options }).find(s => s.category === null);
    assert.deepEqual(view.setting, setting);
    return view;
  }
  return { ...f, asset, goal, check };
}

test('calculated budgets use the largest of the minimum, net worth maximum and grouped asset maxima', t => {
  const { db, asset, goal, check } = linked(t);
  const a = asset('A'), b = asset('B');
  assert.equal(check().amount, 900);
  assert.deepEqual(check().setting.savings_basis, {
    minimum: 100, net_worth: 0, managed_assets: 0, assets: [], plans: [], unknown: [],
  });
  goal(50);
  goal(80, a);
  goal(900, null, { include_in_budget: false });
  assert.equal(check().setting.effective_savings, 100);
  goal(450);
  goal(300);
  assert.equal(check().amount, 550);
  goal(400, a);
  goal(700, b);
  goal(300, b);
  const result = check();
  const basis = result.setting.savings_basis;
  assert.deepEqual([basis.minimum, basis.net_worth, basis.managed_assets], [100,450,1100]);
  assert.deepEqual(basis.assets, [{ asset_id: a, amount: 400 }, { asset_id: b, amount: 700 }]);
  assert.equal(result.amount, -100);
  assert.equal(result.over_budget, 100);
  assert.equal(result.daily_available, 0);
  assert.equal(history(db, { now })[0].savings_goal, 100);
});

test('unknown plan propagates through dependent totals only, manual and category budgets stay independent', t => {
  const { db, asset, goal, set, check } = linked(t);
  const a = asset('A');
  goal(600);
  goal(300, a);
  const id = goal(null, a, { deadline: month });
  set({ ...base, category: '식비', amount: 400 });
  recurring.write(db, 'set', { month, kind: 'fixed', name: '가상', amount: 200, category: '기타', due_day: 28 }, { now });
  const r = check();
  assert.equal(r.setting.effective_savings, null);
  assert.equal(r.setting.savings_basis.managed_assets, null);
  assert.equal(r.setting.savings_basis.net_worth, 600);
  assert.deepEqual(r.setting.savings_basis.unknown, [{ goal_id: id, reasons: ['missing_records'] }]);
  for (const key of ['amount','remaining','over_budget','usage_percent','available_after_recurring',
    'daily_available','allocation_difference','unallocated','overallocated']) assert.equal(r[key], null, key);
  assert.equal(r.net_expense, 0);
  assert.equal(r.recurring_expense_forecast, 200);
  assert.equal(r.allocated, 400);
  assert.equal(r.categories[0].remaining, 400);
  assert.equal(r.remaining_days, 15);
  set({ ...base, scope: 'override' });
  assert.equal(check().available_after_recurring, 800);
  assert.equal(check().unallocated, 600);
});

test('actual tracked payment achieves goal without changing opening plan or double charging spending', t => {
  const { db, goal, asset, check, set } = linked(t);
  const asset_id = asset('가상 원금');
  managed.record(db, { asset_id, at: '2032-01', kind: 'deposit', amount: 700 });
  managed.rule(db, { asset_id, field: 'description', value: '가상납입', unique: true });
  goal(null, asset_id, { deadline: month });
  set({ ...base, category: '교통', amount: 800 });
  recurring.write(db, 'set', { month, name: '가상 구독', kind: 'fixed', category: '구독', amount: 100, due_day: 25 }, { now });
  assert.equal(check().amount, 700);
  addAlias(db, 'toss', 'A', 'account', addAccount(db, 'account', 'A').id);
  const rows = [['가상납입','출금',-300],['가상점','체크카드결제',-150],['가상 급여','입금',5000]]
    .map(([description, transaction_type, amount], i) => ({ description, transaction_type, amount,
      kind: 'transaction', sheet: '가상', raw: '[]', number: i+1, occurred_kst: month + '-16T10:00:0' + i }));
  const { id } = saveImport(db, { source: 'toss', account: 'A', start: month+'-01', end: month+'-29',
    digest: 'a'.repeat(64), rows });
  selectMonth(db, false, month, id);
  const later = { now: Date.parse('2032-02-16T12:00:00+09:00') };
  assert.equal(require('../lib/ledger/goal-checkpoints').run(db, later.now), 0);
  const g = goals.summary(db, month, later).items[0];
  assert.equal(g.recommended_amount, 0);
  assert.equal(g.plan.recommended_amount, 300);
  const before = db.serialize();
  const r = check(month, later);
  assert.equal(r.amount, 700);
  assert.equal(r.net_expense, 150);
  assert.equal(r.remaining, 550);
  assert.equal(r.overallocated, 100);
  assert.equal(r.available_after_recurring, 450);
  assert.equal(r.daily_available, 32);
  assert.deepEqual(check(month, later), r);
  assert.ok(before.equals(db.serialize()));
});

test('goals respect same-second changes, scheduled start, closure and KST month-end cutoff', t => {
  const { db, goal, check } = linked(t);
  const id = goal(200);
  goals.write(db, 'set', { goal_id: id, monthly_amount: 400 }, { now: now+1 });
  goals.write(db, 'close', { goal_id: id, month: '2032-03' }, { now: now+2 });
  goal(800, null, { month: '2032-03' }, 3);
  assert.equal(check(month, { now: now+3, cutoff: at }).amount, 800);
  assert.equal(check(month, { now: now+3 }).amount, 600);
  const march = Date.parse('2032-03-01T00:00:00+09:00');
  assert.equal(check(month, { now: march-1 }).amount, 600);
  assert.equal(check('2032-03', { now: march }).amount, 200);
  goal(950, null, {}, march-now);
  assert.equal(check(month, { now: march }).amount, 600);
  assert.equal(check('2032-03', { now: march }).amount, 50);
});

test('missing automatic deadline and future plans are explicit, unsafe sums are rejected', t => {
  const { goal, check, asset } = linked(t);
  const id = goal(null);
  assert.equal(check().amount, null);
  assert.equal(check().setting.savings_basis.unknown[0].goal_id, id);
  assert.ok(check().setting.savings_basis.unknown[0].reasons.includes('missing_deadline'));
  assert.equal(check('2032-03').setting.savings_basis.unknown[0].reasons[0], 'plan_not_available');
  goal(Number.MAX_SAFE_INTEGER, asset('A'));
  goal(1, asset('B'));
  assert.throws(() => check(), TypeError);
});

test('opting out and closing remove a goal only when effective, even if its plan is unknown', t => {
  const { db, goal, check, asset } = linked(t);
  goal(300, asset('A'));
  const id = goal(null, null, { deadline: month });
  const missing = check().setting;
  assert.equal(missing.savings_basis.managed_assets, 300);
  assert.equal(missing.savings_basis.net_worth, null);
  assert.deepEqual(missing.savings_basis.unknown, [{ goal_id: id, reasons: ['missing_snapshot'] }]);
  goals.write(db, 'set', { goal_id: id, include_in_budget: false }, { now: now+1 });
  assert.equal(check(month, { now: now+1 }).amount, 700);
  goals.write(db, 'set', { goal_id: id, include_in_budget: true }, { now: now+2 });
  assert.equal(check(month, { now: now+2 }).amount, null);
  goals.write(db, 'close', { goal_id: id }, { now: now+3 });
  assert.equal(check(month, { now: now+3 }).amount, 700);
  assert.equal(check(month, { now: now+3, cutoff: at }).amount, null);
});
