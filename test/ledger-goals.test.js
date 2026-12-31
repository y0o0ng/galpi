'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations, runDatabaseMigrations } = require('../lib/database-migrations');
const goals = require('../lib/ledger/goals');
const managed = require('../lib/ledger/managed-assets');
const { summary } = require('../lib/ledger/budget-summary');
const { saveImport } = require('../lib/ledger/store');

const month = '2032-01';
const time = s => Date.parse(s + '+09:00');
const now = time('2032-01-15T12:00:00.001');
const base = { month, name: '비공개 목표', memo: '비공개 메모', type: 'managed_asset',
  asset_id: 1, target_amount: 1000, deadline: '2032-03' };

function fixture(t, mode = 'manual_balance') {
  const db = new Database(':memory:');
  for (const migration of migrations.filter(m => m.version >= 50)) migration.up(db);
  t.after(() => {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    db.close();
  });
  managed.register(db, { name: '가상 자산', mode });
  const record = (at, amount, kind = 'balance') => managed.record(db, { asset_id: 1, kind, at, amount });
  const write = (action, data, when = now) => goals.write(db, action, data, { now: when });
  const read = (when = now, period = month) => goals.summary(db, period, { now: when }).items[0];
  return { db, record, write, read };
}

test('versioned independent goals, target and deadline changes, closing and millisecond visibility', t => {
  const { db, record, write, read } = fixture(t);
  record('2032-01-01', 0);
  const before = summary(db, month, { now });
  const first = write('set', base);
  assert.deepEqual(write('set', base), first);
  write('set', { ...base, name: '두번째', mode: 'manual', monthly_amount: 0 });
  assert.equal(goals.list(db, month, { now }).length, 2);
  assert.equal(read(now - 1), undefined);
  assert.equal(read().plan.recommended_amount, 334);
  assert.equal(read().mode, 'automatic');
  assert.equal(read().asset_mode, 'manual_balance');
  assert.equal(read().include_in_budget, false);
  assert.equal(read().current_amount, 0);
  assert.equal(goals.summary(db, month, { now }).items[1].plan.recommended_amount, 0);
  assert.deepEqual(goals.history(db, { now, cutoff: '2032-01-15T12:00:00' }), []);
  write('set', { goal_id: 1, month, target_amount: 2000, deadline: month, include_in_budget: true }, now + 1);
  assert.equal(read().target_amount, 1000);
  assert.equal(read(now + 1).plan.recommended_amount, 2000);
  const close = { goal_id: 1, month };
  write('close', close, now + 2);
  write('close', close, now + 3);
  assert.equal(read(now + 2).status, 'closed');
  assert.equal(goals.history(db, { now: now + 3 }).length, 4);
  assert.deepEqual(summary(db, month, { now: now + 3 }).net_expense, before.net_expense);
});

test('invalid amount, deadline, type and identity changes roll back', t => {
  const { db, write } = fixture(t);
  write('set', base);
  managed.register(db, { name: '다른 자산', mode: 'manual_balance' });
  for (const data of [{ type: 'net_worth', asset_id: null }, { asset_id: 2 }, { deadline: '2031-12' },
    { target_amount: 0 }, { target_amount: 1.1 }, { target_amount: 2 ** 53 },
    { mode: 'manual', monthly_amount: -1 }, { mode: 'manual' }, { include_in_budget: 1 }]) {
    assert.throws(() => write('set', { goal_id: 1, month, ...data }));
  }
  assert.equal(goals.history(db, { now }).length, 1);
});

test('monthly plan holds through gains and losses, checkpoints preserve achievement and leap boundaries', t => {
  const { db, record, write, read } = fixture(t);
  record('2032-01-10', 100);
  write('set', base);
  record('2032-01-16', 1200);
  const reached = time('2032-01-17T00:00:00');
  write('checkpoint', { goal_id: 1 }, reached);
  write('checkpoint', { goal_id: 1 }, reached + 1);
  assert.equal(read(reached).progress_percent, '120.000000');
  assert.equal(read(reached).excess_amount, '200');
  assert.equal(read(reached).status, 'achieved');
  record('2032-01-31T23:59:59', 499);
  const jan = read(time('2032-01-31T23:59:59.999'));
  assert.deepEqual(jan.achieved_at, [reached]);
  assert.equal(jan.achieved, false);
  assert.equal(jan.plan.recommended_amount, 300);
  assert.equal(jan.plan.basis_at, now);
  const feb = time('2032-02-01T00:00:00');
  write('checkpoint', { goal_id: 1 }, feb);
  assert.equal(read(feb, '2032-02').plan.recommended_amount, 251);
  record('2032-02-29T23:59:59', 700);
  assert.equal(read(time('2032-02-29T23:59:59'), '2032-02').plan.recommended_amount, 251);
  assert.equal(read(time('2032-03-01T00:00:00'), '2032-03').plan.recommended_amount, 300);
  const late = read(time('2032-04-01T00:00:00'), '2032-04');
  assert.equal(late.status, 'overdue');
  assert.equal(late.plan.remaining_months, 0);
  assert.equal(late.plan.recommended_amount, null);
  assert.equal(goals.history(db, { now: feb }).length, 3);
});

