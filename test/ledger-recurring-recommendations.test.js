'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { addAccount, addAlias, setIncluded } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const recurring = require('../lib/ledger/recurring-expenses');
const payments = require('../lib/ledger/recurring-payments');
const { summary } = require('../lib/ledger/budget-summary');
const { analyze, dismissed, decisions } = require('../lib/ledger/recurring-recommendations');
const { write } = require('../lib/ledger/recurring-recommendation-decisions');

const now = Date.parse('2032-04-01T00:00:00+09:00');
const merchant = '가상서비스';
const periods = ['2032-04','2032-03','2032-02','2032-01','2031-12','2031-11','2031-10','2031-09'];
function fixture(t, file = ':memory:') {
  const db = new Database(file);
  t.after(() => db.close());
  for (const m of migrations.filter(m => m.version >= 50)) m.up(db);
  const account_id = addAccount(db, 'account', 'A').id;
  addAlias(db, 'toss', 'A', 'account', account_id);
  let seq = 0;
  function select(i, charges = [[1200,10]], replace = false) {
    const month = periods[i];
    const rows = charges.map(([amount, day, description = merchant], n) => ({
      amount: -amount, transaction_type: '체크카드결제', description, balance: 0,
      occurred_kst: month + '-' + String(day).padStart(2,'0') + 'T12:00:00', sheet: '가상시트',
      number: n + 1, raw: '[]', kind: 'transaction' }));
    const { id } = saveImport(db, { source: 'toss', account: 'A', rows,
      digest: String(++seq).padStart(64, '0'), start: month + '-01',
      end: month + '-' + new Date(Date.parse((periods[i-1] || '2032-05') + '-01T00:00:00Z') - 1).getUTCDate() });
    selectMonth(db, replace, month, id);
    return id;
  }
  const read = options => analyze(db, { now, ...options });
  const act = (action, item, extra = {}, time = now) =>
    write(db, action, { recommendation_id: item.recommendation_id, ...extra }, { now: time });
  return { db, account_id, select, read, act };
}

test('six complete KST months only, stop at gaps, require the latest month', t => {
  const { select, read } = fixture(t);
  select(0); select(2); select(3);
  assert.equal(read().recommendations.length, 0);
  select(1);
  assert.equal(read().recommendations[0].months, 3);
  select(5); select(6); select(7);
  assert.equal(read().recommendations[0].months, 3);
  select(4);
  const r = read();
  assert.deepEqual(r.months, periods.slice(1,7));
  assert.equal(r.recommendations.length, 1);
  assert.equal(r.recommendations[0].months, 6);
  assert.equal(read({ now: now - 1 }).recommendations[0].latest_month, periods[2]);
  assert.deepEqual(read(), r);
});

test('common due day includes five-day endpoints and does not drift', t => {
  const { select, read } = fixture(t);
  select(1, [[100,20]]);
  select(2, [[100,10]]);
  select(3, [[100,5]]);
  assert.equal(read().recommendations[0].months, 2);
  assert.equal(read().recommendations[0].due_day, 15);
  select(2, [[100,9]], true);
  assert.equal(read().recommendations.length, 0);
  select(1, [[100,31]], true);
  select(2, [[100,29]], true);
  select(3, [[100,31]], true);
  select(4, [[100,31]]);
  select(5, [[100,30]]);
  assert.equal(read().recommendations[0].due_day, 31);
  assert.equal(read().recommendations[0].months, 5);
});

test('mixed merchant charges, duplicate candidates, generic descriptions and excluded accounts', t => {
  const { db, select, read, account_id } = fixture(t);
  select(1, [[100,3],[100,27],[500,11],[90,1,'카카오_TOSS']]);
  select(2, [[100,4],[700,15],[90,1,'카카오_TOSS']]);
  select(3, [[100,5],[900,14]]);
  assert.equal(read().recommendations.length, 1);
  select(2, [[100,4],[100,4]], true);
  assert.equal(read().recommendations.length, 0);
  assert.equal(read().held[0].reason, 'ambiguous_month');
  select(2, [[100,4]], true);
  setIncluded(db, account_id, false);
  assert.equal(read().recommendations.length, 0);
});

