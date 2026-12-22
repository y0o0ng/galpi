# 갈피 가계부 Phase 1

기준 커밋은 `d2e1830f0fd3dae477f7b5f73fcaa4456f5cb07f`다. 발급 파일 한 개를 로컬에서 수동으로 가져온다. 자동 수집, UI, 자산 분석, 분류, 이체 판별, 발급 파일 간 거래 매칭은 하지 않는다.

## 실행

저장소 루트에서 Node 의존성이 설치된 상태로 실행한다. Python은 3.14에서 검증했다. 가상환경은 저장소 밖에 둔다.

```sh
python3 -m venv "$HOME/.venvs/galpi-ledger"
. "$HOME/.venvs/galpi-ledger/bin/activate"
python3 -m pip install -r lib/ledger/requirements.txt
mkdir -p -m 700 "$HOME/.config/galpi"
(umask 077 && touch "$HOME/.config/galpi/ledger.json")
chmod 600 "$HOME/.config/galpi/ledger.json"
```

로컬 편집기로 설정 파일에 JSON 객체를 작성한다. 키는 `toss`, `banksalad`이며 값은 각 발급 파일의 암호 문자열이다. 사용하는 출처만 있어도 된다. 암호를 셸에 직접 입력하지 않는다. 설정 파일과 발급 파일은 Git 작업 트리 밖에 보관한다. 설정 파일은 실제 경로가 이 프로젝트 밖이고 현재 사용자 소유인 일반 파일이어야 하며 그룹과 기타 사용자 권한이 없어야 한다.

`lib/runtime-paths.js`에 따라 `GALPI_DATA_DIR` 아래 `galpi.db`를 사용한다. 서버와 동일하게 기존 프로세스 환경변수가 실행 디렉터리의 `.env`보다 우선한다. 둘 다 미설정이면 프로젝트 루트를 사용한다. 서버가 기초 테이블을 초기화한 기존 DB가 필요하다. 대상 경로를 먼저 확인한다. v49 DB에는 공용 마이그레이션 v50이 적용되므로 이전 버전 서버로 다시 열 수 없다.

```sh
config="$HOME/.config/galpi/ledger.json"
npm run import:ledger -- toss "$HOME/Downloads/toss.xlsx" "$config"
npm run import:ledger -- banksalad "$HOME/Downloads/bank.zip" "$config"
# 이미 복호화된 XLSX는 설정 파일 생략
npm run import:ledger -- toss "$HOME/Downloads/plain.xlsx"
npm run import:ledger -- banksalad "$HOME/Downloads/bank.xlsx"
```

성공 시 가져오기 ID와 저장한 전체 행 수를 반환한다. 재등록은 성공 종료하며 `{"duplicate":true}`를 반환한다. 실패 시 종료 코드 1과 일반 오류만 표시한다. npm은 인자에 있는 파일 경로를 표시할 수 있으므로 민감한 이름을 피한다.

## 처리 경계

- `scripts/import-ledger.js`가 Python을 직접 실행한다. `lib/ledger/decrypt.py`가 Office 암호화 XLSX 또는 ZIP 안의 유일한 XLSX를 메모리로 읽는다. ZIP 멤버를 디스크에 풀지 않는다. 두 출처 모두 일반 XLSX도 받는다.
- `lib/ledger/read.py`가 복호화 직후의 XLSX 바이트로 SHA-256을 계산한다. `parse_rows.py`가 읽기 전용으로 파싱한다. 외부 링크를 따라가지 않고 수식을 실행하지 않는다. 암호와 파일 바이트는 DB나 로그에 남기지 않는다. Python과 Node 사이의 파싱 결과는 메모리 파이프로만 전달하며 최대 128 MiB다. 네트워크 호출은 없다.
- `lib/ledger/store.js`는 가져오기와 모든 행을 한 SQLite 트랜잭션으로 저장한다. 파싱 실패는 DB를 열기 전에 종료한다. 스키마 적용은 가져오기 트랜잭션과 독립적이다. DB와 백업에는 금융 데이터가 평문으로 남으므로 접근 권한을 제한한다.

## v50 데이터 계약

`ledger_imports`는 출처, 복호화 XLSX 해시, 계좌, 조회 시작일·종료일, 가져온 시각(Unix 초)을 보관한다. 유일성은 (source, xlsx_sha256)이다. 같은 XLSX의 암호화본과 평문은 같은 파일이다. XLSX를 다시 저장해 바이트가 바뀌면 별도 파일로 취급한다. 조회 기간은 명시된 메타데이터에서만 읽고 실제 거래 시각으로 채우지 않는다.

