'use strict';

const { createHash } = require('node:crypto');
const { normalize } = require('./input');
const { policy, lifetime } = require('./retention');

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function collect(db, data, { legacyKey, preview, now = Date.now() } = {}) {
  const input = normalize(data, !!legacyKey);
  if (!input) return { status: 'invalid' };
  const retention = policy(input);
  if (retention === 'discarded' && !input.event_id) return { status: retention };
  const expires = retention === 'temporary' ? Date.parse(input.notification_at) + lifetime : null;
  const { event_id: eventId, ...payload } = input;
  const key = eventId || legacyKey();
  const hash = retention === 'discarded' ? null : digest(JSON.stringify(input));

  function save() {
    const existing = preview?.get(key) || db?.prepare(eventId
      ? 'SELECT id, input_sha256 FROM ledger_notifications WHERE event_id = ?'
      : 'SELECT id, input_sha256 FROM ledger_notifications WHERE legacy_key = ?').get(key);
    if (existing && existing.input_sha256 !== hash) return { status: 'conflict' };
    if (retention === 'discarded') return { status: retention };
    if (expires !== null && expires <= now) return { status: 'expired' };
    if (existing) return { status: 'duplicate', id: existing.id };
    if (preview) {
      preview.set(key, { input_sha256: hash });
      return { status: 'stored', retention };
    }
    const { lastInsertRowid: id } = db.prepare(`
      INSERT INTO ledger_notifications
        (event_id, legacy_key, source, payload, input_sha256, server_received_at, retention, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(eventId ?? null, eventId ? null : key, legacyKey ? 'legacy_import' : 'shortcut',
      JSON.stringify(payload), hash, now, retention, expires);
    return { status: 'stored', id, retention };
  }
  return preview || db.inTransaction ? save() : db.transaction(save).immediate();
}

function summary(db) {
  return {
    periods: db.prepare(`
      SELECT substr(json_extract(payload,'$.notification_at'),1,7) AS month, retention, count(*) AS count
      FROM ledger_notifications GROUP BY month, retention ORDER BY month, retention
    `).all(),
    suspected_legacy_groups: db.prepare(`
      SELECT count(*) FROM (
        SELECT input_sha256 FROM ledger_notifications WHERE legacy_key IS NOT NULL
        GROUP BY input_sha256 HAVING count(DISTINCT substr(legacy_key,1,64)) > 1
      )
    `).pluck().get(),
  };
}

module.exports = { collect, summary, digest };
