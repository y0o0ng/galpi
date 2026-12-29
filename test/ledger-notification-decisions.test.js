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
const { collect } = require('../lib/ledger/notifications/store');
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

function fixture(t, file = ':memory:') {
  const db = new Database(file);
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
  function notify(title = '1,200원 결제', content = body, time = at, received = time, stored = now) {
    const result = collect(db, { title, body: content, app: '토스', subtitle: '',
      notification_at: time + '+09:00', received_at: received + '+09:00',
      event_id: '20320401120000-' + (100000000 + ++seq) }, { now: stored });
    assert.equal(result.status, 'stored');
    return result.id;
  }
  const read = options => reconcile(db, month, { now, ...options }).transactions;
  const call = (cmd, data = {}, time = now) => run(db, cmd, data, { now: time });
  const search = (i = 0, extra = {}) => call('search', { transaction_id: read()[i].transaction_id,
    from: '2032-03-01', to: '2032-05-31', ...extra }).results;
  const pair = (i = 0, j = 0) => {
    const item = read()[i];
    return { transaction_id: item.transaction_id, target_key: item.candidates[j].target_key };
  };
  const cancel = ({ id, revision }, time) => call('decision-cancel', { id, revision }, time);
  const replace = list => select(list, 'toss', month, '30', true);
  return { db, account, read, select, replace, notify, call, pair, search, cancel };
}

const { run } = require('../lib/ledger/notifications/decision-commands');
const { cleanup } = require('../lib/ledger/notifications/retention');
const { spending } = require('../lib/ledger/notifications/combined-spending');
const late = { ...card, occurred_kst: shift(-12) };

