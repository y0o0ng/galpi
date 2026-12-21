'use strict';

function saveImport(db, data) {
  const insert = db.prepare(`
    INSERT INTO ledger_imports (source, xlsx_sha256, account, period_start, period_end)
    VALUES (@source, @digest, @account, @start, @end)
    ON CONFLICT(source, xlsx_sha256) DO NOTHING
  `);
  const fields = [
    'occurred_kst', 'description', 'transaction_type', 'institution', 'counterparty_account',
    'amount', 'balance', 'memo', 'category', 'subcategory', 'currency', 'payment_method',
  ];
  const row = db.prepare(`
    INSERT INTO ledger_source_rows
      (import_id, sheet, row_number, kind, raw_json, ${fields.join(', ')})
    VALUES (?, ?, ?, ?, ?, ${fields.map(() => '?').join(', ')})
  `);
  return db.transaction(() => {
    const { changes, lastInsertRowid: id } = insert.run(data);
    if (!changes) return { duplicate: true };
    for (const entry of data.rows) {
      row.run(id, entry.sheet, entry.number, entry.kind, entry.raw,
        ...fields.map(key => entry[key] ?? null));
    }
    return { id, rows: data.rows.length };
  })();
}

module.exports = { saveImport };
