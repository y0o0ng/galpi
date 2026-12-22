'use strict';

const { selectMonth } = require('../months');

function history(db) {
  return db.prepare(`SELECT id, account_id, client_id, source, received_at, authenticated, import_id,
    period_start, period_end, period_source, status, reason, attempts, updated_at
    FROM ledger_mail_history ORDER BY id DESC`).all();
}

function retry(db, id) {
  const row = db.prepare(`UPDATE ledger_mail_history SET status='retry', reason='requested', updated_at=unixepoch()
    WHERE id=? AND status IN ('failed','review','retry') RETURNING id, status`).get(id);
  if (!row) throw new Error('재시도할 수 있는 처리 이력 ID가 필요해.');
  return row;
}

function register(db, accountId, source, currentMonth) {
  db.transaction(() => {
    // A verified file without a parsed import cannot yet be assigned to an account/month.
    const unresolved = db.prepare(`SELECT 1 FROM ledger_mail_history
      WHERE account_id=? AND source=? AND authenticated=1 AND import_id IS NULL
        AND (status IN ('failed','retry') OR (status='review' AND reason='invalid_period'))
      LIMIT 1`).get(accountId, source);
    const rows = db.prepare(`SELECT h.*, i.account, i.period_start AS declared, a.account_id AS mapped
      FROM ledger_mail_history h JOIN ledger_imports i ON i.id=h.import_id AND i.source=h.source
      LEFT JOIN ledger_account_aliases a ON a.source='toss' AND a.alias=i.account
      WHERE h.account_id=? AND h.source=? AND h.authenticated=1
      AND (h.status='pending' OR (h.status='review' AND h.reason IN ('multiple_candidates','month_open','account_unmapped','unresolved_candidate')))
      ORDER BY h.id`).all(accountId, source);
    const update = db.prepare('UPDATE ledger_mail_history SET status=?, reason=?, updated_at=unixepoch() WHERE id=?');
    const groups = new Map();
    for (const row of rows) {
      const month = row.period_start.slice(0, 7);
      if (source === 'toss' && !row.mapped) {
        if (row.reason !== 'account_unmapped') update.run('review', 'account_unmapped', row.id);
        continue;
      }
      if (month >= currentMonth) {
        if (row.reason !== 'month_open') update.run('review', 'month_open', row.id);
        continue;
      }
      const key = month + ':' + (row.mapped ?? '');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    for (const group of groups.values()) {
      const first = group[0];
      const month = first.period_start.slice(0, 7);
      const existing = db.prepare(`SELECT m.import_id FROM ledger_month_sources m
        LEFT JOIN ledger_account_aliases a ON a.source=m.source AND a.alias=m.scope
        WHERE m.month=? AND m.source=? AND (m.source='banksalad' OR a.account_id=?)`)
        .all(month, source, first.mapped);
      const conflict = new Set(group.map(r => r.import_id)).size > 1;
      if (existing.length || conflict) {
        for (const row of group) {
          if (existing.length === 1 && existing[0].import_id === row.import_id) update.run('duplicate', 'already_selected', row.id);
          else {
            const reason = existing.length ? 'existing_source' : 'multiple_candidates';
            if (row.reason !== reason) update.run('review', reason, row.id);
          }
        }
        continue;
      }
      if (unresolved) {
        for (const row of group) {
          if (row.reason !== 'unresolved_candidate') update.run('review', 'unresolved_candidate', row.id);
        }
        continue;
      }
      try {
        const dates = first.declared ? [] : [first.period_start, first.period_end];
        selectMonth(db, false, month, first.import_id, ...dates);
      } catch (error) {
        if (error.code) throw error;
        for (const row of group) update.run('review', 'selection_conflict', row.id);
        continue;
      }
      update.run('selected', null, first.id);
      for (const row of group.slice(1)) update.run('duplicate', 'same_workbook', row.id);
    }
  }).immediate();
}

module.exports = { history, retry, register };
