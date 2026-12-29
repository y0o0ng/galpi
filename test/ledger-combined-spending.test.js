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
const month = '2032-04';
const at = '2032-04-01T12:00:00';
const now = Date.parse(at + '+09:00');
const shift = s => new Date(Date.parse(at + 'Z') + s * 1000).toISOString().slice(0, 19);
const card = { transaction_type: '체크카드결제', description: '가상점', amount: -1200, balance: 0 };
const body = '1,200원 결제 | 가상점_KCP 잔액 0원(토스뱅크 체크카드)';
const credit = { transaction_type: '프로모션입금', description: '카드 캐시백', amount: 7, balance: 7 };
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
  }
  const read = (options, period = month) => {
    const result = spending(db, period, { now: now + 4 * 86400000, ...options });
    for (const field of ['gross_expense', 'refund', 'net_expense']) {
      assert.equal(result.summary.by_category.reduce((n, c) => n + c[field], 0),
        field === 'refund' ? result.summary.canonical.refund : result.summary[field]);
    }
    const budget = budgetSummary(db, period, { now: now + 4 * 86400000, ...options });
    assert.equal(budget.net_expense, result.summary.net_expense);
    assert.deepEqual(budget.categories.map(c => [c.category, c.net_expense]),
      result.summary.by_category.map(c => [c.category, c.net_expense]));
    return result;
  };
  return { db, account, notify, select, read };
}

const { summary: budgetSummary } = require('../lib/ledger/budget-summary');
const { spending } = require('../lib/ledger/notifications/combined-spending');
const { statistics } = require('../lib/ledger/statistics');
const managed = require('../lib/ledger/managed-assets');
const click = '토스뱅크 ・ 가상철도_토스 원클릭결제\n보너스 포인트 적립 가능';
const out = { amount: -1200, transaction_type: '펌뱅킹출금', description: '토스페이' };
const label = { ...salad, payment_method: '토스 간편결제', description: '가상철도_토스 원클릭결제' };
const routes = [{ service: '토스 간편결제', field: 'description', value: '토스페이' }];

