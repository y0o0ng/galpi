'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrations } = require('../lib/database-migrations');
const { saveImport } = require('../lib/ledger/store');
const { refresh, diagnostics } = require('../lib/ledger/refresh');
const { selectMonth, compare, candidate, sources } = require('../lib/ledger/months');
const { addAccount, addAlias } = require('../lib/ledger/accounts');
const { report } = require('../lib/ledger/match');
const { classifyMonth } = require('../lib/ledger/classify');
const { statistics } = require('../lib/ledger/statistics');
const { spending } = require('../lib/ledger/notifications/combined-spending');
const { collect } = require('../lib/ledger/notifications/store');
const { reference } = require('../lib/ledger/relations');
const { save } = require('../lib/ledger/decisions');
const recurring = require('../lib/ledger/recurring-expenses');
const payments = require('../lib/ledger/recurring-payments');
const budget = require('../lib/ledger/budget-summary');
const managed = require('../lib/ledger/managed-assets');
const goals = require('../lib/ledger/goals');

const jan = '2032-01', dec = '2031-12', at = '2032-01-10T12:00:00';
const now = Date.parse('2032-01-20T00:00:00.123+09:00');
const annual = ['2031-01-11','2032-01-10'];
const first = [at,-1200], second = [at + '.1',-300], past = ['2031-12-31T23:59:59',-500];
function fixture(t, version = 65, path = ':memory:') {
  const db = new Database(path);
  for (const m of migrations.filter(m => m.version >= 50 && m.version <= version)) m.up(db);
  t.after(() => {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    db.close();
  });
  const account_id = addAccount(db, 'account', 'A').id;
  for (const src of ['banksalad', 'toss']) addAlias(db, src, 'A', 'account', account_id);
  let seq = 0;
  function file(entries, dates = annual, source = 'toss', account = 'A') {
    const rows = entries.map(([occurred_kst, amount, description = '가상점', extra], i) => ({
      occurred_kst, amount, description, balance: 0, sheet: '비공개', number: i + 1, raw: '[]',
      kind: 'transaction', ...source === 'toss' ? { transaction_type: '체크카드결제' } :
        { transaction_type: '지출', currency: 'KRW', payment_method: account }, ...extra,
    }));
    return saveImport(db, { source, account: source === 'toss' ? account : null,
      rows, digest: String(++seq).padStart(64, '0'), start: dates[0] ?? null, end: dates[1] ?? null }).id;
  }
  const stat = (month = jan) => statistics(classifyMonth(db, month)).total.net_expense;
  return { db, account_id, file, stat };
}

test('rolling year, same day, backfill, shorter older issue and replay preserve references', t => {
  const { db, file, stat } = fixture(t);
  const early = ['2031-01-11T08:00:00',-10];
  const a = file([early,first]);
  const res = refresh(db, a);
  assert.equal(res.periods.length, 13);
  assert.deepEqual(refresh(db,a), res);
  const b = file([second,past,first], ['2031-01-12','2032-01-11']);
  assert.deepEqual(refresh(db,b).counts, { added: 2, duplicate: 1, held: 0, retained: 1 });
  assert.equal(stat('2031-01'), 10);
  assert.equal(stat(dec), 500);
  assert.equal(stat(), 1500);
  const c = file([['2032-01-03T01:00:00',-15]], ['2032-01-01','2032-01-04']);
  assert.equal(refresh(db,c).counts.retained, 2);
  assert.equal(stat(), 1515);
  assert.equal(refresh(db,file([first,second])).counts.duplicate, 2);
  assert.deepEqual(refresh(db,a), res);
  assert.equal(stat(), 1515);
  assert.equal(report(db,jan).results.find(x => x.primary.amount === -1200).primary.import_id, a);
});

test('multiplicity grows only by surplus copies and never shrinks', t => {
  const { db, file, stat } = fixture(t);
  refresh(db,file([first,first]));
  const other = [at,-1200,'다른 가상점'];
  assert.equal(refresh(db,file([other,first,first,first])).counts.added, 2);
  assert.equal(stat(), 4800);
  assert.equal(refresh(db,file([first,first,other])).counts.retained, 1);
  assert.equal(stat(), 4800);
  assert.equal(refresh(db,file([first,first,first,other])).counts.added, 0);
});

