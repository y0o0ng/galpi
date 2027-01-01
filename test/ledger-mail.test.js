'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { addAccount, addAlias } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { sources } = require('../lib/ledger/months');
const { senders, identify, loadConfig, excludeFromAnalysis } = require('../lib/ledger/mail/identity');
const { processSource, period } = require('../lib/ledger/mail/attachment');
const { createLedgerCollector } = require('../lib/ledger/mail/collector');
const { history, retry } = require('../lib/ledger/mail/history');
const { createMailAnalyzer } = require('../lib/mail/analyze');

const account = { id: 7, status: 'active', provider: 'naver' };
const config = { username: '테스트', accountId: 7, from: '2026-12-22' };
const receivedAt = Date.parse('2026-12-22T00:00:00+09:00') / 1000;
const titles = { toss: '[토스뱅크] 요청하신 거래내역 엑셀파일을 보내드립니다.',
  banksalad: '테스트님의 뱅크샐러드 엑셀 내보내기 데이터 (2026-12-22 01:02:03)' };
const names = { toss: '토스뱅크_거래내역.xlsx', banksalad: '테스트님_2025-01-01~2025-01-31.zip' };

function raw(source, data = Buffer.from('test'), overrides = {}) {
  const encode = s => '=?UTF-8?B?' + Buffer.from(s).toString('base64') + '?=';
  return Buffer.from([
    'From: ' + (overrides.from || senders[source]), 'Message-ID: <example@example.org>',
    'Authentication-Results: mx.naver.com; dmarc=pass; dkim=pass',
    'Subject: ' + encode(overrides.subject || titles[source]), 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="abc"', '', '--abc', 'Content-Type: application/octet-stream',
    'Content-Disposition: attachment; filename="' + encode(overrides.file || names[source]) + '"',
    'Content-Transfer-Encoding: base64', '', data.toString('base64'), '--abc--', '',
  ].join('\r\n'));
}

function fixture(t, version = 67) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'galpi-inbox-'));
  const db = new Database(path.join(root, 'scratch.db'));
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  for (const m of migrations.filter(m => m.version >= 50 && m.version <= version)) m.up(db);
  const reads = [];
  const mailClientActions = { async run(request, operations, expected) {
    reads.push({ request, operations, expected });
    return { results: [{ state: 'confirmed', messageId: operations[0].messageId, accountId: expected }] };
  } };
  const messages = [];
  let opens = 0;
  function add(source, bytes, time = receivedAt) {
    messages.push({ id: messages.length + 1, accountId: 7, provider: 'naver', from: [{ address: senders[source] }],
      receivedAt: time, subject: titles[source], bytes });
  }
  const mailClient = {
    async search(query, id, cursor) {
      assert.equal(id, 7);
      assert.equal(query.from, config.from);
      const list = messages.filter(m => m.from[0].address === query.sender);
      const index = Number(cursor);
      return { messages: list.slice(index, index + 1), sources: [{ status: 'fresh' }],
        nextCursor: index + 1 < list.length ? String(index + 1) : null };
    },
    async openSource(id, expected) {
      assert.equal(expected, 7);
      opens++;
      const msg = messages[id - 1];
      return { account, raw: msg.bytes, row: { metadata: msg } };
    },
  };
  const service = options => createLedgerCollector({ db, mailClient, mailClientActions, config, mailStore: { getAccount: () => account },
    now: () => receivedAt * 1000, onError: source => assert.fail(source), ...options });
  return { root, db, reads, add, service, mailClient, opens: () => opens };
}

function mapToss(db) {
  addAlias(db, 'toss', '000-001', 'account', addAccount(db, 'account', '가상').id);
}

test('forged authentication text cannot authorize attachment processing in the actual worker', async t => {
  const f = fixture(t);
  f.add('toss', raw('toss'));
  f.add('banksalad', raw('banksalad'), receivedAt - 1);
  await f.service().tick();
  assert.equal(f.opens(), 1);
  assert.equal(history(f.db)[0].reason, 'sender_unverified');
  assert.equal(f.reads.length, 0);
  assert.equal(f.db.prepare('SELECT count(*) FROM ledger_imports').pluck().get(), 0);
});

