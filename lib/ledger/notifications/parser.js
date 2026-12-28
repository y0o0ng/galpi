'use strict';

const { policy } = require('./retention');

const version = 1;
const types = {
  결제: 'payment', 캐시백: 'cashback', 입금: 'deposit', 출금: 'withdrawal',
  충전: 'charge', 결제취소: 'cancellation', 환불: 'refund_candidate',
};
const reasons = {
  deposit: 'economic_meaning_unknown', withdrawal: 'economic_meaning_unknown',
  cancellation: 'original_transaction_unknown', refund_candidate: 'original_transaction_unknown',
  cashback: 'cashback_credit_unknown',
};

function won(value) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) return null;
  const amount = Number(value.replaceAll(',', ''));
  return Number.isSafeInteger(amount) ? amount : null;
}

function review(reason) {
  return { transactions: [], review_reasons: [reason] };
}

function transaction(type, amount, evidence, fields = {}) {
  const debit = ['payment', 'withdrawal', 'charge'].includes(type);
  return {
    role: type, type, amount: debit && amount !== 0 ? -amount : amount, currency: 'KRW',
    merchant_raw: null, counterparty: null, institution: null, payment_method: null,
    payment_route: null, displayed_balance: null, consumption: type === 'charge' ? false : null,
    income: null, cashback_credited: null, evidence: [evidence],
    review_reasons: reasons[type] ? [reasons[type]] : [], ...fields,
  };
}

function accountFlow(type, amount, body) {
  const sides = body.split('→').map(s => s.trim());
  const mine = /^내\s*토스뱅크\s*통장$/;
  const incoming = type === 'deposit';
  const [own, other] = incoming ? sides.reverse() : sides;
  if (sides.length !== 2 || !mine.test(own) || !other || mine.test(other)) return review('direction_unknown');
  let evidence = 'account_arrow';
  if (!incoming && /^(네이버페이|카카오페이|토스페이|페이코)\s*(?:머니\s*)?충전$/.test(other)) {
    type = 'charge';
    evidence = 'wallet_charge';
  } else if (incoming && /^(?:K-패스|교통비)\s*환급금\s*입금$/i.test(other)) {
    type = 'refund_candidate';
    evidence = 'transport_refund';
  }
  return { transactions: [transaction(type, amount, evidence, {
    institution: '토스뱅크', counterparty: other,
  })], review_reasons: [] };
}

function isOffer(value) {
  const text = value.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '');
  return /한도|혜택|이벤트|참여|응모|신청|받아보|받으세요|받을수|가능/.test(text)
    || /조건충족|조건부|(?:결제|사용|이용|충전|달성|구매|충족)(?:시(?!간)|하면|하시면)|하면(?:적립|지급)/.test(text)
    || /(?:추후|향후|다음달|다음주|내일|나중에).{0,30}(?:지급|적립|드려)|(?:지급|적립)(?:될|해드릴|할수)/.test(text);
}

