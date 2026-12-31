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
  assert.equal(read().recommendations[0].search_day, 15);
  assert.deepEqual(read().recommendations[0].due_day_choices, [10,20]);
  assert.equal(read().recommendations[0].due_day, null);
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
  const current = () => payments.summary(db, periods[0], { now: now + 27 * 86400000 }).items[0];
  assert.equal(current().match_basis, 'kcp_kicc');
  select(0, [[100,10,merchant + '_TOSS']], true);
  assert.equal(current().status, 'overdue');
});

test('dismissal survives replacement and window changes, preserving independent subscriptions', t => {
  const { db, select, read, act } = fixture(t);
  const charges = [[100,2],[100,25],[200,11]];
  select(1, charges); select(2, charges); select(3, charges);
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
  const run = (...args) => require('node:child_process').spawnSync(process.execPath, ['scripts/ledger.js', ...args],
  { encoding: 'utf8', input: '[]', env: { ...process.env, GALPI_DATA_DIR: dir,
    DOTENV_CONFIG_PATH: path.join(dir, '.env') } });
  const query = ['recurring-recommendations', '--cutoff', '2032-04-01T00:00:00'];
  const r = run(...query, '--routes-stdin');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /가상서비스|가상시트|account_id|description|pattern_key/);
  assert.ok(before.equals(fs.readFileSync(file)));
  const [p] = JSON.parse(r.stdout).recommendations;
  write(db, 'reject', { recommendation_id: p.recommendation_id }, { now: now + 1 });
  assert.equal(JSON.parse(run(...query).stdout).recommendations.length, 1);
  assert.equal(analyze(db, { now: now + 1 }).recommendations.length, 0);
  assert.equal(dismissed(db, { cutoff: '2032-04-01T00:00:00' }).length, 0);
  write(db, 'restore', { recommendation_id: p.recommendation_id }, { now: now + 2 });
  write(db, 'approve', { recommendation_id: p.recommendation_id, name: '비공개구독' }, { now: now + 3 });
  const report = run('recurring-summary', periods[1], '--cutoff', '2032-04-01T00:00:01');
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).items[0].status, 'paid');
  assert.doesNotMatch(report.stdout, /가상서비스|비공개구독|service_name|description/);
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
    account_id, kind: 'variable', due_day: 5, rule: { description: merchant } }, { now });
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

test('proposed dates use observed mode, then distance to the median, and flag ties', t => {
  const { read, select } = fixture(t);
  for (const [i, day] of [30,29,30,30,30,30].entries()) select(i+1, [[100,day]]);
  assert.equal(read().recommendations[0].due_day, 30);
  for (const [i, day] of [5,5,8,11,11,13].entries()) select(i+1, [[100,day]], true);
  assert.equal(read().recommendations[0].due_day, 11);
});

test('two months with another charge are diagnostic only, three are eligible', t => {
  const { read, select } = fixture(t);
  select(1, [[200,10],[300,19]]);
  select(2, [[200,10]]);
  assert.equal(read().recommendations.length, 0);
  assert.equal(read().held[0].reason, 'multiple_payments_need_three_months');
  select(3, [[200,10]]);
  assert.equal(read().recommendations[0].months, 3);
});

test('generic cancellation and recovery labels do not suppress small real merchants', t => {
  const { read, select } = fixture(t);
  const labels = ['체크카드 결제 취소','승인취소','취소 관련 정산 출금','정산 조정','캐시백 환수',
    '체크카드 할인 금액 취소','체크카드 출금 취소','취소처리','가상정산상점','조정카페'];
  for (const i of [1,2]) select(i, labels.map(name => [2,10,name]));
  assert.deepEqual(read().recommendations.map(r => r.merchant).sort(), labels.slice(-2).sort());
});

const subscriptions = [[29000,30],[4400,24],[33000,10]];
function shared(t, order) {
  const f = fixture(t);
  const past = i => subscriptions.map(([amount, day]) => [amount, i === 2 && day === 30 ? 29 : day])
    .concat(i === 3 ? [[4400,26]] : []);
  for (const i of [1,2,3,4]) f.select(i, past(i));
  const proposals = f.read().recommendations;
  const before = summary(f.db, periods[1], { now }).net_expense;
  for (const i of order) {
    const p = proposals.find(r => r.expected_amount === subscriptions[i][0]);
    f.act('approve', p, { name: '가상구독' + i, rule: { description: merchant } });
  }
  assert.equal(summary(f.db, periods[1], { now }).net_expense, before);
  const check = period => payments.summary(f.db, period, { now: now + 29.75 * 86400000 });
  return { ...f, proposals, past, check };
}

