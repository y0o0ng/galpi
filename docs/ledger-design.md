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

## Phase 4 — 네이버 발급 메일 자동 수집 (v53)

기준 커밋은 `873266cf9a6a5064e63dd0c3046543ec25df86cb`다. 수집은 기존 Mail Workspace 읽기 클라이언트를 사용한다. 별도 로그인과 AI 분석은 필요 없다. Phase 7-4B의 자동 읽음에는 기존 쓰기 권한이 필요하다. 기본값은 꺼짐이다. 수동 가져오기와 Phase 2·3의 정본 교체, 대조, 분류 계약은 유지한다.

### 설정과 기동

1. 서버에 Node 의존성과 Phase 1 Python 의존성을 설치하고 서비스의 PATH에서 가상환경의 python3를 찾을 수 있게 한다. 기존 네이버 계정은 active 상태여야 한다. `node scripts/register-mail-account.js list`로 대상 DB의 ID를 로컬에서 확인한다. 예전 네이버 로그인 ID는 비교할 때만 @naver.com을 보완한다. 저장된 계정과 자격증명은 수정하지 않는다.
2. 저장소 밖의 기존 `~/.config/galpi/ledger.json`에 mail 객체를 추가한다. 대체 경로는 `LEDGER_MAIL_CONFIG`로 지정한다. 실행 사용자 소유의 일반 파일, 권한 600, 상위 디렉터리 700을 사용한다. 기존 toss와 banksalad 암호 문자열은 유지한다. 아래는 mail 객체를 포함한 **병합 예시**다. ID와 이름은 예시이며 이름은 발급 메일에서 '님' 앞까지다. 시작일은 KST 2026-12-22 00시부터다. 발급 조회 기간과 수집 시작일은 서로 다르다.

```json
{
  "mail": {
    "accountId": 1,
    "username": "예시사용자",
    "from": "2026-12-22"
  }
}
```

3. 서버의 `MAIL_CLIENT_ENABLED=true`와 `LEDGER_MAIL_ENABLED=true`가 모두 필요하다. 기존 MAIL_AGENT_ENABLED 값은 바꾸지 않는다. 설정을 준비한 후 서버를 재시작하면 즉시 한 번, 이후 15분 간격으로 실행한다. 계정·사용자명·시작일은 기동 시 읽고, 암호는 각 복호화 시 Python에서 다시 읽는다. 설정이 없거나 권한이 맞지 않으면 수집기를 시작하지 않는다. 실제 운영 적용 전에는 LEDGER_MAIL_ENABLED=false를 유지한다.

### 원문 식별과 수신 측 인증

- 계정 ID 하나만 지정해 `mailClient.search`로 발신자별 검색 페이지를 모두 읽는다. 내부 수신 시각 기준 시작일을 한 번 더 검사한다. 검색 결과는 후보일 뿐이며 `openSource(id, accountId)`가 기존 IMAP 위치와 원본 검증을 통과한 뒤 원문을 다시 파싱한다. 원문 조회는 IMAP EXAMINE·PEEK로 수행한다. 반영 후의 개별 읽음은 Phase 7-4B 절을 따른다.
- 토스는 `no.reply@mail.tossbank.com`, 제목 `[토스뱅크] 요청하신 거래내역 엑셀파일을 보내드립니다.`, 첨부 `토스뱅크_거래내역.xlsx`다.
- 뱅크샐러드는 `export-noreply@banksalad.com`, 제목 `사용자명님의 뱅크샐러드 엑셀 내보내기 데이터 (YYYY-MM-DD HH:mm:ss)`, 첨부 `사용자명님_YYYY-MM-DD~YYYY-MM-DD.zip`다. 두 위치의 이름은 설정과 같아야 한다. 원문 From·Subject·Message-ID가 각각 하나이고 인라인을 제외한 첨부가 하나인 경우만 처리한다.
- 2026-12-21의 두 실제 샘플에서 네이버의 단일 ARC 체인과 mx.naver.com의 수신 판정을 확인했다. mailauth의 ARC 전용 검증으로 본문과 서명, 봉인을 검증한다. 봉인과 메시지 서명은 모두 naver.com, arc-20180730, rsa-sha256이어야 한다. From·Subject·Message-ID 서명과 전체 본문 보호를 요구한다. 서명된 ARC-Authentication-Results에서 해당 발신 도메인의 DMARC pass와 DKIM pass(header.i)를 모두 확인한다. 임의 Authentication-Results 문자열은 인정하지 않는다. DNS 조회는 `arc-20180730._domainkey.naver.com` TXT로 제한한다. 키 교체·다중 체인 등 미확인 형식은 자동 승인하지 않는다.
- 기존 메일 에이전트와 Workspace의 분류·일정 추출은 해당 발급 메일을 모델 호출 전에 제외한다. 수집이 꺼져 있어도 적용한다. 수집 계정과 첨부 검증 여부에 관계없이 네이버 발급 발신자와 제목 형식으로 분석에서 제외한다. 일반 안내 메일은 기존 정책을 유지한다. 인증이 불확실해도 해당 발급 메일은 AI로 보내지 않는다.

### 저장·기간·선택

서버 프로세스 안에서는 동시 실행을 합친다. 매회 시작일부터 재검색하며 v53의 `ledger_mail_history`가 계정과 검증된 메일 클라이언트 ID별 처리 상태를 보관한다. 원문·첨부 SHA-256, 인증 여부, 수신 시각, 가져오기 ID, 기간과 근거, 처리 횟수와 상태 코드로 추적한다. 메일 원문과 암호를 이력에 넣지 않는다. 첨부 처리 워커에서 인증 후 암호화된 첨부만 Python 표준입력으로 전달한다. 평문 파일을 만들지 않는다. 기존 saveImport의 출처와 복호화 XLSX 해시로 중복을 방지한다. 저장 직후 중단돼도 다음 시도에서 같은 가져오기 ID를 복구한다.

토스는 XLSX 내부 기간(xlsx)을 쓴다. 뱅크샐러드는 ZIP의 날짜와 내부의 단일 암호화된 `YYYY-MM-DD~YYYY-MM-DD.xlsx` 이름을 비교한다(zip_and_member). 시트에 명시된 기간도 일치해야 한다. 수신일·제목·거래 시각으로 기간을 추정하지 않는다. 거래가 한 행이라도 기간 밖이면 자동 선택하지 않는다. 파싱 가능한 자료는 가져온 뒤 보류한다. 인증 실패 또는 필수 메타데이터 파싱 실패 시 원본은 메일에 남기고 불완전한 거래를 저장하지 않는다.

Phase 7-4B부터 검증된 파일별로 Phase 7-4A 증분 갱신을 실행한다. 이전의 완료 월 단일 후보 선택은 실행하지 않는다. 한 파일의 실패는 다른 검증된 파일의 반영을 막지 않는다.

### 확인과 재시도

```sh
npm run ledger -- mail-status
npm run ledger -- mail-history
npm run ledger -- mail-retry 12
npm run ledger -- sources 2026-11
```

- mail-status는 출처별 마지막 검색 시각과 검색 실패(account_unavailable, scan_incomplete)를 보여준다. 검색 성공은 발급 파일 도착을 뜻하지 않는다. 아직 검색하지 않은 출처에는 행이 없다.
- mail-history에서 selected는 증분 반영 완료, duplicate는 이미 처리한 동일 파일, excluded는 원문 불일치다. retry는 다음 검색에서 원문을 다시 확인한다. failed의 password_or_format은 외부 설정 또는 파일 확인이 필요하다.
- review 사유는 sender_unverified(인증), invalid_period·period_conflict·outside_period(기간), account_unmapped(토스 발급 계좌 미등록), selection_conflict(기존 기간·계좌 범위와 충돌 등)다. 새로 수집한 미등록 자료는 매핑 후 재검증한다. 이전 버전의 보류 내역은 일괄 승인하지 않는다.
- mail-retry의 숫자는 이력 ID다. failed·review·retry를 다음 수집 주기에 다시 검증하도록 요청한다. 원문이 검색 범위에 남아 있어야 한다. 재시도로 발신자 인증이나 정본 보호를 우회할 수 없다.

### 검증 범위

GitHub Actions의 native-test와 Docker test 단계는 별도 가상환경에 `lib/ledger/requirements.txt`를 설치하고 해당 python3로 npm test를 실행한다. CI=true에서 필수 모듈을 불러올 수 없으면 CLI와 메일의 암호화 통합 테스트가 실패한다. 로컬에서 아래 명령을 실행할 때도 Phase 1 가상환경을 먼저 활성화한다.

```sh
node --test --test-isolation=none test/ledger*.test.js test/mail-*.test.js test/database-migrations.test.js test/runtime-paths.test.js
```

실제 두 발급 샘플은 사용자 승인 아래 읽기 전용으로 검색·원문 식별·ARC 검증·AI 제외 조건과 읽음 상태 유지를 확인했다. 뱅크샐러드 ZIP 내부 이름과 외부 기간의 일치도 확인했다. 실제 암호 복호화·저장과 Pi 상시 실행은 검증하지 않았다. 암호화 파일 복호화와 자동 등록, 재시도·충돌은 가상 메일 및 임시 DB에서 검증한다.

## Phase 5-1 — 뱅크샐러드 자산 현황과 발급 이력 (v54)

### 원본과 발급 시각

기준 커밋은 `04e662b`다. v54는 기존 원본을 변경하거나 발급 시각을 채우지 않는다.
`ledger_asset_snapshots`는 뱅크샐러드 import 하나당 추출 결과 JSON 또는 실패 사유를 저장한다.
`ledger_asset_issues`의 키는 (import_id, issued_kst)다. 동일 출처의 동일 복호화 XLSX는
Phase 1 해시 규칙에 따라 같은 import를 쓴다. 같은 시각에 다시 수신하거나 재실행해도
이력은 하나다. 동일 파일 내용으로 다른 시각에 발급한 경우 추출 결과를 공유하고 이력을 구분한다.

- 메일에서는 원문 식별과 발신자 인증을 통과한 제목의 발급 시각을 KST 초 단위로 기록한다.
  origin은 mail 또는 manual이다. 같은 키에 인증 근거가 추가되면 mail을 우선한다.
- 발급 시각은 자산 현황을 관측한 시점이다. 거래 조회 기간, 메일 수신일, DB 저장 시각으로
  추정하지 않는다. 직접 가져온 파일과 v53 자료는 발급 시각을 명시할 때까지 보류한다.
- 거래 저장을 먼저 커밋하고 첨부 처리 워커에서 자산을 별도로 추출한다. 부분 월·복수 월 등
  거래 정본 보류와 자산 처리는 독립적이다. 자산 실패는 거래 원본과 정본 선택을 취소하지 않는다.
  이미 정상 추출한 동일 원본은 일시적인 재실행 실패로 덮어쓰지 않는다.

### 추출과 합산

`뱅샐현황`의 snapshot 행에서 섹션 제목과 열 이름을 찾는다. 재무현황의 자산·부채 열을
독립적으로 읽고, 병합된 항목명은 같은 열 묶음 안에서만 이어받는다. 상품과 금액이 모두 없는
종류 표시 행은 건너뛴다. 상품에 금액이 없거나 필수 열을 해석할 수 없으면 실패한다.
동일 상품명도 행별로 유지한다. 각 항목은 source, import_id, sheet, row_number 및 side로 추적한다.
한 행의 자산과 부채는 side로 구분한다. 증권계좌 표기는 원문대로 두며 예수금으로 추론하지 않는다.

재무현황의 개별 금액만 더해 총자산과 총부채를 구하고 총자산에서 총부채를 뺀다.
합계 행은 수식이나 캐시 값이 0이어도 사용하지 않는다. 수식은 실행하지 않는다.
투자현황은 종류·금융사(제공 시)·상품명·투자원금·평가금액·수익률을 별도로 반환한다.
평가금액을 재무현황에 다시 더하지 않는다. 수익률은 저장된 수치 그대로이며 백분율로 변환하지 않는다.
원본 raw_json의 숫자 토큰을 Python Decimal로 직접 읽고 결과는 십진 문자열로 기록한다.
누락과 실제 0을 구분하며 기존 거래 원화 정수 규칙은 유지한다.

발급 연월별 마지막 정상 자료가 대표값이다. 실패한 자료는 이력에 남기고 대표값에서 제외한다.
같은 발급 초에 서로 다른 import가 있으면 충돌로 보류한다. 마지막 정상 후보 시각이 충돌하면
해당 월에 다른 값을 대신 내지 않는다. 최신 요약도 같은 규칙을 쓴다. 후보가 없는 월을 0으로 채우지 않는다.

### 로컬 CLI

Phase 1의 Python 환경을 활성화하고 실행한다. 아래 ID와 발급 시각은 가상 예시다.
asset-extract만 쓰기 명령이며 v53 DB에서 실행하면 v54를 적용한다.
시각을 생략하면 기존 발급 이력을 유지하고 저장된 원본을 다시 추출한다.

```sh
npm run ledger -- imports
npm run ledger -- asset-extract 7
npm run ledger -- asset-extract 7 2026-02-01T00:00:00
npm run ledger -- asset-history
npm run ledger -- asset-detail 2026-02-01T00:00:00
npm run ledger -- asset-investments 2026-02-01T00:00:00
npm run ledger -- asset-latest
npm run ledger -- asset-trend
npm run ledger -- asset-issues
```

상세와 투자 조회는 시각 뒤에 import ID를 덧붙여 충돌 자료를 개별 확인할 수 있다.
이력과 문제 목록의 review는 missing_issued_at(시각 미등록), issued_at_conflict(동시각 충돌),
not_extracted(추출 미완료)로 구분한다. failed는 missing_finance(재무 항목 없음),
invalid_header·missing_header·missing_sides(표 구조), invalid_amount(수치 누락·형식),
missing_product_or_type(상품·종류), parser_unavailable(실행 환경) 등이다.
기존 파일은 재수신 없이 import ID로 재처리할 수 있다. 상세 출력은 개인 금융정보이므로 공유하지 않는다.

## Phase 5-2 — 수동 자산과 거래 추적 자산 (v55)

기준 커밋은 `9ee296d`다. 뱅크샐러드 재무현황에 포함되지 않는 자산만 등록한다.
같은 상품이 자동 조회에도 잡히는지는 사용자가 확인한다. 이름으로 상품을 병합하거나 제외하지 않는다.

### 저장과 시간

- `ledger_managed_assets`는 고유 ID, 중복되지 않는 이름, 관리 방식을 저장한다.
- `ledger_asset_records`는 자산별 잔액 관측(balance), 납입(deposit), 인출(withdrawal),
  확인 원금(check)을 기록한다. 자산·종류·시점·key가 같으면 같은 기록이다. 금액까지 같으면
  기존 ID를 돌려주고, 다르면 덮어쓰지 않고 거절한다. 같은 시점의 별개 납입이나 인출은
  각자 고정된 key를 사용한다. 잔액과 검산은 시점당 하나다.