test('canonical card, cashback and refund retain stats and count once', t => {
  const { db, notify, select, read } = fixture(t);
  select([card, { ...credit, occurred_kst: shift(1) }, { ...card, amount: 80, occurred_kst: shift(500) }]);
  select([salad, { ...salad, amount: 80, occurred_kst: shift(500) }], 'banksalad');
  notify('7원 캐시백');
  const before = classifyMonth(db, month);
  db.pragma('query_only = ON');
  const result = read();
  assert.deepEqual(result, read());
  assert.deepEqual(before, classifyMonth(db, month));
  assert.equal(statistics(before).total.net_expense, 1120);
  assert.equal(result.summary.net_expense, 1120);
  assert.deepEqual(result.summary.duplicates_prevented, { count: 1, amount: 1200 });
  assert.equal(result.reviews.length, 0);
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('held one-click evidence supplements only unclassified withdrawals; routes take precedence', t => {
  const { db, select, notify, read } = fixture(t);
  select([out]);
  select([label], 'banksalad');
  notify('1,200원 결제 완료', click);
  const before = statistics(classifyMonth(db, month));
  const { summary, canonical } = read();
  assert.equal(summary.canonical.net_expense, 0);
  assert.equal(summary.supplemented, 1200);
  assert.equal(summary.net_expense, 1200);
  assert.deepEqual(summary.supplement_evidence, { one_click: 1 });
  assert.equal(canonical.find(r => r.included).classification, 'unclassified');
  assert.deepEqual(statistics(classifyMonth(db, month)), before);
  const routed = read({ routes }).summary;
  assert.equal(routed.canonical.net_expense, 1200);
  assert.equal(routed.supplemented, 0);
  assert.equal(routed.duplicates_prevented.count, 1);
});

test('partial coverage and replacement move a payment between layers without changing total', t => {
  const { select, notify, read } = fixture(t);
  notify(undefined, undefined, shift(86400));
  assert.equal(read().summary.provisional, 1200);
  select([], 'toss', month, '01');
  assert.equal(read().summary.provisional, 1200);
  select([{ ...card, occurred_kst: shift(86400) }], 'toss', month, '02', true);
  assert.equal(read().summary.provisional, 0);
  assert.equal(read().summary.net_expense, 1200);
  select([{ ...card, occurred_kst: shift(86400) }], 'toss', month, '30', true);
  assert.equal(read().summary.net_expense, 1200);
  assert.equal(read().summary.duplicates_prevented.count, 1);
});

test('last observed row bounds partial coverage without inventing a closing time', t => {
  const { select, notify, read } = fixture(t);
  select([credit], 'toss', month, '01');
  notify(undefined, undefined, shift(-100));
  notify(undefined, undefined, shift(100));
  const r = read();
  assert.equal(r.summary.net_expense, 0);
  assert.deepEqual(r.reviews.map(a => a.reason), ['unmatched_in_coverage', 'uncertain_boundary']);
});

test('a linked payment moves to the KST bank month', t => {
  const { select, notify, read } = fixture(t);
  notify('1,200원 결제 완료', click, shift(-43200));
  assert.equal(read().summary.net_expense, 1200);
  select([{ ...out, occurred_kst: shift(-43201) }], 'toss', '2032-03', '31');
  assert.equal(read().summary.net_expense, 0);
  const prior = read({}, '2032-03');
  assert.equal(prior.summary.supplemented, 1200);
  assert.equal(prior.canonical[0].occurred_kst, shift(-43201));
  assert.equal(prior.notifications.length, 1);
});

test('cutoff excludes late imports, notifications, competing claims and later decisions', t => {
  const { db, select, notify, read } = fixture(t);
  select([card]);
  notify();
  notify(undefined, undefined, at, shift(1));
  notify(undefined, undefined, at, at, now + 1);
  notify(undefined, undefined, shift(1), at);
  notify('안내', '가상', at, at, now + 1);
  const opts = { cutoff: at };
  const target = read(opts).canonical[0].reference;
  save(db, 'classify', { month, target, classification: 'transfer' }, classifyMonth);
  db.prepare('UPDATE ledger_decisions SET recorded_at=?').run(now / 1000 + 2);
  assert.equal(read(opts).notifications.length, 1);
  assert.equal(read(opts).summary.canonical.gross_expense, 1200);
  assert.equal(read(opts).reviews.length, 0);
  assert.equal(read().summary.net_expense, 0);
  db.prepare('UPDATE ledger_imports SET imported_at=?').run(now / 1000 + 1);
  assert.equal(read(opts).summary.provisional, 1200);
  assert.equal(read(opts).canonical.length, 0);
});

test('suggested and conflicting claims never remove existing expenses', t => {
  const { select, notify, read } = fixture(t);
  select([card]);
  notify(undefined, undefined, shift(15));
  assert.equal(read().reviews[0].reconciliation_status, 'suggested');
  notify();
  const r = read();
  assert.equal(r.summary.conflicts, 2);
  assert.equal(r.reviews.length, 2);
  assert.equal(r.summary.gross_expense, 1200);
});

test('wallet expense survives a charging conflict even without post-review reasons', t => {
  const { db, select, notify, read } = fixture(t);
  const wallet = addAccount(db, 'account', '지갑').id;
  addAlias(db, 'banksalad', '지갑', 'account', wallet);
  select([{ ...out, description: '네이버페이충전' }]);
  select([{ ...salad, payment_method: '지갑' }], 'banksalad');
  notify('1,200원 출금', '내 토스뱅크 통장 → 네이버페이충전');
  const r = read();
  assert.equal(r.summary.net_expense, 1200);
  assert.equal(r.reviews.length, 1);
  assert.equal(r.reviews[0].post_review_status, null);
  assert.ok(r.reviews[0].reasons.includes('conflict'));
});

test('transit suggestion, economic questions and parse issues remain distinct', t => {
  const { notify, select, read } = fixture(t);
  select([credit]);
  notify('7원 캐시백', '10일 대중교통 이용 (토스뱅크 체크카드)', shift(450));
  notify('20원 입금', 'K-패스 환급금 입금 → 내 토스뱅크 통장');
  notify('10원 입금', '가상인 → 내 토스뱅크 통장');
  notify('1,200원 결제', '결제 한도 안내');
  notify('1,200원 결제 완료', '포인트 사용');
  const r = read();
  assert.equal(r.summary.gross_expense, 0);
  assert.equal(r.reviews.length, 4);
  const [item] = r.reviews.filter(x => x.type === 'cashback');
  assert.ok(item.reasons.includes('suggested') && item.reasons.includes('cashback_credit_unknown'));
  assert.equal(item.post_review_status, 'pending_reconciliation');
  assert.equal(r.reviews.find(x => !x.transaction_id).reasons[0], 'uncertain_status');
});

test('excluded accounts block both real-time and canonical overlays', t => {
  const { db, account, select, notify, read } = fixture(t);
  notify('1,200원 결제 완료', click);
  setIncluded(db, account, false);
  assert.equal(read().summary.net_expense, 0);
  select([out]);
  assert.equal(read().summary.net_expense, 0);
});

test('managed saving rules block supplementation', t => {
  const { db, select, notify, read } = fixture(t);
  select([out]);
  notify('1,200원 결제 완료', click);
  for (const name of ['가상1', '가상2']) {
    const { id } = managed.register(db, { name, mode: 'transaction_tracked' });
    managed.rule(db, { asset_id: id, field: 'description', value: out.description, unique: true });
    assert.equal(read().summary.net_expense, 0);
  }
});

test('merchant uncertainty does not invalidate a payment and expired rows disappear', t => {
  const { notify, read } = fixture(t);
  notify(undefined, body.replace('가상점_KCP', '카카오_TOSS'));
  notify(undefined, body.replace('가상점', '가상이벤트상점'));
  assert.equal(read().summary.provisional, 2400);
  assert.deepEqual(read({ now: now + 31 * 86400000 }).summary.by_category,
    [{ category: '미분류', gross_expense: 1200, refund: 0, net_expense: 1200 }]);
});

test('manual categories and overrides take precedence over notification evidence', t => {
  const { db, notify, select, read } = fixture(t);
  select([out]);
  notify('1,200원 결제 완료', click);
  const target = read().canonical[0].reference;
  const decision = save(db, 'classify', { month, target, classification: 'expense', category: '수동' }, classifyMonth);
  assert.equal(read().summary.by_category[0].category, '수동');
  assert.equal(read().summary.supplemented, 0);
  save(db, 'classify', { month, target, id: decision.id, classification: 'transfer' }, classifyMonth);
  assert.equal(read().summary.gross_expense, 0);
});

test('excluded counterparty prevents supplementation despite a matching payment route', t => {
  const { db, select, notify, read } = fixture(t);
  const other = addAccount(db, 'account', 'B').id;
  addAlias(db, 'toss', 'B', 'account', other);
  setIncluded(db, other, false);
  select([{ ...out, counterparty_account: 'B' }]);
  notify('1,200원 결제 완료', click);
  assert.equal(read().canonical[0].canonical_reason, 'excluded_counterparty');
  assert.equal(read().summary.gross_expense, 0);
});

test('read-only CLI redacts labels and accepts route rules for all combined views', t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'combined-'));
  const file = path.join(dir, 'galpi.db');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { select, notify } = fixture(t, file);
  const past = '2020-04', occurred_kst = past + '-01T12:00:00';
  select([{ ...out, occurred_kst }], 'toss', past);
  select([{ ...label, occurred_kst, category: '비공개123-456' }], 'banksalad', past);
  notify('1,200원 결제 완료', click, occurred_kst, occurred_kst, Date.parse(occurred_kst + '+09:00'));
  const bytes = fs.readFileSync(file);
  const cli = (...args) => require('node:child_process').spawnSync(process.execPath, ['scripts/ledger.js', ...args],
    { encoding: 'utf8', input: JSON.stringify(routes), env: { ...process.env, GALPI_DATA_DIR: dir,
      DOTENV_CONFIG_PATH: path.join(dir, '.env') } });
  for (const suffix of ['', '-detail', '-review']) {
    const name = 'spending-combined' + suffix;
    const result = cli(name, past, '--routes-stdin');
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /가상철도|비공개|123-456|토스페이|보너스/);
    const data = JSON.parse(result.stdout);
    assert.equal(data.summary.canonical.net_expense, 1200);
    assert.equal(data.summary.supplemented, 0);
    if (suffix === '-detail') assert.equal(data.notifications[0].reason, 'canonical_expense');
    if (suffix === '-review') assert.deepEqual(data.reviews, []);
    assert.notEqual(cli(name, past, '--write').status, 0);
  }
  assert.equal(JSON.parse(cli('spending-combined', past).stdout).summary.supplemented, 1200);
  assert.deepEqual(fs.readFileSync(file), bytes);
});

