# AGENTS.md

## 작업 방식

- 사용자에게 한국어 반말로 간결하게 답한다.
- 명시한 요청을 해당 범위의 승인으로 본다. 조사·편집·테스트와 요청받은 커밋·푸시는 중간 확인 없이 진행한다.
- 요청 밖의 범위 확대, 기존 동작이나 데이터 의미 변경, 복구하기 어려운 조치에 사용자 판단이 필요할 때만 묻는다.
- 기존 미커밋 변경을 보존하고 이번 작업에 해당하는 변경만 커밋한다. `.claude/settings.local.json`은 개인 설정이다.
- `sudo npm`과 `sudo npx`는 쓰지 않는다. 커밋·PR·이슈에 AI 작성자 표기를 넣지 않는다.

## 운영과 데이터 보호

- 운영 DB 변경·Pi 배포·실계정 발송은 해당 작업을 명시적으로 요청받았을 때만 한다.
- Pi 배포 시 [운영 절차](docs/RASPBERRY_PI_RUNBOOK.md)에 따라 DB·Vault 백업과 코드 복구본을 확보한다. Pi의 최신 변경을 보존하고 배포 파일의 SHA-256을 대조한다.
- 로컬 테스트는 임시 DB와 가상 자료로 한다. `MAIL_AGENT_ENABLED=true`로 서버를 켜면 실계정 동기화와 외부 분석이 시작되므로 로컬에서는 끈다.
- 대화·작업·상태의 정본은 DB, topic 문답의 정본은 Markdown QA-LOG다. CODEX 마커 경계와 `recovery_required` 쓰기 차단을 유지한다.
- 음성 원본은 저장하지 않는다. 강의 원본은 백업 대상에서 빠져 있으므로 삭제·덮어쓰기에 유의한다.
- 장기기억 연구용 migration은 `lib/memory-storage/`에 격리한다. 연구별 사전등록과 HUMAN 판정 절차를 유지한다.
- 트레이딩은 모의투자 전용이다. `trading/paper-credentials.env`를 열거나 `bars_daily`를 삭제하지 않는다.

## 관련 문서

- 작업에 해당하는 설계 문서와 하위 폴더 지침을 참고한다. 기능별 주의사항과 진행 이력은 [인계 기록](docs/project-handoff.md)의 관련 절에서 찾는다.
- 제품 전반은 [설계](docs/galpi-design-final.md)와 [로드맵](docs/roadmap.md), 가계부는 [가계부 설계](docs/ledger-design.md)를 따른다.
- 기능별 결정과 결과는 해당 설계 문서에 남긴다. 루트 `AGENTS.md`와 `CLAUDE.md`는 제목 외 내용을 동일하게 유지한다.
