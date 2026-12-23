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

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'galpi-inbox-'));
  const db = new Database(path.join(root, 'scratch.db'));
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  for (const v of [50, 51, 52, 53, 54]) migrations.find(m => m.version === v).up(db);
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
  const service = options => createLedgerCollector({ db, mailClient, config, mailStore: { getAccount: () => account },
    now: () => receivedAt * 1000, onError: source => assert.fail(source), ...options });
  return { root, db, add, service, mailClient, opens: () => opens };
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
  assert.equal(sources(f.db, '2025-01').length, 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM ledger_imports').pluck().get(), 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM ledger_mail_history WHERE length(attachment_sha256)=64').pluck().get(), 3);
  assert.equal(JSON.stringify(history(f.db)).includes(keys.toss), false);
});

test('partial range, member disagreement and transactions outside range are held', () => {
  const data = { member: '2025-01-01~2025-01-31.xlsx', rows: [] };
  const target = { source: 'banksalad', start: '2025-01-01', end: '2025-01-31' };
  assert.equal(period({ ...data, member: 'other.xlsx' }, target).reason, 'period_conflict');
  assert.equal(period({ ...data, rows: [{ kind: 'transaction', occurred_kst: '2025-02-01' }] }, target).reason, 'outside_period');
  assert.equal(period({ start: target.start, end: '2025-01-21', rows: [] }, { source: 'toss' }).reason, 'not_single_full_month');
});

function synthetic(db, bytes) {
  const id = saveImport(db, { source: 'toss', start: '2025-01-01', end: '2025-01-31',
    rows: [], account: '000-001', digest: bytes.toString().repeat(64) }).id;
  return { status: 'pending', authenticated: 1, period_source: 'xlsx', import_id: id,
    period_start: '2025-01-01', period_end: '2025-01-31' };
}

test('later pages and transient errors cannot cause first-arrival selection', async t => {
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
  assert.equal(sources(f.db, '2025-01').length, 0);
  await worker.tick();
  assert.deepEqual(history(f.db).map(r => r.reason), ['multiple_candidates', 'multiple_candidates']);
  assert.equal(sources(f.db, '2025-01').length, 0);
});

test('unregistered account, incomplete month and reissue never overwrite a selection', async t => {
  const f = fixture(t);
  f.add('toss', Buffer.from('a'));
  const worker = f.service({ processSource: synthetic });
  await worker.tick();
  assert.equal(history(f.db)[0].reason, 'account_unmapped');
  mapToss(f.db);
  await f.service({ processSource: synthetic, now: () => Date.parse('2025-01-31T14:59:59Z') }).tick();
  assert.equal(history(f.db)[0].reason, 'month_open');
  await worker.tick();
  const original = sources(f.db, '2025-01')[0].import_id;
  f.add('toss', Buffer.from('b'));
  await worker.tick();
  assert.equal(history(f.db)[0].reason, 'existing_source');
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
  test('authenticated ' + reason + ' blocks new selections across scans until retry resolves the conflict', async t => {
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
    assert.deepEqual(selected(), ['banksalad']);
    const failed = history(f.db).find(r => r.reason === reason);
    const restart = f.service(options);
    await restart.tick();
    assert.deepEqual(selected(), ['banksalad']);
    assert.equal(f.opens(), 3);
    assert.equal(history(f.db).find(r => r.client_id === 1).reason, 'unresolved_candidate');
    retry(f.db, failed.id);
    blocked = false;
    await restart.tick();
    assert.deepEqual(selected(), ['banksalad']);
    assert.deepEqual(history(f.db).filter(r => r.source === 'toss').map(r => r.reason),
      ['multiple_candidates', 'multiple_candidates']);
  });
}

test('an interrupted retry keeps the verified blocker even when absent from the next search', async t => {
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
  assert.equal(sources(f.db, '2025-01').length, 0);

  // Once the failed delivery resolves to the existing workbook, only one candidate remains.
  f.mailClient.search = search;
  f.mailClient.openSource = open;
  const candidate = history(f.db).find(r => r.client_id === 1);
  const { import_id, authenticated, period_start, period_end, period_source } = candidate;
  await f.service({ processSource: () => ({
    status: 'pending', import_id, authenticated, period_start, period_end, period_source,
  }) }).tick();
  assert.equal(sources(f.db, '2025-01')[0].import_id, candidate.import_id);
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
  const bytes = raw('banksalad', fs.readFileSync(file('assets.zip')));
  f.add('banksalad', bytes);
  f.add('banksalad', bytes);
  await f.service(options).tick();
  await f.service(options).tick();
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
  assert.equal(history(f.db)[0].reason, 'not_single_full_month');
  assert.equal(assets.latest(f.db).issued_kst, '2026-12-22T01:02:04');
  assert.equal(assets.history(f.db).length, 2);
  assert.equal(assets.latest(f.db).import_id, first.import_id);
  assert.equal(sources(f.db, '2025-01').length, 1);
});
