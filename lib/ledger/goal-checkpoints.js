'use strict';

const goals = require('./goals');
const { kst } = require('./notifications/reconcile');

function run(db, now, clock = () => now) {
  let failures = 0;
  const month = kst(now).slice(0, 7);
  for (const { goal_id, scheduled, closed } of goals.list(db, month, { now })) {
    if (scheduled || closed) continue;
    try {
      goals.write(db, 'checkpoint', { goal_id, month }, { clock });
    } catch {
      failures++;
    }
  }
  return failures;
}

function start(db, { clock = Date.now, schedule = setTimeout, cancel = clearTimeout } = {}) {
  let timer, previous, lastRun;
  function tick() {
    const now = clock();
    const month = kst(now).slice(0, 7);
    try {
      // Capture BEFORE observation so a concurrent commit cannot be marked as seen.
      // data_version covers other connections, total_changes covers local writes.
      const stamp = db.prepare(`SELECT changed_at, total_changes() AS writes,
        (SELECT max(id) FROM ledger_goal_events) AS event FROM ledger_goal_inputs`).get();
      const key = JSON.stringify([month, stamp, db.pragma('data_version', { simple: true })]);
      if (previous !== key || now < lastRun || now - lastRun >= 3600000) {
        if (run(db, now, clock)) throw new Error();
        previous = key;
        lastRun = now;
      }
    } catch {
      previous = undefined;
      console.warn('LEDGER_GOAL_CHECKPOINT_FAILED');
    }
    const next = new Date(month + '-01T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + 1);
    const delay = next.getTime() - 9 * 3600000 - clock();
    timer = schedule(tick, Math.max(1, Math.min(60000, delay)));
    timer.unref?.();
  }
  tick();
  return { stop: () => cancel(timer) };
}

module.exports = { run, start };
