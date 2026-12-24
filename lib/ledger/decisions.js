'use strict';

const { key, capture } = require('./decision-identity');

function history(db, month) {
  return db.prepare('SELECT * FROM ledger_decisions WHERE month=? ORDER BY id, revision').all(month)
    .map(r => ({ ...r, target: JSON.parse(r.target), partner: JSON.parse(r.partner) }));
}

function current(db, month) {
  const latest = new Map();
  for (const event of history(db, month)) {
    const previous = latest.get(event.id);
    latest.set(event.id, { ...event, created_at: previous?.created_at ?? event.recorded_at,
      previous: previous ? { revision: previous.revision, classification: previous.classification,
        kind: previous.kind, category: previous.category, note: previous.note } : null });
  }
  return [...latest.values()].filter(r => r.action !== 'cancel');
}

function append(db, event) {
  db.prepare(`INSERT INTO ledger_decisions
    (id,revision,month,action,kind,target,partner,classification,category,note)
    VALUES (@id,@revision,@month,@action,@kind,@target,@partner,@classification,@category,@note)`)
    .run({ ...event, target: JSON.stringify(event.target), partner: event.partner && JSON.stringify(event.partner) });
}

function cancel(db, { id }) {
  const last = db.prepare('SELECT * FROM ledger_decisions WHERE id=? ORDER BY revision DESC LIMIT 1').get(id);
  if (!last) throw new Error('판정 ID를 확인해 줘.');
  if (last.action !== 'cancel') append(db, { ...last, revision: last.revision + 1, action: 'cancel',
    target: JSON.parse(last.target), partner: JSON.parse(last.partner) });
  return { id, status: 'cancelled' };
}

function validate(value, amount) {
  const signs = { income: 1, refund: 1, expense: -1, savings: -1, transfer: 0, charge: 0, points: 0, excluded: 0 };
  if (!Object.hasOwn(signs, value) || (!amount && value !== 'excluded')
      || (signs[value] && Math.sign(amount) !== signs[value])) throw new Error('분류와 금액 부호를 확인해 줘.');
}

function won(p) {
  return p.currency === 'KRW' || (p.source === 'toss' && p.currency === null);
}

function save(db, kind, data, read) {
  const { month, id, category = null, note = null, routes = [] } = data;
  const load = () => read(db, month, routes);
  const period = load();
  function find(ref) {
    const row = ref && period.rows.find(r => key(r.primary) === key(ref));
    if (!row) throw new Error('같은 달의 현재 정본 주거래 참조를 확인해 줘.');
    return row;
  }
  const target = find(data.target);
  const partner = kind === 'link' ? find(data.partner) : null;
  const classification = partner ? 'expense' : data.classification;
  if (typeof classification !== 'string' || (note !== null && typeof note !== 'string')
      || (category !== null && (classification !== 'expense' || typeof category !== 'string' || !category.trim()))) {
    throw new Error('판정 값과 소비 카테고리, 메모를 확인해 줘.');
  }
  validate(classification, target.primary.amount);
  if (partner && data.classification !== undefined && data.classification !== 'expense') {
    throw new Error('동일 결제 연결은 지출만 지원해.');
  }
  if (partner && (target.payment?.role !== 'auxiliary' || partner.payment?.role === 'auxiliary'
      || target.primary.amount !== partner.primary.amount || !won(target.primary) || !won(partner.primary)
      || !partner.primary.account_id || partner.status === 'review' || partner.economic_type !== 'money')) {
    throw new Error('간편결제와 동일 금액의 원화 출금 계좌를 확인해 줘.');
  }
  const active = period.decisions || [];
  const prior = active.find(d => d.id === id);
  if (id !== undefined && (!prior || key(prior.current_target || prior.target.ref) !== key(target.primary))) {
    throw new Error('기존 판정의 대상과 ID를 확인해 줘.');
  }
  const keys = new Set([target, partner].filter(Boolean).map(r => key(r.primary)));
  for (const d of active) {
    const left = d.current_target || d.target.ref;
    const right = d.current_partner || d.partner?.ref;
    if (key(left) === key(target.primary) && d.kind === kind && d.classification === classification
        && d.category === category && d.note === note && (!partner || key(right) === key(partner.primary))
        && (id === undefined || id === d.id)) return d;
    if (d.id !== id && (keys.has(key(left)) || (right && keys.has(key(right))))) {
      throw new Error('이미 판정에 사용한 거래야. 판정 ID로 변경하거나 해제해 줘.');
    }
  }
  const decision = { id: prior?.id ?? db.prepare('SELECT coalesce(max(id),0)+1 FROM ledger_decisions').pluck().get(),
    revision: (prior?.revision ?? 0) + 1, action: prior ? 'change' : 'create', month, kind,
    target: capture(db, target), partner: partner && capture(db, partner), classification, category, note };
  append(db, decision);
  return load().decisions.find(d => d.id === decision.id);
}

module.exports = { history, current, cancel, save };
