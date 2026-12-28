'use strict';

const lifetime = 30 * 24 * 60 * 60 * 1000;
const sensitive = /인증|비밀번호|비번|보안(?:코드|번호|카드|문자)|승인(?:번호|요청)|확인(?:코드|번호)|일회용|로그인|본인확인|접속요청|기기등록|otp|verification|passcode|password|securitycode|onetimecode|logincode|signincode/i;
const promotion = /(?:소비|황금|실버)복권|광고|홍보|지출카테고리|(?:환급|입금).{0,60}예정|환급.{0,40}입금될/;
const market = /(?:주가|주식|환율|시세).{0,30}(?:변동|상승|하락|급등|급락|올랐|내렸|떨어졌|[+-]\d)/;
const dollarQuote = /미국달러[\d,]+(?:\.\d+)?원[/·・]?어제보다[\d,]+(?:\.\d+)?원(?:올랐|내렸|떨어졌)/;
const notCompleted = /예정|실패|거절|요청|예상|미완료|완료하면|결제하면|결제해보세요/;
const uncertain = /완료시|가능|이벤트|혜택|받으세요|해보세요|할까요|이상결제|결제시|충전시|충전하면|받을수|받아보|한도/;
const paymentTitle = /^(?:\d[\d,]*원)?(?:토스)?(?:원클릭|체크카드|외화)?결제완료[.!]?$/;
const amountAction = /\d원(?:이|을)?(?:결제|입금|출금|충전|캐시백|환불|환급|승인)/;
const actionAmount = /(?:결제|입금|출금|충전|캐시백|환불|환급)[:：]?\d[\d,]*원/;
const completed = /환전완료|(?:결제|입금|출금|충전|환불|캐시백)(?:완료|됐|되었|했|취소)|원클릭결제|교통비캐시백|환급금입금|체크카드결제|간편결제충전/;

function compact(value = '') {
  return value.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '');
}

function policy({ title, subtitle, body }) {
  const headline = compact(title);
  const details = compact(subtitle) + compact(body);
  const text = headline + details;
  if (sensitive.test(text) || promotion.test(text)) return 'discarded';

  // 거래 제목에 부가된 시세 설명과 독립적인 가격 알림을 구분한다.
  const transactionTitle = /(?:결제|환전|입금|출금)완료|\d원(?:입금|출금)/.test(headline);
  if (!transactionTitle && (market.test(text) || dollarQuote.test(text))) return 'discarded';
  if (notCompleted.test(text)) return 'temporary';
  // 확정된 결제 제목만 본문의 포인트 적립 가능 등 부가 안내보다 우선한다.
  if (paymentTitle.test(headline)) return 'permanent';
  if (uncertain.test(headline) || uncertain.test(details)) return 'temporary';
  if (amountAction.test(text) || actionAmount.test(text) || completed.test(text)) return 'permanent';
  return 'temporary';
}

function cleanup(db, now = Date.now()) {
  return { removed: db.prepare('DELETE FROM ledger_notifications WHERE expires_at <= ?').run(now).changes };
}

function startCleanup(db) {
  function run() {
    try { cleanup(db); } catch { console.warn('LEDGER_NOTIFICATION_CLEANUP_FAILED'); }
  }
  run();
  setInterval(run, 3600000).unref();
}

module.exports = { policy, lifetime, cleanup, startCleanup };
