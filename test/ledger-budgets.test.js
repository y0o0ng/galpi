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
  assert.equal(read().recurring_expense_forecast, null);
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
  assert.equal(runDatabaseMigrations(db).currentVersion, 61);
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