test('only missing overlap rows compete by same time or amount and description across months', t => {
  const { db, file, stat } = fixture(t);
  refresh(db,file([first,past],['2031-12-20','2032-01-10']));
  const rows = [[at,-100,'변경'],['2032-01-01T00:00:01',-500],['2032-01-02',-100,'신규']];
  const r = refresh(db,file(rows));
  assert.deepEqual(r.counts,{ added: 1, duplicate: 0, held: 2, retained: 2 });
  assert.equal(r.periods.at(-1).held[0].originals.length,1);
  assert.equal(stat(),1300);
  assert.equal(stat(dec),500);
  assert.equal(refresh(db,file(rows)).counts.held,2);
  const out = refresh(db,file([['2032-01-04',-1200]],['2032-01-04','2032-01-04']));
  assert.equal(out.counts.added,1);
});

test('new year outside prior coverage admits a repeated payment after the end date', t => {
  const { db, file, stat } = fixture(t);
  refresh(db,file([past],['2031-12-01','2031-12-31']));
  const result = refresh(db,file([['2032-01-01',-500],first]));
  assert.deepEqual(result.counts, { added: 2, duplicate: 0, held: 0, retained: 1 });
  assert.equal(stat(),1700);
  assert.equal(stat(dec),500);
});

test('v64 manual choices, comparison and explicit replacement override only one month', t => {
  const { db, file, stat } = fixture(t,64);
  const a = file([first]);
  selectMonth(db,false,jan,a);
  const before = statistics(classifyMonth(db,jan));
  migrations.find(m => m.version === 65).up(db);
  assert.deepEqual(statistics(classifyMonth(db,jan)),before);
  assert.equal(refresh(db,a).counts.duplicate,1);
  assert.equal(stat(),1200);
  const b = file([past,second,first]);
  refresh(db,b);
  assert.equal(stat(),1500);
  assert.deepEqual(compare(db,candidate(db,jan,b)).changes,[]);
  selectMonth(db,true,jan,a);
  assert.equal(stat(),1200);
  assert.equal(refresh(db,b).periods.at(-1).active,0);
  assert.equal(stat(),1200);
  assert.equal(stat(dec),500);
});

test('independent accounts and asynchronous verified mail periods preserve matching and snapshots', t => {
  const { db, file, stat } = fixture(t);
  const bank = file([first],[],'banksalad');
  assert.throws(() => refresh(db,bank));
  db.prepare(`INSERT INTO ledger_mail_history(account_id,client_id,source,received_at,authenticated,
    import_id,period_start,period_end,period_source,status,reason)
    VALUES (1,1,'banksalad',0,1,?,?,?,'zip_and_member','review','not_single_full_month')`).run(bank,...annual);
  db.prepare("INSERT INTO ledger_asset_issues VALUES (?,?,'mail')").run(bank,at);
  refresh(db,bank);
  assert.equal(stat(),1200);
  refresh(db,file([first,second]));
  assert.equal(report(db,jan).counts.matched,1);
  const b = file([first,second],annual,'banksalad');
  refresh(db,b);
  assert.equal(report(db,jan).counts.matched,2);
  assert.equal(stat(),1500);
  addAlias(db,'toss','B','account',addAccount(db,'account','B').id);
  refresh(db,file([first],annual,'toss','B'));
  assert.equal(stat(),2700);
  assert.equal(db.prepare('SELECT import_id FROM ledger_asset_issues').pluck().get(),bank);
});

test('later month failure rolls back the entire file, then retry succeeds', t => {
  const { db, file, stat } = fixture(t);
  const id = file([first,past]);
  db.exec(`CREATE TRIGGER reject_jan BEFORE INSERT ON ledger_refreshes WHEN NEW.month='2032-01'
    BEGIN SELECT RAISE(ABORT,'test'); END`);
  assert.throws(() => refresh(db,id),/test/);
  assert.equal(diagnostics(db,id),null);
  assert.deepEqual(sources(db,dec),[]);
  db.exec('DROP TRIGGER reject_jan');
  refresh(db,id);
  assert.equal(stat(dec),500);
});

