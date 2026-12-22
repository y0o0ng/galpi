'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const Database = require('better-sqlite3');
const { processSource } = require('./attachment');

async function run() {
  const { dbPath, raw, config, source } = workerData;
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    return await processSource(db, Buffer.from(raw), config, source);
  } finally {
    db.close();
  }
}

run().then(result => parentPort.postMessage(result), () => {
  parentPort.postMessage({ status: 'retry', reason: 'processing_unavailable' });
});