test('original sender, subject, file and owner must match exactly', async t => {
  const { db } = fixture(t);
  for (const change of [{ from: 'someone@example.org' }, { subject: titles.toss + ' extra' }, { file: 'x.xlsx' }]) {
    const result = await processSource(db, raw('toss', undefined, change), config, 'toss', () => assert.fail());
    assert.equal(result.status, 'excluded');
  }
  assert.equal(identify(senders.banksalad, titles.banksalad, names.banksalad, '다른사람'), null);
  assert.equal(excludeFromAnalysis(config, 7, 'naver', { from: { address: senders.toss },
    subject: '일반 안내', attachments: [{ filename: names.toss }] }), false);
});

test('legacy analyzer skips exports before calling a model', async () => {
  const calls = [];
  const analyzer = createMailAnalyzer({ ledgerMail: config, store: {
    claimAnalysisJobs() {}, findMatchingPreferences: () => [], skipAnalysis: id => calls.push(id),
  }, providers: { naver: { fetchRaw: async () => ({ raw: raw('banksalad') }) } }, callModel: () => assert.fail() });
  const result = await analyzer.analyzeJob({ id: 6, accountId: 7, provider: 'naver', senderAddress: senders.banksalad });
  assert.equal(result.reason, 'LEDGER_STATEMENT_SKIP');
  assert.deepEqual(calls, [6]);
});

const python = spawnSync('python3', ['-c', 'import openpyxl, pyzipper, msoffcrypto, defusedxml']);
if (process.env.CI === 'true') assert.equal(python.status, 0, 'CI requires lib/ledger/requirements.txt');
test('encrypted statements, retries, duplicate delivery, single flight and restart', {
  skip: python.status === 0 ? false : 'install lib/ledger/requirements.txt',
}, async t => {
  const f = fixture(t);
  const file = name => path.join(f.root, name);
  assert.equal(spawnSync('python3', [path.join(__dirname, 'ledger-fixtures.py'), f.root]).status, 0);
  const keys = JSON.parse(fs.readFileSync(file('keys.json')));
  fs.writeFileSync(file('keys.json'), JSON.stringify({ ...keys, mail: config, toss: 'wrong' }));
  fs.chmodSync(file('keys.json'), 0o644);
  assert.throws(() => loadConfig(file('keys.json')));
  fs.chmodSync(file('keys.json'), 0o600);
  const options = { config: loadConfig(file('keys.json')),
    processSource: (...params) => processSource(...params, async () => true) };
  mapToss(f.db);
  f.add('toss', raw('toss', fs.readFileSync(file('encrypted.xlsx'))));
  for (let i = 0; i < 2; i++) f.add('banksalad', raw('banksalad', fs.readFileSync(file('statement.zip'))));
  const worker = f.service(options);
  await Promise.all([worker.tick(), worker.tick()]);
  assert.equal(f.opens(), 3);
  assert.equal(f.reads.length, 0);
  assert.deepEqual(sources(f.db, '2025-01').map(s => s.source), ['banksalad']);
  assert.equal(require('../lib/ledger/assets').history(f.db)[0].reason, 'missing_finance');
  const failed = history(f.db).find(r => r.status === 'failed');
  assert.equal(failed.reason, 'password_or_format');
  assert.equal(history(f.db).filter(r => r.status === 'duplicate').length, 1);
  fs.writeFileSync(file('keys.json'), JSON.stringify({ ...keys, mail: config }));
  retry(f.db, failed.id);
  await f.service(options).tick();
  await f.service(options).tick();
  assert.equal(f.opens(), 4);
  assert.deepEqual(f.reads.map(r => r.operations[0].messageId), [1]);
  assert.equal(sources(f.db, '2025-01').length, 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM ledger_imports').pluck().get(), 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM ledger_mail_history WHERE length(attachment_sha256)=64').pluck().get(), 3);
  assert.equal(JSON.stringify(history(f.db)).includes(keys.toss), false);
});

