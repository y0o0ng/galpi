'use strict';

const lifetime = 30 * 24 * 60 * 60 * 1000;
const sensitive = /인증|비밀번호|비번|보안(?:코드|번호|카드|문자)|승인(?:번호|요청)|확인(?:코드|번호)|일회용|로그인|본인확인|접속요청|기기등록|otp|verification|passcode|password|securitycode|onetimecode|logincode|signincode/i;
const promotion = /(?:소비|황금|실버)복권|광고|홍보|지출카테고리|(?:환급|입금).{0,60}예정|환급.{0,40}입금될/;
const market = /(?:주가|주식|환율|시세).{0,30}(변동|상승|하락|급등|급락|올랐|내렸|[+-]\d)/;
const uncertain = /예정|실패|거절|가능|이벤트|혜택|받으세요|해보세요|할까요|요청|이상결제|결제시|충전시|결제하면|충전하면|받을수|받아보|한도|예상/;
const amountAction = /\d원(?:이|을)?(?:결제|입금|출금|충전|캐시백|환불|환급|승인)/;
const actionAmount = /(?:결제|입금|출금|충전|캐시백|환불|환급)[:：]?\d[\d,]*원/;
const completed = /(?:결제|입금|출금|충전|환불|캐시백)(?:완료|됐|되었|했|취소)|원클릭결제|교통비캐시백|환급금입금|체크카드결제|간편결제충전/;

function policy({ title, subtitle, body }) {
  const text = [title, subtitle, body].join(' ').normalize('NFKC').replace(/[\s\p{Cf}]/gu, '');
  if (sensitive.test(text) || promotion.test(text) || market.test(text)) return 'discarded';
  if (uncertain.test(text)) return 'temporary';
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