- `ledger_asset_rules`는 자산·근거 종류·값 조합을 한 번만 저장한다. 자동 연결은
  현재 정본의 읽기 전용 계산 결과다. 원본 거래와 기존 자산 스냅샷은 수정하지 않는다.
- 시점은 KST `YYYY-MM`, `YYYY-MM-DD`, `YYYY-MM-DDTHH:mm:ss` 중 아는 정밀도로 입력한다.
  월 조회는 그 월 전체, 날짜 조회는 그 날 전체를 포함한다. 월 단위 기록은 월말에 반영한다.
  월중 조회에서 그 달의 월 단위 기록은 uncertain_time으로 표시하고 확정액에서 제외한다.
  일 단위 기록과 시각 조회에도 같은 원칙을 적용한다. 날짜나 시각을 만들어 저장하지 않는다.
- 금액은 원 단위 안전 정수다. 납입과 인출은 양수로 입력하고 인출만 차감한다.
  manual_balance는 조회 시점까지의 마지막 유효 관측을 사용한다. 첫 관측 전에는 null이다.
  transaction_tracked는 직접 납입과 확정 자동 납입에서 직접 인출을 뺀 누계다.
  이자는 null로 남긴다. 검산은 계산 원금에서 확인 원금을 뺀 차이를 보여준다.
  확인 원금은 잔액을 변경하지 않으며 불일치해도 보정 거래를 만들지 않는다.

### 연결 및 분류

1. 정본을 다시 읽어 Phase 2 primary 출금만 한 번 평가한다. 수취 계좌 또는 사용자가
   고유하다고 확인한 적요가 문자열 전체로 일치해야 한다. 적요는 matched의 상대 원본도
   확인한다. 출금 은행, 금액, 주기, 부분 문자열은 연결 근거가 아니다. 수취 계좌가 있고
   대상의 등록 계좌 중 어느 것과도 일치하지 않으면 account_mismatch로 보류한다.
2. 대상 충돌(rule_conflict), Phase 2 review·대조 충돌, 미확인·포인트 계좌,
   기존 이체·충전·환불 연결이나 후보 충돌(relation_conflict)은 확정하지 않는다.
   unverified도 명확한 근거가 있으면 연결한다. 같은 자산에 금액이 같고 시점이 겹치는
   수동 납입이 있으면 수동 기록만 사용하고 자동 후보는 manual_overlap으로 남긴다.
   시점은 두 기록이 공통으로 아는 정밀도까지 비교한다. 자동 인출·반환 추론은 없다.
3. 기존 관계 판정 후 확정한 납입은 savings로 표시한다. 후속 월의 환불 원거래 후보에서
   빠진다. stats의 savings는 해당 월 정본에서 연결한 출금액만 더한다. 수입·지출·이체와
   중복 합산하지 않는다. 수동 납입까지 포함한 자산별 납입액은 managed-months의 deposits다.
   보류된 연결은 기존 거래 판정을 유지한다. 규칙 등록과 정본 교체는 과거 조회에도 적용된다.
4. 연결 결과에 primary, counterpart 및 증거별 source·import_id·sheet·row_number,
   규칙 ID, 대상 자산 ID, 기존 분류와 판정 사유, 검토 사유를 제공한다.
   classify에서 원래 부호와 금액, 보조 분류도 확인할 수 있다.

### 조회와 CLI

쓰기 명령은 JSON 객체 하나를 표준입력으로 받는다. 저장소 밖의 사용자 전용 디렉터리에서
권한 600 파일을 편집하거나 안전한 파이프를 사용한다. 실제 값을 명령행이나 셸 기록에
남기지 않는다. 쓰기 성공 시 ID만 반환한다. 조회 결과에는 금융정보가 있으므로 공유 로그로 보내지 않는다.
아래는 모두 가상 예시다. 첫 쓰기에서 v55를 적용한다.

| 명령 | 입력 객체 예시 |
| --- | --- |
| managed-add | `{"name":"예시 저축","mode":"transaction_tracked"}` |
| managed-add | `{"name":"별도 잔액","mode":"manual_balance"}` |
| managed-record | `{"asset_id":1,"kind":"deposit","at":"2031-01","amount":120,"key":"A"}` |
| managed-record | `{"asset_id":1,"kind":"withdrawal","at":"2031-02-05","amount":10}` |
| managed-record | `{"asset_id":1,"kind":"check","at":"2031-02","amount":110}` |
| managed-record | `{"asset_id":2,"kind":"balance","at":"2031-01-03T09:00:00","amount":0}` |
| managed-rule | `{"asset_id":1,"field":"account","value":"TEST-DEST"}` |
| managed-rule | `{"asset_id":1,"field":"description","value":"가상전용적요","unique":true}` |

```sh
npm run ledger -- managed-add < "$HOME/.config/galpi/asset.json"
npm run ledger -- managed-record < "$HOME/.config/galpi/record.json"
npm run ledger -- managed-rule < "$HOME/.config/galpi/rule.json"
npm run ledger -- managed-list
npm run ledger -- managed-links 2031-02
npm run ledger -- managed-history 1 2031-02
npm run ledger -- managed-checks 1
npm run ledger -- managed-months 1 2031-01 2031-02
npm run ledger -- asset-combined 2031-02-10T10:00:00
npm run ledger -- asset-combined-trend 2031-01 2031-02
```

managed-links와 managed-history는 지정 시점까지 누적 조회한다. managed-checks는 검산별
match, mismatch, partial을 구분한다. managed-months는 자동 자산 발급 여부와 무관한 월말 추이다.
asset-combined는 지정한 발급 시각, asset-combined-trend는 Phase 5-1 월별 대표 발급 시각을 쓴다.
자동 자산이 없거나 충돌하면 해당 월의 수동·추적 자산만 월말 기준으로 제공한다.
automatic은 자동 자산 요약, manual과 tracked는 확인된 금액의 소계다. items에서 개별 기준 시점과
검토 항목을 확인한다. 자동 자산 누락 또는 관리 자산의 미확인·검토 항목이 있으면 partial로
표시하고 total_assets와 net_assets는 null로 둔다. known_assets와 known_net은 파악한 부분만의
합계다. 자동 자산의 십진 문자열과 원화 정수는 소수 자릿수를 맞춘 정수 연산으로 합산한다.

## Phase 5-2A 계좌별 집계 제외

v56은 ledger_accounts.included를 0 또는 1로 제한하고 기존·신규 계좌에 기본값 1을 적용한다.
계좌 ID의 현재 설정을 모든 별칭과 과거 조회에 적용한다. economic_type, 원본 행, 월별 정본,
Phase 2 대조 상태와 참조는 그대로 둔다. 재포함하면 저장된 연결 규칙을 유지한 채 다시 계산한다.

기존 시점 제한과 원본 대조를 거쳐 제외 계좌도 이체 관계 판정에 참여한다. 토스 상대 계좌번호와
등록한 토스 계좌 별칭의 정확한 일치 또는 기존 상호 유일한 이체 근거로 경계를 확인한다.
금액·시각만으로 연결하지 않으며 초 단위 충돌을 분 단위로 해소하지 않는다. 제외 쪽은
excluded(excluded_account)로 표시하고 일반 검토와 모든 통계에서 뺀다. 양방향 모두 포함 쪽은
unclassified(excluded_counterparty)로 남긴다. 상대 계좌 ID를 제공하고 상대 행까지 유일하게
확인되면 related에 원본 참조를 남긴다. 두 종류 모두 이후 환불·자동 저축 후보에서 제외한다.
수동 납입과 검산 기록은 유지한다.

ledger_snapshot_links는 계좌 ID에 자산·부채 구분(side), 상품명(product), 선택 조건인
기관(institution)과 종류(type)를 연결한다. 지정한 필드는 모두 정확히 일치해야 한다.
scope는 반드시 지정한다. one은 한 행만 허용하고 all은 기관을 생략한 경우에도 조건에 맞는
모든 행을 대상으로 한다. 같은 계좌의 규칙이 겹쳐도 행별로 한 번만 차감한다. 제외 계좌의
연결 누락, 대상 없음, 단건 식별 모호, 요구한 기관 정보 누락, 계좌 간 연결 충돌은
exclusion_review에 남기고 통합 결과를 partial로 표시한다. 이때 확정 총자산과 순자산은 null이다.

asset-combined와 asset-combined-trend는 원본 automatic과 별도로 excluded_assets,
excluded_liabilities, included_automatic을 제공한다. 집계 대상 자동 자산에서 제외 부채만큼
순자산을 복원하고 수동·거래 추적 자산을 합친다. 발급 시점과 십진 문자열 정밀도를 유지하며
투자 상세를 다시 더하지 않는다. 원본 result_json과 기존 자산 상세 조회는 바꾸지 않는다.

### 로컬 CLI

아래 숫자는 예시 계좌 ID와 연결 ID다. snapshot-link는 managed-rule과 같은 표준입력을 사용한다.
저장소 밖의 권한이 제한된 파일에 예시 JSON을 작성한다. 조회 결과에도 상품명이 포함될 수 있다.

```json
{"account_id":2,"side":"asset","product":"예시 상품","scope":"all"}
```

```sh
node scripts/ledger.js account-inclusion
node scripts/ledger.js snapshot-link < "$HOME/.config/galpi/snapshot-link.json"
node scripts/ledger.js snapshot-links
node scripts/ledger.js account-exclude 2
node scripts/ledger.js excluded 2026-01
node scripts/ledger.js account-include 2
node scripts/ledger.js snapshot-unlink 1
```

excluded는 제외 건수와 경계 반대편 건수를 구분하고 사유와 출처 참조를 반환한다.
동일 설정과 동일 연결 등록은 반복해도 중복되지 않는다. 범위 변경은 연결 해제 후 다시 등록한다.

### 특정 발급 자료에서 자산·부채 항목 부재 확인

v57의 ledger_snapshot_absences는 제외 계좌의 account_id와 추출된 스냅샷의 import_id를
복합 기본 키로 사용한다. 해당 자료에 계좌의 자산과 부채가 모두 없음을 직접 확인한 경우에만
등록한다. 같은 쌍의 반복 등록은 한 건으로 유지한다. 아래 예시의 첫 숫자는 계좌 ID,
두 번째 숫자는 asset-history에서 확인한 가져오기 ID다.

```sh
node scripts/ledger.js snapshot-absent 2 17
node scripts/ledger.js snapshot-absences
node scripts/ledger.js snapshot-unconfirm 2 17
```

확인된 쌍만 missing_link와 missing_item을 해소하고 해당 계좌의 차감액을 0으로 둔다.
다른 계좌나 다른 import_id에는 적용하지 않는다. 실제 연결 항목이 있으면 absence_conflict로
차감을 보류한다. ambiguous_item과 missing_institution도 계속 검토 대상이다. 검토가 남으면
통합 결과는 partial이고 확정 총자산과 순자산은 null이다. 확인 해제 즉시 기존 판단으로 돌아간다.
계좌 재포함 중에는 확인을 적용하지 않는다. 원본 스냅샷과 거래는 수정하지 않는다.

## Phase 5-2B 간편결제 거래별 연결

대상은 뱅크샐러드의 미매핑 일반 결제수단 ‘토스 간편결제’와 ‘네이버페이 간편결제’다.
계좌 별칭을 만들지 않는다. Phase 2 report와 summary, 정본과 원본 행, 스키마를 유지한다.
조회 범위의 이체·충전·환불·저축 판정을 모두 끝낸 후 간편결제 연결을 계산한다.
이후 달의 환불이 이미 참조한 출금은 보호한다. 신규 확정 지출을 이전 환불 판정에 다시 넣지 않는다.
정본을 교체하면 현재 행으로 다시 계산하며 연결 결과를 저장하지 않는다.

### 후보와 판정

- 기존 KST cutoff를 적용한 뒤 같은 분과 같은 음수 금액의 행을 묶는다. 날짜만 있는 행과
  cutoff에서 발생 여부가 불명확한 행은 자동 연결하지 않는다. 양수·0원도 보류한다.
- 조회 범위에 포함된 모든 달에서 같은 서비스·비어 있지 않은 정규화 전체 거래명·같은 절댓값의
  양수 간편결제 행을 찾는다. 양쪽이 공유하는 시간 정밀도에서 구매와 동시 또는 이후이면
  대응하는 음수 행을 모두 refund_candidate로 보류하고 refund_candidates에 양수 원본 참조를
  모두 남긴다. cutoff 이후 또는 조회 종료 월 이후의 행은 사용하지 않는다. 보류된 구매도 기존
  후보 집합에 남는다. 이 근거로 환불을 확정하거나 기존 소비를 차감하지 않는다.
- 두 서비스의 보조 행과 출금 후보가 각각 하나여야 한다. 같은 분에 다른 후보가 있으면
  초가 일치해도 보류한다. 다른 은행과 지갑은 진단에만 표시하며 먼저 제거해 유일성을 만들지 않는다.
- 보조 행은 KRW 지출, 출금은 포함된 money 계좌의 toss_only여야 한다. 토스의 비어 있는
  화폐 필드는 Phase 1 원화 전용 계약을 따른다. 기존 matched, 대조 충돌, 제외 계좌와 경계 거래,
  관계 연결·충돌, 저축 후보, 이체·충전·취소·환불 등 의심 정보가 있으면 확정하지 않는다.
- 동일 초에는 사용자가 해당 서비스의 고유한 결제 경로라고 확인한 토스 적요(description) 또는
  거래 기관(institution)의 전체 필드 일치를 사용한다. 경로 규칙이 없으면 이 근거는 적용하지 않는다.
  다른 서비스의 경로와 충돌하면 분 단위로도 연결하지 않는다.
- 분 단위 근거는 비어 있지 않은 전체 거래명의 일치다. 앞뒤 공백 제거, 연속 공백 축약,
  소문자 변환만 허용한다. 금액·시각 또는 부분 문자열만으로 연결하지 않는다.
- 복합 결제는 일반 간편결제 금액만 대조한다. 지갑과 포인트의 기존 집계와 원본을 유지한다.

### 결과와 CLI

classify의 payment에 보조 행(auxiliary)과 출금(source)의 연결 상태·단계·근거·참조를 둔다.
출금에는 이전 분류와 사유, 보조 행의 결제수단·대분류·소분류를 남긴다. 기존 expense는 유지하고
insufficient_evidence였던 출금만 expense로 변경한다. 확정된 보조 행은 Phase 2 review 상태를
보존하면서 stats의 일반 검토 집계에서 제외한다. 별도 지출을 만들지 않는다.

```sh
node scripts/ledger.js payments 2031-01
node scripts/ledger.js payments 2031-01 --routes-stdin < "$HOME/.config/galpi/payment-routes.json"
node scripts/ledger.js classify 2031-01 --routes-stdin < "$HOME/.config/galpi/payment-routes.json"
node scripts/ledger.js stats 2031-01 --routes-stdin < "$HOME/.config/galpi/payment-routes.json"
```

