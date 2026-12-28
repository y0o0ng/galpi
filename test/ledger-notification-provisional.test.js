'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { parse } = require('../lib/ledger/notifications/parser');
const { normalizeMerchant, recommend } = require('../lib/ledger/notifications/categories');
const { readMonth, reviewStatus } = require('../lib/ledger/notifications/provisional');
const { collect } = require('../lib/ledger/notifications/store');
const { importLines } = require('../lib/ledger/notifications/import');
const { addAccount, addAlias } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const { classifyMonth } = require('../lib/ledger/classify');
const { statistics } = require('../lib/ledger/statistics');

const card = '31,500원 결제 | 가상배달_KCP 잔액 273,123원(토스뱅크 체크카드)';
const click = '토스뱅크 ・ 가상철도_토스 원클릭결제\n보너스 포인트 적립 가능';
const month = '2032-04';
const start = '2032-03-31T15:00:00Z';
const now = Date.parse(start) + 1000;

function input(title, body = '', seq = 1, at = start) {
  return { app: '토스', title, body, subtitle: '', event_id: '20320401000000-' + (100000000 + seq),
    notification_at: at, received_at: '2032-04-01T00:00:03+09:00' };
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-provisional-'));
  const file = path.join(dir, 'galpi.db');
  const db = new Database(file);
  for (const m of migrations.filter(m => m.version >= 50)) m.up(db);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, file, dir };
}

test('card amount, cashback and balance remain independent with stable roles', t => {
  const { db } = fixture(t);
  const data = input('94원 캐시백', card);
  const { id } = collect(db, data, { now });
  const first = readMonth(db, month, now);
  assert.deepEqual(readMonth(db, month, now), first);
  const [payment, reward] = first.transactions;
  assert.deepEqual(first.transactions.map(r => [r.id, r.amount]), [
    ['notification:' + id + ':payment', -31500], ['notification:' + id + ':cashback', 94],
  ]);
  for (const tx of first.transactions) {
    assert.equal(tx.notification_id, id);
    assert.equal(tx.event_id, data.event_id);
    assert.equal(tx.legacy_key, null);
    assert.equal(tx.currency, 'KRW');
    assert.equal(tx.displayed_balance, 273123);
    assert.equal(tx.payment_method, '토스뱅크 체크카드');
    assert.equal(tx.notification_at, start);
    assert.equal(tx.received_at, data.received_at);
    assert.equal(tx.server_received_at, now);
    assert.equal(tx.parser_version, 1);
  }
  assert.equal(payment.merchant_raw, '가상배달_KCP');
  assert.equal(payment.merchant, '가상배달');
  assert.equal(payment.suggested_category, null);
  assert.equal(reward.cashback_credited, null);
  assert.equal(payment.review_status, null);
  assert.equal(reward.review_status, 'pending_reconciliation');
  assert.deepEqual(first.reviews, []);
  assert.deepEqual(first.diagnostics[0].review_reasons, reward.review_reasons);
  assert.deepEqual(first.pending_reconciliation, [{ notification_id: id, transaction_id: reward.id, reasons: ['cashback_credit_unknown'] }]);
});

test('one click, whitespace, nested merchant parentheses and zero balance', () => {
  const result = parse(input('15,800원 결제 완료', click));
  assert.equal(result.transactions.length, 1);
  const [payment] = result.transactions;
  assert.equal(payment.amount, -15800);
  assert.equal(payment.institution, '토스뱅크');
  assert.equal(payment.payment_route, '토스 원클릭결제');
  assert.equal(payment.merchant_raw, '가상철도');
  assert.equal(payment.displayed_balance, null);
  for (const prefix of ['5% 100원', '100원']) {
    const points = parse(input('15,800원 결제 완료', click.replace('보너스', prefix + ' 보너스')));
    assert.deepEqual(points, result);
  }
  const conflicting = parse(input('15,800원 결제 완료', click.replace('보너스 포인트 적립 가능', '100원 결제')));
  assert.deepEqual(conflicting, { transactions: [], review_reasons: ['amount_conflict'] });
  const body = ' 31500 원 결제 |\n (주)가상(서울 (동쪽))_KICC  \n 잔액 0원 (토스뱅크 체크카드) ';
  const [tx] = parse(input('31,500원 결제', body)).transactions;
  assert.equal(tx.merchant_raw, '(주)가상(서울 (동쪽))_KICC');
  assert.equal(normalizeMerchant(tx.merchant_raw), '(주)가상(서울 (동쪽))');
  assert.equal(tx.displayed_balance, 0);
  assert.equal(parse(input('0원 결제 완료')).transactions[0].amount, 0);
  assert.equal(parse(input('27원 캐시백', '25일 대중교통 이용 (토스뱅크 체크카드)')).transactions[0].amount, 27);
});

