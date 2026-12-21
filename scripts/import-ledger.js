'use strict';

require('dotenv').config();
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const { resolveRuntimePaths } = require('../lib/runtime-paths');
const { runDatabaseMigrations } = require('../lib/database-migrations');
const { saveImport } = require('../lib/ledger/store');

function main([source, file, config, ...extra]) {
  if (!['toss', 'banksalad'].includes(source) || !file || extra.length) {
    throw new Error('usage');
  }
  const parser = path.resolve(__dirname, '../lib/ledger/read.py');
  const result = spawnSync('python3', ['-B', parser, source, file, ...(config ? [config] : [])], {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error('parse');
  const data = JSON.parse(result.stdout);
  const db = new Database(resolveRuntimePaths().dbPath, { fileMustExist: true });
  try {
    runDatabaseMigrations(db);
    return saveImport(db, data);
  } finally {
    db.close();
  }
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2))));
} catch (error) {
  if (error.message === 'usage') console.error('npm run import:ledger -- toss|banksalad FILE [CONFIG]');
  else if (error.message === 'parse') console.error('파일·암호·자료 형식 또는 Python 환경을 확인해 줘.');
  else console.error('갈피 DB 또는 저장 데이터를 확인해 줘.');
  process.exitCode = 1;
}
