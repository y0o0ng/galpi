'use strict';

require('dotenv').config();
const Database = require('better-sqlite3');
const { resolveRuntimePaths } = require('../lib/runtime-paths');
const { runDatabaseMigrations } = require('../lib/database-migrations');
const { addAccount, setIncluded, setEconomicType, addAlias, unmapped } = require('../lib/ledger/accounts');
const { candidate, compare, selectMonth, sources } = require('../lib/ledger/months');
const { report } = require('../lib/ledger/match');
const { classifyMonth } = require('../lib/ledger/classify');
const assets = require('../lib/ledger/assets');
const { history, retry } = require('../lib/ledger/mail/history');
const { statistics } = require('../lib/ledger/statistics');

const managed = require('../lib/ledger/managed-assets');
const balances = require('../lib/ledger/asset-balances');
const snapshotLinks = require('../lib/ledger/snapshot-links');
const { reference } = require('../lib/ledger/relations');

const decisions = require('../lib/ledger/decisions');
const review = require('../lib/ledger/review');

const notificationDecisions = require('../lib/ledger/notifications/decision-commands');
const provisional = require('../lib/ledger/notifications/provisional');
const notificationQueries = new Set(['notification-parse', 'notification-provisional', 'notification-review', 'notification-reconcile']);
const credentials = require('../lib/ledger/notifications/credentials');
const { cleanup } = require('../lib/ledger/notifications/retention');
const { summary } = require('../lib/ledger/notifications/store');
const { importLines } = require('../lib/ledger/notifications/import');

const recommendations = require('../lib/ledger/recurring-recommendations');
const recommendationDecisions = require('../lib/ledger/recurring-recommendation-decisions');
const recurring = require('../lib/ledger/recurring-expenses');
const payments = require('../lib/ledger/recurring-payments');
const budgets = require('../lib/ledger/budgets');
const goals = require('../lib/ledger/goals');
const { isKnownCategory } = require('../lib/ledger/notifications/categories');

const inputs = new Map([
  ...['set','close','checkpoint'].map(action =>
    ['goal-' + action, (db, data) => goals.write(db, action, data)]),
  ...['approve','reject','restore'].map(action =>
    ['recurring-' + action, (db, data) => recommendationDecisions.write(db, action, data)]),
  ...['set','end','override','skip'].map(action =>
    ['recurring-' + action, (db, data) => recurring.write(db, action, data)]),
  ...['link','unlink'].map(action =>
    ['recurring-' + action, (db, data) => payments.write(db, action, data)]),
  ...['set', 'cancel', 'transfer'].map(action =>
    ['budget-' + action, (db, data) => budgets.write(db, action, data)]),
  ['decision-classify', (db, data) => decisions.save(db, 'classify', data, classifyMonth)],
  ['decision-link', (db, data) => decisions.save(db, 'link', data, classifyMonth)],
  ['decision-cancel', decisions.cancel],
  ['snapshot-link', snapshotLinks.register],
  ['managed-add', managed.register], ['managed-record', managed.record], ['managed-rule', managed.rule],
]);

function input(optional = false) {
  if (optional && process.stdin.isTTY) return {};
  if (process.stdin.isTTY) throw new Error('보호된 파일이나 파이프로 JSON을 전달해 줘.');
  try {
    const data = require('node:fs').readFileSync(0, 'utf8');
    return optional && !data.trim() ? {} : JSON.parse(data);
  } catch {
    throw new Error('JSON 입력 형식을 확인해 줘.');
  }
}

function notificationAction(command) {
  return command?.startsWith('notification-') ? command.slice('notification-'.length) : null;
}

function budgetQuery(db, command, args) {
  const patternQuery = ['recurring-recommendations','recurring-dismissed'].includes(command);
  const month = patternQuery || command.endsWith('-history') ? null : budgets.monthKey(args.shift());
  const options = {};
  if (args[0] === '--cutoff') {
    args.shift();
    if (!args.length) throw new TypeError();
    options.cutoff = args.shift();
  }
  const supportsRoutes = ['budget-summary','recurring-summary','recurring-recommendations'].includes(command);
  if (supportsRoutes && args[0] === '--routes-stdin') {
    args.shift();
    options.routes = input();
    if (!Array.isArray(options.routes)) throw new TypeError();
  }
  if (args.length) throw new TypeError();
  if (command === 'goal-history') return goals.history(db, options);
  if (command === 'goal-list') return goals.list(db, month, options);
  if (command === 'goal-summary') return goals.summary(db, month, options);
  if (command === 'goal-progress') {
    const data = input();
    if (!Number.isSafeInteger(data.goal_id) || Object.keys(data).length !== 1) throw new TypeError();
    const item = goals.summary(db, month, options).items.find(i => i.goal_id === data.goal_id);
    if (!item) throw new TypeError();
    return item;
  }
  if (command === 'recurring-recommendations') return recommendations.analyze(db, options);
  if (command === 'recurring-dismissed') return recommendations.dismissed(db, options);
  if (command === 'recurring-history') return recurring.history(db, options);
  if (command === 'recurring-list') return recurring.list(db, month, options);
  if (command === 'recurring-summary') return payments.summary(db, month, options);
  if (command === 'budget-history') return budgets.history(db, options);
  if (command === 'budget-list') return budgets.list(db, month, options);
  return require('../lib/ledger/budget-summary').summary(db, month, options);
}