test('a date-only expense does not allow a second provisional debit', t => {
  const { select, notify, read } = fixture(t);
  select([{ ...salad, occurred_kst: at.slice(0, 10) }], 'banksalad');
  notify();
  const r = read();
  assert.equal(r.summary.net_expense, 1200);
  assert.equal(r.reviews[0].reason, 'imprecise_source');
});

test('uncertain payments, points and cancellation are never extra spending without a source', t => {
  const { notify, read } = fixture(t);
  notify('1,200원 결제', '결제 한도 안내');
  notify('1,200원 결제 완료', '포인트로 결제');
  notify('1,200원 결제 취소', '가상');
  notify('7원 캐시백', '10일 대중교통 이용 (토스뱅크 체크카드)');
  const r = read();
  assert.equal(r.summary.net_expense, 0);
  assert.equal(r.summary.pending_reconciliation, 2);
  assert.equal(r.summary.needs_review, 1);
});

test('category totals include canonical refunds, supplemented and provisional payments', t => {
  const { select, notify, read } = fixture(t);
  select([out, { ...card, amount: -310, occurred_kst: shift(300) }], 'toss', month, '01');
  select([{ ...salad, amount: 30, category: '기타', occurred_kst: shift(90000) }], 'banksalad');
  notify('1,200원 결제 완료', click.replace('가상철도', '한국철도공사'));
  notify(undefined, body.replace('가상점', '스타벅스'), shift(86400));
  const { summary } = read();
  assert.equal(summary.gross_expense, 2710);
  assert.equal(summary.net_expense, 2680);
  assert.equal(summary.by_category.find(x => x.category === '교통').gross_expense, 1200);
  assert.equal(summary.by_category.find(x => x.category === '카페').gross_expense, 1200);
});