test('one extra 26th purchase does not move the suggested 24th payment date', t => {
  const { proposals } = shared(t, []);
  assert.equal(proposals.find(p => p.expected_amount === 4400).due_day, 24);
});

for (const order of [[0,1,2],[2,0,1],[1,2,0],[0,2,1],[1,0,2],[2,1,0]]) {
  test('independent approvals, missing and ambiguous payments: ' + order.join(','), t => {
    const { db, select, check, past } = shared(t, order);
    const current = () => check(periods[0]);
    const states = view => view.items.sort((a,b) => a.name.localeCompare(b.name)).map(i => i.status);
    for (const i of [1,2,3,4]) {
      const history = check(periods[i]);
      assert.deepEqual(states(history), ['paid','paid','paid']);
      assert.equal(history.forecast.amount, 0);
    }
    select(3, past(3), true);
    assert.ok(check(periods[3]).items.every(i => i.restored && i.source === 'manual'));
    select(0, subscriptions.slice(1));
    assert.deepEqual(states(current()), ['scheduled','paid','paid']);
    assert.equal(current().forecast.amount, 29000);
    assert.equal(summary(db, periods[0], { now: now + 29.75 * 86400000 }).recurring_expense_forecast, 29000);
    select(0, subscriptions, true);
    assert.deepEqual(states(current()), ['paid','paid','paid']);
    assert.equal(current().forecast.amount, 0);
    assert.ok(current().items.every(i => i.source === 'automatic'));
    assert.deepEqual(current().payments.map(p => p.service_name), ['가상구독0','가상구독1','가상구독2']);
    select(0, [...subscriptions,[4400,26]], true);
    assert.deepEqual(states(current()), ['paid','review','paid']);
    assert.ok(current().payments.filter(p => p.amount === 4400).every(p => p.service_name === null));
    select(0, [[30000,30], ...subscriptions.slice(1)], true);
    const changed = current();
    assert.deepEqual(states(changed), ['review','paid','paid']);
    assert.equal(changed.items[0].reason, 'amount_mismatch');
  });
}

test('tied dates require confirmation and unlink clears only the service label', t => {
  const { db, select, act, read } = fixture(t);
  select(1, [[100,20]]);
  select(2, [[100,10]]);
  const [p] = read().recommendations;
  assert.throws(() => act('approve', p));
  const { recurring_id } = act('approve', p, { name: '비공개구독', due_day: 20 });
  const month = periods[1];
  const payment = () => payments.summary(db, month, { now }).payments[0];
  assert.equal(payment().service_name, '비공개구독');
  payments.write(db, 'unlink', { month, recurring_id }, { now });
  assert.equal(payment().service_name, null);
  assert.equal(payment().description, merchant);
});

test('an occupied charge still counts toward monthly multiplicity', t => {
  const { db, account_id, select, read } = fixture(t);
  select(1, [[1200,10],[333,18]]);
  select(2);
  const month = periods[1];
  const { recurring_id } = recurring.write(db, 'set', { month, name: merchant, account_id,
    category: '기타', kind: 'fixed', due_day: 10, amount: 1200 }, { now });
  const { target_key } = payments.summary(db, month, { now }).payments.find(p => p.amount === 333);
  payments.write(db, 'link', { month, recurring_id, target_key }, { now });
  assert.equal(read().held[0].reason, 'multiple_payments_need_three_months');
  select(3);
  assert.equal(read().recommendations.length, 1);
});

test('card lottery reversal is excluded even after three months, small merchants remain', t => {
  const { select, read } = fixture(t);
  for (const i of [1,2,3]) select(i, [[3,10,'체크카드 복권 당첨 취소'],[1,10,'가상취소상점']]);
  assert.deepEqual(read().recommendations.map(p => p.merchant), ['가상취소상점']);
  assert.equal(read().held.length, 0);
});

