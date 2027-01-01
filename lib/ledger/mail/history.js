'use strict';

const { randomUUID } = require('node:crypto');
const { refresh } = require('../refresh');

function history(db) {
  return db.prepare(`SELECT id, account_id, client_id, source, received_at, authenticated, import_id,
    period_start, period_end, period_source, status, reason, read_state, attempts, updated_at
    FROM ledger_mail_history ORDER BY id DESC`).all();
}

function retry(db, id) {
  const row = db.prepare(`UPDATE ledger_mail_history SET status='retry', reason='requested', updated_at=unixepoch()
    WHERE id=? AND status IN ('failed','review','retry') RETURNING id, status`).get(id);
  if (!row) throw new Error('재시도할 수 있는 처리 이력 ID가 필요해.');
  return row;
}

// Commit the verified period, incremental selection and read intent together.
// An interrupted worker leaves a retryable delivery, even if saveImport already ran.
function finish(db, id, outcome) {
  return db.transaction(() => {
    const job = db.prepare("SELECT * FROM ledger_mail_history WHERE id=? AND status='retry'").get(id);
    if (!job) return;
    const { snapshotReady, ...result } = outcome;
    db.prepare(`UPDATE ledger_mail_history SET status=@status, reason=@reason,
      message_sha256=coalesce(@message_sha256,message_sha256),
      attachment_sha256=coalesce(@attachment_sha256,attachment_sha256),
      authenticated=coalesce(@authenticated,authenticated),
      import_id=@import_id, period_start=@period_start, period_end=@period_end, period_source=@period_source,
      attempts=attempts+1, updated_at=unixepoch() WHERE id=@id`).run({
      message_sha256: null, attachment_sha256: null, authenticated: result.status === 'retry' ? null : 0,
      import_id: null, period_start: null, period_end: null, period_source: null, reason: null, ...result, id,
    });
    if (result.status !== 'pending') return;
    const toss = job.source === 'toss';
    const file = db.prepare('SELECT account FROM ledger_imports WHERE id=? AND source=?').get(result.import_id, job.source);
    if (!file || result.authenticated !== 1 || result.reason ||
        result.period_source !== (toss ? 'xlsx' : 'zip_and_member')) throw new Error('INVALID_IMPORT');
    if (toss && !db.prepare("SELECT 1 FROM ledger_account_aliases WHERE source='toss' AND alias=?").get(file.account)) {
      db.prepare("UPDATE ledger_mail_history SET status='review', reason='account_unmapped' WHERE id=?").run(id);
      return;
    }
    const prior = db.prepare('SELECT 1 FROM ledger_refreshes WHERE import_id=?').get(result.import_id);
    try {
      refresh(db, result.import_id, result.period_start, result.period_end);
    } catch (error) {
      if (error.code) throw error;
      db.prepare("UPDATE ledger_mail_history SET status='review', reason='selection_conflict' WHERE id=?").run(id);
      return;
    }
    const state = job.read_state === 'eligible'
      ? (toss || snapshotReady === true ? 'pending' : 'blocked') : job.read_state;
    db.prepare(`UPDATE ledger_mail_history SET status=?, read_state=?, read_request=? WHERE id=?`)
      .run(prior ? 'duplicate' : 'selected', state, state === 'pending' ? randomUUID() : null, id);
  }).immediate();
}

module.exports = { history, retry, finish };