`ledger_source_rows`의 키는 (import_id, sheet, row_number)다. 행 번호는 빈 행도 세는 원본 1-based 번호다. 완전히 빈 행은 저장하지 않는다. raw_json은 셀 순서와 중간 빈 칸(null)을 유지하는 값 배열이다. 날짜·시각 객체는 문자열로 직렬화한다. 추가 열, 헤더와 앞부분 메타데이터도 보존한다. Excel 표시 서식, 스타일, XML 바이트 자체를 복제하지 않으므로 원본 파일은 따로 보관한다.

- 토스 `토스뱅크 거래내역`은 계좌번호·조회 계좌·발급 대상 계좌와 조회 기간이 필요하다. 거래 일시, 적요, 거래 유형, 거래 기관, 상대 계좌번호(거래표의 계좌번호도 허용), 거래 금액, 거래 후 잔액, 메모를 읽는다.
- 뱅크샐러드 `가계부 내역`은 날짜, 시간, 타입, 대분류, 소분류, 내용, 금액, 화폐, 결제수단, 메모를 읽는다. 모든 거래의 화폐가 정확히 `KRW`여야 한다. 한 행이라도 화폐가 누락되거나 다른 값이면 환산 없이 파일 전체를 거절한다. `뱅샐현황`이 있으면 모든 비어 있지 않은 행을 snapshot으로만 저장한다. 기간이 없으면 NULL이다.
- 열 이름의 공백과 열 순서는 무시한다. 헤더 이후 비어 있지 않은 각 행은 거래로 검증한다. 필수 열 누락·중복, 거래 0건, 날짜·유형·금액 누락, 잘못된 시각이나 숫자, 거래 필드의 수식·오류 셀은 전체 실패다.
- occurred_kst는 한국 현지 날짜 또는 날짜와 시각을 T로 연결한 문자열이다. 날짜만 있는 행에 자정을 더하지 않는다. 분·초 정밀도는 문자열이나 Excel 시간 표시 형식을 따른다. 금액·잔액은 부호를 유지하는 원 단위 정수다. 소수 금액과 JS 안전 정수 범위 초과 값은 거절한다. 환산이나 부호 보정은 하지 않는다. 잔액 없음은 NULL이고 실제 0은 0이다. 행 내용에는 유일성 제약이 없다.

## 검증

가상환경 활성화 후 `node --test --test-isolation=none test/ledger.test.js test/database-migrations.test.js`로 실행한다. Python 의존성이 없으면 CLI 테스트는 건너뛰므로 skipped 수를 확인한다. 가상 Office 암호화본·AES ZIP·평문, 재등록, 같은 내용의 두 행, 정밀도, 누락 잔액, 잘못된 키와 권한, 손상 파일, 소수 금액, 두 번째 거래 INSERT 실패를 검증한다. 두 출처의 복호화된 실제 XLSX 각 1개로 임시 DB 저장과 재등록 방지를 확인했다. 실제 발급 암호화본은 검증하지 않았다.

## Phase 2 — 계좌·월별 정본·거래 대조 (v51)

기준 커밋은 `4ae9e7b7322aba3329eeea2c7fefb8b25f49ae7f`다. v50의 발급 파일과 원본 행은 수정하거나 삭제하지 않는다. v51은 계좌, 별칭, 월별 선택만 저장한다. 매칭 결과는 조회 시 같은 DB 스냅샷에서 다시 계산한다. 정제 거래 ID, 사용자 보정, 이체·충전·환불 해석은 다루지 않는다.

### 계좌와 별칭

Phase 1과 같은 DB 경로를 사용한다. 기존 v50 DB라면 새 서버 기동, 가져오기 또는 첫 쓰기 명령에서 v51을 적용한다. 조회 명령은 DB를 읽기 전용으로 열므로 v50에서 바로 시작할 때는 먼저 `account`로 계좌를 등록한다. 아래 계좌·별칭·ID·기간은 가상 예시다. 실제 ID는 각 명령의 반환값과 `imports`, `accounts`로 확인한다. 명령 인자와 출력에는 금융 정보가 포함될 수 있으므로 로컬에서만 취급한다.

```sh
npm run ledger -- account account "생활비 통장"
npm run ledger -- account credit "신용카드 A"
npm run ledger -- imports
npm run ledger -- unmapped
npm run ledger -- alias toss "000-001" account 1
npm run ledger -- alias banksalad "생활비 계좌" account 1
npm run ledger -- alias banksalad "체크 A" debit 1 --confirm-debit
npm run ledger -- alias banksalad "신용 A" credit 2
npm run ledger -- accounts
```