선택 규칙은 저장소 밖의 소유자 전용 파일에 아래 형식으로 보관하고 세 명령에 같은 입력을 전달한다.
예시 값은 가상이다. 일반적인 기관명이나 서비스명이 들어 있다는 이유로 규칙을 등록하지 않는다.
옵션을 생략하면 분 단위 전체 이름 근거만 사용한다. 규칙은 DB에 저장되지 않는다.

```json
[{"service":"토스 간편결제","field":"institution","value":"가상 전용 결제 경로 A"}]
```

payments는 confirmed와 held 건수, 이미 소비에 포함돼 추가하지 않은 금액(existing_expense),
새로 확정한 소비(new_expense)를 원 단위로 제공한다. payments 배열에서 개별 행과 후보의
원본 참조, 대조 상태, 단계, 보류 사유를 확인한다. multiple_sources와 shared_source는 각각
복수 원본과 원본 공유를 뜻한다. 후보별 blocked에는 기존 매칭이나 관계 충돌 등 개별 제한이 남는다.

## Phase 5-3 수동 판정과 검토함 (v58)

### 저장과 적용 순서

ledger_decisions는 (id, revision)을 기본 키로 사용하는 추가 전용 이력이다. id는 판정 ID이며
영구 거래 ID가 아니다. 최초 create, 변경 change, 해제 cancel마다 시각(recorded_at, Unix 초)을
기록한다. 월과 판정 종류, 대상과 상대의 원본 참조·식별 정보, 분류, 선택 카테고리, 메모를 보존한다.
최초 시각은 created_at, 최신 시각은 recorded_at이다. 직전 판정 요약은 previous에 있다.
같은 ID의 마지막 이력만 평가하고 cancel은 적용하지 않는다. 같은 입력의 반복 등록과 반복 해제는
새 이력을 만들지 않는다. 쓰기는 즉시 쓰기 트랜잭션 안에서 양쪽의 사용 여부를 검사한다.

정본·cutoff → Phase 2 대조 → 자동 분류와 이체·충전·환불·저축·계좌 제외 → 자동 간편결제
→ 수동 판정의 양쪽 복원 및 충돌 검사 → 유효 판정 적용 → 통계·검토함 순이다.
수동 적용 전에 모든 판정의 원본 점유를 확인한다. 같은 원본으로 복원되는 여러 판정은 모두
decision_collision으로 보류한다. 수동 분류로 새로운 자동 관계를 만들지 않는다.
적용된 행의 automatic에 자동 분류·사유·간편결제 정보를, manual에 판정과 이전 값·상대 참조를
담는다. classification과 reason이 최종값이다. 원본 status, counterpart, auxiliary 및 원본 분류는
유지한다. 수동 해결한 review는 일반 검토 집계에서 빼며 뱅크샐러드 단독 행의 기여는 unverified에 둔다.

- income, refund는 양수, expense, savings는 음수만 허용한다. transfer, charge, points는
  양방향을 허용한다. 0원은 excluded만 지정할 수 있다. 소비 카테고리는 expense에서만 받는다.
  단일 이체·충전은 상대 행을 만들지 않고 기존 통계대로 출금만 합산한다. 수동 savings는
  저축 통계에만 들어가며 관리 자산 납입 연결이나 검산 원금을 만들지 않는다.
- 제외 계좌, 확정 자동 간편결제, 기존 관계와 모순되는 분류, 관리 자산 납입과 충돌하는 분류는
  적용하지 않고 판정을 review로 돌려준다. 계좌 자체의 재포함은 account-include로만 처리한다.
  미매핑 일반 간편결제는 개별 제외 또는 실제 출금 연결로 처리하며 단독 소비로 확정하지 않는다.
- 수동 연결은 같은 달의 일반 간편결제 보조 행과 포함된 money 계좌의 실제 출금 주거래 한 쌍이다.
  양쪽 모두 동일한 음수 원화여야 한다. 토스의 NULL 통화는 원화 전용 계약을 따른다. 거래명이나
  시각은 다를 수 있다. 기존 matched의 counterpart는 그대로 유지하며 보조 행은 payment.stage가
  manual인 연결로만 표시한다. 출금 한 건만 지출로 합산한다. 보조 행이나 출금을 다시 사용할 수 없다.

### 정본 교체와 재검토

target과 partner는 각각 ref(source, import_id, sheet, row_number), fields, account_id,
unique를 저장한다. 현재 정본의 동일 원본 참조를 우선한다. Phase 2의 보조 행으로 바뀐 원본을
별도 주거래처럼 집계하지 않는다. 참조가 사라지면 아래 필드를 모두 정확히 비교한다.

- source, 원본 범위 scope(토스 발급 대상 계좌 또는 뱅크샐러드 payment_method)
- occurred_kst 전체 문자열과 정밀도, 부호 있는 amount, 원본 currency
- description, transaction_type, counterparty_account, institution, balance

공백·대소문자 정규화 없이 NULL과 빈 문자열, 날짜와 시각을 구분한다. 분류·메모와 행 번호는
재식별에 사용하지 않는다. 원래 자료와 현재 자료 양쪽에서 한 건이어야 하고 매핑된 계좌 ID도
같아야 한다. 한쪽만 복원된 연결은 적용하지 않는다. ambiguous_original, ambiguous_current,
missing_or_changed, account_changed 등은 삭제 없이 재검토한다. 유효 여부는 조회할 때마다
다시 계산한다. 자동 결제 경로가 바뀌면 동일한 입력 규칙으로 재평가한다.

### 로컬 CLI

아래는 가상 예시다. review와 classify에서 현재 주거래의 참조를 확인한다. 입력 파일은 저장소
밖의 소유자 전용 위치에 둔다. 결과에는 원본 식별 정보와 메모가 있으므로 로컬에서만 확인한다.

```sh
node scripts/ledger.js review 2032-04
node scripts/ledger.js transaction < "$HOME/.config/galpi/transaction.json"
node scripts/ledger.js decision-classify < "$HOME/.config/galpi/classify.json"
node scripts/ledger.js decision-link < "$HOME/.config/galpi/link.json"
node scripts/ledger.js decisions 2032-04
node scripts/ledger.js decision-history 2032-04
node scripts/ledger.js decision-cancel < "$HOME/.config/galpi/cancel.json"
```

transaction은 month와 target, decision-classify는 추가로 classification을 받는다.

```json
{"month":"2032-04","target":{"source":"toss","import_id":1,"sheet":"가상","row_number":3},"classification":"expense","category":"식비","note":"확인"}
```

decision-link의 target은 간편결제, partner는 실제 출금이다.

```json
{"month":"2032-04","target":{"source":"banksalad","import_id":2,"sheet":"가상","row_number":5},"partner":{"source":"toss","import_id":1,"sheet":"가상","row_number":3}}
```

변경은 같은 대상의 등록 입력에 기존 판정 id를 추가해 전체 값을 다시 제출한다. 해제 입력은
`{"id":1}`이다. 대상 자체를 바꾸려면 해제 후 등록한다. decisions는 현재 판정별 status,
reason, 현재 양쪽 참조와 restored를, decision-history는 해제를 포함한 모든 버전을 제공한다.
review의 items는 주거래당 한 건으로 여러 사유와 후보를 모은다. decision_reviews는 원본이 사라진
판정까지 포함한 별도 재검토 목록이다. 계좌 제외 행과 확정 간편결제 보조 행은 items에서 뺀다.

경로 규칙을 사용할 때는 review, decisions, classify, stats, payments에 같은
`--routes-stdin` 배열을 전달한다. transaction, decision-classify, decision-link는 표준입력 JSON의
routes에 같은 배열을 넣는다. 경로 규칙 자체는 판정에 저장하지 않는다.

### 검토 사유별 해결

수동 분류나 간편결제 확정은 해당 거래의 단순 미분류와 허용된 미매핑 분류 검토만 해소한다.
결제 연결 보류는 결제가 확정될 때 해소한다. 원본 대조 충돌(match_review_reason 및 unmapped
이외의 Phase 2 검토 사유), 관리 자산 납입 후보의 review는 각각 독립적으로 남긴다.
relation_candidates가 있으면 최종 분류 사유가 바뀌어도 relation_collision과 후보 원본 참조를
유지한다. 여러 사유는 한 거래에 모으며 판정 해제 시 자동 판정 기준으로 다시 계산한다.
확정된 간편결제 보조 행과 제외 거래는 일반 목록에서 빼고 판정 실패는 decision_reviews에 유지한다.
검토함 사유의 표시 여부는 거래 통계와 관리 자산 원금에 영향을 주지 않는다.

## Phase 6-1 — 토스 알림 원본 수집 (v59)

토스·뱅크샐러드 월별 발급 정본과 기존 가계부 계산은 그대로 둔다. 알림은 로컬 SQLite에만
수집한다. 거래 생성, 상세 파싱, 분류, 월별 대조, 통계, Push는 후속 작업이다.
채팅, 기억, 검색 색인, 외부 분석기로 전달하지 않는다.

### 설정과 인증정보

기존 갈피 DB를 사용한다. 서버 기동이나 쓰기 명령이 v59를 적용한다.
`LEDGER_NOTIFICATIONS_ENABLED=false`가 기본값이다. HTTP 수집을 열 때만 서버 환경에
`LEDGER_NOTIFICATIONS_ENABLED=true`를 설정하고 재시작한다. 로컬 CLI와 만료 정리는 독립적이다.

```sh
node scripts/ledger.js notification-token-create
node scripts/ledger.js notification-token-list
node scripts/ledger.js notification-token-revoke 1
```

발급 결과의 id는 관리 번호다. 마지막 명령의 1을 폐기할 번호로 바꾼다.
32바이트 난수 기반 token은 발급 결과에만 나온다. 안전한 터미널에서 단축어로 옮기고
출력을 로그에 남기지 않는다. 목록에는 번호와 발급·폐기 시각(Unix 초)만 나온다.
ledger_notification_credentials에는 SHA-256만 저장한다. 교체할 때 새 토큰으로 전환한 뒤
이전 번호를 폐기하면 즉시 차단된다. 관리자 API_TOKEN 및 음성 단축어 토큰과 호환되지 않는다.

### iPhone 단축어 연결

1. iOS 27 앱 알림 수신 자동화에서 토스를 선택한다. 알림 객체의 앱 이름·제목·부제·본문·날짜를
   가져온다. 현재 날짜를 한 번 받아 received_at과 이벤트 번호에 함께 쓴다.
2. 현재 날짜를 yyyyMMddHHmmss로 포맷하고 하이픈과 100000000~999999999 난수를 붙인다.
   이 event_id는 최초 수집 시 한 번만 만든다. 재시도 때는 날짜와 ID까지 같은 사전을 보낸다.
3. 두 날짜를 시간대가 포함된 ISO 8601 문자열로 만들고 아래 일곱 키를 모두 텍스트로 지정한다.
   부제가 없으면 빈 문자열을 쓴다. 제목·본문 중 하나는 공백 외 문자가 있어야 한다.

```json
{
  "event_id": "20320401120003-583194726",
  "app": "토스",
  "title": "30원 캐시백",
  "subtitle": "",
  "body": "10,000원 결제 | 가상상점 잔액 90,000원(토스뱅크 체크카드)",
  "notification_at": "2032-04-01T12:00:00+09:00",
  "received_at": "2032-04-01T12:00:03+09:00"
}
```

4. URL 콘텐츠 가져오기에서 HTTPS 갈피 주소의 정확한 경로 `/api/ledger/notifications`에
   POST한다. 쿼리 없이 `Authorization: Bearer <발급 토큰>`, `Content-Type: application/json`을
   헤더로 지정하고 JSON 본문에 사전의 필드를 직접 넣는다. 메모 저장·응답 공유는 생략한다.
   프록시에서도 요청 본문과 인증 헤더를 기록하지 않는다.

UTF-8 JSON 한 건은 최대 16 KiB다. 압축은 받지 않는다. 연결 IP별 프로세스당 1분 60회로
제한하고 응답은 no-store다. 날짜는 초까지, 선택적 소수 초 및 Z 또는 ±HH:MM이 필요하다.
실재하는 달력 날짜와 시간을 검증한다. 다른 앱, 추가 필드, 문자열 외 값은 거절한다.
`"subtitle "`도 받아들이며 두 키가 공존하면 값이 같아야 한다.

| HTTP | JSON 결과 |
| --- | --- |
| 201 | `{"status":"stored","id":123}` |
| 200 | `{"status":"duplicate","id":123}` 또는 `{"status":"discarded"}` (이미 만료된 입력 포함) |
| 409 | `{"error":"EVENT_ID_CONFLICT"}` 기존 원본 유지 |
| 400 / 401 / 404 | 잘못된 입력 / 인증 실패 / 비활성 또는 경로 오류 |
| 413 / 415 / 429 / 500 | 크기 초과 / JSON 외 요청 / 빈도 초과 / 저장 실패 |

### 저장과 보존

ledger_notifications의 payload에 앱·제목·부제·본문과 두 날짜의 원문을 한 번씩 저장한다.
event_id와 구형 legacy_key는 서로 배타적인 UNIQUE 열이다. source는 HTTP가 shortcut,
JSONL이 legacy_import다. 비교용 SHA-256은 고정 키 순서로 직렬화한 입력에서 계산한다.
서버 수신 시각과 만료 시각은 Unix 밀리초다. 줄바꿈·내부 공백·날짜 표기는 그대로 유지한다.
같은 ID의 재시도는 경로·토큰과 무관하게 동일 트랜잭션 안에서 비교한다. 내용이 같아도 ID가
다르면 각각 보존한다. 저장 순서, ID, 알림 시각, 단축어 수신 시각 중 어느 것도 실제 거래
시각으로 간주하지 않는다. 시간 보정을 하지 않는다.

- 인증·로그인·보안 코드 등 민감 문구를 우선 차단한다. 해당 행의 원문과 입력 해시를 남기지 않는다.
  복권, 광고, 주가·환율 변동, 환급 예정 안내도 폐기한다. 폐기 자체에 별도 영수증은 없다.
- 결제·캐시백·입출금·충전·취소·환불 등 거래 문구가 명확하면 permanent로 보존한다.
  예를 들어 환급액 입금 예정은 폐기하고 실제 K-패스 환급금 입금은 보존한다.
- 제목이 “15,800원 결제 완료”처럼 결제 완료를 명시하면 본문의 “보너스 포인트 적립 가능”은
  보존 판정에 영향을 주지 않는다. 제목·부제·본문 어디에 있든 인증 문구와 광고는 먼저 폐기하고,
  결제 예정·실패·거절·조건부 결제 안내는 완료로 보지 않는다.
