'use strict';

const { timing } = require('./managed-assets');
const { sources, transactions } = require('./months');

function keyFor(row, stage) {
  const time = row.occurred_kst;
  if (stage === 'second') {
    if (time.length < 19) return null;
    return JSON.stringify([row.account_id, row.amount, time.slice(0, 19)]);
  }
  const name = row.description?.trim().replace(/\s+/gu, ' ').toLowerCase();
  if (time.length < 16 || !name) return null;
  return JSON.stringify([row.account_id, row.amount, time.slice(0, 16), name]);
}

function groups(rows, stage) {
  const result = new Map();
  for (const row of rows) {
    const key = keyFor(row, stage);
    if (!key) continue;
    if (!result.has(key)) result.set(key, { toss: [], banksalad: [] });
    result.get(key)[row.source].push(row);
  }
  return result.values();
}

function reconcile(rows, coverage) {
  const mapped = rows.filter(r => r.account_id != null);
  const pairs = new Map();
  const used = new Set();
  const held = new Map();
  for (const stage of ['second', 'minute']) {
    const available = row => !used.has(row) && !held.has(row);
    for (const group of groups(mapped, stage)) {
      const toss = group.toss.filter(available);
      const banksalad = group.banksalad.filter(available);
      if (!banksalad.length) continue;
      // Include previously paired labels when checking for a second copy.
      const multiple = new Set(group.banksalad.map(r => r.payment_method)).size > 1;
      if (multiple) {
        for (const row of banksalad) held.set(row, 'multiple_methods');
        for (const row of toss) held.set(row, stage + '_collision');
      } else if (toss.length === 1 && banksalad.length === 1) {
        pairs.set(toss[0], { stage, bank: banksalad[0] });
        used.add(toss[0]);
        used.add(banksalad[0]);
      } else if (toss.length) {
        for (const row of [...toss, ...banksalad]) held.set(row, stage + '_collision');
      }
    }
  }

  const results = [];
  for (const row of rows) {
    const pair = pairs.get(row);
    if (pair) {
      const { category, subcategory, payment_method } = pair.bank;
      results.push({ status: 'matched', stage: pair.stage, primary: row,
        auxiliary: { category, subcategory, payment_method }, counterpart: reference(pair.bank) });
      continue;
    }
    if (used.has(row)) continue;
    if (row.source === 'toss' && row.account_id != null) {
      results.push({ status: 'toss_only', match_review_reason: held.get(row), primary: row });
      continue;
    }
    let reason = held.get(row);
    if (row.account_id == null) reason = 'unmapped';
    if (!reason && row.source === 'banksalad') {
      const day = row.occurred_kst.slice(0, 10);
      if (coverage.some(c => c.account_id === row.account_id && c.start <= day && day <= c.end)) {
        reason = 'inside_toss_period';
      }
    }
    const status = reason ? 'review' : 'unverified';
    results.push({ status, reason, primary: row });
  }
  return { counts: {
    matched: pairs.size,
    unmatched: rows.length - pairs.size * 2,
    review: results.filter(item => item.status === 'review').length,
  }, results };
}

function reference({ source, import_id, sheet, row_number }) {
  return { source, import_id, sheet, row_number };
}

function report(db, month, cutoff, availableAt) {
  return db.transaction(() => {
    const selected = sources(db, month, availableAt);
    const aliases = { toss: new Map(), banksalad: new Map() };
    for (const a of db.prepare('SELECT * FROM ledger_account_aliases').all()) {
      aliases[a.source].set(a.alias, a.account_id);
    }
    const coverage = [];
    const rows = [];
    for (const selection of selected) {
      const { source, scope, start, end } = selection;
      const account = aliases.toss.get(scope);
      if (source === 'toss') coverage.push({ account_id: account, start, end });
      for (const row of transactions(db, selection)) {
        // Future rows must not reserve a match or create a collision in either stage.
        if (cutoff && timing(row.occurred_kst, cutoff) === 'future') continue;
        const id = source === 'toss' ? account : aliases.banksalad.get(row.payment_method);
        rows.push({ ...row, source, account_id: id ?? null });
      }
    }
    return { month, selected, ...reconcile(rows, coverage) };
  })();
}

module.exports = { report };
