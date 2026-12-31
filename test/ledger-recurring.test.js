'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { addAccount, addAlias, setIncluded } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const { collect } = require('../lib/ledger/notifications/store');
const recurring = require('../lib/ledger/recurring-expenses');
const payments = require('../lib/ledger/recurring-payments');
const budgets = require('../lib/ledger/budgets');
const { summary } = require('../lib/ledger/budget-summary');

const month = '2032-04';
const now = Date.parse('2032-04-15T12:00:00+09:00');
const base = { month, name: '가상구독', category: '구독', kind: 'fixed', due_day: 15, amount: 1200 };
const ref = { month, recurring_id: 1 };
const description = '가상점';

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  for (const m of migrations.filter(m => m.version >= 50)) m.up(db);
  const account_id = addAccount(db, 'account', 'A').id;
  addAlias(db, 'toss', 'A', 'account', account_id);
  const rule = { account_id, rule: { description } };
  let seq = 0;
  function select(amounts, period = month, replace = false) {
    const rows = amounts.map((amount, i) => ({ amount: -amount, transaction_type: '체크카드결제',
      description, balance: 0, occurred_kst: period + '-01T12:00:00', sheet: '가상',
      number: i + 1, raw: '[]', kind: 'transaction' }));
    const { id } = saveImport(db, { source: 'toss', account: 'A', rows,
      digest: String(++seq).padStart(64, '0'), start: period + '-01', end: period + '-28' });
    selectMonth(db, replace, period, id);
  }
  const write = (action, input, ms = now) => recurring.write(db, action, input, { now: ms });
  const read = (period = month, options) => payments.summary(db, period, { now, ...options });
  const budget = options => summary(db, month, { now, ...options });
  const link = (target_key, id = 1) => payments.write(db, 'link', { month, recurring_id: id, target_key }, { now });
  return { db, rule, select, write, read, budget, link };
}

test('KST due day, overdue retention, overrides, skip, end and cutoff', t => {
  const { db, write, read, budget } = fixture(t);
  budgets.write(db, 'set', { scope: 'default', month, mode: 'manual', amount: 2800 }, { now });
  write('set', base);
  assert.equal(read().items[0].status, 'scheduled');
  assert.equal(budget().daily_available, 100);
  assert.equal(budget().remaining, 2800);
  const tomorrow = { cutoff: month + '-16T00:00:00' };
  assert.equal(read(month, tomorrow).items[0].status, 'overdue');
  assert.equal(budget(tomorrow).recurring_expense_forecast, 1200);
  write('override', { ...ref, amount: 3000 }, now + 1);
  assert.equal(budget({ now: now + 1 }).available_after_recurring, -200);
  assert.equal(budget({ now: now + 1 }).daily_available, 0);
  assert.equal(budget({ now: now + 1, cutoff: month + '-15T12:00:00' }).daily_available, 100);
  write('skip', ref, now + 2);
  assert.equal(read(month, tomorrow).items[0].status, 'skipped');
  assert.equal(budget(tomorrow).recurring_expense_forecast, 0);
  assert.equal(read('2032-05').forecast.amount, 1200);
  write('end', { ...ref, month: '2032-06' }, now + 3);
  assert.equal(read('2032-06', tomorrow).items.length, 0);
  assert.equal(read('2032-05', tomorrow).items.length, 1);
  assert.equal(recurring.history(db, { now }).length, 1);
});

test('end of month clamping and effective changes', t => {
  const { write, read } = fixture(t);
  write('set', { ...base, due_day: 31, month: '2031-02' });
  for (const [period, day] of [['2031-02',28],['2032-02',29],['2032-04',30],['2032-05',31]]) {
    assert.equal(read(period).items[0].due_date, period + '-' + day);
  }
  write('set', { ...base, recurring_id: 1, due_day: 5, end_month: '2032-05' });
  assert.equal(read().items[0].due_date, month + '-05');
  assert.equal(read('2032-06').items.length, 0);
  assert.equal(read('2032-03').items[0].due_date, '2032-03-31');
});

test('three actual completed payments, missing month, rounding and amount priority', t => {
  const { write, read, select, rule, budget } = fixture(t);
  const variable = { ...base, ...rule, kind: 'variable', month: '2032-01', amount: null };
  write('set', variable);
  select([100], '2032-01');
  select([101], '2032-02');
  assert.equal(budget().recurring_expense_forecast, null);
  assert.deepEqual(budget().recurring.unknown, [1]);
  select([101], '2032-03');
  assert.equal(read().forecast.amount, 101);
  assert.equal(read().items[0].estimate_source, 'three_month_average');
  write('set', { ...variable, ...ref, amount: 220 });
  write('override', { ...ref, amount: 250 });
  assert.equal(read().forecast.amount, 250);
  assert.equal(read('2032-05').forecast.amount, 220);
  select([300]);
  assert.equal(read().items[0].paid_amount, 300);
  assert.equal(budget().net_expense, 300);
  assert.equal(budget().recurring_expense_forecast, 0);
  assert.equal(budget().available_after_recurring, null);
});

