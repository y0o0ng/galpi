'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { addAccount, addAlias } = require('../lib/ledger/accounts');
const { saveImport } = require('../lib/ledger/store');
const { selectMonth } = require('../lib/ledger/months');
const { classifyMonth, classifyThrough } = require('../lib/ledger/classify');
const { statistics } = require('../lib/ledger/statistics');
const { register, record, rule } = require('../lib/ledger/managed-assets');
const { history, links, checks, monthly, combined, combinedTrend } = require('../lib/ledger/asset-balances');

const jan = '2031-01';
const feb = '2031-02';
const issued = jan + '-10T10:00:00';

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  for (const m of migrations.filter(m => m.version >= 50)) m.up(db);
  for (const name of ['A', 'B']) {
    const id = addAccount(db, 'account', name).id;
    for (const source of ['toss', 'banksalad']) addAlias(db, source, name, 'account', id);
  }
  const id = register(db, { name: '예제', mode: 'transaction_tracked' }).id;
  const add = (kind, at, amount, key) => record(db, { asset_id: id, kind, at, amount, key });
  const permit = (field, value, target = id) => rule(db, { asset_id: target, field, value, unique: true });
  let n = 0;
  function select(account, data, month = jan, replace = false) {
    const source = account ? 'toss' : 'banksalad';
    const rows = data.map(([at, description, dest, amount = -17, type, method = 'A', category = '온라인쇼핑'], i) =>
      ({ sheet: source, kind: 'transaction', raw: '[]', number: i + 1, occurred_kst: at,
        description, amount, counterparty_account: dest, category, payment_method: method,
        transaction_type: type ?? (account ? '출금' : '지출') }));
    const { id } = saveImport(db, { source, account, rows, digest: String(++n).padStart(64, '0'),
      start: jan + '-01', end: feb + '-28' });
    selectMonth(db, replace, month, id);
    return id;
  }
  return { db, id, add, permit, select };
}

test('principal, idempotent payroll entries, checks, uncertain dates and independent monthly history', t => {
  const { db, id, add, permit, select } = fixture(t);
  assert.deepEqual(add('deposit', jan, 30), add('deposit', jan, 30));
  assert.throws(() => add('deposit', jan, 31));
  assert.throws(() => add('deposit', jan, 0.1));
  assert.throws(() => add('deposit', feb + '-30', 1));
  add('withdrawal', feb + '-02', 4);
  add('check', jan, 30);
  add('check', feb, 45);
  permit('account', 'DEST');
  select('B', [[feb + '-10T12:00:00', '다른은행', 'DEST']], feb);
  assert.equal(history(db, id, issued).review[0].reason, 'uncertain_time');
  assert.equal(history(db, id, issued).amount, 0);
  assert.deepEqual(monthly(db, id, jan, feb).map(r => [r.amount, r.deposits]), [[30, 30], [43, 17]]);
  assert.deepEqual(checks(db, id).map(r => r.difference), [0, -2]);
  assert.deepEqual(checks(db, id).map(r => r.status), ['match', 'mismatch']);
  assert.equal(history(db, id, feb).entries.length, 3);
  assert.equal(history(db, id, feb).interest, null);
  const partial = combinedTrend(db, jan, feb)[1];
  assert.equal(partial.tracked, 43);
  assert.equal(partial.total_assets, null);
  assert.equal(partial.status, 'partial');
});

test('matched counterpart contributes once, current selection replaces or removes deposits', t => {
  const { db, id, select, permit } = fixture(t);
  permit('description', '지정명');
  permit('account', 'DEST');
  const original = select('A', [[issued, '원본', null, -17, '체크카드결제']]);
  const bank = select(null, [[issued, '지정명']]);
  const result = classifyMonth(db, jan);
  const [link] = links(db, jan);
  assert.equal(link.primary.import_id, original);
  assert.deepEqual(link.evidence[0].reference, { source: 'banksalad', import_id: bank, sheet: 'banksalad', row_number: 1 });
  assert.equal(link.original_classification, 'expense');
  assert.equal(result.rows[0].auxiliary.category, '온라인쇼핑');
  const { total } = statistics(result);
  assert.deepEqual([total.savings, total.gross_expense, total.income, total.transfer], [17, 0, 0, 0]);
  assert.equal(history(db, id, jan).amount, 17);
  const next = select('A', [[issued, '새 정본', 'DEST']], jan, true);
  assert.equal(links(db, jan)[0].primary.import_id, next);
  assert.equal(history(db, id, jan).amount, 17);
  select('A', [], jan, true);
  assert.equal(history(db, id, jan).amount, 0);
  assert.equal(links(db, jan)[0].reason, 'inside_toss_period');
  assert.equal(db.prepare('SELECT count(*) FROM ledger_imports').pluck().get(), 4);
});

