'use strict';

const { Worker } = require('node:worker_threads');
const { register } = require('./history');
const { senders, matchesSubject } = require('./identity');

function runWorker(db, raw, config, source) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve('./worker'), {
      workerData: { dbPath: db.name, raw, config, source },
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('WORKER_EXIT')));
  });
}

function createLedgerCollector({ db, mailClient, mailStore, config, processSource = runWorker,
  now = Date.now, onError = () => {} }) {
  const { accountId, from } = config;
  const since = Date.parse(from + 'T00:00:00+09:00') / 1000;
  const find = db.prepare('SELECT id, status FROM ledger_mail_history WHERE account_id=? AND client_id=?');
  const insert = db.prepare(`INSERT INTO ledger_mail_history(account_id,client_id,source,received_at,status)
    VALUES (?,?,?,?,'retry') ON CONFLICT(account_id,client_id) DO NOTHING`);
  const finish = db.prepare(`UPDATE ledger_mail_history SET status=@status, reason=@reason,
    message_sha256=coalesce(@message_sha256,message_sha256),
    attachment_sha256=coalesce(@attachment_sha256,attachment_sha256),
    authenticated=coalesce(@authenticated,authenticated),
    import_id=@import_id, period_start=@period_start, period_end=@period_end, period_source=@period_source,
    attempts=attempts+1, updated_at=unixepoch() WHERE id=@id`);
  const recordScan = db.prepare(`INSERT INTO ledger_mail_scans(account_id, source, checked_at, failure)
    VALUES (?,?,unixepoch(),?) ON CONFLICT(account_id, source) DO UPDATE SET
    checked_at=excluded.checked_at, failure=excluded.failure`);
  let running;
  let timer;

  function checkAccount() {
    const account = mailStore.getAccount(accountId);
    if (account?.id !== accountId || account.provider !== 'naver' || account.status !== 'active') throw new Error('LEDGER_MAIL_ACCOUNT');
  }

  async function collect(source) {
    const sender = senders[source];
    const messages = new Map();
    let cursor = null;
    do {
      checkAccount();
      const page = await mailClient.search({ sender, from }, accountId, cursor, 50);
      if (page.incomplete || page.sources.some(s => s.status !== 'fresh')) throw new Error('INCOMPLETE');
      for (const m of page.messages) {
        if (m.accountId !== accountId || m.provider !== 'naver' || !m.id || m.stale || m.detailError) {
          throw new Error('UNVERIFIED_LOCATION');
        }
        if (m.receivedAt >= since && m.from?.length === 1 && m.from[0].address === sender
            && matchesSubject(source, m.subject, config.username)) messages.set(m.id, m);
      }
      cursor = page.nextCursor;
    } while (cursor);

    let complete = true;
    for (const m of messages.values()) {
      insert.run(accountId, m.id, source, m.receivedAt);
      const job = find.get(accountId, m.id);
      if (job.status !== 'retry') continue;
      let outcome;
      try {
        checkAccount();
        const opened = await mailClient.openSource(m.id, accountId);
        if (opened.account.id !== accountId || opened.account.provider !== 'naver'
            || opened.row.metadata.receivedAt !== m.receivedAt) throw new Error('SOURCE_CHANGED');
        outcome = await processSource(db, opened.raw, config, source);
      } catch {
        outcome = { status: 'retry', reason: 'source_unavailable' };
      }
      finish.run({ id: job.id, message_sha256: null, attachment_sha256: null,
        authenticated: outcome.status === 'retry' ? null : 0,
        import_id: null, period_start: null, period_end: null, period_source: null, reason: null, ...outcome });
      if (outcome.status === 'retry') complete = false;
    }
    if (complete) {
      checkAccount();
      register(db, accountId, source, new Date(now() + 9 * 3600000).toISOString().slice(0, 7));
    }
  }

  async function scan() {
    for (const source of Object.keys(senders)) {
      try {
        await collect(source);
        recordScan.run(accountId, source, null);
      } catch (error) {
        const reason = error.message === 'LEDGER_MAIL_ACCOUNT' ? 'account_unavailable' : 'scan_incomplete';
        recordScan.run(accountId, source, reason);
        onError(source);
      }
    }
  }

  function tick() {
    if (!running) running = scan().finally(() => { running = null; });
    return running;
  }

  return {
    tick,
    start() {
      if (timer) return;
      const run = () => { void tick().catch(() => onError()); };
      timer = setInterval(run, 15 * 60 * 1000);
      timer.unref();
      run();
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}

module.exports = { createLedgerCollector };
