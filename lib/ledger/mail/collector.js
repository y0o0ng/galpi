'use strict';

const { Worker } = require('node:worker_threads');
const { randomUUID } = require('node:crypto');
const { finish } = require('./history');
const { senders, matchesSubject } = require('./identity');

function runWorker(db, raw, config, source, id) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve('./worker'), {
      workerData: { dbPath: db.name, raw, config, source, id },
    });
    worker.once('message', ok => ok ? resolve() : reject(new Error('PROCESSING_FAILED')));
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('WORKER_EXIT')));
  });
}

function createLedgerCollector({ db, mailClient, mailClientActions, mailStore, config, processSource,
  now = Date.now, onError = () => {} }) {
  const { accountId, from } = config;
  const since = Date.parse(from + 'T00:00:00+09:00') / 1000;
  const find = db.prepare(`SELECT id, status, source, received_at FROM ledger_mail_history
    WHERE account_id=? AND client_id=?`);
  const insert = db.prepare(`INSERT INTO ledger_mail_history(account_id,client_id,source,received_at,status,read_state)
    VALUES (?,?,?,?,'retry',?) ON CONFLICT(account_id,client_id) DO NOTHING`);
  const mapped = db.prepare(`UPDATE ledger_mail_history SET status='retry'
    WHERE account_id=? AND source='toss' AND status='review' AND reason='account_unmapped'
    AND read_state IS NOT NULL AND import_id IN (SELECT i.id FROM ledger_imports i
      JOIN ledger_account_aliases a ON a.alias=i.account AND a.source='toss')`);
  const recordScan = db.prepare(`INSERT INTO ledger_mail_scans(account_id, source, checked_at, failure)
    VALUES (?,?,unixepoch(),?) ON CONFLICT(account_id, source) DO UPDATE SET
    checked_at=excluded.checked_at, failure=excluded.failure`);
  let running;
  let timer, scheduled;
  let stopped = false;
  let again = false;

  function checkAccount() {
    const account = mailStore.getAccount(accountId);
    if (account?.id !== accountId || account.provider !== 'naver' || account.status !== 'active') throw new Error('LEDGER_MAIL_ACCOUNT');
  }

  let activatedAt;
  const activate = db.transaction(() => {
    const at = now();
    if (!Number.isSafeInteger(at) || at <= 0) throw new Error('INVALID_CLOCK');
    db.prepare(`INSERT INTO ledger_mail_read_activation(account_id,activated_at)
      VALUES (?,?) ON CONFLICT(account_id) DO NOTHING`).run(accountId, at);
    const start = db.prepare('SELECT activated_at FROM ledger_mail_read_activation WHERE account_id=?')
      .pluck().get(accountId);
    // Old v66 intents must not bypass the boundary via retry or account remapping.
    db.prepare(`UPDATE ledger_mail_history SET read_state='blocked', read_request=NULL
      WHERE account_id=? AND read_state IN ('eligible','pending')
      AND (typeof(received_at)!='integer' OR received_at<? OR received_at>?)`)
      .run(accountId, Math.ceil(start / 1000), Math.floor(at / 1000));
    return start;
  });

  function readable(seconds) {
    // IMAP INTERNALDATE is second-precision. Never round activation down.
    return Number.isSafeInteger(activatedAt) && Number.isSafeInteger(seconds) && seconds > 0 &&
      seconds * 1000 >= activatedAt && seconds * 1000 <= now();
  }

  async function collect(source) {
    const sender = senders[source];
    const messages = new Map();
    let cursor = null;
    do {
      checkAccount();
      if (mailClientActions) activatedAt ??= activate.immediate();
      const page = await mailClient.search({ sender, from }, accountId, cursor, 50);
      if (stopped) return;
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

    if (source === 'toss') mapped.run(accountId);
    for (const m of messages.values()) {
      if (stopped) return;
      insert.run(accountId, m.id, source, m.receivedAt, readable(m.receivedAt) ? 'eligible' : 'blocked');
      const job = find.get(accountId, m.id);
      if (job.status !== 'retry' || job.source !== source || job.received_at !== m.receivedAt) continue;
      try {
        checkAccount();
        const opened = await mailClient.openSource(m.id, accountId);
        if (stopped) return;
        if (opened.account.id !== accountId || opened.account.provider !== 'naver'
            || opened.row.metadata.receivedAt !== m.receivedAt) throw new Error('SOURCE_CHANGED');
        checkAccount();
        if (processSource) {
          const outcome = await processSource(db, opened.raw, config, source);
          if (!stopped) finish(db, job.id, outcome);
        } else {
          await runWorker(db, opened.raw, config, source, job.id);
        }
      } catch {
        if (!stopped) finish(db, job.id, { status: 'retry', reason: 'source_unavailable' });
      }
    }
  }

  async function retryReads() {
    if (!mailClientActions) return;
    const pending = db.prepare(`SELECT id,client_id,read_request,received_at FROM ledger_mail_history
      WHERE account_id=? AND authenticated=1 AND status IN ('selected','duplicate')
      AND read_state='pending' ORDER BY id`).all(accountId);
    for (const row of pending) {
      if (stopped) return;
      try {
        checkAccount();
        if (!readable(row.received_at)) continue;
        const operation = { messageId: row.client_id, action: 'set_read', value: true, origin: 'auto' };
        const { results: [result] } = await mailClientActions.run(row.read_request, [operation], accountId);
        if (stopped) return;
        const confirmed = result.state === 'confirmed' && result.accountId === accountId && result.messageId === row.client_id;
        const state = !confirmed ? 'pending' :
          result.code === 'MAIL_CLIENT_MANUAL_UNREAD_PRESERVED' ? 'preserved' : 'confirmed';
        db.prepare(`UPDATE ledger_mail_history SET read_state=?, read_request=?, updated_at=unixepoch()
          WHERE id=? AND read_request=?`).run(state, confirmed ? null : randomUUID(), row.id, row.read_request);
      } catch {
        // Reuse the receipt after interruption. Never reopen or reimport for a read retry.
        if (!stopped) onError('read');
      }
    }
  }

  async function scan() {
    for (const source of Object.keys(senders)) {
      if (stopped) return;
      try {
        await collect(source);
        if (stopped) return;
        recordScan.run(accountId, source, null);
      } catch (error) {
        if (stopped) return;
        const reason = error.message === 'LEDGER_MAIL_ACCOUNT' ? 'account_unavailable' : 'scan_incomplete';
        recordScan.run(accountId, source, reason);
        onError(source);
      }
    }
    if (!stopped) await retryReads();
  }

  function tick() {
    if (stopped) return Promise.resolve();
    if (!running) {
      clearImmediate(scheduled);
      scheduled = null;
      running = (async () => {
        do {
          again = false;
          await scan();
        } while (again && !stopped);
      })().finally(() => {
        running = null;
        if (again && !stopped) scheduled ??= setImmediate(run);
      });
    }
    return running;
  }

  function run() {
    void tick().catch(() => onError());
  }

  function notify(account, message) {
    if (stopped || account.provider !== 'naver' || account.id !== accountId ||
        (Number.isSafeInteger(message.receivedAt) && message.receivedAt < since) ||
        !Object.entries(senders).some(([source, sender]) => message.from?.address === sender &&
          matchesSubject(source, message.subject, config.username))) return;
    if (running) again = true;
    else scheduled ??= setImmediate(run);
  }

  return {
    tick, notify,
    start() {
      if (timer) return;
      stopped = false;
      timer = setInterval(run, 15 * 60 * 1000);
      timer.unref();
      run();
    },
    stop() {
      stopped = true;
      again = false;
      clearImmediate(scheduled);
      clearInterval(timer);
      timer = scheduled = null;
    },
  };
}

module.exports = { createLedgerCollector };