const withPoints = note => click.replace('보너스 포인트 적립 가능', note);

for (const note of ['포인트 적립 가능', '보너스 포인트 적립 완료', '포인트가 적립됐어요', '보너스 포인트 적립',
  '포인트 사용 가능 안내', '포인트 적립 완료 및 포인트 사용 가능']) {
  test('one-click spending survives reward or availability notice: ' + note, t => {
    const { notify, read } = fixture(t);
    notify('15,800원 결제 완료', withPoints(note));
    const r = read();
    assert.equal(r.summary.provisional, 15800);
    assert.equal(r.summary.net_expense, 15800);
    assert.equal(r.notifications.length, 1);
    assert.deepEqual(r.reviews, []);
  });
}

test('actual use, deduction and full points payments add no cash spending', t => {
  const { notify, read } = fixture(t);
  for (const note of ['포인트로 결제', '포인트 사용 완료', '포인트가 차감됐어요', '포인트 전액 결제']) {
    notify('1,200원 결제 완료', withPoints(note));
  }
  const r = read();
  assert.equal(r.summary.net_expense, 0);
  assert.deepEqual(r.notifications.map(item => item.reason), Array(4).fill('points'));
});

test('mixed funding requires review without overriding or supplementing canonical spending', t => {
  const { notify, select, read } = fixture(t);
  notify('1,200원 결제 완료', withPoints('현금과 포인트 복합 결제'));
  for (const rows of [null, [out], [card]]) {
    if (rows) select(rows, 'toss', month, '30', rows[0] === card);
    const r = read();
    assert.equal(r.summary.net_expense, rows?.[0] === card ? 1200 : 0);
    assert.equal(r.summary.supplemented, 0);
    assert.equal(r.reviews.length, 1);
    assert.ok(r.reviews[0].reasons.includes('cash_amount_unknown'));
  }
});