- 주식 가격 등락과 환율 변동, “미국 달러 1,336.9원 / 어제보다 1.5원 올랐어요” 같은 시세 안내는
  폐기한다. 외화 결제·환전 완료나 증권계좌 입출금이 제목에 명시되면 부가 시세 설명만으로 폐기하지 않는다.
- 금액만 있거나 불명확하면 temporary로 두고 notification_at에서 30×24시간이 지난 순간부터
  재등록을 막는다. 재시도로 기한이 늘지 않는다. 서버 시작 시와 매시간 만료 행 전체를 삭제한다.
  서버가 중단된 동안에는 다음 기동 또는 수동 정리까지 남는다. 별도 백업의 수명은 백업 정책을 따른다.
- 보존 판정은 문구 기반이다. 새로운 인증·홍보 문구나 가맹점명에 포함된 키워드는 오판할 수 있다.

### 기존 메모 가져오기와 진단

권한을 제한한 UTF-8 JSONL 파일에 한 줄당 객체 하나를 둔다. 본문 줄바꿈은 JSON 안에서
`\n`으로 이스케이프한다. 파일 전체를 메모리에서 읽는다.

```sh
node scripts/ledger.js notification-import --dry-run < ~/.config/galpi/notifications.jsonl
node scripts/ledger.js notification-import < ~/.config/galpi/notifications.jsonl
node scripts/ledger.js notification-summary
node scripts/ledger.js notification-cleanup
```

dry-run은 읽기 전용이며 v58에서도 마이그레이션 없이 파일 안의 중복·충돌까지 모의 계산한다.
event_id 생략은 JSONL에서만 허용한다. 파일 전체 바이트의 SHA-256과 1부터 시작하는 실제 줄
번호가 구형 행의 키다. 빈 줄도 위치에 반영한다. 같은 파일은 그대로 재실행할 수 있다.
줄바꿈이나 마지막 줄을 수정해도 다른 파일이 되므로 원본을 보관한다. 서로 다른 파일에서
동일한 구형 입력이 발견되면 summary의 suspected_legacy_groups에 해당 그룹 수를 표시한다.
병합하지 않는다. periods는 알림 원문 날짜의 연월과 보존 상태별 건수다.

total은 빈 줄 제외 건수다. stored, duplicate, conflict, discarded, expired, invalid로 결과를 나누고
permanent와 temporary는 신규 저장분만 센다. legacy는 유효한 ID 생략 건수다.
errors에는 행 번호와 코드만 나온다. 잘린 마지막 줄 등 오류가 있어도 다른 행은 독립 처리한다.
cleanup은 제거한 행 수만 반환한다.

가상 자료 검증은 이 문서 첫 절의 Python 의존성을 설치한 환경에서 실행한다.

```sh
node --test test/ledger*.test.js test/database-migrations.test.js test/voice-shortcut*.test.js
```

## Phase 6-2 — 토스 알림 기반 임시 거래 (v59 유지)

월별 발급 자료가 최종 정본이다. 이 조회는 정본 확보 여부에 관계없이 해당 월의 알림만
해석한다. 정본 대조 전이므로 두 결과를 합산하지 않는다. 수집·보존, Phase 5 검토함과
수동 판정, 자산·통계에는 연결하지 않는다. 외부 호출과 파싱 결과 저장은 없다.

### 읽기 전용 조회

```sh
node scripts/ledger.js notification-parse 2026-12
node scripts/ledger.js notification-provisional 2026-12
node scripts/ledger.js notification-review 2026-12
```

세 명령은 YYYY-MM 인자 하나만 받고 기존 DB를 읽기 전용으로 연다. migration과 cleanup을
실행하지 않는다. parse는 알림별 역할·근거·검토 사유(diagnostics), provisional은 임시 거래
목록(transactions), review는 Phase 6-2A의 사용자 검토·정본 대기 목록과 건수를 반환한다. CLI에는 원문, 가맹점,
상대방, 잔액, 외부 식별 키를 출력하지 않는다. 금액과 시각이 있으므로 결과 공유에 유의한다.

`lib/ledger/notifications/provisional.js`의 readMonth는 notification_at을 Asia/Seoul로 변환해
월을 고르고 원래 시각 순으로 표시한다. 은행 거래 시각 추정이나 고정 보정은 하지 않는다.
expires_at이 조회 시각 이하인 행은 제외한다. 현재 구현은 만료 전 행을 순회하므로
영구 보존 건수가 늘면 조회 비용도 늘어난다.

내부 거래는 notification_id와 event_id 또는 legacy_key, notification_at·received_at 원문,
server_received_at(Unix 밀리초), parser_version(현재 1)을 가진다. ID는
`notification:<notification_id>:<role>`이다. 같은 역할은 한 알림에서 최대 한 번만 만들고,
다른 알림의 금액·시각이 같아도 병합하지 않는다. 미확인은 null로 두며 0은 유효한 값이다.

### 파서 v1

보존 상태와 거래 발생 여부를 따로 판정한다. 금액과 동작만 적힌 제목에 부제나 본문이
한도 안내, 혜택·이벤트 참여 유도, 조건부 적립 또는 향후 지급 가능성을 알리면 거래를 만들지 않는다.
이때 진단의 역할 목록은 비어 있고 알림 전용 검토에 transaction_id가 null인 uncertain_status가 남는다.
명확한 결제 완료 제목에 붙은 포인트 안내는 결제를 무효화하지 않는다. temporary로 보존된 경우에도
결제액·가맹점·잔액·결제수단이 명시된 체크카드 명세는 만료 전까지 해석한다.

금액은 원 단위 정수다. 쉼표가 있으면 세 자리씩 끊고 JavaScript 안전 정수 범위만 허용한다.
제목의 금액과 동작, 체크카드 본문의 지정된 결제·잔액 위치만 읽는다. 부제·본문에서 별도의
거래 금액이 발견되면 자동 해석을 보류한다. 시세·광고·인증 등 폐기 대상은 거래로 만들지 않는다.

| 근거 | 역할 및 부호 | 해석 범위 |
| --- | --- | --- |
| card_body | payment − | 금액 결제 뒤 세로줄, 가맹점, 잔액, 토스뱅크 체크카드가 있는 본문. 잔액은 표시 값이다. |
| cashback_title | cashback + | 위 결제와 함께 표시된 제목의 캐시백. 결제액에서 차감하지 않는다. |
| one_click | payment − | 결제 제목과 토스뱅크 구분점 뒤의 가맹점_토스 원클릭결제. 다음 줄 포인트 안내는 거래가 아니다. |
| account_arrow | deposit + / withdrawal − | 입출금 제목과 내 토스뱅크 통장 기준 화살표 방향이 일치할 때 상대방을 추출한다. |
| wallet_charge | charge − | 출금 상대가 네이버페이·카카오페이·토스페이·페이코의 명시적 충전인 경우 소비에서 제외한다. |
| transport_refund | refund_candidate + | K-패스 또는 교통비 환급금 입금. 수입으로 확정하지 않는다. |
| amount_title | payment − / charge − / cashback + / cancellation + / refund_candidate + | 명확한 결제·충전·독립 캐시백·결제 취소·환불 제목. 취소·환불·충전은 동작 뒤 금액도 지원한다. |

캐시백은 실제 입금 여부를 확인할 수 없다. 교통 이용 일자나 원래 결제액은 복원하지 않는다.
원클릭결제의 경로 접미사는 payment_route로 분리한다. merchant_raw는 가맹점 부분의 표기를
유지한다. merchant는 NFKC 변환과 공백 정리 후 밑줄로 구분된 끝의 KCP, KICC, TOSS,
토스 원클릭결제, 네이버페이, 토스페이만 제거한 값이다. 괄호와 상호 내부 문자는 유지한다.

### 카테고리 추천

`categories.js`는 다음 규칙 중 하나의 범주만 일치할 때 suggested_category를 채운다.
추천값은 사용자 판정으로 저장하지 않는다. 카테고리를 몰라도 명확한 거래는 유지한다.

| 범주 | 초기 규칙 |
| --- | --- |
| 식비 | 롯데리아, 맥도날드, 버거킹, 맘스터치, 서브웨이·써브웨이, 모스버거, KFC |
| 배달 | 쿠팡이츠, 배달의민족, 요기요, 배민원 |
| 카페 | 스타벅스, 이디야, 메가커피·메가MGC커피, 컴포즈커피, 빽다방, 투썸플레이스, 폴바셋, 할리스커피 |
| 편의점 | 세븐일레븐, 이마트24, 씨유편의점, GS25, 독립 표기 또는 지점명 앞 CU |
| 교통 | 한국철도공사, 코레일 승차권, 에스알 승차권, SRT, 카카오 T 택시, 개인·법인택시, 택시·대중교통·시내버스·지하철 요금이나 결제 |
| 생활용품 | 아성다이소, 다이소 |
| 구독 | 넷플릭스, Spotify, YouTube Premium, ChatGPT, Apple Music |
| 공과금 | 한국전력, 전기·도시가스·수도 요금 |
| 의료 | 병원·약국·의원으로 끝나는 상호 |
| 문화·여가 | 롯데시네마, 메가박스, CGV |
| 도서 | 교보문고, 영풍문고 |

코레일유통, 일반 쿠팡·쇼핑몰, 카카오_TOSS, 결제대행사 이름만으로 상품이나 용도를 추정하지 않는다.
가맹점명이 없거나 여러 범주가 일치하면 미추천이다.

### 알림 전용 검토

거래를 만들지 못하면 transaction_id가 null이다. unsupported_format은 미지원 양식,
invalid_amount는 금액 추출 실패, amount_conflict는 복수 금액 충돌, direction_unknown은 방향
불명 또는 모순, unsupported_currency는 인식한 외화 표기, uncertain_status는 미완료·예정 등이다.
외화 환산과 알 수 없는 문구의 추측은 하지 않는다. 폐기 대상은 discarded로 차단한다.

거래를 만들고도 일반 입출금의 경제적 의미(economic_meaning_unknown), 취소·환불의 원거래
(original_transaction_unknown), 캐시백 입금(cashback_credit_unknown)이 불명확하면 해당 임시
거래 ID로 검토 항목을 남긴다. 파서 변경이나 보존 만료로 다음 조회 결과는 달라질 수 있다.

가상 자료 테스트는 `node --test test/ledger-notification-provisional.test.js`로 실행한다.

## Phase 6-2A — 사용자 검토와 정본 대기 분리 (v59 유지)

`node scripts/ledger.js notification-review 2026-12`는 기존과 같은 KST 월을 받아
다음 결과를 조회 시 계산한다. 이 구분은 알림 전용이며 Phase 5-3 검토함과 독립적이다.

| 출력 | 포함 기준 |
| --- | --- |
| reviews | needs_review. 사용자가 판단할 사유가 하나 이상 있는 항목 |
| pending_reconciliation | cashback_credit_unknown 또는 original_transaction_unknown만 있는 항목 |
| summary | needs_review, pending_reconciliation, 두 건수를 더한 total_unresolved |

항목에는 notification_id, transaction_id, reasons를 그대로 둔다. 거래를 만들지 못하면
transaction_id는 null이다. 한 항목에 여러 사유가 있어도 전체 사유를 유지하고 한 번만 센다.
일반 입출금의 경제적 의미, 형식·금액·방향·통화·발생 여부 문제 및 새로 추가된 미해결 사유는
모두 사용자 검토가 우선이다. 한 알림에 결제와 캐시백이 함께 있으면 각 파생 거래를 따로 판정한다.

`notification-provisional`의 review_status는 needs_review, pending_reconciliation 또는
사유가 없는 경우 null이다. `notification-parse`에는 두 상태의 진단 사유가 모두 남는다.
월이 지나거나 발급 자료를 확보해도 대기 항목을 자동 전환하지 않는다. 기존 만료 기준은 유지한다.
정본 자동 대조, 시간 보정, 통계 합산이나 상태 저장은 하지 않는다.

## Phase 6-3B — 알림 임시 거래와 월별 정본 식별

`node scripts/ledger.js notification-reconcile 2026-12`는 읽기 전용이다. 한 SQLite 읽기
트랜잭션 안에서 현재 월별 선택과 Phase 2~5 판정, 만료 전인 Phase 6-2A 거래를 다시 읽는다.
정본 교체 시 다음 조회에 반영된다. 스키마 v59에 결과를 쓰지 않는다.

- summary와 by_type에 total, confirmed, suggested, pending, conflict 건수를 제공한다.
  transactions에는 파생 거래 ID, 알림 ID, 유형, 부호 있는 금액, notification_at,
  coverage, reconciliation_status, reasons와 candidates가 있다.
- confirmed는 추가 식별 근거가 있고 양방향으로 유일한 경우다. suggested는 반대 근거가
  없는 단일 확인 후보이며 자동 연결하지 않는다. pending은 원본이나 식별 근거 부족,
  conflict는 복수 후보·점유 경쟁·근거 충돌이다. 가까운 순서나 점수로 결정하지 않는다.
- 후보별 reference와 Phase 2 counterpart는 한 후보에 속한다. match_status, match_stage,
  관련 원본, 수동 판정 ID, 보조 원본, blockers와 conflicts를 유지한다. 비교값 true,
  false, null은 각각 일치, 불일치, 미확인이다. CLI에서는 시트명을 파일별 출력 순번으로
  치환하며 자유 입력 문자열, 거래 상대방, 계좌번호, 실제 잔액을 출력하지 않는다.
- review_status와 review_reasons는 기존 값이다. post_review_status와 post_review_reasons는
  confirmed 캐시백 입금의 cashback_credit_unknown만 제거해 계산한다. 일반 입출금의
  경제적 의미와 환급·취소의 원거래 귀속은 별도 판단으로 남긴다. 기존 검토함은 그대로 둔다.

### 시간과 원본 범위

delta_seconds는 notification_at에서 KST 원본 시각을 뺀 초다. 수신 시각은 거래 시차 계산에 쓰지 않는다.
일반 후보는 ±60초, 자동 연결은 ±5초이며 경계를 포함한다. 분 단위는 가능한 차이 구간
delta_interval(하한 제외, 상한 포함)으로만 추천하고 날짜뿐인 원본은 후보에서 뺀다.
독립 대중교통 캐시백은 ±900초까지 추천만 한다. 이용일에서 지급 시각을 추정하지 않는다.
인접 월의 정본과 경쟁 알림도 조사하고 결과는 요청한 KST 월의 알림만 반환한다.
coverage는 알림 날짜의 토스 정본 범위다. covered, outside_partial_period, missing_source를 구분한다.