test('tracked principal, month precision, unknown versus zero, scheduled and no deadline', t => {
  const { write, read, record } = fixture(t, 'transaction_tracked');
  write('set', { ...base, month: '2032-02', target_amount: 8000000, deadline: null });
  assert.equal(read().status, 'scheduled');
  assert.equal(read().current_amount, null);
  record('2032-01', 3500000, 'deposit');
  record('2032-02', 3500000, 'deposit');
  record('2032-02', 7000000, 'check');
  const feb = read(time('2032-02-29T23:59:59'), '2032-02');
  assert.equal(feb.known_amount, 3500000);
  assert.equal(feb.achieved, null);
  assert.deepEqual(feb.reasons, ['uncertain_time']);
  const march = read(time('2032-03-01T00:00:00'), '2032-03');
  assert.equal(march.current_amount, 7000000);
  assert.equal(march.remaining_amount, '1000000');
  assert.equal(march.plan.recommended_amount, null);
});

test('missing, late and partial asset data cannot invent an opening balance', t => {
  const { db, write, read, record } = fixture(t);
  write('set', base);
  assert.equal(read().achieved, null);
  assert.equal(read().plan.recommended_amount, null);
  record('2032-01-02', 900);
  const feb = time('2032-02-05T00:00:00');
  db.prepare('UPDATE ledger_goal_inputs SET changed_at=?').run(feb);
  const result = read(feb, '2032-02');
  assert.equal(result.current_amount, 900);
  assert.equal(result.plan.recommended_amount, null);
  assert.deepEqual(result.plan.observation.reasons, ['historical_inputs_unavailable']);
  assert.equal(goals.summary(db, '2032-02', { now: feb, cutoff: '2032-02-04T23:59:59' }).items[0].current_amount, null);
});

function issue(db, at, net, items = []) {
  const id = saveImport(db, { source: 'banksalad', digest: at.padEnd(64, '0'),
    account: null, start: null, end: null, rows: [] }).id;
  const data = JSON.stringify({ total_assets: '10.000000000000000001', total_liabilities: '11',
    net_assets: net, items });
  db.prepare('INSERT INTO ledger_asset_snapshots VALUES (?,?,NULL)').run(id, data);
  db.prepare("INSERT INTO ledger_asset_issues VALUES (?,?,'manual')").run(id, at);
  return id;
}

test('latest eligible net amount keeps debt, exclusions and fractional won, no fallback from partial', t => {
  const { db, record, write, read } = fixture(t);
  const accounts = require('../lib/ledger/accounts');
  const links = require('../lib/ledger/snapshot-links');
  const account_id = accounts.addAccount(db, 'account', '가상 제외').id;
  accounts.setIncluded(db, account_id, false);
  links.register(db, { account_id, product: '가상', side: 'asset', scope: 'one' });
  record('2032-01-01', 1);
  const at = '2032-01-02T10:00:00';
  issue(db, at, '-0.999999999999999999', [{ side: 'asset', product: '가상', amount: '5' }]);
  issue(db, '2032-01-20T00:00:00', '-0.999999999999999999');
  write('set', { ...base, type: 'net_worth', asset_id: null });
  const x = read();
  assert.equal(x.asset_as_of, at);
  assert.equal(x.current_amount, '-4.999999999999999999');
  assert.equal(x.remaining_amount, '1004.999999999999999999');
  assert.equal(x.plan.recommended_amount, 335);
  const later = read(time('2032-01-20T00:00:00'));
  assert.equal(later.asset_status, 'partial');
  assert.ok(later.reasons.includes('missing_item'));
  assert.equal(later.known_amount, '0.000000000000000001');
  assert.equal(later.current_amount, null);
  assert.equal(later.progress_percent, null);
  assert.equal(later.achieved, null);
  assert.equal(later.plan.recommended_amount, 335);
});