test('partial ranges are valid, member disagreement and transactions outside range are held', () => {
  const data = { member: '2025-01-01~2025-01-31.xlsx', rows: [] };
  const target = { source: 'banksalad', start: '2025-01-01', end: '2025-01-31' };
  assert.equal(period({ ...data, member: 'other.xlsx' }, target).reason, 'period_conflict');
  assert.equal(period({ ...data, rows: [{ kind: 'transaction', occurred_kst: '2025-02-01' }] }, target).reason, 'outside_period');
  assert.equal(period({ start: target.start, end: '2025-01-21', rows: [] }, { source: 'toss' }).reason, undefined);
});

function synthetic(db, bytes) {
  const id = saveImport(db, { source: 'toss', start: '2025-01-01', end: '2025-01-31',
    rows: [], account: '000-001', digest: bytes.toString().repeat(64) }).id ??
    db.prepare('SELECT id FROM ledger_imports WHERE xlsx_sha256=?').pluck().get(bytes.toString().repeat(64));
  return { status: 'pending', authenticated: 1, period_source: 'xlsx', import_id: id,
    period_start: '2025-01-01', period_end: '2025-01-31' };
}

test('later pages and transient errors recover independently without replacing the anchor', async t => {
  const f = fixture(t);
  mapToss(f.db);
  f.add('toss', Buffer.from('a'));
  f.add('toss', Buffer.from('b'));
  let fail = true;
  const worker = f.service({ processSource(db, bytes) {
    if (bytes.toString() === 'b' && fail) { fail = false; throw new Error(); }
    return synthetic(db, bytes);
  } });
  await worker.tick();
  assert.deepEqual(history(f.db).map(r => r.status), ['retry', 'selected']);
  const first = sources(f.db, '2025-01')[0].import_id;
  await worker.tick();
  assert.deepEqual(history(f.db).map(r => r.status), ['selected', 'selected']);
  assert.equal(sources(f.db, '2025-01')[0].import_id, first);
});

test('unregistered account, incomplete month and reissue never overwrite a selection', async t => {
  const f = fixture(t);
  f.add('toss', Buffer.from('a'));
  const worker = f.service({ processSource: synthetic });
  await worker.tick();
  assert.equal(history(f.db)[0].reason, 'account_unmapped');
  assert.equal(f.reads.length, 0);
  mapToss(f.db);
  await f.service({ processSource: synthetic, now: () => Date.parse('2025-01-31T14:59:59Z') }).tick();
  assert.equal(history(f.db)[0].status, 'selected');
  await worker.tick();
  const original = sources(f.db, '2025-01')[0].import_id;
  f.add('toss', Buffer.from('b'));
  await worker.tick();
  assert.equal(history(f.db)[0].status, 'selected');
  assert.equal(sources(f.db, '2025-01')[0].import_id, original);
});

test('an incomplete search blocks selection and a wrong account never reaches the network', async t => {
  const f = fixture(t);
  let searches = 0;
  const errors = [];
  const client = { async search() { searches++; return { incomplete: true }; } };
  await f.service({ mailClient: client, mailStore: { getAccount: () => ({ provider: 'works', status: 'active' }) },
    onError: s => errors.push(s) }).tick();
  assert.equal(searches, 0);
  assert.equal(f.db.prepare('SELECT failure FROM ledger_mail_scans').pluck().get(), 'account_unavailable');
  await f.service({ mailClient: client, onError: s => errors.push(s) }).tick();
  assert.equal(searches, 2);
  assert.equal(errors.length, 4);
  assert.equal(f.db.prepare('SELECT failure FROM ledger_mail_scans').pluck().get(), 'scan_incomplete');
  assert.equal(history(f.db).length, 0);
});

test('signed receiver results bind the sender and full body to the allowed Naver key lookup', async () => {
  const { generateKeyPairSync } = require('node:crypto');
  const { sealMessage } = require('mailauth');
  const { verifyNaver } = require('../lib/ledger/mail/auth');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const message = raw('toss');
  const seal = await sealMessage(message, {
    signingDomain: 'naver.com', selector: 'arc-20180730', cv: 'none',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    authResults: 'mx.naver.com; dkim=pass header.i=@mail.tossbank.com; dmarc=pass header.from=mail.tossbank.com',
  });
  const signed = Buffer.concat([Buffer.from(seal), message]);
  const queries = [];
  const lookup = async name => {
    queries.push(name);
    return [['v=DKIM1; k=rsa; p=' + publicKey.export({ type: 'spki', format: 'der' }).toString('base64')]];
  };
  assert.equal(await verifyNaver(signed, senders.toss, lookup), true);
  assert.equal(await verifyNaver(signed, senders.banksalad, lookup), false);
  assert.equal(await verifyNaver(Buffer.concat([signed, Buffer.from('changed')]), senders.toss, lookup), false);
  assert.deepEqual([...new Set(queries)], ['arc-20180730._domainkey.naver.com']);
});