test('exact recipient across banks, ambiguous rules, unrelated amounts, returns and manual overlap', t => {
  const { db, id, select, permit, add } = fixture(t);
  const other = register(db, { name: '예제2', mode: 'transaction_tracked' }).id;
  assert.throws(() => rule(db, { asset_id: id, field: 'description', value: '일반' }));
  assert.deepEqual(permit('account', 'DEST'), permit('account', 'DEST'));
  permit('description', '목적지');
  permit('description', '다른목적지', other);
  select('A', [[issued, '원본', 'DEST'], [issued, '목적지', 'NO'], [issued, '다른목적지', 'DEST'],
    [issued, '일반목적지'], [issued, '목적지', 'DEST', 17]]);
  select('B', [[feb + '-01', '다른은행', 'DEST']], feb);
  assert.deepEqual(links(db, feb).map(l => l.reason), ['exact_rule', 'account_mismatch', 'rule_conflict', 'exact_rule']);
  assert.equal(history(db, id, feb).amount, 34);
  add('deposit', feb, 17);
  assert.equal(links(db, feb).at(-1).reason, 'manual_overlap');
  assert.equal(history(db, id, feb).amount, 34);
});

test('unverified exact evidence is usable, unmapped and Phase 2 collisions remain held', t => {
  const { db, id, select, permit } = fixture(t);
  permit('description', '등록');
  select('A', [[issued, '등록']]);
  select(null, [[issued, '등록'], [issued, '등록'], [issued, '등록', null, -17, '지출', 'B'],
    [issued, '등록', null, -17, '지출', '?']]);
  const candidates = links(db, jan);
  assert.equal(candidates.filter(l => l.reason === 'second_collision').length, 3);
  assert.equal(candidates.find(l => l.status === 'confirmed').match_status, 'unverified');
  assert.equal(candidates.filter(l => l.reason === 'unmapped').length, 1);
  assert.equal(history(db, id, jan).amount, 17);
  assert.equal(statistics(classifyMonth(db, jan)).total.gross_expense, 0);
});

test('transfer and refund pairs stay intact, earlier savings cannot fund a later refund', t => {
  const { db, select, permit } = fixture(t);
  permit('description', '등록');
  select(null, [[issued, '등록', null, -17, '이체', 'A', '저축'], [issued, '받음', null, 17, '이체', 'B'],
    [jan + '-11', '등록', null, -3], [jan + '-12', '등록', null, 3], [jan + '-13', '등록', null, -4]]);
  select('A', [[feb + '-11', '등록', null, 4, '체크카드결제']], feb);
  const result = classifyMonth(db, jan);
  assert.deepEqual(result.rows.map(r => r.classification), ['transfer', 'transfer', 'expense', 'refund', 'savings']);
  assert.equal(links(db, jan).filter(l => l.reason === 'relation_conflict').length, 2);
  assert.equal(statistics(result).total.transfer, 17);
  assert.equal(classifyMonth(db, feb).rows[0].classification, 'unclassified');
});

test('snapshot precision and cutoff, missing manual observations, actual zero and month-end totals', t => {
  const { db, id, add, select, permit } = fixture(t);
  const manual = register(db, { name: '별도자산', mode: 'manual_balance' }).id;
  const observe = (at, amount) => record(db, { asset_id: manual, kind: 'balance', at, amount });
  observe(issued, 0);
  observe(jan + '-21T10:00:00', 12);
  assert.equal(history(db, manual, jan + '-01').amount, null);
  assert.equal(history(db, manual, issued).amount, 0);
  assert.equal(history(db, manual, jan).amount, 12);
  assert.throws(() => record(db, { asset_id: manual, kind: 'deposit', at: jan, amount: 2 }));
  assert.throws(() => permit('account', 'abc', manual));
  add('deposit', issued, 2);
  add('deposit', jan + '-11', 7);
  permit('account', 'DEST');
  select('B', [[issued, '일치', 'DEST'], [issued + '.1', '발급 후', 'DEST']]);
  const imported = select(null, []);
  const raw = JSON.stringify({ total_assets: '0.100000000000000003', net_assets: '-0.899999999999999997',
    total_liabilities: '1', items: [] });
  db.prepare('INSERT INTO ledger_asset_snapshots VALUES (?, ?, NULL)').run(imported, raw);
  db.prepare("INSERT INTO ledger_asset_issues VALUES (?, ?, 'manual')").run(imported, issued);
  const result = combined(db, issued);
  assert.equal(result.tracked, 19);
  assert.equal(result.total_assets, '19.100000000000000003');
  assert.equal(result.net_assets, '18.100000000000000003');
  assert.equal(combinedTrend(db, jan, feb)[0].as_of, issued);
  assert.equal(monthly(db, id, jan, jan)[0].amount, 43);
  add('deposit', jan, 5);
  const partial = combined(db, issued);
  assert.equal(partial.total_assets, null);
  assert.equal(partial.known_assets, result.total_assets);
  assert.equal(partial.items[0].review[0].reason, 'uncertain_time');
  assert.equal(db.prepare('SELECT result_json FROM ledger_asset_snapshots').pluck().get(), raw);
});