- `ledger_accounts`의 종류는 account(계좌), credit(신용카드), debit(독립 체크카드), other(기타)다. `alias 출처 원문 결제수단종류 계좌ID`로 `ledger_account_aliases`에 등록한다. 출처와 원문 전체가 정확히 일치해야 한다. 자동 추론이나 기존 매핑 덮어쓰기는 없다.
- 토스는 발급 대상 계좌 문자열만 account에 연결한다. 상대 계좌번호는 쓰지 않는다. 뱅크샐러드는 결제수단을 사용하며 사용자가 지정한 종류와 같은 종류의 대상에만 연결한다. 예외로 체크카드는 `--confirm-debit`가 있을 때만 계좌에 귀속한다. 신용카드와 출금계좌는 분리한다.
- `unmapped`는 정본 선택 전에도 전체 발급 파일에서 미등록 원문별 행 수를 보여준다. 재발급본도 포함하므로 월별 거래 건수와 다르다. 빈 결제수단도 보류한다.

### 월별 선택과 재발급

```sh
npm run ledger -- select 2024-01 1
npm run ledger -- select 2024-02 1
npm run ledger -- select 2024-01 2 2024-01-01 2024-02-29
npm run ledger -- sources 2024-01
npm run ledger -- compare 2024-01 3 2024-01-01 2024-01-15
npm run ledger -- replace 2024-01 3 2024-01-01 2024-01-15
```

예시에서 토스 파일 1은 1월과 2월을 포함한다. 뱅크샐러드 파일 2와 3에는 조회 기간이 없다. `select|compare|replace YYYY-MM 가져오기ID [시작일 종료일]` 형식으로 입력한다.

- `ledger_month_sources`의 키는 KST 연월·출처·범위다. 토스 범위는 발급 대상 계좌 원문, 뱅크샐러드는 출처 전체다. 월과 조회 기간 양쪽에 들어오는 transaction 행만 사용한다. 날짜 양끝은 포함한다. 발급 기간이 있으면 변경할 수 없고, 없으면 매번 실제 조회 기간을 YYYY-MM-DD로 입력한다. 다른 달에 같은 파일이 선택돼 있으면 입력한 기간도 일치해야 한다. 거래 일시에서 기간을 추정하지 않는다.
- 같은 실제 계좌에 연결된 토스 범위는 한 달에 하나만 활성화할 수 있다. 부분 자료끼리도 같다. 별칭을 나중에 등록하면 해당 계좌의 모든 달을, 정본을 선택·교체하면 그 달을 검사한다. 충돌하면 해당 쓰기 전체를 롤백한다. 기존 충돌이 있는 달은 `sources`, `compare`, `summary`, `report` 모두 실패하며 다른 달은 조회할 수 있다.
- 해당 월과 겹치지 않는 기간은 거절한다. 달력의 첫날부터 마지막 날까지 포함하지 않으면 `partial: true`다. `select`는 빈 자리만 채운다. 이미 선택한 월은 `replace`로만 바뀐다. 전체 자료를 부분 자료로 바꿀 때도 명시적인 교체가 필요하다. 다른 달과 원본은 유지한다.
- `compare`는 저장하지 않는다. 같은 범위의 기존 정본과 후보 파일에서 파싱된 거래 필드 전체가 같은 행을 묶고 건수가 달라진 그룹을 보여준다. `delta`는 새 건수에서 이전 건수를 뺀 값이다. 음수는 누락, 양수는 추가다. 중복 행을 임의로 짝짓지 않고 `before`와 `after`에 양쪽 원본 참조를 모두 남긴다. 필드 변경은 누락과 추가로 보인다.

### 월별 결과

```sh
npm run ledger -- summary 2024-01
npm run ledger -- report 2024-01
```

`summary`의 matched는 연결된 쌍 수, unmatched는 연결되지 않은 원본 행 수, review는 그중 보류한 행 수다. 대상 원본 행 수는 `2 × matched + unmatched`다. `report`는 선택 내역과 집계, 개별 결과를 포함한다. 각 결과의 primary와 매칭 상대 counterpart는 출처·import_id·sheet·row_number로 추적한다.