내부 호출 `reconcile(db, month, { cutoff, now, routes })`의 선택적 cutoff는 KST
YYYY-MM-DDTHH:mm:ss다. notification_at, received_at, server_received_at(Unix 밀리초)이
모두 cutoff 이하인 알림만 후보 생성과 점유 경쟁에 참여한다. 과거 JSONL의 서버 확보 시각은
실제 가져온 시각이다. cutoff가 없는 조회에는 이 제한을 적용하지 않는다.
cutoff 이후 은행 거래·가져온 파일·기록한 수동 판정도 배제한다.
나중에 추가된 파일이나 판정이 있으면 메모리에 해당 시점까지의 가계부 자료만
투영해 기존 분류기를 실행한다. v59에 정본 선택 이력이 없으므로 교체 전 선택이나 과거
계좌 설정을 복원하지 않는다. now는 만료 검사에 사용하며 기본값은 조회 시각이다.
routes는 기존 간편결제 경로 규칙이다. CLI는 현재 정본과 기본 경로 설정을 사용한다.

### 유형별 추가 근거

통화와 부호 있는 금액, 계좌와 거래 방향이 맞아야 한다. 토스의 원화 전용 NULL 통화를
인정한다. 알림에 계좌번호가 없어서 토스 계좌 별칭이 하나의 로컬 money 계좌로 모이고
알림에 토스뱅크 단서가 있을 때만 계좌를 확인한다. 여러 계좌 중 시각으로 고르지 않는다.
제외 계좌, 기존 관계·저축·수동 판정과의 충돌, Phase 2 충돌은 자동 연결하지 않는다.

- 체크카드는 결제수단과 결제 직후 잔액 또는 정규화 가맹점 일치를 확인한다.
  양쪽 잔액이 다르면 충돌이다. PG명이나 카카오_TOSS만으로 실제 가맹점을 판정하지 않는다.
- 동반 캐시백은 같은 알림의 결제가 confirmed이고 같은 계좌의 별도 캐시백 입금임이
  명확해야 한다. 6-3A에서 동반 9건과 독립 교통 2건은 모두 토스의 프로모션입금,
  뱅크샐러드의 수입으로 기록됐고 거래명은 양쪽 모두 카드 캐시백이었다.
  출처별 유형과 거래명을 함께 확인한다. Phase 2에서 묶인 두 원본의 근거가 상충하면
  자동 확정하지 않는다. 프로모션입금에는 복권 당첨금도 포함된다.
  일반 입금은 적요가 캐시백과 일치해도 cashback_type_missing으로 보류한다.
  독립 교통 여부는 알림에서 구분하며 원본 형식이 일치해도 추천만 한다.
  표시 잔액은 결제 직후 기준이다. 중간 거래가 있으면 단순 가산하지 않고
  자동 연결을 보류한다. 연결한 입금은 독립 교통 캐시백 후보에서 제외한다.
- 원클릭은 실제 가맹점 또는 명시적 경로를 비교한다. 간편결제 보조 행은 auxiliary에
  독립된 참조와 기존 보류 사유, 가맹점·경로 비교를 남긴다. 분 경계를 넘은 미연결 행도
  조사한다. 보조 행만으로 출금 원본을 대체하거나 Phase 5-2B 결정을 바꾸지 않는다.
- 일반 입출금은 정규화 상대방의 정확한 일치, 충전은 대상과 충전 문구, 교통 환급은
  환급금 입금 적요를 확인한다. 충전과 실제 지갑 지출은 분리하고 지출 근거와 충돌하면
  양쪽 참조를 남긴다. 근거가 부족한 부분 환불이나 결제 취소는 자동 연결하지 않는다.

향후 6-3C에서 정본의 기존 소비 분류와 미확보 기간 임시 결제를 한 금액으로 제공한다.
confirmed는 정본 한 번, suggested는 정본 우선, conflict는 중복 집계를 막고 검토 보류한다.
이번 조회는 소비·자산 합산, 수동 확정, 판정 저장을 수행하지 않는다.

## Phase 6-3C — 실시간 통합 소비

기본 화면과 향후 예산 계산의 기준값은 `summary.net_expense` 하나다. 통합 조회는 v59에서
읽기 트랜잭션 하나로 계산한다. 월별 정본·분류·수동 판정·자산·기존 stats 및 검토함은 그대로 둔다.
화면, 예산 기능, 판정 저장은 이 단계에 포함하지 않는다.

```bash
node scripts/ledger.js spending-combined 2032-04
node scripts/ledger.js spending-combined-detail 2032-04
node scripts/ledger.js spending-combined-review 2032-04
node scripts/ledger.js spending-combined 2032-04 --routes-stdin < ~/.config/galpi/routes.json
```

세 명령 모두 기존 간편결제 경로 배열을 --routes-stdin으로 받는다. CLI는 원문과 거래명,
상대방, 계좌번호, 잔액, 수동 메모를 출력하지 않는다. 시트와 자유 입력 카테고리는 출력별
순번을 사용한다. 내장 추천 카테고리와 미분류는 이름을 유지한다.

### 합계와 귀속

- canonical의 gross_expense, refund, net_expense는 동일 조건의 기존 statistics 결과다.
  기존 expense를 유지하며 환불은 정본 환불만 차감한다. 수동 판정, 제외, 간편결제 보조 행
  등은 기존 집계 계약을 따른다.
- supplemented는 알림으로 보완한 정본 출금 합계다. confirmed인 음수 원화 payment와
  동일 금액으로 연결된 포함 대상 money 계좌의 unclassified / insufficient_evidence만
  허용한다. 수동 판정 및 적용 실패, 관계·충돌, 관리 저축 후보, 제외 계좌·상대방,
  간편결제 연결과 충돌하면 보완하지 않는다. 금액과 발생 월은 정본 기준이다.
  supplement_evidence에 파서 근거별 보완 건수를 기록한다.
- provisional은 정본 미확보 기간에 대응 후보가 없는 음수 원화 payment 합계다.
  알림 발생 월을 사용한다. 제외 정책과 충돌하거나 같은 금액의 날짜 단위 원본 또는
  cutoff가 걸친 분 단위 원본으로 중복 가능성이 남으면 보류한다.
- gross_expense는 canonical.gross_expense + supplemented + provisional이다.
  net_expense는 gross_expense에서 canonical.refund를 뺀다. by_category에도 같은 세 금액을
  제공한다. 카테고리는 수동 판정, 연결된 결제·정본 분류, 알림 추천, 미분류 순으로 선택한다.
  카테고리 미확인은 소비를 막지 않는다.
- duplicates_prevented는 기존 지출에 confirmed로 연결되어 알림 추가를 막은 건수와 금액이다.
  추천·충돌을 중복 확정으로 세지 않는다. suggested와 conflict는 정본 소비를 유지하며
  알림을 더하지 않는다. 입출금·충전·캐시백·환급 후보·취소·포인트도 독립 소비로 더하지 않는다.
  캐시백은 결제액에서 차감하지 않는다.
- 결제에 붙은 포인트 적립·사용 가능 안내는 결제액을 그대로 유지하고 별도 금액을 만들지 않는다.
  가맹점명은 포인트 판정에서 제외한다. 실제 포인트 사용·차감·전액 결제는 알림으로
  소비를 추가하지 않는다. 현금 부담액이 불명확한 복합 결제는 cash_amount_unknown으로
  검토에 남기며, 기존 정본 금액과 분류를 유지한다.

### 조회 시점과 확보 범위

내부 함수 `spending(db, month, { now, cutoff, routes })`의 기본 조회는 알림 발생·수신·저장과
알림 판정 이력에 now(Unix 밀리초) 이하를 적용한다. 정본 조회와 반환 cutoff는 KST 초 단위를
유지한다. cutoff를 직접 지정하면 YYYY-MM-DDTHH:mm:ss의 해당 초 시작까지 포함한다.
만료 검사는 항상 now를 사용한다. 6-3B와 동일한 가용성 검사와 계좌 정책·경로를 사용한다. 이후 가져온 파일,
거래, 판정, 이후 발생·수신·저장된 알림은 제외한다. 파싱 실패 항목에도 이 조건을 적용한다.
교체 전 정본 선택과 과거 계좌 설정은 v59에서 복원하지 못한다.

대조는 인접 월 양쪽의 알림과 거래를 검토한다. confirmed는 정본 발생 월에 한 번만 귀속한다.
정본 통계의 분류 범위는 기존 stats처럼 요청 월에서 끝낸다. 이후 정본 추가나 교체 시
기존 임시 지출과 보완 지출을 처음부터 다시 계산한다.

토스 거래 정본의 선택 기간 밖은 uncovered다. 선택 기간 안에서 대응 거래가 없으면
unmatched_in_coverage로 검토한다. 부분 월 마지막 날은 실제 수록 거래로 확인되는 시점까지만
확보로 판단한다. 이후에는 uncertain_boundary로 보류한다. 마지막 거래를 종료 시각으로
간주하지 않는다. v59에는 토스의 정확한 거래 수록 종료 시각이 없다. 뱅크샐러드 발급 시각은
자산 스냅샷의 관측 시각이며 토스 거래의 종료 근거로 사용하지 않는다.

### 상세와 통합 검토

detail의 canonical에는 정본별 원래 분류와 effective_classification, 근거, 금액과 반영 여부가
있다. notifications에는 임시 거래별 대조 상태·후보·검토 사유와 추가 반영 여부가 있다.
알림의 included는 알림 자체에서 더한 금액이 있을 때만 참이다. 보완 금액은 정본 행에 표시한다.

review의 reviews는 파싱 실패, 대조 후 남은 사유, 추천·충돌, 미대조·경계 보류를 합친다.
원래 review_reasons와 post_review_reasons를 보존하며 같은 거래의 여러 사유는 한 항목으로
묶는다. 해소된 캐시백 입금 사유만으로 항목을 다시 만들지 않는다. 통합 status는 사용자 확인이
필요한 사유가 있으면 needs_review, 정본 대기 사유만 남으면 pending_reconciliation이다.
held는 두 상태의 합이고 conflicts는 그중 대조 충돌 건수다. 충전 충돌처럼 post_review_status가
null인 경우도 포함한다. Phase 5-3 검토함과 6-2A 원래 목록은 별개다.

## Phase 6-3D — 알림과 정본의 사용자 연결 (v60)

동일 거래 연결은 Phase 5-3 경제적 의미 판정과 별개다. 원본 거래·Phase 2 참조·기존 통계는
수정하지 않는다. 알림별 승인, 직접 연결, 거절 이력만 저장한다. 조회 시 원래 자동 대조와
유효 판정을 구분하고 같은 정본의 중복 점유, 결제와 캐시백의 관계를 다시 검사한다.

### 로컬 CLI

먼저 notification-reconcile에서 transaction_id와 후보의 target_key를 확인한다.
target_key는 원본 참조로 만든 불투명한 키다. 출력 순번이나 시트명으로 조립하지 않는다.
정본 교체 후에는 최신 조회 결과의 키를 사용한다. 아래 예시의 값은 가상이다.
입력은 소유자만 읽을 수 있는 저장소 외부 파일이나 파이프에서 JSON 한 개로 전달한다.

```bash
node scripts/ledger.js notification-reconcile 2032-04
node scripts/ledger.js notification-search < search.json
node scripts/ledger.js notification-approve < pair.json
node scripts/ledger.js notification-reject < pair.json
node scripts/ledger.js notification-link < pair.json
node scripts/ledger.js notification-decisions
node scripts/ledger.js notification-decision-history < filter.json
node scripts/ledger.js notification-decision-cancel < cancel.json
```

search.json 예시

```json
{
  "transaction_id": "notification:41:payment",
  "from": "2032-03-31",
  "to": "2032-04-02",
  "amount": -1200,
  "direction": "outflow",
  "account_id": 1,
  "description": "가상점",
  "transaction_type": "체크카드결제"
}
```

검색 기간과 transaction_id는 필수다. from과 to는 KST 날짜 양끝을 포함하고 여러 달을
지정할 수 있다. 선택 조건은 부호 포함 정수 금액, inflow 또는 outflow, 로컬 계좌 ID,
거래명 부분 일치, 거래 유형 정확 일치다. 현재 선택된 정본만 검색한다. Phase 2에서 짝지은
거래는 주원본 한 건으로 반환한다. 자동 시간 범위 밖의 행도 검색하며 linkable과 reason으로
연결 가능 여부를 표시한다. 원본 검색어·계좌번호·거래명·시트명·판정 복원 필드는 출력하지 않는다.

pair.json은 다음 모양이다. target_key에는 조회한 64자리 키를 넣는다.

```json
{"transaction_id":"notification:41:payment","target_key":"<candidate-or-search-key>"}
```

- approve는 해당 키가 현재 suggested인 경우에만 승인한다. reject는 현재 후보 한 쌍을
  거절한다. 승인 또는 직접 연결을 해제하려면 먼저 decision-cancel을 사용한다.
- link는 검색한 정본을 직접 지정한다. 다른 후보로 수동 연결을 변경하려면 최신 id와
  revision도 함께 넣는다. 기존 수동 연결을 덮어쓰는 새 판정은 허용하지 않는다.
- decisions는 현재 취소되지 않은 판정의 applied 또는 review 상태와 사유를 반환한다.
  decision-history는 create, change, cancel 전체 이력을 반환한다. 두 명령은 입력 없이
  전체를 조회하거나 transaction_id로 한정한다. 이력은 id로도 필터링할 수 있다.
- cancel.json에는 현재 판정의 id와 revision을 넣는다. 예를 들어
  `{"id":3,"revision":1}`이다. 거절 취소도 같은 명령을 쓴다. 해제 후에는 나머지 판정과
  현재 정본으로 다시 계산한다. 이전 자동 결과를 고정해 복구하지 않는다.
- search, approve, reject, link, decisions의 입력에 기존 간편결제 규칙 배열 routes를
  선택적으로 지정할 수 있다. 규칙은 영구 저장하지 않는다. 통합 조회에도 동일한 규칙을
  전달한다. 판정 쓰기는 로컬 CLI 전용이며 HTTP 수집 권한과 관계없다.

### 판정 보존과 복원

ledger_notification_decisions의 기본키는 (id, revision)이다. 알림의 AUTOINCREMENT ID와
역할, 판정 종류, 작업, 대상 원본 캡처, recorded_at(Unix 밀리초)을 보존한다. 변경 전 최초
참조는 첫 버전에 남긴다. 원본 알림 본문은 복제하지 않는다. 알림 삭제를 막는 외래키가
없으므로 기존 만료 정리를 그대로 실행할 수 있다. 원본과 파생 역할이 없으면 재적용하지 않는다.

등록·변경·해제는 BEGIN IMMEDIATE 안에서 처리한다. 저장 직전의 후보와 정본을 확인하며
등록·변경 후에도 전체 점유를 재검증해 실패하면 롤백한다. 같은 유효 판정의 재시도와 반복
취소는 새 이력을 만들지 않는다. cutoff 이하의 이력만으로 ID별 최신 버전을 선택한다.
이전 정본 선택 이력과 과거 계좌 설정을 복원할 수 없는 기존 제약은 유지한다.

