'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const Database = require('better-sqlite3');
const { processSource } = require('./attachment');

async function run() {
  const { dbPath, raw, config, source, id } = workerData;
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    const outcome = await processSource(db, Buffer.from(raw), config, source);
    require('./history').finish(db, id, outcome);
    return true;
  } finally {
    db.close();
  }
}

run().then(result => parentPort.postMessage(result), () => {
  parentPort.postMessage(false);
});