1. 명시적으로 연결한 같은 계좌에서 부호를 포함한 금액이 같고 양쪽에 초가 있으면 KST 초까지 같은 후보를 찾는다. 양쪽 각 한 건인 경우에만 연결한다.
2. 남은 행은 분까지 같고 비어 있지 않은 거래명이 같을 때만 같은 방식으로 연결한다. 거래명은 앞뒤 공백 제거, 연속 공백 한 칸 처리와 소문자 변환만 한다. 날짜만 있는 행은 자동 연결하지 않는다. 초 단계 충돌은 분 단계로 넘기지 않는다.
3. 같은 계좌의 서로 다른 결제수단이 같은 단계의 중복 조건을 만족하면 보류한다. 이미 초 단계에서 연결한 행도 추가 결제수단의 중복 여부를 확인할 때 참조한다. 동일 출처의 반복 거래는 각각 유지한다.

| 상태 | 의미 |
| --- | --- |
| matched | 토스 금액·시각·잔액을 유지하고 뱅크샐러드 대분류·소분류·결제수단만 auxiliary에 둔다. 잔액 NULL은 그대로다. |
| toss_only | 계좌가 매핑된 미매칭 토스 거래는 매칭 충돌이 있어도 정본으로 유지한다. 충돌 사유는 match_review_reason에 별도로 남긴다. unmatched에는 포함하고 review에는 포함하지 않는다. |
| unverified | 해당 계좌와 날짜를 덮는 토스 정본이 없는 뱅크샐러드 거래다. 다른 금융기관도 포함한다. |
| review | 양쪽 출처의 미등록(unmapped), 뱅크샐러드의 초·분 충돌(second_collision, minute_collision), 복수 결제수단(multiple_methods), 토스 조회 기간 내 미대조(inside_toss_period)다. 확정 합산하지 않는다. |

### Phase 2 검증

Phase 1 가상환경을 활성화하고 다음 명령을 실행한다. 가상 데이터와 임시 DB만 사용한다.

```sh
node --test --test-isolation=none test/ledger-phase2.test.js test/ledger.test.js test/runtime-paths.test.js test/database-migrations.test.js
```

## Phase 3 — 거래의 의미와 월별 통계 (v52)

기준 커밋은 `b1b72f221ccfee324ded8b305ace8155f1645ab6`이다. Phase 2에서 선택한 정본과 계좌 매핑을 그대로 사용한다. 영구 저장하는 새 값은 `ledger_accounts.economic_type`뿐이다. 원본 행, 매칭, 거래별 분류와 관계를 덮어쓰거나 별도의 정제 거래 ID를 만들지 않는다.

### 실행

기존 갈피 DB의 경로와 환경변수 우선순위는 Phase 1과 같다. 서버 기동이나 가계부 쓰기 명령으로 v52를 적용한다. 조회 명령은 마이그레이션을 실행하지 않는다. 아래 ID는 예시이므로 먼저 accounts에서 실제 계좌와 종류를 확인한다.

```sh
npm run ledger -- accounts
npm run ledger -- economic-type 4 wallet
npm run ledger -- economic-type 5 points
npm run ledger -- classify 2026-02
npm run ledger -- stats 2026-02
```

기존 및 신규 account·credit의 초기값은 money, 독립 debit·other의 초기값은 unknown이다. 이름을 보고 추론하지 않는다. economic-type 명령은 money(금융계좌·신용), wallet(충전식 전자지갑), points(비현금성 포인트), unknown(미확인) 중 하나를 지정한다. 같은 실제 계좌의 별칭은 이 속성을 공유한다. 속성 변경은 과거 월을 다시 조회할 때도 적용된다. classify에는 거래명과 계좌 관련 필드가 포함되므로 로컬에서만 확인한다.

### 분류 입력과 근거

`lib/ledger/classify.js`는 읽기 전용 트랜잭션에서 요청 월까지 선택된 월별 보고서를 시간 순으로 읽는다. 이전 달은 환불 대조에만 사용하며 요청 월의 결과만 반환한다. 선택되지 않은 발급 파일과 미래 월은 읽지 않는다. 대조에 필요한 과거 월의 정본 충돌도 Phase 2와 같이 조회 실패로 처리한다.

- `status`는 Phase 2 대조 상태, `review_reason`과 `match_review_reason`은 해당 단계의 검토 사유다. `classification`과 `reason`은 Phase 3 판정과 근거다. `primary`는 금액·잔액·거래 시각을 포함한 원본이고 `counterpart`는 같은 거래의 다른 출처 참조다. 이체나 환불의 별개 거래는 `related`에 출처·가져오기 ID·시트·행 번호로 표시한다.
- matched는 토스 원본을 한 번만 계산한다. 뱅크샐러드 분류와 결제수단은 auxiliary에 유지하고 거래 유형(bank_type)은 counterpart가 가리키는 원본에서 읽는다. unverified는 뱅크샐러드 자체의 유형과 분류를 쓴다.
- review는 분류를 보류하고 확정 통계에서 제외한다. 매핑된 toss_only는 매칭 충돌이 있어도 판정한다. 보류 외 0원은 neutral, unknown의 비영 거래는 unclassified, points의 비영 거래는 points다.