Phase 5-3의 capture와 resolver로 최초 참조와 매핑을 검사한다. 정본이 바뀌면 양쪽에서
동일한 원본 식별 필드가 유일할 때만 복원한다. 매핑 변경, 누락, 내용 변경, 중복, Phase 2
보조 원본 전환, 충돌과 역할 소실은 review로 남긴다. 승인과 거절에 같은 원칙을 적용한다.

### 점유와 소비

- 시간 차이나 가맹점 불일치는 사용자가 확인할 수 있다. 통화·부호·금액·계좌, 제외 정책,
  수동 판정 충돌, 이체·충전·환불·저축·관리 자산 관계, 이미 점유된 원본은 보호한다.
  다른 알림이 확정한 원본은 자동으로 가져오지 않는다. 충전과 지갑 구매는 별개의 거래다.
- 거절은 해당 조합만 후보에서 뺀다. 자동 근거에는 원래 후보를 보존한다. 충돌에서 한 건만
  남아도 prior_conflict로 자동 확정을 막는다. 거절만으로 정본 소비나 알림을 삭제하지 않는다.
- notification-reconcile과 spending-combined-detail의 알림은 confirmation_source로
  automatic과 manual을 구분한다. 판정이 개입한 경우 automatic에 기존 대조, decisions에
  판정 버전·복원 결과를 표시한다. 통합 검토 목록에도 해당 근거가 남는다.
  spending-combined의 summary.decisions는 해당 월에 귀속된 임시 거래의 승인·직접 연결·
  거절·판정 재검토 건수를 센다. 파생 거래가 사라진 판정은 notification-decisions에서 확인한다.
- 유효한 수동 연결은 정본 발생 월에 귀속한다. 6-3C의 중복 방지와 보완 조건을 그대로 쓴다.
  독립 교통 캐시백은 사용자가 입금을 확인하면 cashback_credit_unknown만 해소한다.
  동반 캐시백은 결제 연결과 잔액 흐름을 다시 검사한다. 개인 입금의 경제적 의미나
  환급의 원거래 귀속은 입금 연결만으로 해결되지 않는다.
- 동반 캐시백의 수동 연결 가능 여부는 검색·승인·직접 연결·정본 교체 후 복원에서 같은
  기준으로 검사한다. 원본 시각은 기록된 정밀도의 구간으로 비교한다. 예를 들어 12시 00분
  입금은 12시 00분 59초 결제와 선후관계가 불명확하지만 12시 01분 00초 결제보다는
  명백히 이르므로 후자의 연결은 차단한다. 임의의 초를 채우지 않는다.
  같은 계좌의 다른 거래가 두 구간 사이에 있었을 가능성이 없으면 시각 정밀도와 관계없이
  결제 직후 잔액과 캐시백 입금 후 잔액의 모순을 검사한다. 모순이 확인된 기존 판정은
  이력을 유지하고 재검토로 돌린다. 분 단위 자동 추천과 독립 교통 캐시백 정책은 유지한다.

## Phase 7-1 — 월 소비 예산과 카테고리 배정 (v61)

### 설정과 이력

`ledger_budget_events`는 설정·해제·이동을 추가 기록한다. 적용 월(month)과 기록 시각
(recorded_at, Unix 밀리초)을 분리한다. 같은 밀리초의 변경은 id 순서로 적용한다.
기본값(default)은 조회 월 이하에서 가장 늦은 적용 월의 설정을 쓴다. 해당 시작 월부터
다음 기본 변경 전까지 반복하며 기본 해제도 같은 방식으로 중단한다. 월별 예외(override)는
해당 월 전체에서 우선하고 해제하면 기본값으로 복귀한다. 전체와 각 카테고리는 독립적이다.
동일 설정이나 해제의 재시도는 이력을 추가하지 않는다.

통합 소비의 카테고리 이름을 그대로 키로 사용한다. category를 생략하면 전체 예산이다.
manual은 amount, 전체 예산의 calculated는 expected_income에서 Phase 7-3B의 유효 저축액을 뺀 금액을
사용한다. 입력액은 0 이상인 원화 안전 정수다. 실제 입금 및 저축 실적은 계산에 쓰지 않는다.
계산 부족액은 음수로 유지한다. 미설정은 null이며 0원과 구분한다.

이동은 한 행에 출발·도착과 양의 이동액을 함께 기록한다. 지정 월의 기본 또는 예외 배정에만
증감을 적용한다. 미설정 목적지는 0원에서 시작한다. 출발 배정이 음수가 되면 거부한다.
이동 뒤 설정을 변경해도 해당 월의 이동은 유지하며 이후 월의 기존 이동까지 검증한다.
잔여 소비 한도는 음수여도 된다. 등록은 즉시 쓰기 트랜잭션 안에서 처리한다.
request_id는 이동마다 새로 정하고 재시도 시 유지한다. 같은 ID로 다른 이동을 요청하면 거부한다.

### CLI

등록 명령은 보호된 표준입력에서 JSON 객체 하나를 읽는다. 아래 값은 가상 예시다.

```bash
node scripts/ledger.js budget-set < default.json
node scripts/ledger.js budget-set < cafe.json
node scripts/ledger.js budget-set < override.json
node scripts/ledger.js budget-cancel < cancel.json
node scripts/ledger.js budget-transfer < move.json
node scripts/ledger.js budget-list 2032-04
node scripts/ledger.js budget-history
node scripts/ledger.js budget-summary 2032-04
node scripts/ledger.js budget-summary 2032-04 --cutoff 2032-04-15T12:00:00 --routes-stdin < routes.json
```

| 파일 | 표준입력 예시 |
|---|---|
| default.json | `{"scope":"default","month":"2032-04","mode":"calculated","expected_income":2000000,"savings_goal":800000}` |
| cafe.json | `{"scope":"default","month":"2032-04","category":"카페","mode":"manual","amount":80000}` |
| override.json | `{"scope":"override","month":"2032-04","mode":"manual","amount":1100000}` |
| cancel.json | `{"scope":"override","month":"2032-04"}` |
| move.json | `{"month":"2032-04","from":"카페","to":"교통","amount":10000,"request_id":"move-01"}` |

list는 지정 월의 적용 설정, history는 전체 변경 기록을 반환한다. 세 조회 명령은 읽기 전용이며
선택적인 --cutoff에 KST 초 단위 시각을 받는다. 해당 초 시작까지 기록된 설정과 이동만 쓴다.
기본 조회에는 now의 밀리초를 유지한다. summary의 --routes-stdin은 기존 결제 경로 배열을 받는다.
CLI는 자유 입력 카테고리를 출력별 순번으로 가리고 이동 요청 ID는 출력하지 않는다.

### 소비와 잔여 예산

같은 읽기 트랜잭션에서 spending의 summary.net_expense와 by_category별 net_expense만 사용한다.
총액에서 카테고리 배정을 차감하지 않는다. 예산 없는 카테고리 소비도 포함한다. 환불로 순지출이
음수이면 잔여액이 증가한다. setting에 출처와 event_id, transfer_ids를 제공한다.
remaining은 배정액에서 순지출을 뺀 값이고 over_budget은 초과분이다. usage_percent는
양수 예산에서만 백분율로 계산한다. allocation_difference는 전체 예산에서 배정 합계를 뺀 값이며
양수분은 unallocated, 음수분의 크기는 overallocated로 제공한다. 자동 재배분은 없다.

KST 기준 오늘을 포함한 남은 일수로 음수가 아닌 잔여액을 나누고 원 단위로 내린다.
미래 월은 전체 일수, 지난 월은 0일이다. 지난 월 또는 예산 미설정이면 daily_available은 null이다.
정기지출 예상액(recurring_expense_forecast) 차감은 아래 Phase 7-2A 계약을 따른다.
기존 정본 교체·계좌 설정의 과거 복원 한계는 통합 소비와 같다.

## Phase 7-2A — 월별 정기지출과 납부 확인 (v62)

### 설정 및 판정 이력

`ledger_recurring_events` 한 표에 정의·종료·월별 예외·건너뛰기·직접 연결·해제 이력을
추가한다. recurring_id는 정기지출 식별자이고 id는 변경 이력 식별자다. 자동 판정과
평균은 저장하지 않는다. 조회 시점까지의 이력을 recorded_at(Unix 밀리초), id 순으로
읽는다. 같은 적용 월에서는 마지막 변경이 우선하며 다음 적용 월의 정의는 유지된다.
기본 조회는 now 이하, 명시적 --cutoff는 KST YYYY-MM-DDTHH:mm:ss의 초 시작까지 포함한다.
기존 정본 교체 및 계좌 설정의 과거 복원 한계는 그대로다.

### CLI

쓰기 명령은 JSON 객체 하나를 보호된 표준입력에서 읽는다. 다음은 가상 입력이다.

```bash
node scripts/ledger.js recurring-set < recurring.json
node scripts/ledger.js recurring-override < bill.json
node scripts/ledger.js recurring-skip < skip.json
node scripts/ledger.js recurring-end < end.json
node scripts/ledger.js recurring-list 2032-04
node scripts/ledger.js recurring-history
node scripts/ledger.js recurring-summary 2032-04
node scripts/ledger.js recurring-summary 2032-04 --cutoff 2032-04-15T12:00:00 --routes-stdin < routes.json
node scripts/ledger.js recurring-link < link.json
node scripts/ledger.js recurring-unlink < unlink.json
node scripts/ledger.js budget-summary 2032-04
```

| 파일 | 예시 |
|---|---|
| recurring.json | `{"name":"가상 요금","kind":"variable","category":"공과금","amount":30000,"due_day":31,"month":"2032-04","end_month":"2033-03","account_id":1,"rule":{"description":"가상요금"},"memo":"고지 확인"}` |
| bill.json | `{"recurring_id":1,"month":"2032-04","amount":28000,"due_day":22}` |
| skip.json | `{"recurring_id":1,"month":"2032-04","skipped":true}` |
| end.json | `{"recurring_id":1,"month":"2032-09"}` |
| link.json | `{"recurring_id":1,"month":"2032-04","target_key":"notification:41:payment"}` |
| unlink.json | `{"recurring_id":1,"month":"2032-04"}` |

- set은 ID 생략 시 새 항목을 만든다. 변경은 기존 recurring_id와 전체 정의를 전달한다.
  month부터 적용하고 선택한 end_month까지 포함한다. end의 month는 처음 적용하지 않을 월이다.
  account_id, rule, memo, end_month는 선택이다. 금액은 0 이상인 안전 정수다.
- override는 그 달만의 금액과 예정일을 대체한다. 두 필드를 모두 생략하면 원래대로 돌아간다.
  skip은 해당 월만 건너뛰고 skipped=false로 취소한다. 건너뛰는 동안 연결은 적용하지 않는다.
- list와 history도 --cutoff를 받는다. summary에서 payments의 target_key를 확인하고
  link에 전달한다. 연결 변경은 먼저 unlink한다. 해제 뒤에는 자동 조건을 다시 평가한다.
  연결 요청의 routes는 선택적인 기존 결제 경로 규칙 배열이다. CLI는 이름·메모·계좌·규칙·
  원본 복원 필드를 출력하지 않으며 자유 입력 카테고리는 출력별 순번으로 가린다.

### 월별 계산

- 1~31일 중 해당 월에 없는 날은 말일로 맞춘다. 예정일 당일까지 scheduled,
  KST 다음 날부터 overdue다. 지나간 예정액도 유지한다. skipped와 paid는 예상 합계에서 뺀다.
- fixed는 등록액이 필요하다. variable은 월별 고지액, 기본 직접 입력액, 대상 월 직전
  3개 완료 월의 같은 ID 납부 확인액 평균 순이다. 평균은 원 단위 반올림한다. 한 달이라도
  미확인·건너뛰기·미완료라면 평균은 미확인이다. estimate_source와 previous_payments로
  근거를 확인한다. 납부액은 실제로 연결된 지출의 양수 금액이다.
- spending의 실제 총지출에 포함된 정본과 임시 결제만 연결한다. 정본 자동 연결은 등록한
  출금 계좌와 월내 양방향 유일성이 필요하다. 적요는 정확 일치를 우선하며 아래 7-2C의
  고정형 결제대행사 교체 조건만 예외로 허용한다. 고정형은 예상액도
  일치해야 한다. 예정일과 금액으로 거래를 추론하지 않는다. 계좌를 확인할 수 없는 임시
  소비는 직접 연결만 가능하다. 등록 규칙과 일치하나 근거가 부족하거나 후보 경쟁·관계
  충돌이 있으면 review로 보류한다. 규칙이 없으면 사용자가 직접 연결한다.
- 직접 연결은 쓰기 트랜잭션에서 기존 점유와 보호 관계를 검사한다. 정본은 decision-identity의
  capture/resolver로 양쪽 원본의 유일성과 계좌를 재검증한다. 임시 거래는 파생 ID로
  확정 대조된 같은 월의 정본 소비를 따라간다. 누락·중복·다른 월 귀속은 재검토한다.
- budget-summary의 remaining은 기존 순지출 차감 결과다. recurring_expense_forecast는
  미납 예상액이고 available_after_recurring은 remaining에서 이를 한 번 뺀 값이다.
  daily_available은 이 값의 음수 부분만 0으로 제한한 뒤 남은 일수로 나눠 내린다.
  미설정 예산이나 과거 월의 하루 사용 가능액은 null이다. 예상 미확인 또는 연결 검토가 있으면
  예정액 합계와 차감 후 금액 및 하루 사용 가능액은 null이다. recurring.known은 검토 중인
  금액도 포함한 산출 가능 소계이고 unknown과 review는 항목 ID 목록이다. 등록 항목이 없으면
  예정액은 0이다. 실제 소비·정본 분류·대조 결과·카테고리 배정은 변경하지 않는다.

## Phase 7-2B — 반복 소비에 근거한 정기지출 추천 (v63)

### 조회와 근거

KST 조회 월 직전 6개 달을 최신 월부터 검사한다. 명시한 cutoff는 해당 초 시작까지,
기본 시점은 now 밀리초까지 적용한다. 기존 통합 소비와 동일한 경로 규칙을 사용한다.
정본 교체 이력과 계좌 설정을 과거 시점 그대로 복원하지 못하는 기존 제약은 유지한다.

- spending의 실제 지출 중 계좌와 원본이 확인된 expense만 쓴다. 단독 임시 소비,
  미분류 보완, 환불·저축·이체·충전, 제외·검토·보호 관계, 납부 점유 원본은 제외한다.
  카테고리로 배제하지 않는다. 계좌와 normalizeMerchant로 정규화한 적요를 묶고,
  거래처가 비거나 결제대행사 등 일반 명칭만 남으면 보류한다.
- 가장 최근 완료 월이 반드시 포함된다. 고정형은 동일 금액 2개월 이상, 변동형은
  해당 계좌와 거래처에서 매월 단 한 건씩 3개월 이상 연속해야 한다. 다른 거래를
  제외한 결과 한 건만 남은 달도 변동형 근거로 사용하지 않는다. 빈 달은 건너뛰지 않는다.