for (const [status, reason] of [['failed', 'password_or_format'], ['review', 'invalid_period']]) {
  test('authenticated ' + reason + ' stays unread independently of verified exports', async t => {
    const f = fixture(t);
    mapToss(f.db);
    f.add('toss', Buffer.from('a'));
    f.add('toss', Buffer.from('b'));
    f.add('banksalad', Buffer.from('c'));
    let blocked = true;
    const options = { processSource(db, bytes) {
      if (bytes.toString() === 'b' && blocked) return { authenticated: 1, status, reason };
      if (bytes.toString() !== 'c') return synthetic(db, bytes);
      const { id } = saveImport(db, { source: 'banksalad', account: null, start: null, end: null,
        digest: 'c'.repeat(64), rows: [] });
      return { status: 'pending', authenticated: 1, import_id: id, period_source: 'zip_and_member',
        period_start: '2025-01-01', period_end: '2025-01-31' };
    } };
    const selected = () => sources(f.db, '2025-01').map(s => s.source);
    await f.service(options).tick();
    assert.deepEqual(selected(), ['banksalad', 'toss']);
    const failed = history(f.db).find(r => r.reason === reason);
    const restart = f.service(options);
    await restart.tick();
    assert.deepEqual(selected(), ['banksalad', 'toss']);
    assert.equal(f.opens(), 3);
    assert.deepEqual(f.reads.map(r => r.operations[0].messageId), [1]);
    retry(f.db, failed.id);
    blocked = false;
    await restart.tick();
    assert.deepEqual(selected(), ['banksalad', 'toss']);
    assert.deepEqual(history(f.db).filter(r => r.source === 'toss').map(r => r.status), ['selected', 'selected']);
  });
}

test('an interrupted retry never acknowledges a missing source', async t => {
  const f = fixture(t);
  mapToss(f.db);
  f.add('toss', Buffer.from('a'));
  f.add('toss', Buffer.from('b'));
  const worker = f.service({ processSource(db, bytes) {
    if (bytes.toString() === 'b') return { authenticated: 1, status: 'failed', reason: 'password_or_format' };
    return synthetic(db, bytes);
  } });
  await worker.tick();
  retry(f.db, history(f.db).find(r => r.status === 'failed').id);
  const open = f.mailClient.openSource;
  f.mailClient.openSource = async () => { throw new Error('offline'); };
  await worker.tick();
  const search = f.mailClient.search;
  f.mailClient.search = async (...args) => ({ ...await search(...args), nextCursor: null });
  await worker.tick();
  assert.equal(sources(f.db, '2025-01').length, 1);
  assert.deepEqual(f.reads.map(r => r.operations[0].messageId), [1]);

  // The recovered delivery resolves to the existing workbook.
  f.mailClient.search = search;
  f.mailClient.openSource = open;
  const candidate = history(f.db).find(r => r.client_id === 1);
  const { import_id, authenticated, period_start, period_end, period_source } = candidate;
  await f.service({ processSource: () => ({
    status: 'pending', import_id, authenticated, period_start, period_end, period_source,
  }) }).tick();
  assert.equal(sources(f.db, '2025-01')[0].import_id, candidate.import_id);
  assert.deepEqual(f.reads.map(r => r.operations[0].messageId), [1, 2]);
});