test('cash and points breakdown is held even without an explicit mixed-payment label', t => {
  const { notify, read } = fixture(t);
  notify('1,200원 결제 완료', withPoints('현금 900원 + 포인트 300원 사용'));
  const r = read();
  assert.equal(r.summary.provisional, 0);
  assert.equal(r.reviews[0].reason, 'cash_amount_unknown');
});

test('reward notice allows supplementation, then existing expense wins', t => {
  const { notify, select, read } = fixture(t);
  select([out]);
  select([label], 'banksalad');
  notify('1,200원 결제 완료', withPoints('포인트 적립 완료'));
  assert.equal(read().summary.supplemented, 1200);
  const r = read({ routes });
  assert.equal(r.summary.net_expense, 1200);
  assert.equal(r.summary.duplicates_prevented.count, 1);
});

test('merchant names containing points wording do not suppress card or one-click payments', t => {
  const { notify, read } = fixture(t);
  notify('7원 캐시백', body.replace('가상점', '포인트사용상점'));
  notify('1,200원 결제 완료', click.replace('가상철도', '포인트결제센터'));
  assert.equal(read().summary.provisional, 2400);
  assert.equal(read().notifications.length, 3);
});

test('category overspend never double counts, borrows or omits unbudgeted spending', t => {
  const { db, notify, select } = fixture(t);
  const set = (amount, category) => require('../lib/ledger/budgets').write(db, 'set',
    { month, scope: 'default', mode: 'manual', amount, category }, { now });
  set(5000);
  set(500, '카페');
  set(1000, '교통');
  notify(undefined, body.replace('가상점', '스타벅스'));
  notify(undefined, body, shift(1));
  const read = () => budgetSummary(db, month, { now: now + 2000 });
  const result = read();
  assert.equal(result.remaining, 2600);
  assert.equal(result.unallocated, 3500);
  assert.equal(result.categories.find(c => c.category === '카페').remaining, -700);
  assert.equal(result.categories.find(c => c.category === '카페').usage_percent, 240);
  assert.equal(result.categories.find(c => c.category === '교통').remaining, 1000);
  assert.equal(result.categories.find(c => c.category === '미분류').amount, null);
  select([{ ...card, description: '스타벅스' }, { ...card, occurred_kst: shift(1) }]);
  assert.equal(read().remaining, 2600);
});

test('net refunds increase remaining budget and retain negative category spending', t => {
  const { db, select } = fixture(t);
  require('../lib/ledger/budgets').write(db, 'set',
    { month, scope: 'default', mode: 'manual', amount: 0 }, { now });
  select([{ ...salad, amount: 30, category: '기타' }], 'banksalad');
  const result = budgetSummary(db, month, { now });
  assert.equal(result.net_expense, -30);
  assert.equal(result.remaining, 30);
  assert.equal(result.categories[0].net_expense, -30);
});
