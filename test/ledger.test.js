'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');

const python = spawnSync('python3', ['-c', 'import openpyxl, pyzipper, msoffcrypto, defusedxml']);
if (process.env.CI === 'true') assert.equal(python.status, 0, 'CI requires lib/ledger/requirements.txt');
test('ledger CLI', { skip: python.status === 0 ? false : 'install lib/ledger/requirements.txt' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'galpi-ledger-'));
  const file = name => path.join(root, name);
  const db = new Database(file('galpi.db'));
  t.after(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const setup = spawnSync('python3', [path.join(__dirname, 'ledger-fixtures.py'), root]);
  assert.equal(setup.status, 0, String(setup.stderr));
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const { version, name } of migrations.filter(m => m.version <= 49)) {
    db.prepare('INSERT INTO schema_version VALUES (?, ?)').run(version, name);
  }
  const run = (source, name, config) => {
    const args = [path.resolve(__dirname, '../scripts/import-ledger.js'), source, file(name)];
    if (config) args.push(file(config));
    return spawnSync(process.execPath, args, {
      cwd: root, env: { ...process.env, GALPI_DATA_DIR: root }, encoding: 'utf8',
    });
  };
  const get = sql => db.prepare(sql).get();
  await t.test('Toss encrypted, identical rows, signs and missing balance', () => {
    const result = run('toss', 'encrypted.xlsx', 'keys.json');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(get('SELECT account, period_start, period_end FROM ledger_imports'),
      { account: '000-001', period_start: '2025-01-01', period_end: '2025-01-31' });
    const rows = db.prepare("SELECT * FROM ledger_source_rows WHERE kind='transaction' ORDER BY row_number").all();
    assert.deepEqual(rows.map(r => [r.row_number, r.amount, r.balance, r.occurred_kst]), [
      [5, -1000, null, '2025-01-08T09:01:02'], [6, -1000, null, '2025-01-08T09:01:02'],
      [7, 2000, 0, '2025-01-09T10:30'],
    ]);
    assert.equal(rows[0].raw_json, rows[1].raw_json);
    assert.equal(rows[0].counterparty_account, '001');
  });
  await t.test('BankSalad encrypted ZIP, precision and opaque snapshot', () => {
    const result = run('banksalad', 'bank.zip', 'keys.json');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(db.prepare("SELECT occurred_kst FROM ledger_source_rows WHERE transaction_type='지출' AND amount=1200 ORDER BY row_number").pluck().all(),
      ['2025-01-05', '2025-01-05T10:30', '2025-01-05T11:30:00']);
    const snapshot = get("SELECT * FROM ledger_source_rows WHERE kind='snapshot'");
    assert.deepEqual(JSON.parse(snapshot.raw_json), ['예제', null, 123, '=C1']);
    assert.equal(snapshot.amount, null);
  });
  await t.test('same decrypted XLSX is a duplicate for both sources', () => {
    for (const [source, name] of [['toss', 'toss.xlsx'], ['banksalad', 'bank.xlsx']]) {
      assert.deepEqual(JSON.parse(run(source, name).stdout), { duplicate: true });
    }
    assert.equal(get('SELECT count(*) n FROM ledger_imports').n, 2);
  });
  await t.test('wrong secrets, permissions, corrupt file and invalid final amount', () => {
    fs.writeFileSync(file('wrong'), JSON.stringify({ toss: 'bad-key', banksalad: 'bad-key' }), { mode: 0o600 });
    fs.copyFileSync(file('keys.json'), file('public'));
    fs.chmodSync(file('public'), 0o644);
    for (const args of [['toss', 'encrypted.xlsx', 'wrong'], ['banksalad', 'bank.zip', 'wrong'],
      ['toss', 'encrypted.xlsx', 'public'], ['toss', 'wrong'], ['toss', 'invalid.xlsx']]) {
      const result = run(...args);
      assert.equal(result.status, 1);
      assert.doesNotMatch(result.stderr + result.stdout, /bad-key|000-001/);
    }
    assert.equal(get('SELECT count(*) n FROM ledger_imports').n, 2);
  });
  await t.test('Toss short account header stays separate from issuing account', () => {
    const result = run('toss', 'short-header.xlsx');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(get(`SELECT account, counterparty_account FROM ledger_imports i
      JOIN ledger_source_rows r ON i.id=r.import_id WHERE i.id=3 AND row_number=5`),
    { account: '000-001', counterparty_account: '001' });
  });
  await t.test('CLI reads .env and gives the process environment priority', () => {
    // Keep even a regression in the default path inside the temporary project.
    const cli = file('project/scripts/import-ledger.js');
    fs.mkdirSync(file('project/scripts'), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '../scripts/import-ledger.js'), cli);
    for (const dir of ['lib', 'node_modules']) {
      fs.symlinkSync(path.resolve(__dirname, '..', dir), file('project/' + dir), 'dir');
    }
    const env = { ...process.env };
    delete env.GALPI_DATA_DIR;
    const invoke = () => spawnSync(process.execPath,
      ['--preserve-symlinks', cli, 'banksalad', 'bank.xlsx'], { cwd: root, env, encoding: 'utf8' });
    fs.writeFileSync(file('.env'), 'GALPI_DATA_DIR=.\n');
    assert.deepEqual(JSON.parse(invoke().stdout), { duplicate: true });
    fs.writeFileSync(file('.env'), 'GALPI_DATA_DIR=missing-directory\n');
    assert.equal(invoke().status, 1);
    env.GALPI_DATA_DIR = root;
    assert.deepEqual(JSON.parse(invoke().stdout), { duplicate: true });
  });
  await t.test('missing or foreign currency in the last row rejects the entire file', () => {
    const counts = () => get(`SELECT (SELECT count(*) FROM ledger_imports) imports,
      (SELECT count(*) FROM ledger_source_rows) rows`);
    const before = counts();
    const results = ['missing.xlsx', 'foreign.xlsx'].map(name => run('banksalad', name).status);
    assert.deepEqual(results, [1, 1]);
    assert.deepEqual(counts(), before);
  });
  await t.test('late SQLite failure rolls back import and earlier rows', () => {
    db.exec(`DELETE FROM ledger_source_rows; DELETE FROM ledger_imports;
      CREATE TRIGGER abort_row BEFORE INSERT ON ledger_source_rows WHEN NEW.row_number=6
      BEGIN SELECT RAISE(ABORT, 'test'); END;`);
    const result = run('toss', 'toss.xlsx');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /DB/);
    assert.equal(get('SELECT count(*) n FROM ledger_imports').n, 0);
    assert.equal(get('SELECT count(*) n FROM ledger_source_rows').n, 0);
  });
});
