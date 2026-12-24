'use strict';

const managed = require('./managed-assets');
const { classifyThrough } = require('./classify');
const snapshots = require('./assets');

function validate(at) {
  if (!managed.validTime(at)) throw new Error('KST 기준 월·일·시각을 확인해 줘.');
}

function checked(value) {
  if (!Number.isSafeInteger(value)) throw new Error('원화 정수 범위를 벗어났어.');
  return value;
}

function links(db, at) {
  validate(at);
  return classifyThrough(db, at.slice(0, 7), at).flatMap(period =>
    period.rows.filter(r => r.savings).map(r => r.savings));
}

function state(db, at) {
  const records = db.prepare(`SELECT id, asset_id, kind, at_kst, amount
    FROM ledger_asset_records ORDER BY at_kst, id`).all();
  return { records, candidates: links(db, at) };
}

function balance(asset, at, { records, candidates }) {
  const manual = asset.mode === 'manual_balance';
  const entries = [];
  const review = [];
  for (const record of records) {
    if (record.asset_id !== asset.id || record.kind === 'check') continue;
    const when = managed.timing(record.at_kst, at);
    if (when === 'uncertain') review.push({ ...record, reason: 'uncertain_time' });
    if (when === 'included') entries.push({ ...record, origin: 'manual' });
  }
  for (const link of candidates) {
    if (!link.targets.includes(asset.id)) continue;
    if (link.status === 'review') review.push(link);
    else if (managed.timing(link.at_kst, at) === 'uncertain') review.push({ ...link, reason: 'uncertain_time' });
    else entries.push({ ...link, kind: 'deposit', origin: 'automatic' });
  }
  // Coarser observations describe the end of their period, not its beginning.
  entries.sort((a, b) => {
    if (a.at_kst === b.at_kst) return 0;
    return a.at_kst + '~' < b.at_kst + '~' ? -1 : 1;
  });
  const last = entries.at(-1);
  let amount = null;
  if (manual) {
    amount = last?.amount ?? null;
    if (!last) review.push({ reason: 'missing_balance' });
  } else {
    amount = entries.reduce((sum, e) => checked(sum + (e.kind === 'deposit' ? e.amount : -e.amount)), 0);
  }
  return { ...asset, as_of: at, last_record: last?.at_kst ?? null, amount,
    interest: null, status: review.length ? 'partial' : 'confirmed', review, entries };
}

function history(db, id, at) {
  return db.transaction(() => balance(managed.asset(db, id), at, state(db, at)))();
}

function checks(db, id) {
  return db.transaction(() => {
    const asset = managed.asset(db, id);
    return db.prepare("SELECT at_kst, amount FROM ledger_asset_records WHERE asset_id=? AND kind='check' ORDER BY at_kst")
      .all(asset.id).map(({ at_kst, amount }) => {
        const result = balance(asset, at_kst, state(db, at_kst));
        return { at_kst, confirmed: amount, calculated: result.amount,
          difference: checked(result.amount - amount),
          status: result.review.length ? 'partial' : result.amount === amount ? 'match' : 'mismatch',
          review: result.review };
      });
  })();
}

function months(start, end) {
  validate(start);
  validate(end);
  if (start.length !== 7 || end.length !== 7 || start > end) throw new Error('조회 연월 범위를 확인해 줘.');
  const list = [];
  for (let m = start; ; ) {
    list.push(m);
    if (m === end) break;
    const next = new Date(m + '-01T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + 1);
    m = next.toISOString().slice(0, 7);
  }
  return list;
}

function monthly(db, id, start, end) {
  return db.transaction(() => {
    const asset = managed.asset(db, id);
    return months(start, end).map(month => {
      const { amount, last_record, interest, status, review, entries } = balance(asset, month, state(db, month));
      const deposits = entries.filter(e => e.kind === 'deposit' && e.at_kst.startsWith(month))
        .reduce((sum, e) => checked(sum + e.amount), 0);
      return { month, amount, last_record, deposits, interest, status, review };
    });
  })();
}

// Snapshot totals are decimal strings. Align the integer contribution without
// converting either operand to a binary floating-point amount.
function addWon(decimal, won) {
  const [whole, fraction = ''] = decimal.split('.');
  const scale = 10n ** BigInt(fraction.length);
  const sum = BigInt(whole + fraction) + BigInt(won) * scale;
  if (!fraction) return String(sum);
  const digits = String(sum < 0n ? -sum : sum).padStart(fraction.length + 1, '0');
  return (sum < 0n ? '-' : '') + digits.slice(0, -fraction.length) + '.' + digits.slice(-fraction.length);
}

function combine(db, at, snapshot) {
  const data = state(db, at);
  const items = managed.assets(db).map(asset => {
    const { entries, ...summary } = balance(asset, at, data);
    return summary;
  });
  const subtotal = mode => items.filter(a => a.mode === mode)
    .reduce((sum, a) => a.amount === null ? sum : checked(sum + a.amount), 0);
  const manual = subtotal('manual_balance');
  const tracked = subtotal('transaction_tracked');
  const additional = checked(manual + tracked);
  const automatic = snapshot?.status === 'ready' ? snapshot : null;
  const complete = automatic && items.every(a => a.status === 'confirmed');
  const known_assets = addWon(automatic?.total_assets ?? '0', additional);
  const known_net = addWon(automatic?.net_assets ?? '0', additional);
  return { as_of: at, status: complete ? 'confirmed' : 'partial', automatic,
    reason: automatic ? null : snapshot?.reason ?? 'missing_snapshot',
    manual, tracked, items, known_assets, known_net,
    total_assets: complete ? known_assets : null, net_assets: complete ? known_net : null };
}

function combined(db, issued) {
  return db.transaction(() => {
    validate(issued);
    if (issued.length !== 19) throw new Error('발급 시각을 초까지 지정해 줘.');
    const rows = snapshots.history(db).filter(r => r.issued_kst === issued);
    const snapshot = rows.length > 1 ? { reason: 'issued_at_conflict' } : rows[0];
    return combine(db, issued, snapshot);
  })();
}

function combinedTrend(db, start, end) {
  return db.transaction(() => {
    const byMonth = new Map(snapshots.trend(db).map(r => [r.month, r]));
    return months(start, end).map(month => {
      const snapshot = byMonth.get(month);
      const at = snapshot?.status === 'ready' ? snapshot.issued_kst : month;
      return { month, ...combine(db, at, snapshot) };
    });
  })();
}

module.exports = { links, history, checks, monthly, combined, combinedTrend };
