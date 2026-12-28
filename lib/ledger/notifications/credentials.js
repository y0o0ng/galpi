'use strict';

const { randomBytes, createHash } = require('node:crypto');

function hash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function create(db) {
  const token = 'ln_' + randomBytes(32).toString('base64url');
  const { lastInsertRowid: id } = db.prepare(
    'INSERT INTO ledger_notification_credentials(token_sha256) VALUES (?)'
  ).run(hash(token));
  return { id, token };
}

function list(db) {
  return db.prepare('SELECT id, created_at, revoked_at FROM ledger_notification_credentials ORDER BY id').all();
}

function revoke(db, id) {
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new TypeError();
  return { revoked: db.prepare('UPDATE ledger_notification_credentials SET revoked_at = unixepoch() WHERE id = ? AND revoked_at IS NULL').run(id).changes };
}

function authorized(db, header) {
  const token = /^Bearer +(ln_[\w-]{43})$/i.exec(header)?.[1];
  return !!token && !!db.prepare(
    'SELECT 1 FROM ledger_notification_credentials WHERE token_sha256 = ? AND revoked_at IS NULL'
  ).get(hash(token));
}

module.exports = { create, list, revoke, authorized };