test('CLI migrates v54, accepts private stdin, suppresses sensitive errors and persists idempotently', t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'managed-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const db = new Database(path.join(root, 'galpi.db'));
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations.filter(m => m.version <= 54)) {
    if (m.version >= 50) m.up(db);
    db.prepare('INSERT INTO schema_version VALUES (?,?)').run(m.version, m.name);
  }
  db.close();
  const invoke = (command, input, ...args) => spawnSync(process.execPath,
    [path.resolve(__dirname, '../scripts/ledger.js'), command, ...args], {
      input, cwd: root, env: { ...process.env, GALPI_DATA_DIR: root }, encoding: 'utf8',
    });
  const run = (command, data, ...args) => {
    const result = invoke(command, JSON.stringify(data), ...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const data = { name: '가상비공개', mode: 'transaction_tracked' };
  const { id } = run('managed-add', data);
  assert.equal(run('managed-add', data).id, id);
  assert.equal(run('managed-list')[0].id, id);
  const failed = invoke('managed-rule', '가상비공개{');
  assert.equal(failed.status, 1);
  assert.equal(failed.stderr.includes(data.name), false);
  run('managed-rule', { asset_id: id, field: 'account', value: 'TEST' });
  run('managed-record', { asset_id: id, kind: 'deposit', at: jan, amount: 8 });
  run('managed-record', { asset_id: id, kind: 'check', at: jan, amount: 8 });
  assert.equal(run('managed-checks', null, id)[0].difference, 0);
  assert.equal(run('managed-months', null, id, jan, feb)[1].amount, 8);
  assert.equal(run('managed-history', null, id, jan).entries.length, 1);
  assert.deepEqual(run('managed-links', null, jan), []);
  assert.equal(run('asset-combined', null, issued).status, 'partial');
  assert.equal(run('asset-combined-trend', null, jan, feb).length, 2);
});

test('ambiguous refund and debit transfer candidates cannot become automatic savings', t => {
  const { db, select, permit } = fixture(t);
  permit('description', '등록');
  select('A', [[issued, '등록', null, -17, '체크카드결제']]);
  select(null, [[issued, '등록', null, -17, '이체', 'A', '저축'], [issued, '입금', null, 17, '이체', 'B'],
    [issued, '추가입금', null, 17, '이체', 'B'], [jan + '-11', '등록', null, -3, '지출', 'B'],
    [jan + '-12', '등록', null, -3, '지출', 'B'], [jan + '-13', '등록', null, 3, '지출', 'B']]);
  assert.deepEqual(links(db, jan).map(l => l.reason), Array(3).fill('relation_conflict'));
  assert.equal(statistics(classifyMonth(db, jan)).total.savings, 0);
});

test('a future counterpart cannot turn a past savings deposit into a transfer', t => {
  const { db, permit, select } = fixture(t);
  const at = jan + '-10T10:00:10';
  const cutoff = jan + '-10T10:00:20';
  const later = jan + '-10T10:00:50';
  permit('account', 'DEST');
  select('A', [[at, '등록', 'DEST']]);
  const incoming = [at, '입금', null, 17, '이체', 'B'];
  select(null, [incoming]);
  const before = links(db, cutoff);
  assert.equal(before[0].reason, 'exact_rule');
  select(null, [incoming, [later, '등록', null, -17, '이체', 'A', '저축']], jan, true);
  assert.deepEqual(links(db, cutoff), before);
  assert.equal(links(db, at)[0].match_status, 'toss_only');
  assert.equal(links(db, later)[0].reason, 'relation_conflict');
  const full = classifyMonth(db, jan);
  assert.deepEqual(classifyThrough(db, jan, later).at(-1), full);
  assert.deepEqual(full.rows.map(r => r.classification), ['transfer', 'transfer']);
});

test('only visible rows compete for minute matches, including the exact cutoff', t => {
  const { db, select } = fixture(t);
  const cutoff = jan + '-10T10:00:20';
  const later = jan + '-10T10:00:50';
  select('A', [[jan + '-10T10:00:10', '중복'], [jan + '-10T10:00:51', '선점']]);
  select(null, [[cutoff, '중복'], [later, '중복'], [cutoff, '선점']]);
  const past = classifyThrough(db, jan, cutoff).at(-1).rows;
  assert.equal(past.length, 2);
  const match = past.find(r => r.status === 'matched');
  assert.equal(match?.stage, 'minute');
  assert.equal(match.counterpart.row_number, 1);
  assert.equal(past.find(r => r.primary.description === '선점').review_reason, 'inside_toss_period');
  const full = classifyMonth(db, jan).rows;
  assert.equal(full.find(r => r.status === 'toss_only').match_review_reason, 'minute_collision');
  assert.equal(full.find(r => r.status === 'matched').primary.description, '선점');
});

test('a future expense label cannot supply a past refund candidate', t => {
  const { db, select } = fixture(t);
  const cutoff = jan + '-10T10:00:20';
  const later = jan + '-10T10:00:50';
  select('A', [[jan + '-10T10:00:10', '상점'], [cutoff, '상점', null, 17, '체크카드결제']]);
  select(null, [[later, '상점']]);
  const rowsAt = at => classifyThrough(db, jan, at).at(-1).rows;
  assert.deepEqual(rowsAt(cutoff).map(r => r.reason), ['insufficient_evidence', 'positive_card']);
  assert.deepEqual(rowsAt(later).map(r => r.classification), ['expense', 'refund']);
});