- 예정일 1~31일을 각각 모든 달에 고정해 적용한다. 각 달의 말일로 보정한 뒤 ±5일
  양끝을 포함한다. 같은 원본 조합의 가능한 예정일을 모으고 긴 연속 구간을 우선한다.
  실제 말일은 31일로 보고 관측일의 상위 중앙값이 가능하면 사용하며, 아니면 가능한
  예정일의 상위 중앙값을 탐색 기준으로 쓴다. 동일 집합은 고정형 우선이다. 월내 후보 중복은
  ambiguous_month, 서로 다른 패턴의 원본 공유는 shared_transaction으로 held에 남긴다.
- recommendations는 계좌·거래처 근거, 유형, 시작·최근 월, 개월 수, 예상액, 예정일,
  월별 금액·결제일·원본 참조 키를 제공한다. 변동형은 7-2A의 직전 3개월 평균을 쓴다.
  등록된 정의 및 유효 승인과 같은 패턴은 다시 제안하지 않는다.
- 기존 변동형 정의는 금액과 관계없이 해당 계좌·거래처의 후보 결제일을 월별 말일로
  보정한 기존 예정일과 비교한다. 모두 ±5일 이내면 중복으로 제외하고, 일부만 겹치면
  variable_date_overlap으로 보류한다. 모두 범위 밖이면 독립 패턴을 추천할 수 있다.
  기존 납부 점유·보호 관계와 승인·거절 이력에 따른 제외 조건은 그대로 적용한다.

### CLI와 사용자 판정

```bash
node scripts/ledger.js recurring-recommendations
node scripts/ledger.js recurring-recommendations --cutoff 2032-04-01T00:00:00 --routes-stdin < routes.json
node scripts/ledger.js recurring-approve < approval.json
node scripts/ledger.js recurring-reject < decision.json
node scripts/ledger.js recurring-dismissed
node scripts/ledger.js recurring-restore < decision.json
```

조회는 읽기 전용이다. dismissed도 --cutoff를 지원한다. CLI는 계좌·상호·원본 적요를
출력하지 않고 카테고리는 기존 방식으로 가린다. 원본 참조는 target_key를 사용한다.
쓰기 입력은 보호된 표준입력 JSON 객체다. 다음 예시의 recommendation_id는 실제 조회
결과의 키로 대체한다. 복구할 때는 dismissed에 표시된 최초 거절 키를 사용한다.

```json
{"recommendation_id":"조회한 추천 키","name":"가상 구독","category":"구독","due_day":20,"rule":{"description":"가상서비스_KCP"}}
```

승인은 이름·카테고리·예정일을 생략하면 제안값을 사용한다. rule은 명시적으로 확인한
과거 원본 적요 한 개만 받는다. 생략하면 미래 자동 납부 규칙을 만들지 않는다.
거절·복구는 recommendation_id만 필요하다. 조회 시 경로 규칙을 사용했다면 승인·거절
입력의 routes에 같은 배열을 넣는다. 승인 직전 현재 후보와 원본 키를 다시 계산한다.
7-2A의 set과 월별 link를 하나의 즉시 쓰기 트랜잭션에서 실행한다. 첫 확인 월부터
반복하며 변동형의 기본 금액은 비워 둔다. 과거 연결 실패 시 등록 전체를 되돌린다.
같은 추천 키로 재승인해도 정의가 늘지 않는다. 이전 cutoff에는 소급 등록이 보이지 않는다.

ledger_recurring_decisions에는 승인·거절·복구 이력과 식별 근거만 기록한다. 추천 목록은
저장하지 않는다. 거절은 계좌·정규화 거래처·유형·고정형 금액의 해시와 공통 예정일 범위
겹침으로 식별한다. 분석 월과 가져오기 ID는 이 기준에 포함하지 않는다. 금액 또는 예정일
범위가 구별되는 독립 구독은 유지한다. 명시적으로 복구하면 현재 자료로 다시 계산한다.

## Phase 7-2C — 추천 예정일과 독립 구독의 납부 판정 (v63)

- 공통 ±5일 탐색 기준일 `search_day`와 거절 패턴의 날짜 범위는 유지한다.
  `due_day`는 실제 결제일의 최빈값 중 관측일 중앙값에 가장 가까운 날이다.
  동률이 남으면 `due_day`는 null이고 `due_day_choices`에 후보를 표시한다.
  이때 승인하려면 예정일을 직접 입력한다. 모든 결제가 실제 말일일 때만 말일 규칙으로 31일을 제안한다.
- 고정형은 매월 단일 결제면 연속 2개월, 같은 계좌·정규화 거래처에서 복수 결제가
  있는 달이 하나라도 있으면 연속 3개월이 필요하다. 후자의 2개월 패턴은
  `multiple_payments_need_three_months`로 보류한다. 보호·점유 거래를 걸러내기 전에
  월별 건수를 센다. 변동형은 계속 매월 단일 결제 3개월이 필요하다.
- 추천에서 적요 전체가 취소·환수·정산 조정 처리 문구인 경우를 제외한다.
  금액 하한은 없다. 기존 거래 분류와 소비에는 영향을 주지 않는다.
- 같은 적요의 고정형 자동 납부 후보는 금액까지 일치해야 거래를 점유할 수 있다.
  일치 거래가 없고 다른 항목의 후보에도 속하지 않는 금액 차이는
  `amount_mismatches`에 남겨 요금 변경 가능성을 검토한다.
- 내부 정기지출 조회의 payments는 원본 `description`과 납부 확인된 정의의
  `service_name`을 구분한다. 서비스명은 현재 연결된 정의의 name에서 읽으며
  연결이 없거나 검토 중이면 null이다. CLI는 두 필드를 숨긴다.
  거래처 비교에는 원본 적요와 명시한 적요 규칙을 사용하며 서비스명은 사용하지 않는다.

### 고정형 납부의 결제대행사 변경과 취소 적요

- 기존 수동 연결과 적요 정확 일치 후보를 먼저 검사한다. 정확 일치 후보가 여러 건이거나
  보호·점유 충돌로 보류된 경우에는 다른 경로로 우회하지 않는다.
- 고정형에 유효한 정확 일치 후보가 없을 때만 등록한 원본 적요 끝의 `_KCP`와
  `_KICC`를 서로 바꿔 비교한다. 접미사 앞 원문이 공백까지 동일하고 정규화 거래처도
  같아야 한다. 다른 경로와 접미사 생략, 변동형, 임시 알림 단독 소비에는 적용하지 않는다.
- 실제 소비에 반영된 같은 달 정본에서 명시한 계좌와 유효 예상액이 일치해야 한다.
  월별 예외와 말일 보정을 적용한 예정일 전후 5일을 포함한다. 추가 후보 전체를 함께
  평가하고 양방향으로 유일한 경우에만 연결한다. 같은 금액과 대체 적요가 날짜 범위 밖에만
  있으면 outside_due_window로 재검토한다. 계좌 미확인, 복수 후보, 점유 경쟁과 보호 관계,
  알림 대조 추천·충돌이 남으면 review로 보류한다.
- 자동 납부의 `match_basis`는 원문 일치 시 `exact`, 접미사 교체 시 `kcp_kicc`다.
  기존 paid 경로에서 예정액만 해제한다. 적요 규칙을 다시 쓰거나 소비를 생성하지 않는다.
- 체크카드 복권 당첨 취소 처리 문구 전체가 일치하면 추천 분석에서 제외한다.
  거래 금액, 상호 내 취소 단어만으로 제외하지 않는다. 소비·분류는 그대로 유지한다.

## Phase 7-3A — 저축·자산 목표 (v64)

같은 유형의 목표를 여러 개 둘 수 있다. 목표마다 독립적인 goal_id를 발급한다.
목표는 자산의 현재 상태를 조회한다. 금액을 배정하거나 이체하지 않으며 소비, 납입,
이자, 예산을 생성하거나 수정하지 않는다. include_in_budget의 기본값은 false이고
true이면 Phase 7-3B에서 계산형 전체 예산을 조회할 때 월 계획액을 반영한다.

### 설정과 조회

민감한 인수는 보호된 파일이나 파이프로 JSON을 전달한다. CLI는 이름과 메모를 숨긴다.

```bash
node scripts/ledger.js goal-set < goal.json
node scripts/ledger.js goal-list 2032-01
node scripts/ledger.js goal-progress 2032-01 < goal-id.json
node scripts/ledger.js goal-summary 2032-01 --cutoff 2032-01-31T23:59:59
node scripts/ledger.js goal-history
node scripts/ledger.js goal-checkpoint < goal-id.json
node scripts/ledger.js goal-close < goal-id.json
```

신규 goal-set 입력 예시

```json
{"month":"2032-01","name":"가상 순자산 목표","type":"net_worth","target_amount":12000000,"deadline":"2032-12","mode":"automatic"}
```

```json
{"month":"2032-01","name":"가상 납입 목표","type":"managed_asset","asset_id":1,"target_amount":3000000,"mode":"manual","monthly_amount":250000,"include_in_budget":false,"memo":""}
```

- 목표 금액은 양의 원화 안전 정수다. manual의 월액은 0 이상 안전 정수다.
  deadline은 생략하거나 null로 지울 수 있고 최초 시작 월보다 빠를 수 없다.
- goal-id.json은 `{"goal_id":1}` 형태다. 변경은 goal-set에 goal_id와 변경 필드를
  전달한다. 예를 들어 `{"goal_id":1,"month":"2032-03","target_amount":15000000}`으로
  3월부터 상향한다. 변경과 종료에서 month를 생략하면 현재 KST 월이다.
  유형·대상·최초 시작 월은 고정하고 설정은 적용 월 순으로 추가한다. 동일 신규 정의,
  현재 설정과 같은 변경 및 동일 종료 요청은 기존 이력을 반환한다.
- ledger_goal_events에 set, close, checkpoint를 순서대로 남긴다. 적용 월과 실제 기록
  시각(recorded_at, Unix ms)을 구분한다. 조회 명령은 DB를 읽기 전용으로 열고
  KST 초 단위 --cutoff를 받는다. 기본 조회는 현재 ms까지 포함한다.
  goal-list와 goal-summary, goal-progress는 현재 시각, 명시한 cutoff, 대상 월의 KST
  마지막 밀리초 중 가장 이른 시각까지 기록된 동일한 목표와 설정 버전을 사용한다.
  이후 소급 등록·변경·종료는 과거 월에 유입되지 않는다. goal-history는 월말 제한 없이
  조회 시각까지 기록된 전체 이력을 보여 준다.
- 미래 종료 예약은 기록한 시점부터 이력에 보이며 적용 월 첫날 KST 0시부터 종료된다.
  그 전에는 활성 목표의 현재 월 checkpoint와 기존 설정 순서를 지키는 종료 월 이전
  설정 변경이 가능하다. 종료 예약을 다른 월로 덮어쓸 수 없다. 종료 적용 후에는
  과거 월로 소급하는 설정 변경과 checkpoint도 차단한다.
- scheduled, active, achieved, overdue, closed를 구분한다. 기한이 지났어도
  현재 미달성이 확인되어야 overdue다. 달성은 종료를 발생시키지 않는다.
  현재 achieved는 자료 부족 시 null이다. achieved_at은 저장된 달성 관측 시각 목록이다.
  목표 상향 직전 달성도 previous_achieved_version으로 남긴다.

### 자산 근거와 월 계획

- net_worth는 발급·가져오기 시각이 기준 이하인 최신 발급 시점의
  asset-balances.combined를 사용한다. 부채, 제외 정책, 관리 자산이 반영된 금액이다.
  최신 시점이 partial이면 이전 확정액으로 바꾸지 않는다. managed_asset은 history의
  manual_balance 또는 transaction_tracked 잔액을 사용한다. 납입 원금에 검산액이나
  미확인 이자를 더하지 않는다. 관측 기록이 전혀 없는 경우, 실제 0원, 해당 월의
  월 단위 기록이 아직 불확실한 경우를 구별한다.
- asset_as_of는 순자산 발급 시각 또는 관리 자산의 마지막 반영 시점이다.
  asset_status와 reasons로 확인 상태를 나타내고 partial의 known_amount는 참고용이다.
  확정 current_amount가 없으면 부족·초과·달성률은 null이다. 부족과 초과는 각각
  목표에서 현재액, 현재액에서 목표를 뺀 양의 부분이다. 순자산과 차액은 십진 문자열로
  유지한다. progress_percent는 정수 연산으로 소수점 6자리까지 버림 표시하며 100%를
  넘을 수 있다. 달성 판정과 올림은 표시값을 사용하지 않는다.
- 월초 기준액으로 목표 부족액을 현재 월부터 기한 월까지의 개월 수로 나누어 원 단위
  올림한다. 안전 정수를 초과하는 결과는 문자열이다. 기한 없음·경과·미확인은 자동액이
  null이고 달성 시 0원이다. manual은 직접 지정한 값을 쓴다.
- 월중 등록 및 금액·기한·방식·직접 월액 변경은 등록 시점에 새 계획을 기록한다.
  이름·메모 변경은 기존 계획을 유지한다. plan에는 basis_at, observation,
  remaining_months, recommended_amount를 남긴다. 월중 잔액이 변해도 저장된 계획은
  고정한다. 현재 recommended_amount는 자동 목표가 달성되면 0, 현재액 미확인 시
  null로 표시하고 원래 계획은 유지한다.
- Phase 7-3C부터 서버가 월초에 자동 기록하며 goal-checkpoint로도 실행할 수 있다.
  조회에서 plan.event_id가 null이면 아직 저장하지 않은 계산이다. checkpoint는 현재
  월의 월초 근거와 현재 관측값을 기록한다. 이후에도 달성을 보존할 때 실행한다.
  변동 없는 반복 기록은 생략한다. 읽기 조회만 거쳐 지나간 달성은 자동 기록되지 않는다.
- v63의 관리 자산 기록·정본·계좌 설정으로 과거 DB 상태를 완전히 복원할 수 없다.
  v64는 ledger_goal_inputs 한 행에 마이그레이션 이후 자산 계산 입력의 마지막 변경
  시각을 트리거로 기록한다. 이전 입력값은 복제하지 않는다. 확인 시점 이후 관련 표가
  바뀌면 저장된 해당 시점의 근거가 없는 과거 계산은 historical_inputs_unavailable로
  보류한다. 다른 계좌의 변경도 이 보수적 제한에 걸릴 수 있다. 늦게 실행한 checkpoint로
  현재액을 월초에 소급하지 않는다. 목표 조회와 checkpoint는 예산 설정을 변경하지 않는다.

## Phase 7-4A — 발급 파일별 거래 증분 갱신 (v65)