### 판정 순서

1. 토스 양수 프로모션입금과 이자입금은 각각 income의 reward와 interest다. 뱅크샐러드의 상충 유형은 보존하되 이체나 환불로 뒤집지 않는다. 음수인 경우 보류한다.
2. 체크카드결제와 뱅크샐러드 수입·이체 또는 본인 이체 분류가 충돌하면 우선 unclassified(card_conflict)로 둔다. 뱅크샐러드 유형이 이체인 체크카드 거래는 초기 판정과 별개로 아래 연결 조건을 적용한다. 내계좌이체·저축 근거는 카드 쪽에만 있어도 된다. 연결이 확정되면 양쪽 모두 charge 또는 transfer로 바꾸고 출금 쪽에서 한 번만 집계한다. 상대가 없거나 후보가 충돌하면 카드 쪽은 card_conflict를 유지한다. 명확한 충돌이 없는 음수 체크카드결제는 expense다.
3. `lib/ledger/relations.js`는 양쪽 모두 뱅크샐러드 유형이 이체이고 적어도 한쪽 대분류 또는 소분류가 내계좌이체·저축인 거래를 대조한다. 서로 다른 실제 계좌, 절댓값 동일, 반대 부호, 같은 KST 초를 먼저 적용한다. 남은 거래에서 같은 분을 확인한다. 날짜만 있는 행은 연결하지 않는다. 각 단계에서 모든 후보를 먼저 찾고 상호 유일한 경우만 연결한다. 초 단위 충돌 당사자는 분 단계로 넘기지 않는다.
4. 입금 대상이 wallet이면 양쪽 모두 charge, 그 외에는 transfer다. 연결이 없으면 본인 이체 근거가 있는 이체 행만 transfer_estimated다. 일반 이체는 unclassified다. 본인 이체 분류와 다른 거래 유형이 충돌하면 확정하지 않는다.
5. 뱅크샐러드 양수 수입은 income, 음수 지출은 expense, 양수 지출은 refund다. 음수 수입이나 근거 없는 일반 입출금은 unclassified다. 부호만으로 수입이나 지출을 만들지 않는다.
6. 직접적인 환불 근거가 없는 양수 체크카드결제는 같은 계좌에서 반대 부호·동일 절댓값·동일한 비어 있지 않은 거래명의 이전 expense만 찾는다. 이름은 앞뒤 공백 제거, 연속 공백 정리, 소문자 변환만 한다. 공통 시간 정밀도에서 선후가 확실해야 하므로 같은 날짜에 시각이 없는 경우 연결하지 않는다. 직접 환불을 포함한 해당 월 후보 중 상호 유일한 쌍만 연결한다. 직접 환불은 상대가 없어도 refund다. 추론 후보가 모호하면 unclassified다. 이전 달에 이미 연결된 지출은 재사용하지 않는다.

### 통계 읽기

`lib/ledger/statistics.js`는 거래 발생 월에 따라 계산한다. `total`과 함께 `by_source.toss`(matched·toss_only), `by_source.unverified`(뱅크샐러드 미대조)의 기여분을 반환한다. 금액은 원본 그대로 두고 통계의 입출금 규모는 양수로 표시한다.

| 항목 | 기준 |
| --- | --- |
| income, gross_expense, refund | 수입, 환불 차감 전 지출, 실제 환불 발생액 |
| net_expense | gross_expense − refund. 환불이 많은 달에는 음수도 허용한다. |
| transfer, charge | 한 쌍의 출금 쪽에서만 한 번 집계한다. 두 행 모두 수입·지출에서 제외한다. |
| transfer_estimated, unclassified | 각각 건수(count), 입금(inflow), 출금(outflow)을 분리한다. |
| points_earned, points_used | 포인트 적립과 사용이다. 현금 합계에 포함하지 않는다. |
| neutral_count | 0원 거래 건수다. |
| review | Phase 2 보류 건수와 입출금 규모를 total 밖에 표시한다. 미분류와 중복 집계하지 않는다. |

### Phase 3 검증

Phase 1 Python 가상환경을 활성화한 뒤 가상 파일과 임시 DB로 실행한다.

```sh
node --test --test-isolation=none test/ledger-phase3.test.js test/ledger-phase2.test.js test/ledger.test.js test/runtime-paths.test.js test/database-migrations.test.js
```
