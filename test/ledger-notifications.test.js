'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const credentials = require('../lib/ledger/notifications/credentials');
const { collect, summary } = require('../lib/ledger/notifications/store');
const { importLines } = require('../lib/ledger/notifications/import');
const { policy, lifetime, cleanup } = require('../lib/ledger/notifications/retention');
const { register } = require('../lib/ledger/notifications/routes');

const sample = {
  event_id: '20320401120003-583194726', app: '토스', title: '30원 캐시백', subtitle: '',
  body: '10,000원 결제 | 가상상점\n  잔액 90,000원(토스뱅크 체크카드) ',
  notification_at: '2032-04-01T12:00:00+09:00', received_at: '2032-04-01T03:00:03.123Z',
};
const json = JSON.stringify;
const endpoint = '/api/ledger/notifications';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-notification-'));
  const file = path.join(dir, 'galpi.db');
  const db = new Database(file);
  migrations.find(m => m.version === 59).up(db);
  t.after(() => {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, file, dir };
}

async function server(t, db, enabled) {
  const app = require('express')();
  register(app, () => db, enabled);
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => listener.close());
  return async (token, body = json(sample), type = 'application/json', suffix = '') => {
    const response = await fetch('http://127.0.0.1:' + listener.address().port + endpoint + suffix, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': type }, body,
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.text();
    assert.ok(!result.includes('가상상점'));
    return [response.status, JSON.parse(result)];
  };
}

test('scoped HTTP, concurrent replay, rotation, reopen and JSONL share identity', async t => {
  const { db, file } = setup(t);
  const { id, token } = credentials.create(db);
  assert.ok(!json(credentials.list(db)).includes(token));
  assert.ok(!json(db.prepare('SELECT * FROM ledger_notification_credentials').get()).includes(token));
  assert.equal((await (await server(t, db, false))(token))[0], 404);
  const post = await server(t, db, true);
  assert.equal((await post('bad'))[0], 401);
  assert.equal((await post(token, '{}', 'application/json', '?token=x'))[0], 404);
  assert.equal((await post(token, '{}', 'text/plain'))[0], 415);
  assert.equal((await post(token, 'x'.repeat(16385)))[0], 413);
  for (const raw of ['{"가상상점"', '{}', json({ ...sample, event_id: undefined })]) {
    assert.equal((await post(token, raw))[0], 400);
  }
  for (const title of ['보안 번호 000000', '광고', '로그인 인증']) {
    assert.deepEqual(await post(token, json({ ...sample, title })), [200, { status: 'discarded' }]);
  }
  const pair = await Promise.all([post(token), post(token)]);
  assert.deepEqual(pair.sort(), [[200, { status: 'duplicate', id: 1 }], [201, { status: 'stored', id: 1 }]]);
  const reversed = Object.fromEntries(Object.entries(sample).reverse());
  assert.equal((await post(token, json(reversed, null, 2)))[1].status, 'duplicate');
  assert.deepEqual(await post(token, json({ ...sample, body: sample.body.trim() })), [409, { error: 'EVENT_ID_CONFLICT' }]);
  assert.equal((await post(token, json({ ...sample, title: '광고' })))[0], 409);
  const row = db.prepare('SELECT * FROM ledger_notifications').get();
  assert.deepEqual({ ...JSON.parse(row.payload), event_id: row.event_id }, sample);
  credentials.revoke(db, id);
  assert.equal((await post(token))[0], 401);
  const next = credentials.create(db);
  const reopened = new Database(file);
  const again = await server(t, reopened, true);
  assert.equal((await again(next.token))[1].status, 'duplicate');
  assert.equal(importLines(reopened, Buffer.from(json(sample))).duplicate, 1);
  const other = json({ ...sample, event_id: '20320401120003-100000000' });
  assert.equal(importLines(reopened, Buffer.from(other)).stored, 1);
  assert.equal((await again(next.token, other))[1].status, 'duplicate');
  reopened.close();
  for (let i = 0; i < 60; i++) await post('invalid');
  assert.equal((await post(next.token))[0], 429);
});

test('strict calendar, schema and legacy subtitle normalization', t => {
  const { db } = setup(t);
  for (const patch of [{ other: '' }, { app: '기타' }, { title: ' ', body: '' }, { subtitle: undefined },
    { title: 1 }, { body: null }, { 'subtitle ': '다름' }, { event_id: '20320230120000-100000000' },
    { event_id: '20320401240000-123456789' }, { event_id: '20320401120000-012345678' },
    { event_id: 'bad' }, { notification_at: '2032-02-30T01:02:03Z' },
    { received_at: '2032-04-01T12:00:00' }, { received_at: '2032-04-01T12:00:00+25:00' }]) {
    assert.equal(collect(db, JSON.parse(json({ ...sample, ...patch }))).status, 'invalid');
  }
  assert.equal(collect(db, { ...sample, 'subtitle ': '' }).status, 'stored');
  const { subtitle, ...old } = sample;
  assert.equal(collect(db, { ...old, 'subtitle ': subtitle }).status, 'duplicate');
});

