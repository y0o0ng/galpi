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