test('fixed wins identical sets, overlapping unequal sets are held', t => {
  const { select, read } = fixture(t);
  select(1); select(2); select(3);
  assert.deepEqual(read().recommendations.map(p => p.kind), ['fixed']);
  select(3, [[800,10]], true);
  assert.equal(read().recommendations.length, 0);
  assert.deepEqual(read().held.map(p => p.reason), ['shared_transaction','shared_transaction']);
});

test('variable approval links history, keeps actual spending, and gates the forecast by cutoff', t => {
  const { db, select, read, act } = fixture(t);
  select(1, [[1001,10]]); select(2, [[1000,12]]); select(3, [[1001,8]]);
  const before = summary(db, periods[1], { now });
  const [p] = read().recommendations;
  assert.equal(p.kind, 'variable');
  assert.equal(p.expected_amount, 1001);
  assert.deepEqual(summary(db, periods[1], { now }), before);
  assert.equal(recurring.history(db, { now }).length, 0);
  const d = act('approve', p, { name: '가상비용', category: '공과금', due_day: 20 }, now + 1);
  assert.deepEqual(act('approve', p, {}, now + 2), d);
  assert.equal(read({ now: now + 2 }).recommendations.length, 0);
  assert.equal(read({ now: now + 2, cutoff: '2032-04-01T00:00:00' }).recommendations.length, 1);
  const later = { now: now + 1 };
  assert.equal(summary(db, periods[0], later).recurring_expense_forecast, 1001);
  assert.equal(summary(db, periods[0], { now }).recurring_expense_forecast, 0);
  assert.equal(summary(db, periods[1], later).net_expense, before.net_expense);
  for (const i of [1,2,3]) {
    const result = payments.summary(db, periods[i], later);
    assert.equal(result.items[0].source, 'manual');
    assert.equal(result.forecast.amount, 0);
  }
  assert.equal(recurring.history(db, later).length, 4);
});

test('normalized matches never become a broad automatic rule', t => {
  const { db, select, read, act } = fixture(t);
  select(1, [[100,10,merchant + '_KCP']]);
  select(2, [[100,10,merchant + '_KICC']]);
  const [p] = read().recommendations;
  assert.throws(() => act('approve', p, { rule: { description: merchant } }));
  act('approve', p, { rule: { description: merchant + '_KCP' } });
  assert.equal(recurring.list(db, periods[0], { now })[0].rule.description, merchant + '_KCP');
  assert.equal(payments.summary(db, periods[2], { now }).items[0].source, 'manual');
  select(0, [[100,10,merchant + '_KICC']]);
  assert.equal(payments.summary(db, periods[0], { now: now + 27 * 86400000 }).items[0].status, 'overdue');
});

test('dismissal survives replacement and window changes, preserving independent subscriptions', t => {
  const { db, select, read, act } = fixture(t);
  const charges = [[100,2],[100,25],[200,11]];
  select(1, charges); select(2, charges);
  const [p] = read().recommendations;
  assert.equal(read().recommendations.length, 3);
  act('reject', p);
  select(2, charges, true);
  assert.equal(read().recommendations.length, 2);
  select(0, charges);
  assert.equal(read({ now: now + 31 * 86400000 }).recommendations.length, 2);
  assert.equal(dismissed(db, { now }).length, 1);
  act('restore', p);
  assert.equal(read().recommendations.length, 3);
  assert.deepEqual(decisions(db, { now }).map(d => d.action), ['reject','restore']);
});

