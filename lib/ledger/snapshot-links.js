'use strict';

function register(db, { account_id, side, product, institution = '', type = '', scope }) {
  if (!Number.isSafeInteger(account_id) || !['asset', 'liability'].includes(side)
      || !['one', 'all'].includes(scope) || !product
      || [product, institution, type].some(s => typeof s !== 'string' || s !== s.trim())) {
    throw new Error('계좌와 항목 식별 조건, 단건 또는 전체 범위를 확인해 줘.');
  }
  const args = [account_id, side, product, institution, type];
  db.prepare(`INSERT INTO ledger_snapshot_links(account_id,side,product,institution,type,scope)
    VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(...args, scope);
  const row = db.prepare(`SELECT id,scope FROM ledger_snapshot_links
    WHERE account_id=? AND side=? AND product=? AND institution=? AND type=?`).get(...args);
  if (row.scope !== scope) throw new Error('기존 연결을 해제한 후 범위를 변경해 줘.');
  return { id: row.id };
}

function list(db) {
  return db.prepare('SELECT * FROM ledger_snapshot_links ORDER BY id').all();
}

function remove(db, id) {
  return { removed: db.prepare('DELETE FROM ledger_snapshot_links WHERE id=?').run(id).changes };
}

function confirmAbsence(db, account, id) {
  const result = db.prepare(`INSERT INTO ledger_snapshot_absences(account_id, import_id)
    SELECT a.id, s.import_id FROM ledger_accounts a, ledger_asset_snapshots s
    WHERE a.id=? AND a.included=0 AND s.import_id=? AND s.result_json IS NOT NULL
    ON CONFLICT DO NOTHING`).run(account, id);
  if (!result.changes && !db.prepare('SELECT 1 FROM ledger_snapshot_absences WHERE account_id=? AND import_id=?')
    .get(account, id)) throw new Error('제외 계좌와 추출된 자산 자료를 확인해 줘.');
  return { account_id: Number(account), import_id: Number(id) };
}

function absences(db) {
  return db.prepare('SELECT account_id, import_id FROM ledger_snapshot_absences ORDER BY account_id, import_id').all();
}

function revokeAbsence(db, account, id) {
  return { removed: db.prepare('DELETE FROM ledger_snapshot_absences WHERE account_id=? AND import_id=?')
    .run(account, id).changes };
}

// Align decimal strings before adding. Keep trailing zeros at the finest input scale.
function decimal(left, right, subtract = false) {
  const [a, x = ''] = left.split('.');
  const [b, y = ''] = right.split('.');
  const scale = Math.max(x.length, y.length);
  const sum = BigInt(a + x.padEnd(scale, '0')) + (subtract ? -1n : 1n) * BigInt(b + y.padEnd(scale, '0'));
  if (!scale) return String(sum);
  const digits = String(sum < 0n ? -sum : sum).padStart(scale + 1, '0');
  return (sum < 0n ? '-' : '') + digits.slice(0, -scale) + '.' + digits.slice(-scale);
}

function adjust(db, snapshot) {
  const excluded = db.prepare('SELECT id FROM ledger_accounts WHERE included=0').pluck().all();
  const review = [];
  const amounts = { asset: '0', liability: '0' };
  if (excluded.length) {
    const { items } = JSON.parse(db.prepare('SELECT result_json FROM ledger_asset_snapshots WHERE import_id=?')
      .pluck().get(snapshot.import_id));
    const rules = list(db);
    const absent = new Set(db.prepare('SELECT account_id FROM ledger_snapshot_absences WHERE import_id=?')
      .pluck().all(snapshot.import_id));
    const owners = new Map();
    for (const account_id of excluded) {
      if (!absent.has(account_id) && !rules.some(r => r.account_id === account_id)) review.push({ account_id, reason: 'missing_link' });
    }
    for (const r of rules) {
      const candidates = items.filter(i => i.side === r.side && i.product === r.product
        && (!r.type || i.type === r.type));
      const matches = candidates.filter(i => !r.institution || i.institution === r.institution);
      if (excluded.includes(r.account_id)) {
        const issue = { account_id: r.account_id, link_id: r.id };
        if (r.institution && candidates.some(i => !i.institution)) {
          review.push({ ...issue, reason: 'missing_institution' });
          continue;
        }
        if (absent.has(r.account_id) && !matches.length) continue;
        if (!matches.length || (r.scope === 'one' && matches.length !== 1)) {
          review.push({ ...issue, reason: matches.length ? 'ambiguous_item' : 'missing_item' });
          continue;
        }
        if (absent.has(r.account_id)) {
          review.push({ ...issue, reason: 'absence_conflict' });
          continue;
        }
      }
      for (const item of matches) {
        if (!owners.has(item)) owners.set(item, new Set());
        owners.get(item).add(r.account_id);
      }
    }
    for (const [item, ids] of owners) {
      if (![...ids].some(id => excluded.includes(id))) continue;
      if (ids.size > 1) {
        review.push({ reason: 'link_conflict', account_ids: [...ids], row_number: item.row_number });
        continue;
      }
      amounts[item.side] = decimal(amounts[item.side], item.amount);
    }
  }
  const total_assets = decimal(snapshot.total_assets, amounts.asset, true);
  const total_liabilities = decimal(snapshot.total_liabilities, amounts.liability, true);
  const net_assets = decimal(decimal(snapshot.net_assets, amounts.asset, true), amounts.liability);
  return { excluded_assets: amounts.asset, excluded_liabilities: amounts.liability, exclusion_review: review,
    included_automatic: { total_assets, total_liabilities, net_assets } };
}

module.exports = { register, list, remove, confirmAbsence, absences, revokeAbsence, adjust, decimal };