test('automatic rounding, missing issues, year change and achieved opening', t => {
  const { db, write, read, record } = fixture(t);
  record('2032-01-01', 0);
  write('set', { ...base, type: 'net_worth', asset_id: null, deadline: '2032-12' });
  assert.equal(read().current_amount, null);
  assert.equal(read().plan.remaining_months, 12);
  assert.equal(read().plan.recommended_amount, null);
  const end = time('2032-12-31T23:59:59');
  record('2032-12-30', 1001);
  issue(db, '2032-12-31T23:59:59', '-0.999999999999999999');
  const x = read(end, '2032-12');
  assert.equal(x.excess_amount, '0.000000000000000001');
  const next = read(end + 1000, '2033-01');
  assert.equal(next.plan.recommended_amount, 0);
  assert.equal(next.status, 'achieved');
  assert.equal(next.plan.remaining_months, 0);
});

test('v63 CLI migration, private inputs, read-only queries and explicit checkpoint', t => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'goals-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'galpi.db');
  const db = new Database(file);
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations.filter(m => m.version <= 63)) {
    if (m.version >= 50) m.up(db);
    db.prepare('INSERT INTO schema_version VALUES (?,?)').run(m.version, m.name);
  }
  managed.register(db, { name: '비공개', mode: 'manual_balance' });
  db.close();
  function cli(action, data, ...args) {
    const r = require('node:child_process').spawnSync(process.execPath, ['scripts/ledger.js','goal-' + action,...args],
      { encoding: 'utf8', input: JSON.stringify(data), env: { ...process.env, GALPI_DATA_DIR: dir,
        DOTENV_CONFIG_PATH: path.join(dir, '.env') } });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /비공개|memo|name/);
    return JSON.parse(r.stdout);
  }
  const active = require('../lib/ledger/notifications/reconcile').kst(Date.now()).slice(0,7);
  const { goal_id } = cli('set', { ...base, month: active, deadline: null });
  cli('checkpoint', { goal_id });
  const bytes = fs.readFileSync(file);
  assert.equal(cli('list', {}, active).length, 1);
  assert.equal(cli('progress', { goal_id }, active).current_amount, null);
  assert.equal(cli('summary', {}, active).items[0].goal_id, goal_id);
  assert.equal(cli('history', {}, '--cutoff', '2000-01-01T00:00:00').length, 0);
  assert.ok(bytes.equals(fs.readFileSync(file)));
  cli('close', { goal_id });
  assert.equal(cli('summary', {}, active).items[0].status, 'closed');
  const check = new Database(file);
  assert.deepEqual(runDatabaseMigrations(check), { currentVersion: 64, applied: [] });
  check.close();
});

test('raising an achieved target preserves the old achievement and resets only the financial plan', t => {
  const { record, write, read } = fixture(t);
  record('2032-01-01', 10);
  write('set', base);
  record('2032-01-16', 1100);
  const at = time('2032-01-17T00:00:00');
  assert.equal(read(at).recommended_amount, 0);
  assert.equal(read(at).plan.recommended_amount, 330);
  const e = write('set', { goal_id: 1, target_amount: 2000 }, at);
  assert.equal(e.data.previous_achieved_version, 1);
  assert.equal(read(at).achieved, false);
  assert.deepEqual(read(at).achieved_at, [at]);
  assert.equal(read(at).plan.recommended_amount, 300);
  record('2032-01-17T00:00:01', 1400);
  write('set', { goal_id: 1, name: '새 이름' }, at + 2000);
  assert.equal(read(at + 2000).plan.basis_at, at);
  assert.equal(read(at + 2000).plan.recommended_amount, 300);
  write('set', { goal_id: 1, mode: 'manual', monthly_amount: 200 }, at + 3000);
  assert.equal(read(at + 3000).recommended_amount, 200);
  write('set', { goal_id: 1, mode: 'automatic' }, at + 4000);
  assert.equal(read(at + 4000).recommended_amount, 200);
  assert.equal(read(at + 4000).monthly_amount, null);
});

test('checkpoint persists a verified opening across later input changes', t => {
  const { db, record, write, read } = fixture(t);
  record('2032-01-10', 400);
  write('set', base);
  const when = time('2032-02-01T00:00:00.200');
  const saved = write('checkpoint', { goal_id: 1 }, when);
  assert.equal(saved.data.plan.basis_at, when - 200);
  record('2032-02-02', 600);
  db.prepare('UPDATE ledger_goal_inputs SET changed_at=?').run(when + 86400000);
  const result = read(when + 2 * 86400000, '2032-02');
  assert.equal(result.current_amount, 600);
  assert.equal(result.recommended_amount, 300);
  assert.equal(result.plan.event_id, saved.id);
  assert.deepEqual(read(when + 2 * 86400000, '2032-02'), result);
});