const kcp = merchant + '_KCP', kicc = merchant + '_KICC';
function provider(t, charges, changes = {}) {
  const { db, select, account_id } = fixture(t);
  const month = periods[0], end = Date.parse('2032-04-30T23:00:00+09:00');
  select(0, charges);
  const set = extra => recurring.write(db, 'set', { month, name: '가상', kind: 'fixed', category: '기타',
    due_day: 10, amount: 7890, account_id, rule: { description: kcp }, ...extra }, { now });
  const read = cutoff => payments.summary(db, month, { now: end, cutoff });
  const budget = () => summary(db, month, { now: end });
  const before = budget().net_expense;
  set(changes);
  return { db, month, read, budget, before, select, set };
}

test('suffix swap releases only the forecast and follows replacements and cutoff', t => {
  const { db, month, read, budget, before, select } = provider(t, [[7890,5,kicc]]);
  require('../lib/ledger/budgets').write(db, 'set', { month, scope: 'default', mode: 'manual', amount: 10000 }, { now });
  assert.notEqual(read('2032-04-05T11:59:59').items[0].status, 'paid');
  assert.equal(read().items[0].match_basis, 'kcp_kicc');
  assert.equal(before, 7890);
  assert.equal(budget().net_expense, before);
  assert.equal(budget().available_after_recurring, 2110);
  select(0, [[7890,15,kicc]], true);
  assert.equal(read().items[0].status, 'paid');
  for (const day of [4,16]) {
    select(0, [[7890,day,kicc]], true);
    assert.equal(read().items[0].reason, 'outside_due_window');
    assert.equal(budget().available_after_recurring, null);
  }
});

test('reverse swap uses overridden amount and month-end adjusted day', t => {
  const { db, month, read } = provider(t, [[300,25,kcp]], { rule: { description: kicc } });
  assert.notEqual(read().items[0].status, 'paid');
  recurring.write(db, 'override', { month, recurring_id: 1, due_day: 31, amount: 300 }, { now });
  assert.equal(read().items[0].match_basis, 'kcp_kicc');
});

test('fallback requires explicit matching account, fixed amount and unchanged raw stem', t => {
  const { read, select } = provider(t, [[7891,10,kicc]]);
  assert.notEqual(read().items[0].status, 'paid');
  for (const suffix of ['', '_TOSS','_토스 원클릭결제','_네이버페이','_토스페이',' _KICC','점_KICC','_KICC_KCP']) {
    select(0, [[7890,10,merchant + suffix]], true);
    assert.notEqual(read().items[0].status, 'paid');
  }
  for (const changes of [{ account_id: null }, { kind: 'variable' }]) {
    assert.notEqual(provider(t, [[7890,10,kicc]], changes).read().items[0].status, 'paid');
  }
  const f = provider(t, [[7890,10,kicc]], { account_id: null });
  f.set({ name: '다른 계좌', account_id: addAccount(f.db, 'account', 'B').id });
  assert.ok(f.read().items.every(i => i.status !== 'paid'));
});

test('exact claims take priority and ambiguous exact or alternate charges remain in review', t => {
  const { read, select, set } = provider(t, [[7890,10,kicc],[7890,11,kicc]]);
  assert.equal(read().items[0].status, 'review');
  select(0, [[7890,10,kicc],[7890,11,kcp],[7890,12,kcp]], true);
  assert.equal(read().items[0].status, 'review');
  select(0, [[7890,10,kicc],[7890,22,kcp]], true);
  assert.equal(read().items[0].match_basis, 'exact');
  select(0, [[7890,10,kicc]], true);
  set({ name: '경쟁' });
  assert.deepEqual(read().items.map(i => i.status), ['review','review']);
  set({ name: '정확', rule: { description: kicc } });
  assert.deepEqual(read().items.map(i => i.status), ['review','review','paid']);
});

test('independent amounts and manual ownership survive provider changes', t => {
  const { read, set, db, month } = provider(t, [[7890,10,kicc],[500,10,kicc]], { rule: null });
  payments.write(db, 'link', { month, recurring_id: 1,
    target_key: read().payments.find(p => p.amount === 7890).target_key }, { now: now + 20 * 86400000 });
  set({ name: '경쟁' });
  set({ name: '독립', amount: 500 });
  assert.deepEqual(read().items.map(i => i.status), ['paid','review','paid']);
});