test('approve transit once, keep automatic evidence and respect revision cutoffs', t => {
  const { db, read, select, notify, call, pair, cancel } = fixture(t);
  select([{ ...credit, occurred_kst: shift(-500) }]);
  notify('7원 캐시백', transit);
  const request = pair();
  const d = call('approve', request, now + 1000);
  assert.deepEqual(call('approve', request, now + 1100), d);
  assert.equal(read()[0].confirmation_source, 'manual');
  assert.equal(read()[0].automatic.reconciliation_status, 'suggested');
  assert.equal(read()[0].post_review_status, null);
  assert.equal(read({ cutoff: at })[0].reconciliation_status, 'suggested');
  cancel(d, now + 2000);
  cancel(d, now + 3000);
  assert.equal(read({ cutoff: shift(1) })[0].reconciliation_status, 'confirmed');
  assert.equal(read()[0].reconciliation_status, 'suggested');
  assert.deepEqual(call('decision-history').map(x => x.action), ['create','cancel']);
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('reject only this pair, allow alternatives and restore on cancel', t => {
  const { select, notify, read, pair, call, search, cancel } = fixture(t);
  select([late, { ...card, occurred_kst: shift(120) }]);
  notify();
  const input = pair();
  const d = call('reject', input);
  assert.deepEqual(call('reject', input), d);
  assert.equal(read()[0].candidates.length, 0);
  assert.equal(search()[0].reason, 'rejected');
  assert.equal(search()[1].linkable, true);
  assert.throws(() => call('link', input), /rejected/);
  cancel(d);
  assert.equal(read()[0].reconciliation_status, 'suggested');
});

test('rejection cannot automatically promote a competing candidate', t => {
  const { select, notify, read, pair, call } = fixture(t);
  select([card, { ...card, occurred_kst: shift(-2) }]);
  notify();
  call('reject', pair());
  assert.equal(read()[0].reconciliation_status, 'suggested');
  assert.ok(read()[0].reasons.includes('prior_conflict'));
  call('approve', pair());
  assert.equal(read()[0].confirmation_source, 'manual');
});

for (const kind of ['approve','reject']) {
  test(kind + ' restores only a unique unchanged row', t => {
    const { select, notify, read, pair, call, replace, db } = fixture(t);
    select([late]);
    notify();
    const input = pair();
    call(kind, input);
    replace([{ ...card, amount: -3 }, late]);
    const [d] = call('decisions');
    assert.equal(d.restored, true);
    assert.notEqual(d.target_key, d.current_key);
    assert.equal(read()[0].reconciliation_status, kind === 'approve' ? 'confirmed' : 'pending');
    replace([late, late]);
    assert.equal(call('decisions')[0].reason, 'ambiguous_current');
    replace([]);
    assert.equal(call('decisions')[0].reason, 'missing_or_changed');
    replace([{ ...late, balance: 50 }]);
    assert.equal(read()[0].reconciliation_status, 'conflict');
    replace([late]);
    const other = addAccount(db, 'account', 'B').id;
    db.prepare("UPDATE ledger_account_aliases SET account_id=? WHERE source='toss'").run(other);
    assert.equal(call('decisions')[0].reason, 'account_changed');
  });
}

test('stale suggestions and decisions cannot overwrite the current state', t => {
  const { select, notify, pair, call, replace, search } = fixture(t);
  select([late]);
  notify();
  const old = pair();
  replace([late, { ...late, occurred_kst: shift(-300) }]);
  assert.throws(() => call('approve', old), /STALE_TARGET/);
  const d = call('approve', pair());
  const next = { transaction_id: old.transaction_id, target_key: search()[1].target_key, id: d.id, revision: 1 };
  const change = call('link', next);
  assert.equal(change.revision, 2);
  assert.equal(call('link', next).revision, 2);
  assert.throws(() => call('decision-cancel', { id: d.id, revision: 1 }), /STALE_REVISION/);
  assert.equal(call('decision-history').length, 2);
});

test('search outside the window and move consumption to the original month', t => {
  const { db, account, select, notify, read, call, search, cancel } = fixture(t);
  select([{ ...card, occurred_kst: '2032-03-10T12:00:00', description: '가상별칭' }], 'toss', '2032-03', '31');
  notify();
  const [found] = search(0, { amount: -1200, direction: 'outflow', description: '별칭', account_id: account,
    transaction_type: '체크카드결제' });
  assert.ok(found.linkable);
  assert.equal(search(0, { direction: 'inflow' }).length, 0);
  const d = call('link', { transaction_id: read()[0].transaction_id, target_key: found.target_key });
  assert.equal(spending(db, month, { now }).summary.net_expense, 0);
  const prior = spending(db, '2032-03', { now });
  assert.equal(prior.summary.duplicates_prevented.amount, 1200);
  assert.equal(prior.summary.net_expense, 1200);
  assert.equal(prior.notifications[0].decisions[0].id, d.id);
  cancel(d);
  assert.equal(spending(db, month, { now }).summary.provisional, 1200);
});

test('search and writes enforce the same amount, currency, account and manual restrictions', t => {
  const { db, select, account, notify, search, read, call } = fixture(t);
  select([{ ...card, amount: 1200 }, { ...card, amount: -1 }, { ...card, currency: 'USD' }, late]);
  notify();
  save(db, 'classify', { month, target: read()[0].candidates.find(c => c.reference.row_number === 4).reference,
    classification: 'transfer' }, classifyMonth);
  for (const r of search()) {
    assert.equal(r.linkable, false);
    assert.throws(() => call('link', { transaction_id: read()[0].transaction_id, target_key: r.target_key }));
  }
  setIncluded(db, account, false);
  assert.equal(search()[3].linkable, false);
  assert.deepEqual(call('decisions'), []);
});

test('an automatic source cannot be stolen even by a distant notification', t => {
  const { notify, select, read, search, call } = fixture(t);
  select([card]);
  notify();
  notify(undefined, undefined, shift(300));
  assert.equal(search(1)[0].reason, 'occupied');
  assert.throws(() => call('link', { transaction_id: read()[1].transaction_id, target_key: search(1)[0].target_key }), /occupied/);
  assert.equal(read()[0].confirmation_source, 'automatic');
});

test('payment approval recalculates the credit and cancellation restores dependency', t => {
  const { notify, select, read, call, pair, cancel } = fixture(t);
  select([late, credit]);
  notify('7원 캐시백');
  assert.ok(read()[1].reasons.includes('payment_unconfirmed'));
  const d = call('approve', pair());
  assert.equal(read()[1].post_review_status, null);
  assert.equal(read()[1].confirmation_source, 'automatic');
  cancel(d);
  assert.equal(read()[1].post_review_status, 'pending_reconciliation');
});

test('wallet purchases cannot be linked as charge withdrawals', t => {
  const { select, notify, search, pair, call } = fixture(t);
  select([card]);
  notify('1,200원 출금', '내 토스뱅크 통장 → 네이버페이충전');
  assert.equal(search()[0].linkable, false);
  assert.throws(() => call('link', pair()));
});

test('cleanup does not retain notification payloads or resurrect missing roles', t => {
  const { db, notify, select, read, call, pair } = fixture(t);
  select([late]);
  notify(undefined, body.replace('가상점', '가상이벤트상점'));
  call('link', pair());
  const end = now + 30 * 86400000;
  assert.equal(read({ now: end }).length, 0);
  assert.equal(cleanup(db, end).removed, 1);
  assert.equal(call('decisions')[0].reason, 'notification_or_role_missing');
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM ledger_notification_decisions').all()), /가상이벤트상점/);
  assert.equal(call('decision-history').length, 1);
});

test('personal deposits and refunds preserve independent economic reviews', t => {
  const { notify, select, read, call, pair } = fixture(t);
  const names = ['가상인', 'K-패스 환급금 입금'];
  select(names.map((description, i) => ({ transaction_type: '입금', description, amount: 10 + i, occurred_kst: shift(-10) })));
  names.forEach((name, i) => notify((10 + i) + '원 입금', name + ' → 내 토스뱅크 통장'));
  for (const i of [0, 1]) call('approve', pair(i));
  assert.deepEqual(read().map(r => r.post_review_reasons), [['economic_meaning_unknown'], ['original_transaction_unknown']]);
});

test('matched originals remain one source and a distant direct link prevents duplicate spending', t => {
  const { db, notify, select, read, search, call } = fixture(t);
  const occurred_kst = shift(-900);
  select([{ ...card, occurred_kst }]);
  select([{ ...salad, occurred_kst }], 'banksalad');
  notify();
  const before = classifyMonth(db, month);
  assert.equal(search().length, 1);
  call('link', { transaction_id: read()[0].transaction_id, target_key: search()[0].target_key });
  assert.equal(read()[0].candidates[0].counterpart.source, 'banksalad');
  assert.equal(spending(db, month, { now }).summary.duplicates_prevented.count, 1);
  assert.deepEqual(classifyMonth(db, month), before);
  assert.doesNotMatch(JSON.stringify(output(db, month)), /가상|비공개/);
});

test('rejection never suppresses another notification or a different target', t => {
  const { notify, select, read, call, pair } = fixture(t);
  select([late]);
  notify();
  notify(undefined, undefined, shift(1));
  call('reject', pair(0));
  assert.equal(read()[0].candidates.length, 0);
  assert.equal(read()[1].candidates.length, 1);
  assert.equal(read()[1].reconciliation_status, 'suggested');
  call('approve', pair(1));
  assert.equal(read()[1].confirmation_source, 'manual');
});

test('a disappeared role suspends the decision without deleting its history', t => {
  const { db, notify, select, call, pair } = fixture(t);
  select([late]);
  notify();
  call('approve', pair());
  db.exec("UPDATE ledger_notifications SET payload=json_set(payload,'$.title','안내','$.body','가상 안내')");
  assert.equal(call('decisions')[0].status, 'review');
  assert.equal(call('decision-history').length, 1);
});

test('managed savings, unrelated accounts and excluded targets remain unavailable', t => {
  const { db, notify, select, search } = fixture(t);
  const managed = require('../lib/ledger/managed-assets');
  const { id } = managed.register(db, { name: '가상', mode: 'transaction_tracked' });
  managed.rule(db, { asset_id: id, field: 'description', value: card.description, unique: true });
  const other = addAccount(db, 'account', 'B').id;
  addAlias(db, 'banksalad', 'B', 'account', other);
  select([late]);
  select([{ ...salad, payment_method: 'B' }], 'banksalad');
  notify();
  assert.deepEqual(search().map(r => r.reason).sort(), ['account_mismatch','protected_relation']);
  setIncluded(db, other, false);
  assert.ok(search().some(r => r.reason === 'excluded'));
});

test('CLI race has one owner and no raw text in search, writes or history', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'decision-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'galpi.db');
  const { db, notify, select, read } = fixture(t, file);
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations) db.prepare('INSERT INTO schema_version VALUES (?,?)').run(m.version, m.name);
  select([late]);
  notify();
  notify(undefined, undefined, shift(1));
  const env = { ...process.env, GALPI_DATA_DIR: dir, DOTENV_CONFIG_PATH: path.join(dir, '.env'), DOTENV_CONFIG_QUIET: 'true' };
  function cli(command, data) {
    return new Promise((resolve, reject) => {
      const p = require('node:child_process').execFile(process.execPath, ['scripts/ledger.js', 'notification-' + command],
        { env }, (err, stdout, stderr) => {
          if (/가상점|비공개|KCP/.test(stdout + stderr)) return reject(new Error('sensitive output'));
          resolve(err ? { error: stderr.trim() } : JSON.parse(stdout));
        });
      p.stdin.end(JSON.stringify(data));
    });
  }
  const before = fs.readFileSync(file);
  const ids = read().map(r => r.transaction_id);
  const { results } = await cli('search', { transaction_id: ids[0], description: '가상점', from: '2032-04-01', to: '2032-04-01' });
  assert.deepEqual(fs.readFileSync(file), before);
  const results2 = await Promise.all(ids.map(transaction_id => cli('link', { transaction_id, target_key: results[0].target_key })));
  assert.equal(results2.filter(r => r.status === 'applied').length, 1);
  assert.equal(results2.filter(r => r.error === 'occupied').length, 1);
  const [d] = await cli('decisions', {});
  assert.equal((await cli('decision-history', {})).length, 1);
  assert.equal((await cli('decision-cancel', { id: d.id, revision: d.revision })).action, 'cancel');
  assert.equal((await cli('decision-history', {})).length, 2);
});