test('unique account and description required, exclusion and competing claims protected', t => {
  const { db, write, read, select, rule, link, budget } = fixture(t);
  select([1200]);
  write('set', base);
  assert.equal(read().items[0].status, 'scheduled');
  write('set', { ...base, ...rule, recurring_id: 1 });
  assert.equal(read().items[0].source, 'automatic');
  write('set', { ...base, ...rule, name: '다른 구독' });
  assert.deepEqual(budget().recurring.review, [1,2]);
  assert.equal(budget().recurring_expense_forecast, null);
  const key = read().payments[0].target_key;
  assert.deepEqual(link(key), link(key));
  assert.throws(() => link(key, 2));
  assert.deepEqual(read().items.map(i => i.status), ['paid','review']);
  setIncluded(db, rule.account_id, false);
  assert.equal(read().payments.length, 0);
  assert.equal(read().items[0].status, 'review');
  assert.throws(() => link(key));
});

test('fixed mismatch, manual identity restoration, ambiguity and unlink', t => {
  const { db, select, write, read, rule, link } = fixture(t);
  write('set', { ...base, ...rule });
  select([1400]);
  assert.equal(read().items[0].reason, 'amount_mismatch');
  link(read().payments[0].target_key);
  select([1400], month, true);
  assert.equal(read().items[0].restored, true);
  select([1400,1400], month, true);
  assert.equal(read().items[0].reason, 'ambiguous_current');
  payments.write(db, 'unlink', ref, { now });
  assert.equal(read().items[0].reason, 'multiple_candidates');
  assert.deepEqual(read(), read());
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('manually linked provisional payment follows confirmed canonical spending exactly once', t => {
  const { db, write, select, read, budget, link } = fixture(t);
  write('set', base);
  budgets.write(db, 'set', { month, scope: 'default', mode: 'manual', amount: 5000 }, { now });
  const time = month + '-01T12:00:00+09:00';
  collect(db, { app: '토스', event_id: '20320401120000-123456789', title: '1,200원 결제',
    subtitle: '', body: '1,200원 결제 | 가상점_KCP 잔액 0원(토스뱅크 체크카드)',
    notification_at: time, received_at: time }, { now });
  link(read().payments[0].target_key);
  assert.equal(budget().available_after_recurring, 3800);
  select([1200]);
  assert.equal(read().items[0].restored, true);
  assert.equal(read().payments.length, 1);
  assert.equal(budget().available_after_recurring, 3800);
  assert.equal(budget().net_expense, 1200);
});

test('manual payment at millisecond cutoff, later unlink and automatic owner protection', t => {
  const { db, select, write, read, link, rule } = fixture(t);
  select([1200]);
  write('set', { ...base, ...rule });
  write('set', { ...base, name: '다른 구독' });
  const target_key = read().payments[0].target_key;
  assert.throws(() => link(target_key, 2));
  write('skip', ref);
  const data = { ...ref, recurring_id: 2 };
  payments.write(db, 'link', { ...data, target_key }, { now: now + 1 });
  assert.equal(read(month, { now: now + 1 }).items[1].status, 'paid');
  const past = { cutoff: month + '-15T12:00:00', now: now + 500 };
  assert.equal(read(month, past).items[1].status, 'scheduled');
  payments.write(db, 'unlink', data, { now: now + 2 });
  assert.equal(read(month, { now: now + 2 }).items[1].status, 'scheduled');
  assert.equal(read(month, { now: now + 1 }).items[1].status, 'paid');
});

test('refund relations are protected, transfers and savings cannot supply a payment', t => {
  const { db, select, write, read, link, rule } = fixture(t);
  write('set', { ...base, ...rule });
  select([1200, -1200]);
  db.prepare("UPDATE ledger_source_rows SET occurred_kst='2032-04-02T12:00:00' WHERE amount>0").run();
  const result = read();
  assert.equal(result.payments.length, 1);
  assert.equal(result.items[0].status, 'review');
  assert.throws(() => link(result.payments[0].target_key));
  select([1200], month, true);
  const { classifyMonth } = require('../lib/ledger/classify');
  const { save } = require('../lib/ledger/decisions');
  const { reference } = require('../lib/ledger/relations');
  const target = reference(classifyMonth(db, month).rows[0]);
  const d = save(db, 'classify', { month, target, classification: 'transfer' }, classifyMonth);
  assert.equal(read().payments.length, 0);
  save(db, 'classify', { month, target, id: d.id, classification: 'savings' }, classifyMonth);
  assert.equal(read().payments.length, 0);
});

test('v61 CLI upgrade, private history, read-only summaries and route inputs', t => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'recurring-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'galpi.db');
  const db = new Database(file);
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations.filter(m => m.version <= 61)) {
    if (m.version >= 50) m.up(db);
    db.prepare('INSERT INTO schema_version VALUES (?,?)').run(m.version, m.name);
  }
  db.close();
  function cli(command, data, ...args) {
    const r = require('node:child_process').spawnSync(process.execPath, ['scripts/ledger.js', command, ...args],
      { encoding: 'utf8', input: JSON.stringify(data), env: { ...process.env, GALPI_DATA_DIR: dir,
        DOTENV_CONFIG_PATH: path.join(dir, '.env') } });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /비공개|가상구독|가상점/);
    return JSON.parse(r.stdout);
  }
  cli('recurring-set', { ...base, memo: '비공개', rule: { description }, category: '비공개' });
  cli('recurring-override', { ...ref, amount: 1300 });
  cli('recurring-skip', ref);
  cli('recurring-skip', { ...ref, skipped: false });
  cli('recurring-end', { ...ref, month: '2032-05' });
  const bytes = fs.readFileSync(file);
  assert.equal(cli('recurring-list', {}, month).length, 1);
  assert.equal(cli('recurring-history', {}).length, 5);
  assert.equal(cli('recurring-history', {}, '--cutoff', '2000-01-01T00:00:00').length, 0);
  assert.equal(cli('recurring-summary', [], month, '--routes-stdin').forecast.amount, 1300);
  assert.equal(cli('budget-summary', {}, month).recurring_expense_forecast, 1300);
  assert.ok(bytes.equals(fs.readFileSync(file)));
});