test('authenticated asset issues survive duplicate delivery, independent of transaction coverage', {
  skip: python.status === 0 ? false : 'install lib/ledger/requirements.txt',
}, async t => {
  const f = fixture(t);
  const file = name => path.join(f.root, name);
  assert.equal(spawnSync('python3', [path.join(__dirname, 'ledger-fixtures.py'), f.root]).status, 0);
  const options = { config: { ...config, file: file('keys.json') },
    processSource: (...params) => processSource(...params, async () => true) };
  const assets = require('../lib/ledger/assets');
  f.db.exec('UPDATE ledger_goal_inputs SET changed_at=0');
  const bytes = raw('banksalad', fs.readFileSync(file('assets.zip')));
  f.add('banksalad', bytes);
  f.add('banksalad', bytes);
  await f.service(options).tick();
  await f.service(options).tick();
  assert.ok(f.db.prepare('SELECT changed_at FROM ledger_goal_inputs').pluck().get() > 0);
  assert.equal(assets.history(f.db).length, 1);
  const first = assets.latest(f.db);
  assert.equal(first.origin, 'mail');
  assert.equal(first.issued_kst, '2026-12-22T01:02:03');
  assert.equal(first.total_assets, '0.3');
  assert.equal(first.total_liabilities, '0');
  assert.equal(sources(f.db, '2025-01').length, 1);
  f.add('banksalad', raw('banksalad', fs.readFileSync(file('partial.zip')), {
    subject: titles.banksalad.replace('01:02:03', '01:02:04'),
    file: names.banksalad.replace('01-31', '01-10'),
  }));
  await f.service(options).tick();
  assert.equal(history(f.db)[0].reason, 'selection_conflict');
  assert.deepEqual(f.reads.map(r => r.operations[0].messageId), [1, 2]);
  assert.equal(assets.latest(f.db).issued_kst, '2026-12-22T01:02:04');
  assert.equal(assets.history(f.db).length, 2);
  assert.equal(assets.latest(f.db).import_id, first.import_id);
  assert.equal(sources(f.db, '2025-01').length, 1);
});

test('only configured exports schedule scans, arrivals during a scan coalesce and stop cancels work', async t => {
  const f = fixture(t);
  const searches = [];
  const message = source => ({ from: { address: senders[source] }, subject: titles[source] });
  let release;
  const service = f.service({ mailClient: { async search({ sender }) {
    searches.push(sender);
    if (searches.length === 1) await new Promise(resolve => { release = resolve; });
    return { messages: [], sources: [] };
  } } });
  t.after(() => service.stop());
  const turn = () => new Promise(resolve => setImmediate(resolve));
  service.notify(account, { ...message('toss'), subject: '일반 안내' });
  service.notify({ ...account, id: 99 }, message('banksalad'));
  service.notify(account, { ...message('banksalad'), from: { address: 'fake@example.org' } });
  await turn();
  assert.deepEqual(searches, []);
  service.notify(account, message('toss'));
  assert.equal(searches.length, 0);
  await turn();
  assert.equal(searches.length, 1);
  const running = service.tick();
  service.notify(account, message('banksalad'));
  service.notify(account, message('banksalad'));
  release();
  await running;
  assert.deepEqual(searches, [...Object.values(senders), ...Object.values(senders)]);
  service.notify(account, message('banksalad'));
  service.stop();
  await turn();
  assert.equal(searches.length, 4);
});