test('explicit rejection releases a pair and cancelling it protects the automatic owner', t => {
  const { select, notify, call, pair, read, cancel } = fixture(t);
  select([card]);
  notify();
  notify(undefined, undefined, shift(300));
  const request = pair();
  const d = call('reject', request);
  call('link', { ...request, transaction_id: read()[1].transaction_id });
  assert.equal(read()[1].confirmation_source, 'manual');
  cancel(d);
  assert.equal(read()[0].confirmation_source, 'automatic');
  assert.equal(call('decisions')[0].reason, 'automatic_owner');
});

test('competing original copies cannot be silently restored after replacement', t => {
  const { select, replace, notify, call, pair } = fixture(t);
  select([late, late]);
  notify();
  call('link', pair());
  replace([late]);
  assert.equal(call('decisions')[0].reason, 'ambiguous_original');
});

test('credit search and writes both refuse a contradictory balance flow', t => {
  const { select, notify, call, pair, search } = fixture(t);
  select([card, { ...credit, balance: 10 }]);
  notify('7원 캐시백');
  assert.equal(search(1, { amount: 7 })[0].reason, 'credit_balance_mismatch');
  assert.throws(() => call('link', pair(1)), /credit_balance_mismatch/);
  assert.deepEqual(call('decision-history'), []);
});

