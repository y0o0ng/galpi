'use strict';

// 구분자가 있는 결제 경로만 제거한다. 단독 PG명과 상호 내부의 괄호는 보존한다.
function normalizeMerchant(raw) {
  return raw?.normalize('NFKC').trim().replace(/\s+/gu, ' ')
    .replace(/(?<=\S)(?:\s*_\s*(?:KCP|KICC|TOSS|토스 원클릭결제|네이버페이|토스페이))+$/i, '') ?? null;
}

const rules = [
  ['식비', /롯데리아|맥도날드|버거킹|맘스터치|서브웨이|써브웨이|모스버거|(?<![a-z])KFC(?![a-z])/i],
  ['배달', /쿠팡이츠|배달의민족|요기요|배민원/],
  ['카페', /스타벅스|이디야|메가(?:MGC)?커피|컴포즈커피|빽다방|투썸플레이스|폴바셋|할리스커피/i],
  ['편의점', /세븐일레븐|이마트24|씨유편의점|(?<![a-z0-9])GS25(?![a-z0-9])/i],
  ['교통', /한국철도공사|코레일승차권|에스알승차권|^SRT(?:승차권)?$|카카오T택시|(?:개인|법인)택시|^(?:택시|대중교통|시내버스|지하철)(?:요금|결제)?$/i],
  ['생활용품', /아성다이소|다이소/],
  ['구독', /넷플릭스|스포티파이|유튜브프리미엄|애플뮤직|^(?:Netflix|Spotify|YouTubePremium|ChatGPT(?:Plus|Pro)?|AppleMusic)$/i],
  ['공과금', /한국전력|전기요금|도시가스요금|수도요금/],
  ['의료', /(?:병원|약국|의원)$/],
  ['문화·여가', /롯데시네마|메가박스|(?<![a-z])CGV(?![a-z])/i],
  ['도서', /교보문고|영풍문고/],
];

function recommend(merchant) {
  if (!merchant) return null;
  const name = merchant.replace(/\s+/gu, '');
  if (/코레일유통/.test(name)) return null;
  const matches = rules.filter(([, rule]) => rule.test(name)).map(([label]) => label);
  if (/(?:^|[\s(])CU(?=$|[\s)]|[가-힣0-9]+점$)/i.test(merchant)) matches.push('편의점');
  const unique = new Set(matches);
  return unique.size === 1 ? matches[0] : null;
}

function isKnownCategory(label) {
  return rules.some(([name]) => name === label);
}

module.exports = { normalizeMerchant, recommend, isKnownCategory };