test('replacement, occupied target and a later link failure never leave a partial registration', t => {
  const { db, select, read, act, account_id } = fixture(t);
  select(1); select(2);
  const [old] = read().recommendations;
  select(2, undefined, true);
  assert.throws(() => act('approve', old));
  const [fresh] = read().recommendations;
  db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON ledger_recurring_events
    WHEN NEW.action='link' AND NEW.month='2032-02' BEGIN SELECT RAISE(ABORT,'rollback'); END`);
  assert.throws(() => act('approve', fresh), /rollback/);
  assert.equal(recurring.history(db, { now }).length, 0);
  assert.equal(decisions(db, { now }).length, 0);
  db.exec('DROP TRIGGER reject_second');
  recurring.write(db, 'set', { month: periods[2], name: merchant, category: '기타', kind: 'fixed',
    account_id, rule: { description: merchant }, amount: 1200, due_day: 10 }, { now });
  assert.throws(() => act('approve', fresh));
  assert.equal(read().recommendations.length, 0);
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('future imports stay out, three months with multiple payments are not variable evidence', t => {
  const { db, read, select } = fixture(t);
  select(1, [[100,10]]); select(2, [[200,11],[400,29]]); select(3, [[300,10]]);
  assert.equal(read().recommendations.length, 0);
  const id = select(2, [[200,11]], true);
  db.prepare('UPDATE ledger_imports SET imported_at=? WHERE id=?').run(now / 1000 + 1, id);
  assert.equal(read().recommendations.length, 0);
  assert.equal(read({ now: now + 1000 }).recommendations[0].kind, 'variable');
});

test('CLI masks names and references, uses routes, and keeps historical dismissals independent', t => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'recommend-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'galpi.db');
  const { db, select } = fixture(t, file);
  select(1); select(2);
  const before = fs.readFileSync(file);
  const run = (...args) => require('node:child_process').spawnSync(process.execPath, ['scripts/ledger.js',
    'recurring-recommendations', '--cutoff', '2032-04-01T00:00:00', ...args],
  { encoding: 'utf8', input: '[]', env: { ...process.env, GALPI_DATA_DIR: dir,
    DOTENV_CONFIG_PATH: path.join(dir, '.env') } });
  const r = run('--routes-stdin');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /가상서비스|가상시트|account_id|description|pattern_key/);
  assert.ok(before.equals(fs.readFileSync(file)));
  const [p] = JSON.parse(r.stdout).recommendations;
  write(db, 'reject', { recommendation_id: p.recommendation_id }, { now: now + 1 });
  assert.equal(JSON.parse(run().stdout).recommendations.length, 1);
  assert.equal(analyze(db, { now: now + 1 }).recommendations.length, 0);
  assert.equal(dismissed(db, { cutoff: '2032-04-01T00:00:00' }).length, 0);
});

test('a variable bill on the fifth leaves an independent fixed subscription on the 25th', t => {
  const { db, account_id, select, read, act } = fixture(t);
  recurring.write(db, 'set', { month: periods[3], name: merchant, category: '기타',
    account_id, kind: 'variable', due_day: 5, rule: { description: merchant } }, { now });
  for (const i of [1, 2, 3]) select(i, [[500 + i, 5], [1200, 25, merchant + '_KCP']]);
  const { recommendations } = read();
  assert.deepEqual(recommendations.map(p => [p.kind, p.due_day, p.months]), [['fixed', 25, 3]]);
  const [p] = recommendations;
  act('reject', p);
  assert.equal(read().recommendations.length, 0);
  act('restore', p);
  act('approve', p);
  assert.equal(read().recommendations.length, 0);
  for (const i of [1, 2, 3]) {
    assert.deepEqual(payments.summary(db, periods[i], { now }).items.map(r => r.paid_amount), [500 + i, 1200]);
  }
});

test('variable definition suppresses matching dates and holds partial overlap', t => {
  const { db, account_id, select, read } = fixture(t);
  recurring.write(db, 'set', { month: periods[0], name: merchant, category: '기타',
    account_id, kind: 'variable', due_day: 5 }, { now });
  select(1, [[1200, 10]]);
  select(2, [[1200, 5]]);
  assert.equal(read().recommendations.length, 0);
  assert.equal(read().held.length, 0);
  select(2, [[1200, 14]], true);
  assert.equal(read().recommendations.length, 0);
  assert.equal(read().held[0].reason, 'variable_date_overlap');
});

test('a payment already claimed by an exact variable rule stays unavailable regardless of date', t => {
  const { db, account_id, select, read } = fixture(t);
  recurring.write(db, 'set', { month: periods[2], name: merchant, category: '기타',
    account_id, kind: 'variable', due_day: 5, rule: { description: merchant } }, { now });
  for (const i of [1, 2]) select(i, [[1200, 25]]);
  assert.equal(read().recommendations.length, 0);
  assert.equal(payments.summary(db, periods[1], { now }).items[0].status, 'paid');
});