test('refresh time gates rows and coverage down to milliseconds even in cutoff projections', t => {
  const { db, file } = fixture(t);
  const a = file([first]);
  const b = file([first,second]);
  const future = file([past]);
  db.prepare('UPDATE ledger_imports SET imported_at=? WHERE id=?').run(Math.floor(now/1000)+1,future);
  refresh(db,a,undefined,undefined,now-1);
  refresh(db,b,undefined,undefined,now);
  const read = options => spending(db,jan,options).summary.net_expense;
  assert.equal(read({now:now-2}),0);
  assert.equal(read({now:now-1}),1200);
  assert.equal(read({now}),1500);
  assert.equal(read({now,cutoff:'2032-01-20T00:00:00'}),0);
  assert.equal(read({now:now+2000}),1500);
});

test('manual classifications, recurring ownership, budgets, goals and notification links survive overlap', t => {
  const { db, file } = fixture(t);
  const dates = ['2032-01-01','2032-01-20'];
  const a = file([first],dates);
  refresh(db,a,undefined,undefined,now-100);
  const target = reference(classifyMonth(db,jan).rows[0]);
  save(db,'classify',{month:jan,target,classification:'expense',category:'구독'},classifyMonth);
  const note = { app:'토스', event_id:'20320110120000-123456789', title:'1,200원 결제', subtitle:'',
    body:'1,200원 결제 | 가상점_KCP 잔액 0원(토스뱅크 체크카드)',notification_at:at+'+09:00',received_at:at+'+09:00' };
  collect(db,note,{now:now-50});
  recurring.write(db,'set',{month:jan,name:'가상',category:'구독',amount:1200,kind:'fixed',due_day:10},{now});
  const target_key = payments.summary(db,jan,{now}).payments[0].target_key;
  payments.write(db,'link',{month:jan,recurring_id:1,target_key},{now});
  const asset_id = managed.register(db,{name:'가상저축',mode:'transaction_tracked'}).id;
  managed.record(db,{asset_id,kind:'deposit',at:dec,amount:1000});
  managed.rule(db,{asset_id,field:'description',value:'가상납입',unique:true});
  goals.write(db,'set',{month:jan,name:'가상목표',asset_id,type:'managed_asset',target_amount:2000,deadline:jan},{now});
  const deposit = ['2032-01-11T00:00:00',-500,'가상납입',{transaction_type:'출금'}];
  const b = file([deposit,first,second],dates);
  refresh(db,b,undefined,undefined,now);
  const period = classifyMonth(db,jan);
  assert.equal(period.rows.find(r=>r.primary.amount===-1200).manual.category,'구독');
  const view = spending(db,jan,{now});
  assert.equal(view.summary.net_expense,1500);
  assert.equal(view.summary.duplicates_prevented.count,1);
  assert.equal(budget.summary(db,jan,{now}).net_expense,1500);
  assert.equal(payments.summary(db,jan,{now}).items[0].status,'paid');
  const goal = goals.summary(db,jan,{now}).items[0];
  assert.equal(goal.current_amount,1500);
  assert.equal(goal.plan.recommended_amount,1000);
  selectMonth(db,true,jan,b);
  assert.equal(payments.summary(db,jan,{now}).items[0].restored,true);
  assert.equal(classifyMonth(db,jan).rows.find(r=>r.primary.amount===-1200).manual.category,'구독');
  assert.equal(spending(db,jan,{now}).summary.net_expense,1500);
});

test('CLI replay and masked read-only diagnostics', t => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'refresh-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const name = path.join(dir,'galpi.db');
  const {db,file} = fixture(t,65,name);
  db.exec('CREATE TABLE schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  for (const m of migrations) db.prepare('INSERT INTO schema_version VALUES (?,?)').run(m.version,m.name);
  const id = file([first]);
  function cli(command) {
    const r = require('node:child_process').spawnSync(process.execPath,['scripts/ledger.js',command,String(id)],
      {encoding:'utf8',env:{...process.env,GALPI_DATA_DIR:dir,DOTENV_CONFIG_PATH:path.join(dir,'.env')}});
    assert.equal(r.status,0,r.stderr);
    assert.doesNotMatch(r.stdout,/비공개|가상점|description|account/);
    return JSON.parse(r.stdout);
  }
  const result = cli('refresh');
  assert.equal(result.counts.added,1);
  const bytes = fs.readFileSync(name);
  assert.deepEqual(cli('refresh-report'),result);
  assert.ok(bytes.equals(fs.readFileSync(name)));
  assert.deepEqual(cli('refresh'),result);
});