test('manual payment identity supplements only a qualifying unclassified bank debit', t => {
  const { db, notify, select, call, read, search, cancel } = fixture(t);
  select([{ amount: -1200, occurred_kst: shift(-600), transaction_type: '펌뱅킹출금', description: '토스페이' }]);
  notify('1,200원 결제 완료', '토스뱅크 ・ 가상철도_토스 원클릭결제');
  const before = classifyMonth(db, month);
  const d = call('link', { transaction_id: read()[0].transaction_id, target_key: search()[0].target_key }, now + 1000);
  const after = spending(db, month, { now: now + 1000 });
  assert.equal(after.summary.supplemented, 1200);
  assert.equal(after.summary.provisional, 0);
  assert.equal(after.summary.decisions.link, 1);
  assert.equal(spending(db, month, { now, cutoff: at }).summary.supplemented, 0);
  assert.deepEqual(classifyMonth(db, month), before);
  cancel(d, now + 2000);
  assert.equal(spending(db, month, { now: now + 2000 }).summary.net_expense, 0);
});

const minuteCredit = { ...credit, occurred_kst: at.slice(0, 16) };

for (const [reason, row] of [
  ['credit_before_payment', { ...credit, occurred_kst: shift(-60).slice(0, 16) }],
  ['credit_balance_mismatch', { ...minuteCredit, balance: 8 }],
]) {
  for (const action of ['approve', 'link']) {
    test(action + ' rejects minute credit with ' + reason, t => {
      const { select, notify, call, read, search, pair } = fixture(t);
      select([card, row]);
      notify('7원 캐시백');
      assert.equal(read()[1].reconciliation_status, 'suggested');
      assert.throws(() => call(action, pair(1)), new RegExp(reason));
      assert.equal(search(1, { amount: 7 })[0].reason, reason);
      assert.deepEqual(call('decision-history'), []);
    });
  }
}

