'use strict';

const { validDay } = require('./mail/identity');

function validTime(at) {
  return typeof at === 'string' && (/^\d{4}-(0[1-9]|1[0-2])$/.test(at)
    || (/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)?$/.test(at)
      && validDay(at.slice(0, 10))));
}

// A month or date query includes that entire period. A less precise event
// inside the requested period cannot be placed before a finer cutoff.
function timing(at, cutoff) {
  if (at.length < cutoff.length && cutoff.startsWith(at)) return 'uncertain';
  const comparable = cutoff.length === 19 ? at : at.slice(0, cutoff.length);
  return comparable > cutoff ? 'future' : 'included';
}

function assets(db) {
  return db.prepare('SELECT id, name, mode FROM ledger_managed_assets ORDER BY id').all();
}

function asset(db, id) {
  const item = db.prepare('SELECT * FROM ledger_managed_assets WHERE id=?').get(id);
  if (!item) throw new Error('자산 ID를 확인해 줘.');
  return item;
}

function required(value) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) throw new Error('입력값을 확인해 줘.');
  return value;
}

function register(db, { name, mode }) {
  required(name);
  db.prepare('INSERT INTO ledger_managed_assets(name,mode) VALUES (?,?) ON CONFLICT(name) DO NOTHING')
    .run(name, mode);
  const row = db.prepare('SELECT id, mode FROM ledger_managed_assets WHERE name=?').get(name);
  if (row.mode !== mode) throw new Error('같은 이름의 자산과 관리 방식이 달라.');
  return { id: row.id };
}

function record(db, { asset_id, kind, at, amount, key = '' }) {
  const item = asset(db, asset_id);
  const movement = ['deposit', 'withdrawal'].includes(kind);
  if ((item.mode === 'manual_balance' ? kind !== 'balance' : !movement && kind !== 'check')
      || !validTime(at) || !Number.isSafeInteger(amount) || amount < 0 || (movement && !amount)
      || typeof key !== 'string' || (key && !movement)) throw new Error('기록 방식·기준 시점·금액을 확인해 줘.');
  if (key) required(key);
  const values = [item.id, kind, at, key];
  db.prepare(`INSERT INTO ledger_asset_records(asset_id,kind,at_kst,entry_key,amount)
    VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING`).run(...values, amount);
  const row = db.prepare(`SELECT id, amount FROM ledger_asset_records
    WHERE asset_id=? AND kind=? AND at_kst=? AND entry_key=?`).get(...values);
  if (row.amount !== amount) throw new Error('같은 기록에 다른 금액이 등록돼 있어.');
  return { id: row.id };
}

function rule(db, { asset_id, field, value, unique }) {
  const item = asset(db, asset_id);
  if (item.mode !== 'transaction_tracked' || (field === 'description' && unique !== true)) {
    throw new Error('거래 추적 자산과 고유 적요 확인이 필요해.');
  }
  const args = [item.id, field, required(value)];
  db.prepare('INSERT INTO ledger_asset_rules(asset_id,field,value) VALUES (?,?,?) ON CONFLICT DO NOTHING').run(...args);
  return db.prepare('SELECT id FROM ledger_asset_rules WHERE asset_id=? AND field=? AND value=?').get(...args);
}

module.exports = { assets, asset, register, record, rule, validTime, timing };
