'use strict';

function addAccount(db, kind, name) {
  const type = ['account', 'credit'].includes(kind) ? 'money' : 'unknown';
  const result = db.prepare('INSERT INTO ledger_accounts(kind, name, economic_type) VALUES (?, ?, ?)')
    .run(kind, name, type);
  return { id: result.lastInsertRowid };
}

function setEconomicType(db, id, type) {
  const row = db.prepare('UPDATE ledger_accounts SET economic_type=? WHERE id=? RETURNING id, economic_type')
    .get(type, id);
  if (!row) throw new Error('등록된 계좌 ID가 필요해.');
  return row;
}

function setIncluded(db, id, included) {
  const row = db.prepare('UPDATE ledger_accounts SET included=? WHERE id=? RETURNING id, included')
    .get(included ? 1 : 0, id);
  if (!row) throw new Error('등록된 계좌 ID가 필요해.');
  return row;
}

function assertTossScopes(db, { month = null, accountId = null }) {
  const conflict = db.prepare(`
    SELECT 1 FROM ledger_month_sources m
    JOIN ledger_account_aliases a ON a.source=m.source AND a.alias=m.scope
    WHERE m.source='toss' AND (@month IS NULL OR m.month=@month)
      AND (@accountId IS NULL OR a.account_id=@accountId)
    GROUP BY m.month, a.account_id HAVING count(*) > 1 LIMIT 1
  `).get({ month, accountId });
  if (conflict) throw new Error('같은 계좌에 한 달의 토스 정본이 여러 개 있어.');
}

function addAlias(db, source, alias, method, id, confirmation) {
  const account = db.prepare('SELECT id, kind FROM ledger_accounts WHERE id=?').get(id);
  if (!account || !alias.trim() || (source === 'toss' && method !== 'account')) {
    throw new Error('계좌 또는 별칭 유형을 확인해 줘.');
  }
  if (method === 'debit' && account.kind === 'account') {
    if (confirmation !== '--confirm-debit') throw new Error('체크카드 연결 확인이 필요해.');
  } else if (method !== account.kind || confirmation !== undefined) {
    throw new Error('결제수단과 계좌 유형이 일치하지 않아.');
  }
  return db.transaction(() => {
    db.prepare('INSERT INTO ledger_account_aliases(source, alias, method, account_id) VALUES (?, ?, ?, ?)')
      .run(source, alias, method, id);
    if (source === 'toss') assertTossScopes(db, { accountId: account.id });
    return { registered: true };
  }).immediate();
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

module.exports = { addAccount, setIncluded, setEconomicType, addAlias, unmapped, assertTossScopes };