function budgetOutput(data) {
  const labels = new Map();
  return JSON.stringify(data, (key, value) => {
    if (['request_id','name','account_id','memo','rule','target','merchant','description','service_name','pattern_key'].includes(key)) return undefined;
    if (!['category', 'destination'].includes(key) || !value || value === '미분류' || isKnownCategory(value)) return value;
    if (!labels.has(value)) labels.set(value, '분류 ' + (labels.size + 1));
    return labels.get(value);
  }, 2);
}

function execute(db, command, args) {
  if (['goal-list', 'goal-history', 'goal-progress', 'goal-summary', 'budget-list', 'budget-history', 'budget-summary', 'recurring-list', 'recurring-history',
    'recurring-summary', 'recurring-recommendations', 'recurring-dismissed'].includes(command)) return budgetQuery(db, command, args);
  const action = notificationAction(command);
  if (notificationDecisions.commands.has(action)) {
    return notificationDecisions.run(db, action, input(action === 'decisions' || action === 'decision-history'));
  }
  if (command === 'notification-reconcile') return require('../lib/ledger/notifications/reconcile').output(db, args[0]);
  if (notificationQueries.has(command)) return provisional.output(db, args[0], command);
  if (inputs.has(command)) {
    if (args.length) throw new Error('등록 정보는 표준입력으로만 받아.');
    const data = input();
    return db.transaction(() => inputs.get(command)(db, data)).immediate();
  }
  if (command === 'refresh' || command === 'refresh-report') {
    if (!/^[1-9]\d*$/.test(args[0]) || !(args.length === 1 || (command === 'refresh' && args.length === 3))) {
      throw new TypeError();
    }
    const { refresh, diagnostics } = require('../lib/ledger/refresh');
    const id = Number(args[0]);
    if (!Number.isSafeInteger(id)) throw new TypeError();
    const result = command === 'refresh' ? refresh(db, id, args[1], args[2]) : diagnostics(db, id);
    if (!result) throw new Error('해당 파일의 갱신 이력이 없어.');
    return require('../lib/ledger/notifications/reconcile').maskSheets(result);
  }
  switch (command) {
    case 'notification-token-create': return credentials.create(db);
    case 'notification-token-list': return credentials.list(db);
    case 'notification-token-revoke': return credentials.revoke(db, args[0]);
    case 'notification-summary': return summary(db);
    case 'notification-cleanup': return cleanup(db);
    case 'notification-import':
      if (process.stdin.isTTY) throw new TypeError();
      return importLines(db, require('node:fs').readFileSync(0), args[0] === '--dry-run');
    case 'account-inclusion': return db.prepare('SELECT id, name, included FROM ledger_accounts ORDER BY id').all();
    case 'account-exclude': return setIncluded(db, args[0], false);
    case 'account-include': return setIncluded(db, args[0], true);
    case 'snapshot-absent': return snapshotLinks.confirmAbsence(db, ...args);
    case 'snapshot-absences': return snapshotLinks.absences(db);
    case 'snapshot-unconfirm': return snapshotLinks.revokeAbsence(db, ...args);
    case 'snapshot-links': return snapshotLinks.list(db);
    case 'snapshot-unlink': return snapshotLinks.remove(db, args[0]);
    case 'excluded': {
      const rows = classifyMonth(db, args[0]).rows.filter(r => r.classification === 'excluded'
        || r.reason === 'excluded_counterparty');
      return { excluded: rows.filter(r => r.classification === 'excluded').length,
        counterparties: rows.filter(r => r.reason === 'excluded_counterparty').length,
        rows: rows.map(r => ({ account_id: r.primary.account_id, reason: r.reason, status: r.status,
          primary: reference(r), counterpart: r.counterpart, related: r.related,
          counterparty_account_id: r.counterparty_account_id })) };
    }
    case 'managed-list': return managed.assets(db);
    case 'managed-links': return balances.links(db, ...args);
    case 'managed-history': return balances.history(db, ...args);
    case 'managed-months': return balances.monthly(db, ...args);
    case 'managed-checks': return balances.checks(db, ...args);
    case 'asset-combined': return balances.combined(db, ...args);
    case 'asset-combined-trend': return balances.combinedTrend(db, ...args);
    case 'asset-extract': return assets.extract(db, args[0], args[1]);
    case 'asset-history': return assets.history(db);
    case 'asset-issues': return assets.history(db).filter(r => r.status !== 'ready');
    case 'asset-detail': return assets.detail(db, ...args);
    case 'asset-latest': return assets.latest(db);
    case 'asset-trend': return assets.trend(db);
    case 'asset-investments': {
      const { items, ...summary } = assets.detail(db, ...args);
      return { ...summary, items: items.filter(i => i.side === 'investment') };
    }
    case 'mail-status': return db.prepare('SELECT * FROM ledger_mail_scans ORDER BY account_id, source').all();
    case 'mail-history': return history(db);
    case 'mail-retry': return retry(db, ...args);
    case 'economic-type': return setEconomicType(db, ...args);
    case 'transaction': {
      if (args.length) throw new Error('거래 참조는 표준입력으로만 받아.');
      const { month, target, routes } = input();
      return review.detail(classifyMonth(db, month, routes), target);
    }
    case 'decision-history': return decisions.history(db, args[0]);
    case 'spending-combined':
    case 'spending-combined-detail':
    case 'spending-combined-review':
    case 'decisions':
    case 'review':
    case 'classify':
    case 'stats':
    case 'payments': {
      const [month, option] = args;
      if (args.length > 2 || (option !== undefined && option !== '--routes-stdin')) throw new Error('월과 경로 입력 옵션을 확인해 줘.');
      if (command.startsWith('spending-combined')) {
        return require('../lib/ledger/notifications/combined-spending').output(db, month, command,
          { routes: option ? input() : [] });
      }
      const result = classifyMonth(db, month, option ? input() : []);
      if (command === 'decisions') return result.decisions || [];
      if (command === 'review') return review.inbox(result);
      if (command === 'payments') return require('../lib/ledger/payments').diagnostics(result);
      return command === 'stats' ? statistics(result) : result;
    }
    case 'account': return addAccount(db, ...args);
    case 'alias': return addAlias(db, ...args);
    case 'unmapped': return unmapped(db);
    case 'accounts': return {
      accounts: db.prepare('SELECT * FROM ledger_accounts ORDER BY id').all(),
      aliases: db.prepare('SELECT * FROM ledger_account_aliases ORDER BY source, alias').all(),
    };
    case 'imports': return db.prepare('SELECT * FROM ledger_imports ORDER BY id').all();
    case 'sources': return sources(db, ...args);
    case 'select':
    case 'replace': return selectMonth(db, command === 'replace', ...args);
    case 'compare': return db.transaction(() => compare(db, candidate(db, ...args)))();
    case 'report':
    case 'summary': {
      const result = report(db, ...args);
      return command === 'summary' ? result.counts : result;
    }
    default: throw new Error('명령은 docs/ledger-design.md를 확인해 줘.');
  }
}