function parse({ app, title, subtitle = '', body }) {
  if (app !== '토스') return review('unsupported_format');
  if (policy({ title, subtitle, body }) === 'discarded') return review('discarded');
  const text = [title, subtitle, body].join('\n');
  if (/예정|실패|거절|미완료|예상|(?:결제|충전|취소|입금|출금|캐시백|환불)\s*(?:요청|가능|하면|시점|유도|하세요)/.test(text)) {
    return review('uncertain_status');
  }
  if (/\d\s+\d/.test(title)) return review('invalid_amount');
  const headline = title.trim().replace(/\s+/gu, '');
  const match = /^([\d,]+)원(결제취소|결제|캐시백|입금|출금|충전|환불)(?:완료)?[.!]?$/.exec(headline);
  const reversed = /^(결제취소|환불|충전)(?:완료)?[:：]?([\d,]+)원[.!]?$/.exec(headline);
  const card = /^\s*([\d,]+)\s*원\s*결제\s*\|\s*([\s\S]+?)\s+잔액\s*([\d,]+)\s*원\s*\(\s*(토스뱅크\s*체크카드)\s*\)\s*$/.exec(body);
  const action = /결제|입금|출금|충전|환불|캐시백/;
  if (!match && !reversed && (!card || (title.trim() && title.trim() !== '체크카드 결제'))) {
    if (/USD|EUR|JPY|달러|[$€¥]/i.test(title)) return review('unsupported_currency');
    if ((headline.match(/[\d,]+원/g) || []).length > 1) return review('amount_conflict');
    if (/^[+-]?[\d.,]+원(?:결제|캐시백|입금|출금|충전|환불)/.test(headline)
        && !/^\d[\d,]*원/.test(headline)) return review('invalid_amount');
    if (/이체|송금/.test(title)) return review('direction_unknown');
    return review(action.test(title) && !/\d원/.test(headline) ? 'invalid_amount' : 'unsupported_format');
  }
  const type = types[match?.[2] ?? reversed?.[1] ?? '결제'];
  const amount = won(match?.[1] ?? reversed?.[2] ?? card[1]);
  if (amount === null) return review('invalid_amount');

  // 제목 이외의 거래 금액은 체크카드 본문의 결제 위치에서만 허용한다.
  const extra = subtitle + '\n' + (card ? body.slice(body.indexOf('|') + 1) : body);
  // 다음 줄의 포인트 안내 금액을 앞줄의 '원클릭결제'와 이어 읽지 않는다.
  const amountFirst = /\d\s*원\s*(?:결제|출금|입금|충전|캐시백|환불)/;
  const actionFirst = /(?:결제|출금|입금|충전|환불)(?:\s*금액)?\s*[:：]?\s*[\d,]+\s*원/;
  if (extra.split(/\r?\n/).some(line => amountFirst.test(line) || actionFirst.test(line))) {
    return review('amount_conflict');
  }
  if (!card && /결제\s*\|/.test(body) && /잔액/.test(body)) return review('invalid_amount');
  if (type === 'payment' && /결제\s*취소|환불/.test(extra)) return review('direction_unknown');
  if (card) {
    const paid = won(card[1]);
    const balance = won(card[3]);
    if (paid === null || balance === null) return review('invalid_amount');
    if (type !== 'cashback' && (type !== 'payment' || amount !== paid)) return review('amount_conflict');
    const shared = { institution: '토스뱅크', payment_method: '토스뱅크 체크카드', displayed_balance: balance };
    const transactions = [transaction('payment', paid, 'card_body', { ...shared, merchant_raw: card[2] })];
    if (type === 'cashback') transactions.push(transaction(type, amount, 'cashback_title', shared));
    return { transactions, review_reasons: [] };
  }
  if (type === 'deposit' || type === 'withdrawal') return accountFlow(type, amount, body);
  // 카드 명세와 입출금 화살표를 먼저 확인해 가맹점·상대방 이름을 안내로 오인하지 않는다.
  // 완료 제목이 없으면 금액과 동작만으로 혜택 안내를 거래로 확정하지 않는다.
  if (!headline.includes('완료') && (isOffer(subtitle) || isOffer(body))) return review('uncertain_status');
  const firstLine = body.trim().split(/\r?\n/, 1)[0];
  const oneClick = /^토스뱅크\s*[・·]\s*(.+?)\s*_\s*토스\s*원클릭결제\s*$/u.exec(firstLine);
  if (type === 'payment' && oneClick) {
    return { transactions: [transaction(type, amount, 'one_click', {
      institution: '토스뱅크', payment_route: '토스 원클릭결제', merchant_raw: oneClick[1],
    })], review_reasons: [] };
  }
  if (type === 'cashback' && /결제|잔액/.test(body)) return review('invalid_amount');
  const method = /\(\s*토스뱅크\s*체크카드\s*\)/.test(body);
  const fields = method ? { institution: '토스뱅크', payment_method: '토스뱅크 체크카드' } : {};
  return { transactions: [transaction(type, amount, 'amount_title', fields)], review_reasons: [] };
}

module.exports = { parse, version };