test('future imports and later effective changes cannot enter a past view', t => {
  const { db, write, read, record } = fixture(t);
  record('2032-01-01', 0);
  const id = issue(db, '2032-01-10T00:00:00', '-0.999999999999999999');
  db.prepare('UPDATE ledger_imports SET imported_at=? WHERE id=?').run(time('2032-01-16T00:00:00') / 1000, id);
  write('set', { ...base, type: 'net_worth', asset_id: null });
  write('set', { goal_id: 1, month: '2032-02', target_amount: 1400 });
  assert.equal(read().current_amount, null);
  assert.equal(read().target_amount, 1000);
  const feb = time('2032-02-01T00:00:00');
  assert.equal(read(feb, '2032-02').target_amount, 1400);
  assert.equal(read(feb, '2032-02').plan.recommended_amount, 701);
  assert.equal(read(feb, '2032-02').current_amount, '-0.999999999999999999');
  assert.throws(() => goals.history(db, { cutoff: '2032-02-01T00:00:00.000' }));
});

test('tracked withdrawals can produce a verified zero without altering checks', t => {
  const { record, write, read } = fixture(t, 'transaction_tracked');
  record('2031-12', 500, 'deposit');
  record('2032-01-02', 500, 'withdrawal');
  write('set', base);
  assert.equal(read().current_amount, 0);
  assert.equal(read().achieved, false);
  assert.equal(read().asset_status, 'confirmed');
});

test('scheduled closure preserves active checkpoints, achievement history and the KST closing boundary', t => {
  const { db, write, record, read } = fixture(t);
  record('2032-01-01', 100);
  write('set', base);
  const close = { goal_id: 1, month: '2032-03' };
  const reserved = time('2032-01-16T00:00:00.001');
  write('close', close, reserved);
  const before = { now: reserved, cutoff: '2032-01-16T00:00:00' };
  assert.equal(goals.list(db, close.month, before)[0].closed, false);
  assert.equal(goals.summary(db, close.month, before).items[0].closed, false);
  assert.equal(read(reserved, close.month).closed, true);
  assert.equal(read(reserved).status, 'active');
  assert.equal(write('checkpoint', { goal_id: 1 }, reserved).id, 1);
  assert.equal(goals.history(db, { now: reserved }).length, 2);
  record('2032-01-17', 1100);
  const reached = time('2032-01-18T00:00:00');
  write('checkpoint', { goal_id: 1 }, reached);
  assert.equal(read(reached).plan.recommended_amount, 300);
  assert.deepEqual(read(reached).achieved_at, [reached]);
  const end = time('2032-03-01T00:00:00');
  write('checkpoint', { goal_id: 1 }, end - 1);
  assert.throws(() => write('checkpoint', { goal_id: 1 }, end));
  assert.throws(() => write('set', { goal_id: 1, month, target_amount: 1500 }, end));
  assert.equal(read(end, close.month).status, 'closed');
  assert.equal(read(end, close.month).plan, null);
  assert.ok(read(end, close.month).achieved_at.includes(reached));
});

test('changes before a reserved close retain version order and cannot replace the closure', t => {
  const { write, read } = fixture(t);
  write('set', base);
  const close = { goal_id: 1, month: '2032-03' };
  const event = write('close', close);
  write('set', { goal_id: 1, month: '2032-02', target_amount: 1200 }, now + 1);
  assert.equal(read(now + 1).target_amount, 1000);
  assert.equal(read(now + 1, '2032-02').target_amount, 1200);
  assert.throws(() => write('set', { goal_id: 1, month, target_amount: 1300 }, now + 2));
  assert.throws(() => write('set', { ...close, target_amount: 1500 }, now + 2));
  assert.throws(() => write('close', { goal_id: 1, month: '2032-02' }, now + 2));
  assert.deepEqual(write('close', close, now + 2), event);
});

test('list and summary cap backdated events at month end or earlier cutoff, history does not', t => {
  const { db, write } = fixture(t);
  const feb = time('2032-02-01T00:00:00');
  const first = write('set', base, feb - 1000);
  const change = write('set', { goal_id: 1, month, target_amount: 2000 }, feb - 1);
  write('set', { goal_id: 1, month, target_amount: 3000 }, feb);
  write('close', { goal_id: 1, month }, feb + 1);
  write('set', { ...base, name: '추가' }, feb + 2);
  function verify(options, version) {
    const list = goals.list(db, month, options);
    const result = goals.summary(db, month, options);
    const ids = rows => rows.map(i => [i.goal_id, i.version_id, i.closed]);
    assert.deepEqual(ids(list), ids(result.items));
    assert.deepEqual(ids(list), [[1, version.id, false]]);
  }
  verify({ now: feb + 2 }, change);
  verify({ now: feb + 2, cutoff: '2032-01-31T23:59:59' }, first);
  verify({ now: feb + 2, cutoff: '2032-02-01T00:00:00' }, change);
  assert.equal(goals.history(db, { now: feb + 2 }).length, 5);
});