for (const [title, body, type, amount, reason] of [
  ['10,300원 입금', '가상이벤트 → 내 토스뱅크 통장', 'deposit', 10300, 'economic_meaning_unknown'],
  ['10,300원 입금', '홍길동 → 내 토스뱅크 통장', 'deposit', 10300, 'economic_meaning_unknown'],
  ['10,000원 출금', '내 토스뱅크 통장 → 홍길동', 'withdrawal', -10000, 'economic_meaning_unknown'],
  ['10,000원 출금', '내 토스뱅크 통장 → 네이버페이충전', 'charge', -10000],
  ['10,000원 출금', '내 토스뱅크 통장 → 네이버페이', 'withdrawal', -10000, 'economic_meaning_unknown'],
  ['9,470원 입금', 'K-패스 환급금 입금 → 내 토스뱅크 통장', 'refund_candidate', 9470, 'original_transaction_unknown'],
  ['900원 결제 취소', '가상상점', 'cancellation', 900, 'original_transaction_unknown'],
  ['결제 취소 3,500원', '', 'cancellation', 3500, 'original_transaction_unknown'],
  ['환불 완료 1,200원', '', 'refund_candidate', 1200, 'original_transaction_unknown'],
  ['900원 환불 완료', '', 'refund_candidate', 900, 'original_transaction_unknown'],
  ['1000원 충전 완료', '', 'charge', -1000],
  ['27원 캐시백', '25일 대중교통 이용 (토스뱅크 체크카드)', 'cashback', 27, 'cashback_credit_unknown'],
]) {
  test('transaction ' + type + ' ' + body, () => {
    const result = parse(input(title, body));
    assert.equal(result.transactions.length, 1);
    const [tx] = result.transactions;
    assert.deepEqual([tx.type, tx.amount, tx.income, tx.consumption], [type, amount, null, type === 'charge' ? false : null]);
    assert.deepEqual(tx.review_reasons, reason ? [reason] : []);
    if (body.includes('→')) assert.equal(tx.counterparty, body.split(' → ').find(s => !s.startsWith('내 ')));
  });
}

for (const [title, body, reason] of [
  ['1.50원 결제 완료', click, 'invalid_amount'],
  ['1 00원 결제 완료', click, 'invalid_amount'],
  ['200원 결제', '결제 취소', 'direction_unknown'],
  ['1,00원 결제 완료', click, 'invalid_amount'],
  ['9007199254740992원 결제', '', 'invalid_amount'],
  ['94원 캐시백', card.replace('31,500', '3,15,00'), 'invalid_amount'],
  ['300원 결제', card, 'amount_conflict'],
  ['1,000원 결제', '2,000원 결제', 'amount_conflict'],
  ['1,000원 입금', '내 토스뱅크 통장 → 가상인', 'direction_unknown'],
  ['결제 완료', '잔액 50,000원', 'invalid_amount'],
  ['주식 가격이 5% 떨어졌어요(25,700원)', '', 'discarded'],
  ['광고', card, 'discarded'],
  ['100원 결제', '보안 코드 000000', 'discarded'],
  ['결제 예정', '10원', 'uncertain_status'],
  ['USD 3.50 결제', '', 'unsupported_currency'],
  ['안내', '25일 5% 포인트 300원 적립 가능', 'unsupported_format'],
]) {
  test('review ' + title + ' ' + reason, () => {
    assert.deepEqual(parse(input(title, body)), { transactions: [], review_reasons: [reason] });
  });
}

test('recommendations cover distinct brands, PG suffixes and ambiguous names', () => {
  for (const [category, names] of Object.entries({
    식비: ['롯데리아', '맥도날드', '버거킹', '맘스터치', 'KFC', '서브웨이'],
    배달: ['쿠팡이츠_KCP', '배달의민족', '요기요'], 카페: ['스타벅스', '이디야', '메가커피', '컴포즈커피', '빽다방', '투썸플레이스'],
    편의점: ['GS25', 'CU 서울점', '세븐일레븐', '이마트24'], 교통: ['한국철도공사', '코레일 승차권', 'SRT', '카카오 T 택시', '대중교통'],
    생활용품: ['아성다이소', '다이소'], 구독: ['넷플릭스', 'Spotify', 'YouTube Premium', 'ChatGPT', 'Apple Music'],
    공과금: ['한국전력', '전기요금', '도시가스요금', '수도요금'], 의료: ['가상병원', '가상약국'],
    '문화·여가': ['CGV', '롯데시네마', '메가박스'], 도서: ['교보문고', '영풍문고'],
  })) {
    for (const name of names) assert.equal(recommend(normalizeMerchant(name)), category, name);
  }
  for (const name of ['쿠팡', '코레일유통', '카카오_TOSS', '네이버페이', '토스페이', 'KCP', 'KICC',
    'CULTURE', 'ABCUp', '가상쇼핑몰', '스타벅스 교보문고', 'CU 스타벅스']) {
    assert.equal(recommend(normalizeMerchant(name)), null, name);
  }
  assert.equal(normalizeMerchant('가상_KCP_본점_KICC'), '가상_KCP_본점');
});

