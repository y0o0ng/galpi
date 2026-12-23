'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const PostalMime = require('postal-mime');
const { digest, MAX_SOURCE_BYTES, headerAddresses } = require('../../mail/client-message');
const { repairMissingCharset } = require('../../mail/normalize');
const { identify, senders, validDay } = require('./identity');
const { verifyNaver } = require('./auth');
const assets = require('../assets');
const { saveImport } = require('../store');

function period(data, target) {
  const bank = target.source === 'banksalad';
  const start = bank ? target.start : data.start;
  const end = bank ? target.end : data.end;
  const dates = { period_start: start, period_end: end, period_source: bank ? 'zip_and_member' : 'xlsx' };
  if (!validDay(start) || !validDay(end) || start > end) return { ...dates, reason: 'invalid_period' };
  if (bank && (data.member !== start + '~' + end + '.xlsx'
      || (data.start && data.start !== start) || (data.end && data.end !== end))) {
    return { ...dates, reason: 'period_conflict' };
  }
  if (data.rows.some(r => r.kind === 'transaction'
      && (r.occurred_kst.slice(0, 10) < start || r.occurred_kst.slice(0, 10) > end))) {
    return { ...dates, reason: 'outside_period' };
  }
  const last = new Date(start + 'T00:00:00Z');
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  if (!start.endsWith('-01') || last.toISOString().slice(0, 10) !== end) {
    return { ...dates, reason: 'not_single_full_month' };
  }
  return dates;
}

// Called only in the attachment worker. No raw bytes go through SQLite or a file.
async function processSource(db, raw, config, source, verify = verifyNaver) {
  const excluded = { status: 'excluded', reason: 'identity_mismatch' };
  if (!raw.length || raw.length > MAX_SOURCE_BYTES) return { status: 'failed', reason: 'source_size' };
  const parsed = await PostalMime.parse(repairMissingCharset(raw));
  const headers = name => parsed.headers.filter(h => h.key === name);
  const from = headers('from');
  if (from.length !== 1 || headerAddresses(from[0].value).length !== 1 || headers('subject').length !== 1
      || headers('message-id').length !== 1 || !parsed.messageId || parsed.from?.address !== senders[source]) {
    return excluded;
  }
  const files = parsed.attachments.filter(a => a.disposition !== 'inline' && !a.related);
  if (files.length !== 1 || !files[0].content?.byteLength) return excluded;
  const target = identify(parsed.from.address, parsed.subject, files[0].filename, config.username);
  if (target?.source !== source) return excluded;
  const bytes = Buffer.from(files[0].content);
  const info = { message_sha256: digest(raw), attachment_sha256: digest(bytes) };
  if (!await verify(raw, parsed.from.address)) {
    return { ...info, status: 'review', reason: 'sender_unverified' };
  }
  info.authenticated = 1;
  const child = spawnSync('python3', ['-B', path.resolve(__dirname, '../read.py'), source, '--mail-stdin', config.file], {
    input: bytes, encoding: 'utf8', timeout: 90000, maxBuffer: 128 * 1024 * 1024,
    env: { PATH: process.env.PATH, PYTHONUTF8: '1' },
  });
  if (child.error || child.signal) return { ...info, status: 'retry', reason: 'parser_unavailable' };
  if (child.status === 3) return { ...info, status: 'review', reason: 'invalid_period' };
  if (child.status !== 0) return { ...info, status: 'failed', reason: 'password_or_format' };
  const data = JSON.parse(child.stdout);
  const dates = period(data, target);
  const saved = saveImport(db, data);
  const import_id = saved.id ?? db.prepare('SELECT id FROM ledger_imports WHERE source=? AND xlsx_sha256=?')
    .pluck().get(source, data.digest);
  if (source === 'banksalad') {
    try {
      assets.extract(db, import_id, target.issued, 'mail');
    } catch {
      // A storage failure must not invalidate an already committed transaction import.
      // The history query also lists imports with no extraction record.
    }
  }
  return { ...info, import_id, ...dates, status: dates.reason ? 'review' : 'pending' };
}

module.exports = { processSource, period };
