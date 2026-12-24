'use strict';

function flows() {
  return { count: 0, inflow: 0, outflow: 0 };
}

function record(flow, amount) {
  flow.count++;
  if (amount > 0) flow.inflow += amount;
  else flow.outflow -= amount;
}

function totals() {
  return {
    income: 0, gross_expense: 0, refund: 0, net_expense: 0,
    transfer: 0, charge: 0, savings: 0, transfer_estimated: flows(), unclassified: flows(),
    points_earned: 0, points_used: 0, neutral_count: 0,
  };
}

function add(sum, { classification, primary: { amount } }) {
  switch (classification) {
    case 'income': sum.income += amount; break;
    case 'expense': sum.gross_expense -= amount; break;
    case 'refund': sum.refund += amount; break;
    case 'savings': sum.savings -= amount; break;
    case 'transfer':
    case 'charge':
      if (amount < 0) sum[classification] -= amount;
      break;
    case 'transfer_estimated':
    case 'unclassified': record(sum[classification], amount); break;
    case 'points':
      if (amount > 0) sum.points_earned += amount;
      else sum.points_used -= amount;
      break;
    case 'neutral': sum.neutral_count++; break;
  }
  sum.net_expense = sum.gross_expense - sum.refund;
}

function statistics({ month, rows }) {
  const total = totals();
  const by_source = { toss: totals(), unverified: totals() };
  const review = flows();
  for (const row of rows) {
    if (row.classification === 'excluded') continue;
    if (row.payment?.role === 'auxiliary' && row.payment.status === 'confirmed') continue;
    if (row.status === 'review' && !row.manual) {
      record(review, row.primary.amount);
      continue;
    }
    add(total, row);
    add(by_source[row.primary.source === 'banksalad' ? 'unverified' : 'toss'], row);
  }
  return { month, total, by_source, review };
}

module.exports = { statistics };