test('KST month, same instant, legacy rows, expired and unparsed notifications', t => {
  const { db } = fixture(t);
  const at = ['2032-03-31T14:59:59.999Z', start, start, '2032-04-30T14:59:59Z', '2032-04-30T15:00:00Z'];
  at.forEach((time, i) => collect(db, input('15,800원 결제 완료', click, i, time), { now }));
  const legacy = JSON.stringify({ ...input('15,800원 결제 완료', click), event_id: undefined });
  importLines(db, Buffer.from(legacy + '\n' + legacy));
  const unknown = collect(db, input('안내', '알 수 없음', 8), { now });
  const end = Date.parse(start) + 30 * 86400000;
  const result = readMonth(db, month, end - 1);
  assert.equal(result.transactions.length, 5);
  assert.equal(new Set(result.transactions.map(tx => tx.id)).size, 5);
  assert.equal(new Set(result.transactions.filter(tx => !tx.event_id).map(tx => tx.legacy_key)).size, 2);
  assert.deepEqual(result.reviews, [{ notification_id: unknown.id, transaction_id: null, reasons: ['unsupported_format'] }]);
  assert.equal(readMonth(db, month, end).diagnostics.length, 5);
  assert.equal(readMonth(db, month, end).summary.total_unresolved, 0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM ledger_notifications').pluck().get(), 8);
});

test('CLI reads only, redacts free text and leaves selected source and statistics unchanged', t => {
  const { db, file, dir } = fixture(t);
  const account = addAccount(db, 'account', 'A').id;
  addAlias(db, 'toss', 'A', 'account', account);
  const { id } = saveImport(db, { source: 'toss', account: 'A', digest: 'a'.repeat(64),
    start: month + '-01', end: month + '-30', rows: [{ sheet: 'toss', number: 1, raw: '[]', kind: 'transaction',
      occurred_kst: month + '-01T12:00:00', transaction_type: '체크카드결제', description: '가상', amount: -500 }] });
  selectMonth(db, false, month, id);
  const stats = () => statistics(classifyMonth(db, month));
  const before = stats();
  collect(db, input('10,000원 출금', '내 토스뱅크 통장 → 가상인 123-456789-000'));
  collect(db, input('15,800원 결제 완료', click.replace('가상철도', '스타벅스 비공개지점'), 2));
  collect(db, input('25원 캐시백', '가상인 비공개지점', 3));
  const bytes = fs.readFileSync(file);
  function cli(...args) {
    const result = spawnSync(process.execPath, ['scripts/ledger.js', ...args],
      { encoding: 'utf8', env: { ...process.env, GALPI_DATA_DIR: dir, DOTENV_CONFIG_PATH: path.join(dir, '.env') } });
    assert.doesNotMatch(result.stdout + result.stderr, /가상인|456789|비공개지점|보너스/);
    return result;
  }
  for (const [command, field, count] of [['parse', 'diagnostics', 3], ['provisional', 'transactions', 3], ['review', 'reviews', 1],
    ['reconcile', 'transactions', 3]]) {
    const name = 'notification-' + command;
    const result = cli(name, month);
    assert.equal(result.status, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    const rows = payload[field];
    if (command === 'review') {
      assert.deepEqual(payload.summary, { needs_review: 1, pending_reconciliation: 1, total_unresolved: 2 });
      assert.equal(payload.pending_reconciliation.length, 1);
    }
    if (command === 'provisional') {
      assert.deepEqual(rows.map(row => row.review_status), ['needs_review', null, 'pending_reconciliation']);
    }
    assert.equal(rows.length, count);
    if (command === 'reconcile') assert.equal(payload.summary.pending, 3);
    if (command === 'provisional') assert.equal(rows[1].suggested_category, '카페');
    for (const args of [[], ['2032-13'], [month, '--write']]) assert.notEqual(cli(name, ...args).status, 0);
  }
  assert.deepEqual(stats(), before);
  assert.deepEqual(fs.readFileSync(file), bytes);
});

const notices = [
  ['10,000원 결제', '결제 한도 안내'],
  ['1,000원 캐시백', '이번 주 혜택을 받아보세요'],
  ['1,000원 캐시백', '첫 결제 시 지급돼요'],
  ['500원 캐시백', '조건 충족 시 적립'],
  ['500원 캐시백', '다음 달에 받을 수 있어요'],
  ['500원 캐시백', '이벤트에 참여하세요'],
  ['500원 캐시백', '추후 지급될 수 있어요'],
  ['500원 캐시백', '지금 신청하기', '참여 혜택'],
  ['10,000원 결제', '포인트 적립 가능'],
];

for (const [title, body, subtitle = ''] of notices) {
  test('notice without transaction evidence: ' + body, () => {
    assert.deepEqual(parse({ ...input(title, body), subtitle }), {
      transactions: [], review_reasons: ['uncertain_status'],
    });
  });
}

test('notice review survives monthly projection without suppressing confirmed or temporary transactions', t => {
  const { db } = fixture(t);
  const ids = notices.map(([title, body, subtitle = ''], i) =>
    collect(db, { ...input(title, body, i), subtitle }, { now }).id);
  const temporary = collect(db, input('94원 캐시백', card.replace('가상배달', '가상이벤트상점'), 21), { now });
  assert.equal(temporary.retention, 'temporary');
  collect(db, input('15,800원 결제 완료', click, 22), { now });
  collect(db, input('27원 캐시백', '25일 대중교통 이용 (토스뱅크 체크카드)', 23), { now });
  const { transactions, diagnostics, reviews } = readMonth(db, month, now);
  assert.deepEqual(transactions.map(tx => tx.amount), [-31500, 94, -15800, 27]);
  assert.deepEqual(reviews.filter(row => row.transaction_id === null), ids.map(notification_id => ({
    notification_id, transaction_id: null, reasons: ['uncertain_status'],
  })));
  for (const id of ids) {
    const diagnostic = diagnostics.find(row => row.notification_id === id);
    assert.deepEqual(diagnostic.roles, []);
    assert.deepEqual(diagnostic.review_reasons, ['uncertain_status']);
  }
});

test('all reasons determine one status, including unknown and mixed reasons', () => {
  const pending = ['cashback_credit_unknown', 'original_transaction_unknown'];
  assert.equal(reviewStatus([]), null);
  assert.equal(reviewStatus(pending), 'pending_reconciliation');
  for (const reason of ['economic_meaning_unknown', 'unsupported_format', 'invalid_amount', 'amount_conflict',
    'direction_unknown', 'unsupported_currency', 'uncertain_status', 'new_reason']) {
    const mixed = Object.freeze([...pending, reason]);
    assert.equal(reviewStatus(mixed), 'needs_review');
    assert.equal(reviewStatus([reason, ...pending]), 'needs_review');
    assert.deepEqual(mixed, [...pending, reason]);
  }
});

test('one unresolved entry per source or role, independent of age and identifier format', t => {
  const { db } = fixture(t);
  const lines = [
    input('6원 캐시백', '25일 대중교통 이용', 1),
    input('100원 결제 취소', '', 2),
    input('200원 환불 완료', '', 3),
    input('300원 입금', 'K-패스 환급금 입금 → 내 토스뱅크 통장', 4),
    input('400원 입금', '가상인 → 내 토스뱅크 통장', 5),
    input('500원 출금', '내 토스뱅크 통장 → 가상인', 6),
    input('5,00원 결제', '', 7),
  ];
  const jsonl = lines.map((line, i) => JSON.stringify(i % 2 ? line :
    { ...line, event_id: undefined, subtitle: undefined, 'subtitle ': '' })).join('\n');
  assert.equal(importLines(db, Buffer.from(jsonl)).stored, 7);
  const result = readMonth(db, month, now);
  assert.deepEqual(result, readMonth(db, month, Date.parse('2034-01-01T12:00:00Z')));
  assert.deepEqual(result.summary, { needs_review: 3, pending_reconciliation: 4, total_unresolved: 7 });
  const all = [...result.reviews, ...result.pending_reconciliation];
  assert.equal(new Set(all.map(r => r.transaction_id ?? r.notification_id)).size, 7);
  assert.deepEqual(result.reviews.at(-1), { notification_id: 7, transaction_id: null, reasons: ['invalid_amount'] });
  assert.deepEqual(result.transactions.map(tx => tx.amount), [6, 100, 200, 300, 400, -500]);
  for (const tx of result.transactions) {
    const items = tx.notification_id <= 4 ? result.pending_reconciliation : result.reviews;
    assert.equal(tx.review_status, tx.notification_id <= 4 ? 'pending_reconciliation' : 'needs_review');
    assert.equal(tx.id, 'notification:' + tx.notification_id + ':' + tx.role);
    assert.ok(tx.notification_id % 2 ? tx.legacy_key : tx.event_id);
    assert.deepEqual(items.find(item => item.transaction_id === tx.id).reasons, tx.review_reasons);
    assert.deepEqual(result.diagnostics[tx.notification_id - 1].review_reasons, tx.review_reasons);
  }
});