토스와 뱅크샐러드에서 기본 최근 1년 범위를 그대로 발급한다. 가져오기와 정본 반영은
별개다. 기존 가져오기 또는 메일 수집으로 저장된 **가져오기 ID**마다 한 번 실행한다.
월별로 파일을 분할하거나 마지막 거래일을 찾아 발급 시작일을 조정할 필요가 없다.

```sh
node scripts/ledger.js refresh 41
node scripts/ledger.js refresh 42
node scripts/ledger.js refresh-report 42
```

- refresh는 한 파일의 전체 기간을 하나의 즉시 쓰기 트랜잭션에서 처리한다.
  원본 발급 기간, 이미 등록한 동일 파일의 기간, 인증된 메일의 검증된 기간을 사용한다.
  뱅크샐러드의 ZIP·내부 파일명으로 확인한 다개월·부분 월도 허용한다.
  기간을 확인할 수 없는 로컬 파일에만 실제 발급 범위를 직접 제공한다.
  예를 들어 `node scripts/ledger.js refresh 43 2031-12-15 2032-12-14`로 입력한다.
  기간 불일치·범위 밖 거래·토스 계좌 범위 충돌은 파일 전체를 롤백한다.
  거래의 최초·최종 시각에서 발급 범위를 추정하지 않는다.
- refresh-report는 읽기 전용이다. 두 명령은 파일별 counts와 월별 periods에
  원본 참조와 판정 사유를 제공한다. CLI는 계좌·거래명·금액을 출력하지 않고 시트명을
  가져오기별 번호로 가린다. 같은 ID 재실행은 최초 처리 내역과 현재 활성 여부만
  반환한다. 이전 결과를 다시 더하지 않는다. 다른 ID의 재발급본은 매번 대조한다.
  추가 행이 없고 기존 한 파일이 해당 월의 발급 범위를 이미 덮으면 contributes=0으로
  진단만 남긴다. 이 경우 유효 거래 조회와 목표 입력 변경 시각을 그대로 유지한다.
- Phase 7-4B부터 이 갱신 경로를 메일 수집에도 사용한다. 발급 시점별 자산 스냅샷과 발급 이력은 거래 증분 적용과 독립적이다.

### 유효 거래와 변경 의심 판정

ledger_month_sources의 월·출처·범위별 기본 선택을 유지한다. 토스는 발급 계좌 원문,
뱅크샐러드는 출처 전체가 한 범위다. 빈 월은 첫 갱신 파일을 기본으로 선택한다.
ledger_refreshes는 가져오기 ID와 월별로 발급 범위, 최초 선택 여부, 적용 시각(Unix ms),
활성 여부와 판정별 원본 참조를 기록한다. 기존 v64 선택은 마이그레이션에서 변경하지
않는다. 원본 파일과 행은 그대로 두고 갱신으로 선택한 파일은 added 행만 집계한다.
서로 떨어진 부분 기간은 각각 사용해 사이의 공백이 정본 확보 기간으로 바뀌지 않는다.

1. 동일 출처 안에서 기존 판정 복원용 identity를 비교한다. 토스 발급 계좌 또는
   뱅크샐러드 결제수단, 원본 시각·부호 금액·통화·적요·거래 유형·상대 계좌·기관·잔액을
   사용한다. 메모·카테고리만 바뀌면 기존 원본을 유지한다. 같은 식별값의 건수를
   비교해 겹치는 수만 duplicate로 처리한다. 완전히 같은 복수 행은 개별 대응을
   확정하지 않으며 기존 그룹의 원본 참조를 함께 남긴다.
2. 갱신 월 안에서 기존 행 중 새 파일에 없는 행은 retained로 유지한다.
   발급 기간 안에서 빠진 행(missing_in_issue)과 기간 밖 행(outside_period)을 구분한다.
   아예 겹치지 않는 월은 처리·건수에서 제외하고 그대로 유지한다.
3. 누락 행과 신규 행이 모두 기존 유효 조회 기간과 새 발급 기간의 교집합에 속할 때만
   월 경계를 넘어 변경 가능성을 비교한다. 기존 기간은 해당 월에 유효한 파일별 날짜
   구간의 합집합이며 양끝을 포함한다. 기존 시작일 이전·종료일 이후·조회 공백의 신규
   거래는 그대로 추가한다. 토스는 같은 발급 계좌 안에서만 비교한다. 뱅크샐러드는
   같은 내부 계좌에 매핑돼 있어도 원본 payment_method가 같아야 비교한다.
   원본 시각이 같거나 부호 포함 금액과 적요가 모두 같으면 possible_change로 held에
   남긴다. 기존 행을 계속 집계하며 새 행은 집계하지 않는다. 거래 고유번호가 없어
   이 두 단서가 모두 달라진 변경은 신규와 구별할 수 없다. 단서를 공유하는 독립 거래도
   검토가 필요할 수 있다. 나머지 새 행은 과거 누락분과 동일 식별값의 추가 건을 포함해
   added로 반영한다. 양쪽 출처를 합치는 작업은 기존 Phase 2가 담당한다.

### 기존 조회 및 수동 선택

- sources는 기본 파일과 유효한 추가 파일을 표시한다. compare는 전체 유효 행과
  후보 파일을 비교한다. replace는 해당 월·출처·범위의 증분 이력만 비활성화하고
  지정 파일 전체로 교체한다. 비활성 이력(active=0)을 같은 ID 재실행으로 되살리지 않는다.
  수동 교체 이전 상태를 과거 시점 그대로 복원하지 못하는 기존 한계는 유지한다.
- 매칭·분류·통계·저축·수동 판정·알림·통합 소비·정기지출은 같은 유효 원본 참조를 쓴다.
  정본 교체 시 기존의 유일성 및 계좌 보호 규칙으로 판정을 복원한다.
  시점별 통합 소비와 알림 대조는 파일 확보 시각과 증분 적용 시각 이후에만 해당 행과
  발급 범위를 사용한다. 기본 조회는 ms를 유지한다. 자산의 발생 시점 기준 계산과
  저장된 목표 월 계획은 유지하고, 갱신 이후 근거 없는 과거 목표 추정은 보류한다.

## Phase 7-3B — 저축 목표와 월 소비 예산 연동 (v65 유지)

`budget-list YYYY-MM`의 전체 설정과 `budget-summary YYYY-MM`의 setting은 같은
읽기 전용 계산을 사용한다. 해당 월에 기본·예외 설정을 적용한 결과가 calculated인
전체 예산에만 연동한다. 직접 설정한 전체 예산과 카테고리 배정·이동은 그대로 유지한다.

- A는 사용자가 등록한 최소 저축액 savings_goal이다.
- B는 net_worth 목표들의 월 계획액 중 최댓값이다.
- C는 managed_asset 목표를 asset_id별로 묶고 각 묶음의 최댓값만 더한 금액이다.
- 대상이 없는 유형은 0원이다. effective_savings는 A, B, C 중 최댓값이고
  amount는 expected_income에서 effective_savings를 뺀 금액이다. 부족액은 음수로 둔다.
  예를 들어 최소액 30만 원, 순자산 목표 50만 원, 자산별 최댓값 40만 원과 20만 원이면
  유효 저축액은 60만 원이다. 예상 수입 200만 원에서 소비 예산은 140만 원이 된다.

include_in_budget가 true이고 시작 전·종료 상태가 아닌 목표의 plan.recommended_amount를
쓴다. 적용 버전, KST 월말, now의 밀리초 및 명시적 cutoff는 목표 조회와 같다.
월중 납입이나 목표 달성으로 현재 권장액이 0원이 되어도 그 달의 계획은 유지한다.
급여 입금, 실시간 잔액, 실제 저축액으로 소비 예산을 다시 조정하지 않는다.
예산 조회는 계획이나 달성 이력을 기록하지 않는다.

savings_basis의 minimum, net_worth, managed_assets는 각각 A, B, C다. assets에는
자산별 최댓값, plans에는 목표 ID·설정 버전·계획 이벤트 ID·기준 시각·금액·사유가 있다.
계획 이벤트 ID가 null이면 저장되지 않은 조회 결과다. unknown은 미확인 목표 ID와
사유를 담는다. 기한 미설정, 기한 경과, 자산 근거 부족, 아직 월초가 오지 않아 계획이
없는 경우 등이 해당한다. 원화 안전 정수 범위를 벗어난 계획이나 합계는 거부한다.

목표 하나라도 계획액이 미확인이면 해당 그룹의 최댓값, 해당 유형 기여액,
유효 저축액, 전체 소비 예산, 잔여액·초과액·사용률, 배정 차액·미배정·초과 배정,
정기지출 반영 후 가용액과 일일 가용액은 null이다. 확인 가능한 다른 유형의 기여액,
기존 순지출, 카테고리별 실적·예산, 배정 총액, 정기지출 예상액과 잔여 일수는 유지한다.

## Phase 7-3C — 목표 체크포인트 자동화 (v65 유지)

서버 시작과 KST 매월 1일 00시에 현재 월의 모든 활성 목표를 확인한다.
메일 설정과 include_in_budget는 대상 선정에 쓰지 않는다. 시작 전과 종료 적용 월부터는
제외한다. 지연 실행과 재시작 시 지나간 월을 채우지 않고 현재 월만 처리한다.

- 최대 1분 간격으로 월, ledger_goal_inputs.changed_at, 목표 이벤트 ID를 확인한다.
  같은 밀리초의 변경도 감지하도록 SQLite의 total_changes와 data_version을 함께 본다.
  다른 쓰기도 재관측을 유발할 수 있다. 변경이 없어도 시간 경과로 유효해지는 자료를
  위해 한 시간마다 확인한다. 관측 사이에 발생했다 사라진 달성은 추정하지 않는다.
- 수동과 자동 실행은 목표별 즉시 쓰기 트랜잭션에서 이력을 다시 읽는다. 한 목표가
  실패해도 나머지를 처리하고 다음 주기에 재시도한다. 로그에는 고정 오류 코드만 남긴다.
  실행이 끝나면 다음 타이머 하나를 예약하고 서버 종료 시 해제한다.
- 월과 금융 조건 버전별로 최초 확정 계획을 유지한다. 0원도 확정액이다. 미확인
  이벤트는 남겨 두고 자산 부족이 해소되면 새 이벤트를 추가한다. 월초를 복원할 수
  있으면 월초 기준을 유지한다. 복원할 수 없거나 월초 자료가 없으면 실제 확인 시각을
  basis_at에, first_available_observation을 basis_reason에, 기존 사유를 opening_reasons에
  기록한다. recorded_at은 실제 기록 시각이다. 기한 미설정·경과로 계산할 수 없는
  금액은 채우지 않는다. 수동 월액은 자산 확인 여부와 독립적이다.
- cutoff까지 보이는 이벤트만 사용한다. 이후 자산 변화는 현재 관측과 달성 이력에만
  반영하며 같은 관측을 반복 저장하지 않는다. 조회 명령은 계속 읽기 전용이다.

## Phase 7-4B — 발급 메일 수신과 자동 증분 갱신 (v66)

- 기존 수집 설정에 더해 MAIL_AGENT_ENABLED=true이면 네이버 동기화에서 새로 저장한
  비기준선 메일 중 등록 계정·발신자·제목 조건에 맞는 경우에만 수집을 예약한다.
  에이전트는 원문을 열거나 수집 완료를 기다리지 않는다. 서버 기동과 15분 주기 검색은
  별도로 유지한다. 실행 중 여러 알림은 다음 검색 한 번으로 합치고 종료 시 예약을 해제한다.
- 수집기는 출처별 전체 검색과 원문 인증을 거친다. 워커에서 복호화·파싱·원본 저장 후
  검증한 발급 범위로 refresh를 실행한다. 부분 월·진행 중인 달·연간 자료도 동일하다.
  동일 파일은 기존 반영 결과와 기간을 확인한다. 변경 의심 행은 refresh 진단에 남기며
  파일 성공을 취소하지 않는다. 직접 선택·교체한 정본은 자동 교체하지 않는다.
- 뱅크샐러드 자산은 인증한 발급 시각별로 추출한다. 거래와 자산의 성공 여부는 독립적이다.
  자산 파싱 실패나 발급 시각 충돌이 있으면 거래가 반영돼도 자동 읽음을 차단한다.
  증분 기여 행과 자산 변경은 기존 ledger_goal_inputs 트리거를 거쳐 목표 관측에 반영된다.
- MAIL_CLIENT_WRITE_ENABLED=true일 때만 자동 읽음을 예약한다. v66에서 ledger_mail_history에
  read_state와 read_request를 추가한다. 이전 이력은 NULL로 두며 자동 읽음으로 전환하지 않는다.
  쓰기가 꺼진 상태에서 처음 발견한 메일은 blocked로 유지한다. eligible은 검증 대상이며
  인증·기간·계좌·저장 오류가 있는 파일에는 읽음 요청을 발행하지 않는다.
- 증분 반영과 pending 요청 저장은 한 트랜잭션이다. 중단 시 저장된 원본은 기존 해시로
  재사용한다. 읽음은 별도로 해당 계정의 단일 클라이언트 메시지에만 set_read=true,
  origin=auto로 실행한다. 계정과 원본 위치를 재검증하고 기존 목록 캐시 무효화 경로를 쓴다.
  스레드 단위 작업, 이동, 삭제는 하지 않는다.
- mail-history의 read_state가 confirmed면 완료, preserved면 사용자 읽지 않음 보호로 종료한다.
  요청 도중 중단되면 같은 요청 ID로 기존 영수증을 확인한다. 실패 또는 미확정 결과에는
  새 요청 ID를 저장해 다음 검색 주기에 다시 시도한다. 읽음 재시도는 첨부를 다시 가져와
  파싱하거나 거래를 재반영하지 않는다. 요청 ID와 금융 원문은 출력하지 않는다.

### 자동 읽음 시작 경계 (v67)

자동 읽음이 켜진 수집기가 활성 네이버 계정을 확인하면 첫 검색 전에 계정별로
ledger_mail_read_activation.activated_at에 최초 활성화 시각을 Unix 밀리초로 기록한다.
서버 재시작이나 쓰기 기능을 껐다 켜도 기준은 유지한다. 중단 중 도착한 메일도
기존 수집 조건과 읽음 검증을 통과하면 처리한다.

판정에는 발신 시각이나 첫 검색 시각 대신 IMAP INTERNALDATE의 초 단위 수신 시각을 쓴다.
수신 시각이 최초 활성화 이상이고 현재 이하인 경우만 허용한다. 활성화가 초 중간이면
해당 초의 메일도 선후가 불확실하므로 제외한다. 시각이 불명확하거나 미래인 경우,
기준 이전의 미수집 메일과 기존 eligible·pending 요청은 자동 읽음을 차단한다.
기존 NULL·blocked·preserved·confirmed 상태는 바꾸지 않는다. 이 경계는 금융자료
수집 시작일과 독립적이며 정상 자료의 증분 갱신에는 영향을 주지 않는다.
