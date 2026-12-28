'use strict';

const { collect, digest } = require('./store');
const { limit } = require('./input');

function importLines(db, bytes, dryRun = false) {
  const preview = dryRun ? new Map() : null;
  const counts = { total: 0, stored: 0, duplicate: 0, conflict: 0, discarded: 0, expired: 0,
    invalid: 0, permanent: 0, temporary: 0, legacy: 0, errors: [] };
  // v58에는 비교할 수집 이력이 없다. 미리보기에서는 migration도 실행하지 않는다.
  const history = !dryRun || db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ledger_notifications'").get();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let file;
  let line = 0;
  for (let start = 0; start < bytes.length;) {
    line++;
    const newline = bytes.indexOf(10, start);
    const end = newline < 0 ? bytes.length : newline;
    const buffer = bytes.subarray(start, end > start && bytes[end - 1] === 13 ? end - 1 : end);
    start = end + 1;
    let data;
    let code = 'INVALID_JSON';
    try {
      const text = decoder.decode(buffer);
      if (!text.trim()) continue;
      if (buffer.length > limit) code = 'BODY_TOO_LARGE';
      else {
        data = JSON.parse(text);
        code = 'INVALID_INPUT';
      }
    } catch { /* Never expose JSON parser excerpts. */ }
    counts.total++;
    const legacyKey = () => (file ??= digest(bytes)) + ':' + line;
    const result = collect(history ? db : null, data, { legacyKey, preview });
    counts[result.status]++;
    if (result.retention) counts[result.retention]++;
    if (result.status === 'invalid' || result.status === 'conflict') {
      counts.errors.push({ line, code: result.status === 'conflict' ? 'EVENT_ID_CONFLICT' : code });
    } else if (!data.event_id) counts.legacy++;
  }
  return counts;
}

module.exports = { importLines };