test('overlapping minute does not imply earlier credit, but replacement can prove it', t => {
  const { select, replace, notify, call, read, pair } = fixture(t);
  select([{ ...card, occurred_kst: shift(59) }, minuteCredit]);
  notify('7원 캐시백', body, shift(59));
  call('approve', pair(1));
  assert.equal(read()[1].confirmation_source, 'manual');
  assert.equal(read()[1].candidates[0].delta_seconds, null);
  replace([{ ...card, occurred_kst: shift(60) }, minuteCredit]);
  assert.equal(read()[0].confirmation_source, 'automatic');
  const [d] = call('decisions');
  assert.equal(d.restored, true);
  assert.equal(d.status, 'review');
  assert.ok(read()[1].reasons.includes('credit_before_payment'));
  assert.equal(read()[1].post_review_status, 'pending_reconciliation');
});

test('a possible intervening row in the credit minute prevents false balance contradictions', t => {
  const { select, replace, notify, call, read, pair } = fixture(t);
  const rows = [card, { ...minuteCredit, balance: 8 }];
  select([...rows, { ...credit, amount: 1, balance: 1, occurred_kst: shift(20) }]);
  notify('7원 캐시백');
  call('link', pair(1));
  assert.ok(read()[1].candidates[0].blockers.includes('intervening_transaction'));
  replace(rows);
  assert.equal(call('decisions')[0].status, 'review');
  assert.ok(read()[1].reasons.includes('credit_balance_mismatch'));
});

test('precise payment and separate credit still confirm automatically', t => {
  const { select, notify, read } = fixture(t);
  select([card, { ...credit, occurred_kst: shift(1) }]);
  notify('7원 캐시백');
  assert.deepEqual(read().map(r => r.confirmation_source), ['automatic', 'automatic']);
  assert.equal(read()[1].post_review_status, null);
});

test('combined spending includes a payment exactly at its storage millisecond across KST midnight', t => {
  const { db, notify } = fixture(t);
  const midnight = '2032-05-01T00:00:00';
  const stored = Date.parse(midnight + '+09:00') + 881;
  notify(undefined, body, midnight, midnight, stored);
  const total = (now, cutoff, period = '2032-05') =>
    spending(db, period, { now, cutoff }).summary.provisional;
  assert.equal(total(stored - 882), 0);
  assert.equal(total(stored - 1), 0);
  assert.equal(total(stored), 1200);
  assert.equal(total(stored + 1), 1200);
  assert.equal(total(stored + 1, undefined, month), 0);
  assert.equal(total(stored + 1000, midnight), 0);
  assert.throws(() => total(stored, midnight + '.881'), /KST cutoff/);
});

for (const action of ['approve', 'reject']) {
  test('combined spending observes ' + action + ' and cancel at their exact milliseconds', t => {
    const { db, select, notify, call, pair, cancel, read } = fixture(t);
    select([{ ...credit, occurred_kst: shift(-500) }]);
    notify('7원 캐시백', transit);
    const original = read();
    const decision = call(action, pair(), now + 123);
    cancel(decision, now + 456);
    const count = (offset, cutoff) =>
      spending(db, month, { now: now + offset, cutoff }).summary.decisions[action];
    assert.equal(count(122), 0);
    assert.equal(count(123), 1);
    assert.equal(count(455), 1);
    assert.equal(count(456), 0);
    assert.equal(count(457), 0);
    assert.equal(count(1000, at), 0);
    assert.deepEqual(read(), original);
  });
}
