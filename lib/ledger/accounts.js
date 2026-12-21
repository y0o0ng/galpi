'use strict';

function addAccount(db, kind, name) {
  return { id: db.prepare('INSERT INTO ledger_accounts(kind, name) VALUES (?, ?)').run(kind, name).lastInsertRowid };
}

function addAlias(db, source, alias, method, id, confirmation) {
  const account = db.prepare('SELECT kind FROM ledger_accounts WHERE id=?').get(id);
  if (!account || !alias.trim() || (source === 'toss' && method !== 'account')) {
    throw new Error('계좌 또는 별칭 유형을 확인해 줘.');
  }
  if (method === 'debit' && account.kind === 'account') {
    if (confirmation !== '--confirm-debit') throw new Error('체크카드 연결 확인이 필요해.');
  } else if (method !== account.kind || confirmation !== undefined) {
    throw new Error('결제수단과 계좌 유형이 일치하지 않아.');
  }
  db.prepare('INSERT INTO ledger_account_aliases(source, alias, method, account_id) VALUES (?, ?, ?, ?)')
    .run(source, alias, method, id);
  return { registered: true };
}

function unmapped(db) {
  return db.prepare(`
    WITH methods AS (
      SELECT i.source, CASE i.source WHEN 'toss' THEN i.account ELSE r.payment_method END AS alias
      FROM ledger_source_rows r JOIN ledger_imports i ON i.id=r.import_id WHERE r.kind='transaction'
    )
    SELECT m.source, m.alias, count(*) AS rows FROM methods m
    LEFT JOIN ledger_account_aliases a USING(source, alias)
    WHERE a.account_id IS NULL GROUP BY m.source, m.alias ORDER BY m.source, m.alias
  `).all();
}

module.exports = { addAccount, addAlias, unmapped };