function main([command, ...args]) {
  if (command?.startsWith('notification-')) {
    const valid = (notificationQueries.has(command) || command === 'notification-token-revoke') ? args.length === 1
      : !args.length || (command === 'notification-import' && args.length === 1 && args[0] === '--dry-run');
    if (!valid) throw new TypeError();
  }
  const write = notificationDecisions.writes.has(notificationAction(command))
    || ['notification-token-create', 'notification-token-revoke', 'notification-cleanup'].includes(command)
    || (command === 'notification-import' && !args.length)
    || inputs.has(command) || ['refresh', 'account', 'alias', 'select', 'replace', 'economic-type', 'mail-retry',
    'asset-extract', 'account-exclude', 'account-include', 'snapshot-unlink', 'snapshot-absent', 'snapshot-unconfirm'].includes(command);
  const db = new Database(resolveRuntimePaths().dbPath, { fileMustExist: true, readonly: !write });
  try {
    if (write) runDatabaseMigrations(db);
    return execute(db, command, args);
  } finally {
    db.close();
  }
}

try {
  const result = main(process.argv.slice(2));
  console.log(/^(budget|recurring|goal)-/.test(process.argv[2]) ? budgetOutput(result) : JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.code || error instanceof TypeError ? 'DB 스키마와 입력값을 확인해 줘.' : error.message);
  process.exitCode = 1;
}