test('description without account and duplicate originals cannot auto-confirm', t => {
  const { write, read, select, rule, budget, db } = fixture(t);
  budgets.write(db, 'set', { scope: 'default', month, mode: 'manual', amount: 5000 }, { now });
  write('set', { ...base, rule: rule.rule });
  select([1200]);
  assert.equal(read().items[0].reason, 'account_unknown');
  assert.equal(budget().remaining, 3800);
  assert.equal(budget().daily_available, null);
  write('set', { ...base, ...rule, recurring_id: 1 });
  assert.equal(budget().available_after_recurring, 3800);
  select([1200,1200], month, true);
  assert.equal(read().items[0].reason, 'multiple_candidates');
  assert.equal(budget().available_after_recurring, null);
});

test('unknown does not become zero, explicit zero and KST millisecond cutoff are distinct', t => {
  const { write, read, budget, db } = fixture(t);
  budgets.write(db, 'set', { scope: 'default', month, mode: 'manual', amount: 1600 }, { now });
  write('set', { ...base, kind: 'variable', amount: null });
  assert.equal(budget().daily_available, null);
  write('override', { ...ref, amount: 0 }, now + 1);
  assert.equal(budget({ now: now + 1 }).daily_available, 100);
  assert.equal(read(month, { now: now + 1, cutoff: month + '-15T12:00:00' }).forecast.amount, null);
  assert.equal(read('2032-05').forecast.amount, null);
});

test('provider swap never settles a provisional notification or a protected refund', t => {
  const { db, rule, write, select, read } = fixture(t);
  write('set', { ...base, account_id: rule.account_id, due_day: 1, rule: { description: description + '_KICC' } });
  const time = month + '-01T12:00:00+09:00';
  collect(db, { app: '토스', event_id: '20320401120000-123456789', title: '1,200원 결제',
    subtitle: '', body: '1,200원 결제 | 가상점_KCP 잔액 0원(토스뱅크 체크카드)',
    notification_at: time, received_at: time }, { now });
  assert.equal(read().payments.length, 1);
  assert.notEqual(read().items[0].status, 'paid');
  select([1200,-1200]);
  db.prepare("UPDATE ledger_source_rows SET description='가상점_KCP'").run();
  db.prepare("UPDATE ledger_source_rows SET occurred_kst='2032-04-02T12:00:00' WHERE amount>0").run();
  const result = read();
  assert.equal(result.payments[0].blocked, true);
  assert.equal(result.items[0].status, 'review');
  assert.equal(result.items[0].match_basis, null);
});
