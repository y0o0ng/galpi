'use strict';

function reference({ primary: { source, import_id, sheet, row_number } }) {
  return { source, import_id, sheet, row_number };
}

function groupBy(rows, keyFor) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFor(row);
    if (key == null) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups.values();
}

// Resolve the whole candidate graph before assigning any pair. Removing a row
// during the scan could turn a collision into a false one-to-one match.
function candidates(group, accepts) {
  const outgoing = group.filter(r => r.primary.amount < 0);
  const incoming = group.filter(r => r.primary.amount > 0);
  const edges = new Map();
  for (const from of outgoing) {
    for (const to of incoming) {
      if (!accepts(from, to)) continue;
      for (const [a, b] of [[from, to], [to, from]]) {
        if (!edges.has(a)) edges.set(a, []);
        edges.get(a).push(b);
      }
    }
  }
  return edges;
}

function recordCollision(conflicts, row, others) {
  conflicts?.add(row);
  row.relation_candidates ??= [];
  row.relation_candidates.push(...others.map(reference));
}

function linkTransfers(evidence, conflicts, rows, excluded, numbers) {
  const direct = new Map();
  const remaining = new Set(evidence.keys());
  if (excluded.size) {
    for (const row of rows) {
      if (row.status === 'review' || !row.primary.amount) continue;
      const id = numbers.get(row.primary.counterparty_account);
      if (id && id !== row.primary.account_id) direct.set(row, id);
    }
    // An exact account reference can identify a boundary even for a reported expense.
    if (direct.size) {
      for (const row of rows) {
        if (row.status !== 'review' && row.primary.amount) remaining.add(row);
      }
    }
  }
  const pairs = new Map();
  function accepts(a, b) {
    const from = a.primary.account_id;
    const to = b.primary.account_id;
    if (from === to) return false;
    if (excluded.has(from) || excluded.has(to) || excluded.has(direct.get(a)) || excluded.has(direct.get(b))) {
      if ((direct.has(a) && direct.get(a) !== to) || (direct.has(b) && direct.get(b) !== from)) return false;
      if (direct.has(a) || direct.has(b)) return true;
    }
    return evidence.has(a) && evidence.has(b) && (evidence.get(a).own || evidence.get(b).own);
  }
  for (const [stage, precision] of [['second', 19], ['minute', 16]]) {
    const groups = groupBy(remaining, ({ primary: p }) => p.occurred_kst.length >= precision
      ? p.occurred_kst.slice(0, precision) + '/' + Math.abs(p.amount) : null);
    for (const group of groups) {
      const edges = candidates(group, accepts);
      for (const [row, others] of edges) {
        remaining.delete(row);
        const other = others[0];
        if (others.length !== 1 || edges.get(other).length !== 1) {
          recordCollision(conflicts, row, others);
          if (evidence.has(row) && !evidence.get(row).card) row.reason = 'transfer_collision_' + stage;
          continue;
        }
        const destination = row.primary.amount > 0 ? row : other;
        row.classification = destination.economic_type === 'wallet' ? 'charge' : 'transfer';
        row.reason = 'paired_transfer_' + stage;
        row.related = reference(other);
        pairs.set(row, other.primary.account_id);
      }
    }
  }
  // Keep both sides through pairing, then remove them from later refund and savings decisions.
  for (const row of rows) {
    const other = pairs.get(row) ?? direct.get(row);
    if (excluded.has(row.primary.account_id)) {
      row.classification = 'excluded';
      row.reason = 'excluded_account';
    } else if (excluded.has(other)) {
      row.classification = 'unclassified';
      row.reason = 'excluded_counterparty';
      row.counterparty_account_id = other;
    }
  }
}

function earlier(a, b) {
  // Compare only the precision shared by both timestamps.
  const n = Math.min(a.length, b.length);
  return a.slice(0, n) < b.slice(0, n);
}

function linkRefunds(history, current, conflicts) {
  const refunds = current.filter(r => r.reason === 'positive_card' || r.classification === 'refund');
  if (!refunds.length) return;
  const expenses = history.concat(current).filter(r => r.classification === 'expense' && !r.related);
  const groups = groupBy([...expenses, ...refunds], ({ primary: p }) => {
    const name = p.description?.trim().replace(/\s+/gu, ' ').toLowerCase();
    return name ? JSON.stringify([p.account_id, name, Math.abs(p.amount)]) : null;
  });
  for (const group of groups) {
    const edges = candidates(group, (expense, refund) =>
      earlier(expense.primary.occurred_kst, refund.primary.occurred_kst));
    for (const [row, others] of edges) {
      const other = others[0];
      if (others.length !== 1 || edges.get(other).length !== 1) {
        recordCollision(conflicts, row, others);
        if (row.reason === 'positive_card') row.reason = 'refund_collision';
        continue;
      }
      row.related = reference(other);
      if (row.reason === 'positive_card') {
        row.classification = 'refund';
        row.reason = 'unique_prior_expense';
      }
    }
  }
}

module.exports = { linkTransfers, linkRefunds, reference, earlier };