test('annual reissues retain suspected changes and acknowledge only committed messages', async t => {
  const f = fixture(t);
  mapToss(f.db);
  const period_start = '2025-04-15', period_end = '2026-04-14';
  const options = { processSource(db, raw) {
    const digest = raw.toString().repeat(64);
    const amounts = raw.toString() === 'a' ? [-500] : [-600, -700];
    const rows = amounts.map((amount, i) => ({ sheet: '가상', number: i+1, kind: 'transaction',
      raw: '[]', description: '가상점', transaction_type: '체크카드결제', balance: 0, amount, occurred_kst: i ? '2026-04-14T10:00:00' : '2025-07-11T12:00:00' }));
    const saved = saveImport(db, { source: 'toss', account: '000-001', start: period_start, end: period_end, rows, digest });
    const import_id = saved.id ?? db.prepare('SELECT id FROM ledger_imports WHERE xlsx_sha256=?').pluck().get(digest);
    return { authenticated: 1, status: 'pending', period_start, period_end, period_source: 'xlsx', import_id };
  } };
  f.add('toss', Buffer.from('a'));
  f.db.exec("CREATE TRIGGER abort_refresh BEFORE INSERT ON ledger_refreshes BEGIN SELECT RAISE(ABORT,'failed'); END");
  await f.service(options).tick();
  assert.equal(f.reads.length, 0);
  assert.equal(sources(f.db, '2025-04').length, 0);
  f.db.exec('DROP TRIGGER abort_refresh');
  await f.service(options).tick();
  f.db.exec('UPDATE ledger_goal_inputs SET changed_at=0');
  f.add('toss', Buffer.from('b'));
  f.add('toss', Buffer.from('b'));
  await f.service(options).tick();
  assert.deepEqual(history(f.db).map(r => r.status), ['duplicate', 'selected', 'selected']);
  assert.equal(f.db.prepare('SELECT count(*) FROM ledger_refreshes').pluck().get(), 26);
  const result = require('../lib/ledger/refresh').diagnostics(f.db, history(f.db)[0].import_id);
  assert.ok(f.db.prepare('SELECT changed_at FROM ledger_goal_inputs').pluck().get() > 0);
  assert.equal(result.counts.held, 1);
  assert.equal(result.counts.added, 1);
  assert.deepEqual(f.reads.map(r => [r.expected, r.operations]), [1, 2, 3].map(messageId =>
    [7, [{ messageId, origin: 'auto', action: 'set_read', value: true }]]));
  assert.equal(f.db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(f.db.pragma('foreign_key_check'), []);
});

test('read failure retries without reimport, manual unread and pre-upgrade history stay protected', async t => {
  const f = fixture(t, 65);
  mapToss(f.db);
  f.add('toss', Buffer.from('a'));
  f.add('toss', Buffer.from('b'));
  f.db.prepare(`INSERT INTO ledger_mail_history(account_id,client_id,received_at,source,status,authenticated)
    VALUES(7,1,?,'toss','selected',1)`).run(receivedAt);
  for (const m of migrations.filter(m => m.version > 65)) m.up(f.db);
  const ids = [];
  const options = { processSource: synthetic, mailClientActions: { async run(id, [op], accountId) {
    ids.push(id);
    assert.equal(op.messageId, 2);
    return { results: [{ accountId, messageId: 2, state: ids.length === 1 ? 'failed' : 'confirmed',
      code: 'MAIL_CLIENT_MANUAL_UNREAD_PRESERVED' }] };
  } } };
  await f.service(options).tick();
  assert.equal(history(f.db)[0].read_state, 'pending');
  assert.equal(history(f.db)[0].status, 'selected');
  await f.service(options).tick();
  await f.service(options).tick();
  assert.deepEqual(history(f.db).map(r => r.read_state), ['preserved', null]);
  assert.equal(new Set(ids).size, 2);
  assert.equal(f.opens(), 1);
});

test('stop before processing leaves a retryable delivery and restart with writes disabled cannot backfill reads', async t => {
  const f = fixture(t);
  mapToss(f.db);
  f.add('toss', Buffer.from('a'));
  const worker = f.service({ processSource: synthetic, mailClientActions: null, mailClient: {
    ...f.mailClient, async openSource(...args) { worker.stop(); return f.mailClient.openSource(...args); },
  } });
  await worker.tick();
  assert.equal(history(f.db)[0].status, 'retry');
  await f.service({ processSource: synthetic, mailClientActions: null }).tick();
  await f.service({ processSource: synthetic }).tick();
  assert.equal(history(f.db)[0].status, 'selected');
  assert.equal(history(f.db)[0].read_state, 'blocked');
  assert.equal(f.reads.length, 0);
});

test('a read receipt survives interruption after dispatch and before history acknowledgement', async t => {
  const f = fixture(t);
  mapToss(f.db);
  f.add('toss', Buffer.from('a'));
  const requests = [];
  const options = { processSource: synthetic, mailClientActions: { async run(id) {
    requests.push(id);
    if (requests.length === 1) service.stop();
    return { results: [{ messageId: 1, accountId: 7, state: 'confirmed' }] };
  } } };
  const service = f.service(options);
  await service.tick();
  assert.equal(history(f.db)[0].read_state, 'pending');
  await f.service(options).tick();
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.equal(f.opens(), 1);
  assert.equal(history(f.db)[0].read_state, 'confirmed');
});

test('a valid partial Banksalad export is applied and acknowledged on its own', {
  skip: python.status === 0 ? false : 'install lib/ledger/requirements.txt',
}, async t => {
  const f = fixture(t);
  assert.equal(spawnSync('python3', [path.join(__dirname, 'ledger-fixtures.py'), f.root]).status, 0);
  f.add('banksalad', raw('banksalad', fs.readFileSync(path.join(f.root, 'partial.zip')), {
    file: names.banksalad.replace('01-31', '01-10'),
  }));
  await f.service({ config: { ...config, file: path.join(f.root, 'keys.json') },
    processSource: (...params) => processSource(...params, async () => true) }).tick();
  assert.equal(history(f.db)[0].read_state, 'confirmed');
  assert.equal(sources(f.db, '2025-01')[0].partial, true);
  assert.deepEqual(f.reads.map(r => r.operations[0].messageId), [1]);
});

test('activation protects unseen history and survives downtime, including the partial first second', async t => {
  const f = fixture(t);
  mapToss(f.db);
  let clock = (receivedAt + 10) * 1000 + 1;
  const options = { now: () => clock, processSource: synthetic };
  f.add('toss', Buffer.from('a'));
  f.add('toss', Buffer.from('b'), receivedAt + 10);
  const first = f.service(options);
  await first.tick();
  assert.deepEqual(history(f.db).map(r => r.status), ['selected', 'selected']);
  assert.equal(f.reads.length, 0);
  clock += 2000;
  f.add('toss', Buffer.from('c'), receivedAt + 11);
  await first.tick();
  first.stop();
  f.add('toss', Buffer.from('d'), receivedAt + 14);
  f.add('toss', Buffer.from('e'), receivedAt + 5);
  clock += 60000;
  const reopened = new Database(f.db.name);
  t.after(() => reopened.close());
  await f.service({ ...options, db: reopened }).tick();
  assert.deepEqual(f.reads.map(r => r.operations[0].messageId), [3, 4]);
  assert.deepEqual(history(reopened).map(r => r.read_state), ['blocked', 'confirmed', 'confirmed', 'blocked', 'blocked']);
});

test('future and non-integer receipt times never authorize a read', async t => {
  const f = fixture(t);
  mapToss(f.db);
  f.add('toss', Buffer.from('a'), receivedAt + 100);
  f.add('toss', Buffer.from('b'), receivedAt + 0.5);
  f.add('toss', Buffer.from('c'), String(receivedAt));
  await f.service({ processSource: synthetic }).tick();
  assert.equal(f.reads.length, 0);
  await f.service({ processSource: synthetic, now: () => (receivedAt + 200) * 1000 }).tick();
  assert.equal(f.reads.length, 0);
});

test('v66 pending and eligible deliveries cannot bypass first activation, terminal states survive', async t => {
  const f = fixture(t, 66);
  const states = [null, 'blocked', 'preserved', 'confirmed', 'pending', 'eligible'];
  const insert = f.db.prepare(`INSERT INTO ledger_mail_history
    (account_id,client_id,received_at,source,status,authenticated,read_state,read_request)
    VALUES(7,?,?,'toss','selected',1,?,?)`);
  states.forEach((state, i) => insert.run(i+1, receivedAt, state, state === 'pending' ? 'old-request' : null));
  migrations.find(m => m.version === 67).up(f.db);
  await f.service({ now: () => receivedAt * 1000 + 1 }).tick();
  assert.equal(f.reads.length, 0);
  assert.deepEqual(history(f.db).reverse().map(r => r.read_state),
    [null, 'blocked', 'preserved', 'confirmed', 'blocked', 'blocked']);
});

test('disabled writes do not start the activation clock', async t => {
  const f = fixture(t);
  mapToss(f.db);
  await f.service({ mailClientActions: null }).tick();
  f.add('toss', Buffer.from('a'), receivedAt + 1);
  await f.service({ processSource: synthetic, now: () => (receivedAt + 2) * 1000 }).tick();
  assert.equal(history(f.db)[0].status, 'selected');
  assert.equal(history(f.db)[0].read_state, 'blocked');
  assert.equal(f.reads.length, 0);
});