const paymentTitle = '15,800원 결제 완료';
const retentionCases = [
  ['permanent', paymentTitle, '토스뱅크 ・ 가상가맹점_토스 원클릭결제\n보너스 포인트 적립 가능'],
  ['permanent', paymentTitle, '시온 가상상점 / 적립 가능'],
  ['permanent', '30원 캐시백', '10,000원 결제 | 가상상점 (토스뱅크 체크카드)'],
  ['permanent', '토스 원클릭결제 완료', '포인트 적립 가능'],
  ['discarded', '주식 가격이 5% 떨어졌어요(25,700원)'],
  ['discarded', '주식 가격이 18% 떨어졌어요.'],
  ['discarded', '주식 가격이 5% 올랐어요.'],
  ['discarded', '미국 달러 1,336.9원', '어제보다 1.5원 올랐어요.'],
  ['discarded', '미국 달러 1,336.9원 / 어제보다 1.5원 떨어졌어요.'],
  ['discarded', '환율 하락 안내'],
  ['discarded', '환율 상승 안내'],
  ['permanent', '외화 결제 완료', '미국 달러 12.50 / 적용 환율 1,336.9원'],
  ['permanent', '환전 완료', '미국 달러 10 / 환율이 어제보다 1.5원 올랐어요.'],
  ['permanent', '증권계좌 2,000원 입금', '주식 매도 대금'],
  ['permanent', '증권계좌 출금 완료', '주식 매수 대금'],
  ['temporary', '15,800원 결제 예정', '토스 원클릭결제'],
  ['temporary', '15,800원 결제', '결제 실패'],
  ['temporary', '토스 원클릭결제 거절'],
  ['temporary', paymentTitle, '결제 거절'],
  ['discarded', '(광고) 15,800원 결제하면', '보너스 포인트 적립 가능'],
  ['temporary', '15,800원 결제 완료 시 혜택'],
  ['temporary', '토스 원클릭결제', '결제하면 포인트 증정'],
  ['discarded', paymentTitle, '인증번호 000000'],
  ['discarded', paymentTitle, '가상상점', '보안 코드 000000'],
  ['temporary', '미국 달러 1,336.9원', '안내'],
  ['temporary', '알림', '포인트 적립 가능'],
];

for (const [expected, title, body = '', subtitle = ''] of retentionCases) {
  test('retention ' + expected + ' — ' + title + ' / ' + body.split('\n')[0], () => {
    assert.equal(policy({ title, subtitle, body }), expected);
  });
}

test('retention precedence, absolute expiry and cleanup', t => {
  const { db } = setup(t);
  for (const title of ['인증번호 123456', 'OTP', '로그인 요청', '보안 코드', '결제 인증']) {
    assert.equal(collect(db, { ...sample, title }).status, 'discarded');
  }
  assert.equal(db.prepare('SELECT count(*) FROM ledger_notifications').pluck().get(), 0);
  for (const title of ['광고', '소비 복권', '황금 복권', '실버 복권', '주식 가격 변동', '환율 상승',
    '지출 카테고리 홍보', '교통비 환급 / 다음 달 25일 환급액이 입금될 예정이에요.']) {
    assert.equal(policy({ title }), 'discarded');
  }
  for (const title of ['9,470원 입금 / K-패스 환급금 입금 → 내 토스뱅크 통장', '500원 출금', '입금 10,000원',
    '교통비 캐시백', '토스 원클릭결제', '간편결제 충전 완료', '결제 취소', '환불 완료', '30원 캐시백']) {
    assert.equal(policy({ title }), 'permanent');
  }
  const unknown = { ...sample, title: '안내', body: '100원' };
  const end = Date.parse('2032-04-01T03:00:00Z') + lifetime;
  assert.equal(collect(db, unknown, { now: end - 100 }).retention, 'temporary');
  assert.equal(collect(db, unknown, { now: end - 1 }).status, 'duplicate');
  assert.equal(db.prepare('SELECT expires_at FROM ledger_notifications').get().expires_at, end);
  assert.equal(cleanup(db, end - 1).removed, 0);
  assert.equal(collect(db, unknown, { now: end }).status, 'expired');
  assert.equal(cleanup(db, end).removed, 1);
  assert.equal(collect(db, unknown, { now: end + 1 }).status, 'expired');
  assert.equal(db.prepare('SELECT count(*) FROM ledger_notifications').pluck().get(), 0);
});