test('disjoint windows keep gaps visible and preserve manual notification links through replacement', t => {
  const { db, file } = fixture(t);
  const { reconcile } = require('../lib/ledger/notifications/reconcile');
  const { run } = require('../lib/ledger/notifications/decision-commands');
  const time = at + '+09:00';
  collect(db, { app: '토스', event_id: '20320110120000-123456789', title: '1,200원 결제',
    subtitle: '', body: '1,200원 결제 | 가상점_KCP 잔액 0원(토스뱅크 체크카드)',
    notification_at: time, received_at: time }, { now: now-100 });
  refresh(db, file([], ['2032-01-01','2032-01-03']), undefined, undefined, now-40);
  refresh(db, file([], ['2032-01-12','2032-01-19']), undefined, undefined, now-30);
  assert.equal(spending(db, jan, { now }).summary.provisional, 1200);
  const delayed = ['2032-01-10T11:59:48',-1200];
  const dates = ['2032-01-10','2032-01-10'];
  refresh(db, file([delayed],dates), undefined, undefined, now-20);
  const read = () => reconcile(db, jan, { now }).transactions[0];
  const item = read();
  assert.equal(item.reconciliation_status, 'suggested');
  run(db, 'approve', { transaction_id: item.transaction_id, target_key: item.candidates[0].target_key }, { now });
  const replacement = file([second,delayed], dates);
  refresh(db,replacement,undefined,undefined,now);
  assert.equal(read().confirmation_source,'manual');
  assert.equal(spending(db,jan,{now}).summary.net_expense,1500);
  selectMonth(db,true,jan,replacement);
  assert.equal(read().confirmation_source,'manual');
  assert.equal(spending(db,jan,{now}).summary.duplicates_prevented.count,1);
});

test('conflicting ranges and account scope collisions do not activate partial imports', t => {
  const { db, file, account_id } = fixture(t);
  const id = file([first]);
  assert.throws(() => refresh(db,id,annual[0],'2032-01-09'));
  refresh(db,id);
  addAlias(db,'toss','B','account',account_id);
  const other = file([first],annual,'toss','B');
  assert.throws(() => refresh(db,other),/토스 정본/);
  assert.equal(diagnostics(db,other),null);
  assert.throws(() => refresh(db,file([first],['2032-01-11','2032-01-20'])),/발급 기간/);
});

test('identical reissue with a new file ID leaves effective sources and goal availability intact', t => {
  const { db, file } = fixture(t);
  refresh(db,file([first]),undefined,undefined,now);
  const before = sources(db,jan);
  const changed = () => db.prepare('SELECT changed_at FROM ledger_goal_inputs').pluck().get();
  const marker = changed();
  const result = refresh(db,file([first]),undefined,undefined,now+1);
  assert.equal(result.counts.duplicate,1);
  assert.equal(changed(),marker);
  assert.deepEqual(sources(db,jan),before);
});

test('only the union of prior intervals, including endpoints, can hold incoming rows', t => {
  const { db, file, stat } = fixture(t);
  refresh(db, file([first], ['2032-01-08','2032-01-10']));
  refresh(db, file([], ['2032-01-15','2032-01-17']));
  const days = ['07','08','11','15','17','18'];
  const id = file(days.map(day => [jan + '-' + day, -1200]), ['2032-01-01','2032-01-20']);
  const result = refresh(db, id);
  const [period] = result.periods;
  assert.deepEqual(period.added.map(r => r.row_number), [1,3,6]);
  assert.deepEqual(period.held.map(r => r.row_number), [2,4,5]);
  assert.equal(stat(), 4800);
  assert.deepEqual(refresh(db, id), result);
});

test('Banksalad changes require the same raw payment method even for identical times', t => {
  const { db, file, account_id } = fixture(t);
  addAlias(db, 'banksalad', 'B', 'account', account_id);
  const dates = ['2032-01-01','2032-01-20'];
  refresh(db, file([first], dates, 'banksalad'));
  const rows = [[at,-900,'변경'], ['2032-01-12',-1200,'가상점']];
  const other = rows.map(row => [...row, { payment_method: 'B' }]);
  const result = refresh(db, file([...rows, ...other], dates, 'banksalad'));
  assert.deepEqual(result.periods[0].held.map(r => r.row_number), [1,2]);
  assert.deepEqual(result.periods[0].added.map(r => r.row_number), [3,4]);
});