test('JSONL line identity, mixed errors, cross-file suspicion and read-only CLI simulation', t => {
  const { db, dir, file } = setup(t);
  const { event_id, subtitle, ...legacy } = sample;
  const line = json({ ...legacy, 'subtitle ': subtitle });
  const input = [line, '', line, '{}', json(sample), json(sample), json({ ...sample, title: '다름' }),
    json({ ...legacy, subtitle, title: '인증번호', event_id: '20320401120003-333333333' }), '{"가상상점'].join('\n');
  const before = fs.readFileSync(file);
  const dry = spawnSync(process.execPath, ['scripts/ledger.js', 'notification-import', '--dry-run'],
    { input, env: { ...process.env, GALPI_DATA_DIR: dir, DOTENV_CONFIG_QUIET: 'true' }, encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(!(dry.stdout + dry.stderr).includes('가상상점'));
  assert.deepEqual(fs.readFileSync(file), before);
  const result = importLines(db, Buffer.from(input));
  assert.deepEqual(JSON.parse(dry.stdout), result);
  assert.deepEqual(result, { total: 8, stored: 3, permanent: 3, temporary: 0, invalid: 2, conflict: 1,
    discarded: 1, expired: 0, legacy: 2, duplicate: 1, errors: [{ line: 4, code: 'INVALID_INPUT' },
      { line: 7, code: 'EVENT_ID_CONFLICT' }, { line: 9, code: 'INVALID_JSON' }] });
  assert.equal(importLines(db, Buffer.from(input)).duplicate, 4);
  assert.equal(summary(db).suspected_legacy_groups, 0);
  assert.equal(importLines(db, Buffer.from(line)).stored, 1);
  assert.equal(summary(db).suspected_legacy_groups, 1);
  assert.ok(!json(summary(db)).includes('가상상점'));
});

test('v58 dry-run and simultaneous CLI imports with independent connections', async t => {
  const { db, dir, file } = setup(t);
  db.exec('DROP TABLE ledger_notifications; DROP TABLE ledger_notification_credentials; CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations.filter(m => m.version <= 58)) {
    if (m.version >= 50) m.up(db);
    db.prepare('INSERT INTO schema_version VALUES (?, ?)').run(m.version, m.name);
  }
  const env = { ...process.env, GALPI_DATA_DIR: dir, DOTENV_CONFIG_QUIET: 'true' };
  const input = json(sample) + '\n' + json({ ...sample, event_id: undefined });
  function cli(...args) {
    const result = spawnSync(process.execPath, ['scripts/ledger.js', ...args], { input, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const before = fs.readFileSync(file);
  assert.equal(cli('notification-import', '--dry-run').stored, 2);
  assert.deepEqual(fs.readFileSync(file), before);
  const { id, token } = cli('notification-token-create');
  assert.ok(!json(cli('notification-token-list')).includes(token));
  assert.equal(cli('notification-token-revoke', String(id)).revoked, 1);
  async function run() {
    const child = require('node:child_process').spawn(process.execPath, ['scripts/ledger.js', 'notification-import'], { env });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stdin.end(input);
    assert.equal((await once(child, 'close'))[0], 0);
    return JSON.parse(output);
  }
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a.stored + b.stored, 2);
  assert.equal(a.duplicate + b.duplicate, 2);
  assert.equal(cli('notification-summary').periods[0].count, 2);
  assert.equal(cli('notification-cleanup').removed, 0);
});

test('scheduled cleanup runs immediately even with HTTP disabled and skips permanent rows', t => {
  const { db } = setup(t);
  const old = { ...sample, title: '안내', body: '미확인', notification_at: '2001-02-01T10:10:10Z' };
  assert.equal(collect(db, old, { now: Date.parse(old.notification_at) }).retention, 'temporary');
  assert.equal(collect(db, { ...sample, event_id: '20320401120003-999999999' }).retention, 'permanent');
  t.mock.timers.enable({ apis: ['setInterval'] });
  require('../lib/ledger/notifications/retention').startCleanup(db);
  assert.equal(importLines(db, Buffer.from(json(old))).expired, 1);
  assert.equal(collect(db, old, { now: Date.parse(old.notification_at) }).status, 'stored');
  t.mock.timers.tick(3600000);
  assert.deepEqual(db.prepare('SELECT retention FROM ledger_notifications').all(), [{ retention: 'permanent' }]);
});
