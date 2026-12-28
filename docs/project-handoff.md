# 갈피 기능별 인계 기록

2026-12-28에 루트 지침에서 옮긴 기록이다. 아래 경로는 저장소 루트 기준이다.
관련 절만 참고하고, 당시 진행 상태와 버전은 최신 설계 문서와 코드에서 확인한다.
새 결정과 진행 기록은 해당 기능의 설계 문서에 남긴다.

## 기능별 문서

- 제품 설계와 로드맵: `docs/galpi-design-final.md`, `docs/roadmap.md`
- XION 장기기억 연구 정본: `docs/Memory research/xion-memory-research-docs/memory-architecture-design.md`. Survey와 brainstorm은 supporting/non-canonical 자료이며 architecture 판단은 design 문서가 우선한다.
- Pi 운영·복구: `docs/RASPBERRY_PI_RUNBOOK.md`
- 현재 음성 기준: `docs/voice-halfduplex-design.md`
- Galpi 제품 셸·XION Home: `docs/xion-home-design.md`
- 트레이딩(V5-B): `docs/trading/strategies/Swing Trading Agent Design v2 2.md`. 실측·완료 기록은 20.0절이다.
- 트레이딩 전략 구축 계약: 전략 family마다 로드맵이 하나다. **연구 예산·종료 조건·Phase별 사전등록이 거기 있다.** 실험 산출물 색인은 `trading/runs/README.md`다.
  - `momentum-v2` (CLOSED/FROZEN): `docs/trading/momentum-v2-roadmap.md`
  - `quality-value`는 2026-09-16 자체 데이터 구축을 종료하고 `DATA_NOT_READY`로 보류했다. 종료 정본은 `trading/runs/qv-data-audit/README.md` §11, 연구 계약은 `docs/trading/strategies/quality-value-roadmap.md`다.
- 메일 에이전트(독립 트랙 MAIL-1~4): `docs/xion-mail-agent-design-final.md`. 스키마·Phase·통과 기준이 전부 그 문서에 있다.
- 강의 노트(전역 탐색 `Notes`): `docs/Lecture-note-system_Design_v4.3.md`. 화면 정본은 Figma `Galpi-Note-UI-design`(`X1lEkV2OT3rJc6HtS9bmaH`)이고, 셸·토큰은 `galpi-home-design`(`8EafrARqh4NwKmaRvwRkZM`)의 Pad 정본을 따른다.
- 세부 설계는 각 기능 문서를 단일 기준으로 삼고, 이 파일에 상세 이력을 복제하지 않는다.

## 현재 제품과 운영 경계

- 제품은 `갈피`(`galpi`), 화면 비서는 `시온`(`XION`)이다. Pi 운영 경로는 `/home/pi/galpi`, `galpi.db`, `galpi-vault`, `galpi.service`다.
- 메인 채팅은 단일 GPT다. 신규 의회 실행은 `410`으로 퇴역했고 기존 의회 대화·transcript·노트의 읽기·검색 호환성만 유지한다. 채팅 `자동`은 `gpt-5.6-terra`, Codex 일반은 `gpt-5.6-luna`, Codex 깊은 재처리는 `gpt-5.5`다. Codex 모델의 정본은 `app_settings`이고 기동 로그는 env 기본값을 찍으므로 실제 값은 DB에서 확인한다.
- A2는 전역 `ready` topic 청크를 보수적으로 최대 8,000자 주입한다. 명시 선택 노트와 비topic 자료는 기존 경로를 유지하고, 관찰에는 질문 원문 대신 `query_sha256`·`runtime_generation`을 쓴다.
- DB가 대화·task·상태의 정본이다. topic Markdown QA-LOG는 사람에게 보이는 Q&A 정본이고 `note_chunks`는 재생성 가능한 검색 인덱스다. Codex는 허용 마커만 수정하며 `recovery_required` fail-close·원자적 finalization을 유지한다.
- 첨부가 연결된 턴은 `<context>` 마지막 `<current_attachments>` 블록으로 파일명만 알리고 지시는 시스템 프롬프트에만 둔다. 저장되는 메시지 본문과 화면 표시는 바꾸지 않는다. 새 첨부의 파싱은 채팅 요청 안에서 끝나므로 그동안 `attachment_parse` 단계를 보낸다.
- **Web Push의 `Topic` 헤더는 dispatcher가 해시로 정규화한다. 도메인이 만든 문자열을 그대로 보내지 않는다.** `Topic`은 RFC 8030에서 URL-safe base64이고 base64 길이는 4로 나눈 나머지가 1일 수 없다. `mail-batch-9`(12자)는 통과하는데 `mail-batch-10`(13자)은 Apple이 `BadWebPushTopic`으로 거절해 **2026-08-20~21에 메일 알림 9건이 조용히 사라졌다.** `task-1234`·`news-review-1`도 같은 함정이었다. 합치기 동작은 해시가 그대로 보존한다.
- 일정은 DB 정본, 활성 일정 대화 컨텍스트, 완료·취소 월별 `schedule_history` projection 구조다. 자연어 요청은 무저장 후보 카드가 되고 `등록`만 기존 task API를 같은 request ID로 호출한다.
- **기한이 있는 활성 일정은 살아있는 알림이 항상 하나다.** 사용자가 정했으면 그것이고, 아니면 기본 알림이다(`datetime`은 10분 전, `date`는 당일 09:00 KST, `none`은 없음). `assistant_reminders.origin`이 둘을 가른다. `remove`는 사용자 알림에만 듣고, 기한이 바뀌면 기본 알림만 따라 옮긴다. 이미 지난 시각으로는 만들지 않아서 배포 직후 밀린 알림이 터지지 않는다. 발송 경로는 기존 스케줄러 → `enqueueReminder` → Web Push 그대로다.
- Docker는 개발·CI 재현성에만 사용한다. Pi는 native `galpi.service`, host Codex, 분리된 DB/WAL/SHM·Vault·backup 경계를 유지한다.
- 구현·Pi 배포가 끝난 기능의 상세 테스트 수·PID·백업명·hash는 git과 관련 설계 문서에서 찾는다. 이 파일에는 다시 누적하지 않는다.

## 음성의 현재 계약

- Realtime은 2026-08-01 제품 경로에서 접었다. `legacy/voice-realtime/docs/voice-realtime-design.md`는 R0~R2c-1 기록일 뿐이고 새 작업 기준은 반이중 문서다.
- Realtime active runtime은 퇴역했고 rollback 소스만 `legacy/voice-realtime/`에 둔다. production은 반이중뿐이며 정본은 `docs/voice-halfduplex-design.md`다.
- H6a 서버와 iPhone 단일·고정 3회 반복·로컬 종료는 인수했다. 잠금 화면 표시 중에는 동작하지만 디스플레이 소등 상태에서는 최소 음성 단축어부터 호출되지 않아 플랫폼 제약으로 수용하고 H6 확대를 닫았다. 현재 iPhone route·credential은 유지하되 iPad는 강의 노트, 노트북은 V6 화면 시온 단계까지 등록하지 않는다.
- H6d는 단축어의 명시적인 새 일정 생성만 기존 validator 뒤 `shortcut-task:<requestId>`로 즉시·멱등 저장하도록 Pi·실기기 인수했다. PWA 카드 확인, 기존 일정 mutation·다른 쓰기 차단, scoped bearer exact route를 유지하며 생성·알림·취소 projection까지 정상이다.
- 운영 흐름은 브라우저 VAD → `gpt-transcribe` → 기존 단일 GPT 채팅 → `gpt-4o-mini-tts`다. 음성 턴도 `sendSingleMessage`를 통해 `shared-main`에 저장하지만 `source:'voice'`는 topic 자동 저장에서 제외한다. 원본 오디오는 DB·Vault·backup·temp file에 저장하지 않는다.
- 일정 카드의 음성 등록·취소는 모델이 아니라 좁은 어휘로 카드 버튼과 같은 핸들러를 호출한다. 그 턴은 모델·메시지 저장을 거치지 않는다. 등록·취소가 아닌 발화는 카드를 조용히 취소한 뒤 일반 대화로 보낸다.
- TTS voice는 `echo`, 기본 speed는 `1.3`, 조각 RMS 목표는 `0.18`이다. WAV의 streaming sentinel 길이는 실제 길이로 정규화하고 재생 진행 감시 타이머를 유지한다.
- 음성 답변은 기본 6문장 이내, 제목·목록 없이 결론부터 말한다. 사용자가 명시적으로 자세한 설명을 원하면 더 길게 답할 수 있다.
- **링크는 화면에만 남고 소리로는 읽히지 않는다.** 음성 턴의 답변도 같은 텍스트가 화면에 저장되므로 모델에게 "링크를 쓰지 마라"라고 시키면 원문으로 들어갈 길이 함께 사라진다. 그래서 TTS로 가는 텍스트에서만 벗기고, 표시 글자는 남긴다. 스킴 없는 주소(`axios.com`)까지 잡되 TLD를 열거해 `설정.json`·`3.5`·`gpt-5.6-terra`는 건드리지 않는다.
- 첫 낭독은 최대 600자와 닫는 말 자리를 포함해 최대 7개 조각으로 제한한다. 남은 답이 있을 때만 `화면에 정리해뒀어. 더 들으려면 말해줘.`로 닫고, 이어 듣기 요청 한 번이면 나머지를 400자 조각으로 끝까지 읽는다. 이어 듣기 턴은 모델·저장·일정 카드를 건드리지 않는다.
- 닫는 말이 요구하는 표현(`말해줘` 등)은 이어 듣기 매처가 반드시 받아야 한다. 단독 `응`은 모호해서 제외하고 `응 계속`처럼 의도가 붙은 표현만 받는다.
- VAD 소음 바닥은 초기 프레임의 하위 20% 백분위로 잡고, 듣는 중 8초 동안 발화를 못 잡으면 재보정해 영구 고착을 막는다.
- 음성 루프의 최종 판정은 iPhone 실기기다. 브라우저 자동화는 UI·요청·렌더링 확인용이며 iOS 자동재생·AudioContext 동작을 대신하지 못한다.

## UI 현재 계약

- 전역 제품 구조는 Home·Chat·Notes·Settings다. Home은 Overview·Agents, Chat 지식 패널은 Notes·Papers만 쓰며 반응형·focus·이전 링크 호환 정본은 `docs/xion-home-design.md`다.
- Home `다가오는 날`은 일정과 독립된 제목·날짜 저장 기능이다. Pad·Phone Chat은 전용 헤더를 숨기고 전역 헤더에 웹 사용량을 표시한다. 상세 계약은 `docs/xion-home-design.md`다.
- 방향은 미니멀리즘 기반 Apple Human Interface다. 기능보다 장식을 늘리지 않는다.
- Markdown 말풍선은 `.bubble.md { white-space: normal; }`과 `marked`의 `breaks:true`를 함께 유지한다.
- 공통 거터는 16px, 본문·입력 읽기 폭은 600px, 모바일 동작 타깃은 44px 이상, 경계선은 테마별 `--hairline`을 쓴다.
- composer는 위 입력·아래 도구의 두 줄 구조다. 보조 기능과 첨부는 `+` 메뉴에 두고, 오른쪽 주 액션은 빈 입력에서 시온 마크의 반이중 음성·입력값이 생기면 전송으로 전환한다. 활성 음성 루프의 종료 버튼은 입력값보다 우선한다. 음성·전송은 한 슬롯을 교대하므로 시각 원을 `.composer-action-disc` 하나로 묶어 데스크톱 36px·모바일 38px로 맞추고 실제 타깃은 40px·44px로 유지한다.
- composer 두 줄은 같은 세로선에서 시작하고 끝난다. `+` 글리프는 입력 글자선에, 주 액션 원의 오른쪽 끝은 입력 텍스트 오른쪽 경계에 맞춘다. 버튼 안에서 글리프와 원이 들어간 만큼 `#composer-toolbar`의 좌우 padding 값은 서로 다르고, `#input`의 padding을 고치면 함께 고쳐야 한다.
- 컨트롤 모서리는 `10px`(일반 컨트롤·카드 내부) · `12px`(패널 카드) · `18px`(말풍선) · `20px`(40px pill) · `24px`(composer shell) · 원 · `999px`(상태 pill)만 쓴다. 1px 차이의 새 값을 만들지 않는다.
- 아이콘은 텍스트 글자가 아니라 SVG로 그린다. 화살표·기호 문자는 잉크가 em 상자 가운데에 있지 않아 flex 중앙 정렬로도 어긋난다. 회전 상태가 있는 아이콘은 잉크를 viewBox 중심 기준으로 대칭이 되게 그린다.
- 대화 턴 사이 간격은 `#messages`의 `gap` 한 곳에서만 준다. 답변 안 문단 간격(10px)보다 넓게 유지한다.
- 패널 카드의 작은 글자는 한 단계로 모은다. Codex 카드는 `9px` 키커 · `11px` 본문·컨트롤 · `17px` 제목이고 굵기는 `650`·`700`만 쓴다.
- `test/chat-ui.test.js`는 CSS·소스 계약 회귀용이다. 실제 픽셀은 Playwright로 확인하되 리뷰 서버는 스크래치 데이터만 사용한다.

## 열린 작업

### 장기기억 연구

- **형성 루프(주인 결정 2026-10-30: 정책 연구보다 얇은 루프 한 바퀴 먼저 — ① 앵커 + 근거 창 → ② Ambiguity·Durability·Extractor → ③ 채팅 `<memory>` 읽기).** ①은 PASS, ②·2b(프로젝트 claim-set 저장)는 Luna 프롬프트 수정 여러 회차 모두 FAIL, Qwen·Laya 파인튜닝(Extractor·Durability)·1차 판독기도 FAIL, ③을 general_fact로 좁힌 ③a·3a-R·3a-B·**3a-C까지 FAIL해 주인에게 반환된 상태**다(틀린 제안 16/49 — 다시 쓰면서 조건·범위를 빼거나 이름을 바꾸고, 기본 4B 자기완결 검사기는 아무것도 보류하지 않았다). 회차별 경위·수치·결정은 `docs/Memory research/xion-memory-research-docs/memory-storage-routing-design.md`의 `Formation loop step 1 — result` ~ `Step 3a-C — FAIL` 절이 정본이다. 다음 방향은 주인이 정한다.
- **형성 계약(다음 회차도 지킨다):** 번들 빌더만 번들(앵커 하나를 그것만 보고 판단할 수 있는 턴 묶음)을 에피소드 전체에서 고르고, 근거는 그 번들 안에서 추출 내용이 명시적으로 기대는 참조 턴이다 — Extractor는 번들을 고르지 않는다(주인 2026-11-27, `Evidence belongs to the bundle`). 값은 원문 그대로가 아니라 대상을 담은 자기완결 문장이다. Durability는 사용자와 프로젝트의 관계(목표·단계·결정·막힌 점)만 WRITE하고 산출물 내용은 원문 직접 회수 몫이다. 기존 프로젝트 연결은 근거 안의 식별 표현이 있어야 하고 없으면 보류다. 일정은 §47.7에 따라 NO_WRITE다. 형성 구조 v2(Durability 뒤 1차 판독기 general_fact·DEFERRED·project)가 현재 구조다. ③b(채팅 `<memory>` 읽기)는 채팅을 다시 쓸 때 열고, ③의 Pi 연결은 별도 사전등록이다. claim 문구·실패 status·일회성 성취·승인 취소 UI는 열려 있다.
- **구조 검토 보완 제안 3건은 OPEN / 미채택이다.** 갱신 실패 중 읽기 상태·동일 원천 중복 지지/자기 재진술·유효 시점과 인지 시점의 구분 및 원본 직접 회수 주의점은 `docs/Memory research/xion-memory-research-docs/memory-architecture-design.md` §54에 있다. R2 계약은 그대로이고 R3-P0의 현행 범위는 §53.11을 따른다.
- **R3-P0-B primary HUMAN 판정은 완료 전에 종료됐다.** Legacy D0/P0는 canonical R2 구현의 gate가 아니며 정본은 `docs/memory-r3-p0-b-receipt.md`다. R2 storage의 EvidenceRef·Router·`general_fact` 저장/검토·개발 DB 전용 UI와 mock 검증된 제안→HUMAN 검토 등록 경로는 `lib/memory-storage/`에 모았고 정본은 `docs/Memory research/xion-memory-research-docs/memory-storage-routing-design.md`다. 실제 state/provenance 변경은 owner HUMAN 승인 뒤 atomic commit한다. 개발용 CLI는 Luna, `review:memory-general-fact --candidate-input` UI는 Luna 또는 명시적 `--proposer qwen` 로컬 Q4_K_M 제안을 HUMAN 검토에 연결한다(정본은 위 storage 설계 Phase 7–9). 전체 replay는 자르지 않으며 Qwen 개발 DB는 Luna 이력과 분리한다. 현재 Qwen Q4_K_M non-thinking 채택은 보류했고 Luna 개발 검토로 복귀했다. Production producer는 미연결이고 자동 승인·production 모델 선택은 OPEN이다.
- **개발용 Evidence Bundle Builder는 앵커 = 판정대상 = 저장대상이며 독립 사용자 상태 하나마다 별도 번들을 만든다.** 지인의 발언 자체는 저장 후보에서 제외하지만 사용자와의 관계 기억은 제외하지 않는다. 정본은 storage-routing 설계 Phase 10이며 별도 P1-B6 연구 catalog·라벨·이력은 이 개발 변경으로 수정하지 않는다. 같은 주제라도 독립 상태는 합치지 않고 근거만 공유한다. 고정 앵커는 코드가 유지하고 모델은 근거 ID만 반환한다. 별도 번들 완전성 감사 요청·PASS/FAIL/UNCERTAIN 결과 검증은 같은 모듈에 있으며 감사 PASS도 의미 승인·HUMAN gold·저장 권한이 아니다. 보존된 두 번들의 제한된 Luna 감사 시험은 닫혔고 결과 정본은 위 설계 Phase 10이다. 감사 provider는 제품 경로에 미연결이다. 개발용 바깥 실행기 `lib/memory-storage/formation-runner.js`는 episode → 번들별 결과 → HUMAN 검토 준비까지 고정된 테스트 판단으로 연결 검증했다. 정본은 위 설계의 `Development formation runner`다. 실제 Ambiguity·Durability·Extractor는 아직 미구현이며 Ambiguity 내부는 별도 로컬메모리 트랙이 맡는다. 다음은 Builder의 실제 대화 번들 검토다. 앵커 하나 확정 → 그 번들 구성 → 다음 앵커 순서이며, 저장 가치나 사용자 입장의 모호성을 Builder가 선판정하지 않는다. 앵커는 assistant 턴에도 둘 수 있고 길이보다 번들 내 대상 구별력을 본다. Durability의 이유만 Extractor에 참고로 전달하는 하류 계약은 유지한다. 현재 handler는 USER/primary_laptop뿐이다. 기본 medium은 유지한다. Local selector 비교는 아직 시작하지 않았다. Ambiguity·Durability·Extractor·production storage는 미연결이다.
- **미연결 장기기억 개발의 migration은 앞으로 `lib/memory-storage/`에서 독립 버전·명시적 실행으로 관리한다.** 개발/test DB에서 검증하고 Pi 기동 migration에는 연결하지 않는다. 기존 공용 v29·31·32는 번호·SQL·적용 이력 그대로 유지하며, 이후 LTM migration의 Pi 적용은 별도 production integration 범위다. 강의 노트 배포가 이후 LTM 스키마를 기다리지 않는 계약은 storage-routing 설계의 `Future migration boundary`가 정본이다.
- **Local Memory Inference Study P1-B2c·B2d·B3·B4·B5는 모두 CLOSED다.** 결과 정본은 `docs/Memory research/local-memory-inference/local-memory-inference-run-receipts.md`다.
- **P1-B6 의미 계약은 v4가 마지막이다(주인 결정 2026-10-01).** 권위는 `fixtures/local-memory-inference-p1b6-skeleton-effective-current-v4.json`(40 CLEAR / 16 ESCALATE)이고 Exact56·v1·v2·v3는 불변 역사 계보다. 이후 보이는 계약 문제는 이 코퍼스를 다시 열지 않고 후속 버전(P1-B7 등) 메모로 넘긴다. 해석 규칙: TARGET은 사용자 자신의 상태이고 지인 발언은 채택 근거가 있을 때만 사용자 입장이 된다. 주어진 불확실한 상태는 CLEAR, 추가 정보 없이는 '모른다'로만 답할 수 있는 TARGET은 ESCALATE이며 하류 추론은 보지 않는다. **`CONSERVATIVE_PRAGMATIC_INTERPRETATION`** — 경쟁 해석은 보이는 근거가 적극적으로 licensing할 때만 인정하고, 전제를 보태야 성립하는 읽기는 인정하지 않는다.
- **라벨·검토 권위.** 카탈로그 라벨은 generator target이지 HUMAN gold가 아니고 blind HUMAN 패킷에 절대 넣지 않는다. 대규모 배치 전수 HUMAN 검토는 batch-003부터 폐기됐고 검토 안 된 일치 행은 HUMAN gold가 아니다(`…-large-batch-review-authority-amendment.json`). 주인이 authoring·수리에 참여한 HUMAN 검토는 독립 확인이 아니고, calibration 일치는 승격·외삽하지 않는다. HELD 표면은 주인에게 보여 주지 않고 audit → 범위 → v4 strong-model만 받으며, FINAL_HELD_OUT은 선정 후 독립 2차 strong-model 검토를 받는다. 옛 표면의 HUMAN 판정은 수리·새 계약으로 넘어가지 않는다. 구성 형태 회귀 테스트는 의미 타당성을 증명하지 않고, 누출 검사는 materializer가 fail-close로 돌린다.
- **코퍼스 계약.** 380 총량·240/60/80 split·언어·fragment·감사·split 격리는 고정이고, `190/190` 라벨 균형과 split별 라벨 하한은 폐기됐다 — 라벨 수는 결과이지 목표가 아니다. `050`은 대체본이 없다.
- **P1-B6 현재 위치.** 원장 v6(`fixtures/local-memory-inference-p1b6-reviewed-pool-ledger-v6.json`)으로 풀 363, top-up 하한 21이다. **batch-007 top-up 27행을 사전등록했고**(`fixtures/local-memory-inference-p1b6-surface-batch-007-authoring-protocol.json`, `43016ef6`은 실현 가능성 확인용 2, `5fc872af` 제외) **다음은 표면 authoring이다.** 남은 순서: ③ top-up(TRAIN/DEV는 주인 사전 검토 → audit → 범위 → v4 → HUMAN, HELD는 audit → 범위 → v4) → ④ 결정론적 380 선정 → ⑤ 선정 HELD 80행 독립 2차 strong-model 검토 → ⑥ 동결. accepted pool은 93이고 수용·라벨 동결·선정·학습은 하나도 열리지 않았다. production은 그대로다.
- 상세 실행 이력·아티팩트 SHA·batch별 경위는 `docs/Memory research/local-memory-inference/local-memory-inference-p1b6-design.md`와 `…/local-memory-inference-run-receipts.md`에 있다. 여기에 복제하지 않는다.

### 강의 노트 — L1~L3b 인수, 다음은 포스트잇 손글씨 OCR

- **L1(폴더·자료·필기, 녹음·Session, 펜 도구·강의/복습·원형 메뉴·마커·새 강의·타임라인·삭제·폴더 메뉴)과 L2(원음 복습 재생: 자료별 가상 스트림·사이드바·필기 농도·역점프), L3a(올가미·포스트잇 공간)와 2026-10-01 L3b(포스트잇 시온 Q&A·타이핑 질문)·텍스트 상자·원형 메뉴 7칸·필체 등록은 Pi·iPad 인수로 닫혔다.** 계약·배포 기록은 설계서 §17.2–§17.7이다. 포스트잇·텍스트 상자는 자료 필기 body의 `stickies`·`texts`라 필기와 같이 저장된다. 전사 독바·`이 구간 설명해줘`는 전사 PC 뒤, `이 소리가 이 획` 보정은 실제 어긋남이 보일 때 연다.
- **L3b 시온 Q&A는 메인 채팅 모델 설정(`app_settings`의 `chat.model_selection`)을 호출마다 `resolveChatModelSelection`으로 읽어 따른다(사용자 결정 — 채팅 모델을 바꾸면 Q&A도 바뀐다).** 이미지 입력이 안 되는 모델이면 다른 모델로 몰래 바꾸지 않고 실패로 보인다.
- **강의 자료·녹음 파일(Pi `/home/pi/galpi/lecture/`)은 아직 백업 대상이 아니다**(사용자 결정, 실사용 전 다시 정한다). 지운 폴더·자료·강의는 `최근 삭제`에 30일 남고, 강의를 실제로 지우면 그 강의 획도 필기에서 빠진다(§17.4).
- **포스트잇 손글씨 판독이 약하다(luna 단독 CER 34.5%).** 자체 OCR을 만들어 판독 글을 luna에 힌트로 붙인다(Vision 힌트 + luna 실측 10.7%). 첫 글자 `?`/`ㄴ`은 OCR 글이 아니라 획 분류기로 서버에서 판정한다. 정본은 `docs/lecture-handwriting-ocr-study.md`이고, 필체 1회차 140줄은 평가 전용이다.
- **강의 노트는 공용 schema 번호를 쓴다(현재 v36).** 장기기억은 v32 뒤로 `lib/memory-storage/` 안에서 따로 관리한다. 강의 코드는 `lib/lecture/`·`public/lecture/`에 역할별 파일로 두고 `server.js`에는 require·등록만 둔다.
- **서버 파일이 바뀌는 강의 배포는 복사 → 재시작 → 확인 순서다.** 재시작 전에 화면을 열면 새 화면이 옛 서버를 불러 `요청 실패`가 난다.
- **전사는 전사용 PC가 온 뒤다.** 사용자가 Ryzen 7 8845HS(내장 780M, 외장 GPU 없음) 미니 PC를 검토 중이다. 도착하면 Pi에 쌓인 실제 녹음으로 whisper.cpp(Vulkan)와 CPU 전사 속도·한국어 품질을 먼저 잰다.
- **설계와 화면은 정리됐지만 전사 이후 단계의 구현 승인은 아니다.** 계약은 설계서 §0 합의 목록과 §20이 정본이고 여기에 복제하지 않는다. §14.1 캡처 스파이크는 10분 smoke와 90분 gate(대체 음원, 앱 전환·잠금 포함)를 통과해 Path A(iPad 웹 통합 녹음) 채택 조건을 충족했다. 3시간 stress는 선택 항목으로 미뤘고(90분 외삽으로 drift·저장 문제 없음) 강의실 조건은 복학 뒤이며, 전사용 PC·STT는 미정이다. 실측은 `docs/lecture-capture-spike-receipts.md`가 정본이다.
- **Figma에서 SF Pro 텍스트는 파일에 SF Pro가 한 번도 쓰이지 않았을 때 플러그인 측정 폭이 0이다.** 텍스트 스타일에 묶어 두고, 폭이 0이면 사용자가 데스크톱 앱에서 스타일 글꼴만 바꾸게 한다.

### 메일 — MAIL-1~4 인수, 답장 확장

- **MAIL-1~4와 카드의 본문 열기·일정 등록까지 2026-08-20 Pi 배포·실기기 인수로 닫혔다.** 계약과 실측은 `docs/xion-mail-agent-design-final.md`와 `docs/roadmap.md`의 독립 트랙 `MAIL-1~4`에 있고(`V5-C`는 외부 캘린더 에이전트가 쓰는 다른 이름이다), 코드로 잠긴 계약은 `lib/mail/*`와 `test/mail-*.test.js`가 정본이다. **운영 사실(스크래치 확인법·자격증명·분석 모델·막힌 길)은 로드맵의 `메일 운영 사실` 항목에 모아뒀다.**
- **`MAIL_AGENT_ENABLED=true`로 서버를 띄우면 그 순간 실계정 메일이 동기화·분석되고 OpenAI 호출이 나간다.** 문법 확인은 `node --check`로 끝내고, 띄웠으면 PID를 잡아 반드시 종료한다. **Pi가 정본이고 로컬은 `false`다.**
- **관측 대상 둘**: 실제 알림에서 판단 흔들림이 얼마나 드러나는지(흡수 장치인 batch 묶기와 발신자 억제는 이미 배포됐다), 그리고 본문 열기의 IMAP 연결이 동기화 tick과 부딪히는지.
- **사용자 지시형 단일 답장은 로컬 구현 범위다.** 정본은 `docs/xion-mail-agent-design-final.md` §16이고 Pi 배포·실계정 발송은 보류한다.
- **Mail Workspace Backend Phase 1은 읽기 전용 내부 API다.** 정본은 `docs/mail-workspace-design.md`이며 UI 노출과 Pi 배포는 후속 범위다.
- **Mail Workspace Backend Phase 2는 별도 플래그 뒤에 구현했다.** 정본은 `docs/mail-workspace-design.md`이고 실계정 인수와 UI 연결이 남아 있다.
- **`status='error'`는 사실상 영구 정지다.** `listDueAccounts`가 `active`만 집으므로 `next_sync_at`을 세워도 다시 선택되지 않고, 알림은 `auth_required`에만 있어서 조용히 멈춘다. **그래서 provider는 전송 계층 실패를 반드시 자기 경계에서 retryable로 정규화한다** — 2026-09-14에 랜선이 잠깐 빠졌을 때 경계가 없던 지메일만 40시간 멈췄다. 복구는 `store.setAccountStatus(id, 'active')`이고 경위·계약은 `docs/xion-mail-agent-design-final.md` 34절이다.

### 뉴스 — v1 인수했다, 홈 노출과 재확인만 남았다

- **`docs/xion-news-agent-design.md`가 단일 기준이고 로드맵 독립 트랙 `뉴스`에 순서가 있다.**
- **2026-08-21 Pi 배포 완료(schema v22). 관심 등록 · 수집 · 판단 · 대화 조회까지 실기기 인수했다.** 관심 노트는 `lib/news-interest-note.js`, 등록 도구는 `lib/news-interest-tool.js`, 나머지는 `lib/news/*`다. 뉴스 표는 v22에서 한 번에 만든다.
- **2026-08-21 저녁 홈 `알아둘 것`까지 인수했다.** 문턱은 `{ relevance: 0.6, novelty: 0.4, importance: 0.4 }`이고 근거·표본은 설계 13.1절이다. **아직 인수하지 않은 것 하나**: 재확인 질문(`expressed` 관심이 `review_after`에 닿은 적이 없다).
- **켜면 사용자가 `계속 알려줘`라고 말한 순간 `xion-news-context.md`가 볼트에 생긴다** — 확인 카드가 없고 취소는 대화(`그만 봐줘`)로만 된다. 관심이 하나라도 있으면 15분마다 Tavily 뉴스 검색이 나가고 판단 LLM이 돈다. **관심이 0개면 검색도 LLM도 0회다.**
- **플래그가 둘이다.** `NEWS_AGENT_ENABLED`가 수집·판단·조회·재확인을 열고, 홈의 `알아둘 것`만 `NEWS_SURFACE_ENABLED`가 따로 연다. **Pi는 둘 다 `true`이고 `.env.example`은 둘 다 `false`다.** 표본이 30~50건에 못 미쳐 문턱을 다시 볼 수 있으므로 나눈 구조는 유지한다.
- **판단은 (기사, 관심) 쌍에 속한다.** 같은 기사가 두 관심에 걸리면 판단도 둘이다. 기사에 하나만 두면 한쪽 기준 이유가 다른 쪽 설명으로 새어 사용자에게 틀린 이유를 말한다. dedupe는 기사 단위 그대로다.
- **`last_seen`은 사용자가 실제로 말한 시점이다.** 시스템이 재확인 예정일을 미뤄도 바뀌지 않으므로, 미루기는 `update`가 아니라 `reschedule` op를 쓴다.
- **노출 판정은 세 축을 모두 넘어야 한다.** `novelty`를 재기만 하고 게이트에서 안 써서 기존 보고서 해설(`rel 0.75`·`nov 0.20`)이 통과하던 구멍을 막았다. `store.briefingArticles`는 **바깥 WHERE와 대표 쌍을 고르는 안쪽 서브쿼리 둘 다** 세 조건을 쓴다 — 한쪽만 걸면 문턱을 못 넘는 쌍이 대표로 뽑혀 기사가 통째로 사라진다.
- **이름과 검색어는 다른 칸이다**(설계 12.1). topic은 사람이 읽는 이름이고 수집이 던지는 것은 `query`다. 하나였을 때 사용자가 말한 대로 적으면 검색이 넓어지고(`피지컬 AI 관련 정보` → 국내 일반지·보도자료·스팸) 검색이 되게 고치면 노트가 읽기 나빠졌다. `reason`은 여전히 검색에 안 쓰이고 판단 프롬프트에만 들어간다.
- **검색어 생성은 등록하는 그 턴 한 번뿐이다.** `news_interest_prepare`의 선택 입력 `search_query`라 **추가 LLM 호출이 없다.** 언어는 고정하지 않고 그 주제가 주로 보도되는 언어로 모델이 고른다. **없으면 topic으로 돌아 무회귀다.** 생성된 질의는 노트에 보이는 자리에 남긴다 — 안 보이면 사용자가 말하지 않은 문자열이 조용히 수집을 정한다.
- **필터는 만들지 않는다.** `searchTavilyWeb`이 언어·국가·도메인 필터를 넘길 자리가 없어서, 지금 만들면 안 쓰이는 값이 쌓인다. provider를 바꿀 때 함께 연다.
- **뉴스 검색 예산은 Pi가 `700`이고 `.env.example`이 `200`이다.** 관심 1개가 6시간 주기로 월 120회이므로 Pi의 현재 관심 3개는 월 360회로 여유가 있다. **한도에 걸리면 실패로 적지 않고 조용히 미루기만 하므로**(`collect.js`의 `budget: true`) 관심을 크게 늘릴 때는 한도부터 확인한다.
- **아직 정하지 못한 것 둘.** 원문 fetch(문턱이 생겼어도 별도 결정이라 안 열었다) · 11.2절 최근 언급 매칭이 너무 엄격한 문제. 둘 다 30~50건 표본이 필요하다.
- **v1은 사용자가 직접 말한 관심만 다룬다**(hot path `expressed`·`subscribed` → RSS/API 수집 → 홈 조건부 브리핑). 먼저 묻기는 v1.1, 대화에서 관심을 추론하는 background batch는 v2다.
- **v2를 여는 조건이 메일 관측이다.** background 추론만이 사용자가 요청하지 않은 상태를 LLM이 스스로 만드는 경로라, 메일의 판단 흔들림 관측이 끝나기 전에는 열지 않는다. 두 트랙은 병행한다.
- **전달·큐 인프라는 새로 만들지 않는다** — 공유 Push dispatcher · `lib/mail/quiet-hours.js` · 메일 분석 큐 상태 기계 · `PROMPT_VERSION` 기록을 그대로 쓴다.
- **`messages` 스키마는 건드리지 않는다.** proactive 표시는 v1.1에서 schema v22의 `news_proactive_messages`로 들어가고 `UNIQUE(candidate_id)`가 중복 발송을 잠근다.

### 음성

- H3 되묻기 문턱은 실제 오전사 표본이 더 쌓인 뒤 정한다. 작은 표본에서 정확 전사는 `min logprob -0.024~-0.425`, 오류 전사는 `-0.652`·`-1.356`이었지만 확정 문턱으로 쓰기엔 부족하다. 로그에는 토큰 문자열을 저장하지 않는다.
- H6은 더 진행하지 않는다. bounded 3턴은 현재 단축어와 `shared-main`으로 유지하고 별도 server conversation 상태를 추가하지 않는다. 남은 후보(침묵 1200→1000ms, earcon, H3 되묻기)는 필요성이 생길 때만 별도 변경으로 연다.

### 첨부 · 일정 · 화면

- **첨부는 U3b(Codex 제목·요약)만 남았다.** U0~U2 · U3a · 인증된 원본 열기 · 이미지 썸네일은 Pi·iPhone 인수를 마쳤고 U4 공통 문서 계층은 실측 후 보류했다. 상세와 보류 근거는 `docs/galpi-attachment-upload-design.md`에 있다.
- **C2 반복 일정은 구현·Pi 배포까지 끝났다**(schema v17, `lib/assistant-task-series.js`, `ASSISTANT_TASK_SERIES_ENABLED`). 플래그는 Pi `.env`에만 `true`이고 `.env.example`에는 `false`로 있다. 계약은 `docs/task-reminder-design.md` 12·13절이다.
- **지식 패널의 첫 화면은 `XION` 홈이다**(탭 줄 맨 왼쪽, 기본 선택). `확인할 것` → `오늘` → 에이전트 상태 순서이고 기존 정본만 읽는 projection이라 서버 상태가 없다. 계약은 `docs/xion-home-design.md`다. **탭 키는 `agents`로 남겨둔다** — 설치된 Service Worker와 지난 알림이 `/?panel=agents` 링크를 들고 있다. 기본 탭은 `index.html`의 `active`·`hidden`과 `paper-panel.js`의 `state.activeTab` **두 곳**이 함께 정한다. 지식 패널이 데스크톱에서 350px 고정 폭이라(`grid-template-columns: minmax(0, 1fr) 350px`) 2열은 물리적으로 안 들어가고 모바일과 같은 1열을 쓴다.
- **대시보드는 채팅과 분리된 별도 창이고 아직 착수하지 않는다.** 착수 조건은 상시 확인 대상이 늘어나는 것인데 지금은 없다(V5-B가 `server.js`에 안 붙는 것이 계약이다). **그때까지 홈은 350px 안에 남고, "홈이 허전하다"를 패널 확장이나 카드 추가로 읽지 않는다.** 계약은 `docs/roadmap.md`의 V6 절이다.
- **홈 날씨는 2026-08-22 Pi 배포·실기기 인수로 닫혔다.** 정본은 `docs/xion-weather-design.md`이고(구현 기록 29절·관측 30절) 코드는 `lib/weather.js`·`lib/weather-routes.js`, 계약은 `test/weather*.test.js`다. 홈 쪽 파장은 `docs/xion-home-design.md` 12절이다.
- **대화 속 약속의 일정 후보화는 열린 작업이다(미착수).** 지금 일정은 명시적 요청만 후보로 만들고, 장기기억은 §47.7에 따라 일정을 NO_WRITE로 두므로 요청 없이 말한 약속은 어디에도 남지 않는다. 메울 곳은 일정 쪽(휘발 후보 카드 → `등록`)이고 사용자가 요청하지 않은 상태를 먼저 만드는 경로라 메일 관측 뒤에 연다. 정본은 `docs/task-reminder-design.md` 14.1절이다.
- 상시 관찰: `chat:gpt-single-v1:a2`의 과회수·최신성·abstention, Web Push 잠금화면 표시, 실제 일정 생성의 KST 기한·알림·월별 projection. 승인 없는 가짜 운영 task는 만들지 않는다.

### ASCII 쇼츠 (`ascii-shorts/`)

- **2026-12-10 시작한 독립 트랙이다.** 사진(요청, 없으면 생성)을 ASCII 글자로 쌓아 빛이 숨 쉬는 30초 루프 쇼츠로 만든다. 확정 사항·중심인자·파이프라인·화풍(애니)·생성 모델 실측의 정본은 `ascii-shorts/README.md`다. 파이프라인 ①~⑧은 붕어 연못으로 완주했고, 정지 그림 ASCII 연구로 기준 룩 v2(`lab.py`의 `LOOK`, README `ASCII 연구`)를 정했다. 이 룩을 파이프라인에 옮겨 `koi-pond-v3`로 고정했다. 2026-12-11 파이프라인을 ③ 애니메이션(그림) → ④ ASCII(글자, 글자 유지)로 나눴고(`koi-pond-v4`), 생성 영상을 ③으로 쓰는 클립 장면(`koi-omni`, 중심인자 연출은 영상 프롬프트 몫)과, 영상 생성 한도 때문에 기본 경로로 삼은 코드 장면(투명 층으로 생성한 그림 + `effects.py` 효과, `seaside-tram`·`aurora-night`)을 붙였다. 남은 것은 코드 장면의 노을 밝기·작은 광원 효과와 클립 루프의 섞는 구간 겹침이다. 모델은 공개했을 때 남도 상업적으로 쓸 수 있는 라이선스만 고른다.

### 술 설명 채널 (`spirits/`)

- **2026-12-08 주인 결정으로 `시온`과 분리한 수익 목적의 새 채널을 시작했다.** 위스키 증류소 롱폼 시리즈(첫 편 발베니, 주 1~월 2편)와 2~3일 간격의 과학 원리 Shorts로 간다. Remotion 모션그래픽(배경을 지운 사진과 도형 안 사진을 섞음)이고 장면 전환은 모핑이다. 방향·스타일·실측·다음 순서의 정본은 `spirits/README.md`다. 15초 스타일 시안까지 만들었고 포맷은 아직 정하지 않았다.

### 릴스 (XION Reels, `시온의 원리노트`)

- 운영 흐름·제작 계약·실험·게시 함정은 `reels/CLAUDE.md`에 있다(`reels/` 아래 작업 때 읽힌다). 정본 문서는 `docs/XION Reels Agent — 설계 v0.2.md`와 `reels/px/skills/`다.
- **Pi 제작과 개발 세션은 같은 Claude 계정 사용량을 나눠 쓴다.** 2026-10-06에 맥에서 시험 파이프라인을 여러 번 돌리다 한도에 걸려 Pi 후보 생성이 3번 다 실패했다. 시험 파이프라인은 하루 한 번 이내로, 구현 하위 에이전트는 매번 새로 짧게 띄운다(오래된 에이전트를 이어 쓰면 매번 수십만 토큰을 다시 읽는다). 편당 제작비는 약 14~15달러다.

### 운영

- Pi에는 git이 없고 `/home/pi/galpi`는 git 체크아웃이 아니다. 배포는 바뀐 파일만 복사하고 SHA-256을 대조하며, 그 전에 DB·Vault 온라인 백업(`POST /api/backup`)과 코드 복구본 tar를 만든다. `sudo systemctl restart galpi`는 비밀번호가 필요하므로 사용자에게 요청한다.
- 맥 Obsidian 볼트는 Syncthing 폴더 `galpi-vault`로 `~/galpi-vault`에 **receiveonly** 단방향 미러다. 양방향으로 되돌리지 않는다.

### Codex 정리

- **정리가 멈추는 경로는 둘이고 원인이 다르다.** 실패한 job이 `pending`으로 되돌아가 worker를 멈추는 것과, 재시도 가능한 실패가 job을 `failed`로 끝내 노트가 `queued`에 갇히는 것이다. 둘 다 고쳤다 — job 선택은 "살아 있는 job이 들고 있지 않은 `pending`+`queued`"이고 `대기열 정리` 버튼은 새로 만들 노트가 없어도 밀린 job이 있으면 worker를 깨운다.
- **`owner_agent`가 있는 노트는 `knowledge_type`·`confidence`를 요구하지 않는다.** 그 둘은 사람이 쌓는 지식 노트의 성질이라 DB에서 다시 만드는 projection 노트에는 없다. 모두에게 요구하면 매달 생기는 `xion-schedule-YYYY-MM.md`가 영영 `needs_manual_check`로 쌓인다.
- **CODEX 링크의 대상은 이름 규칙이 아니라 존재 여부로 판정한다.** 이름 규칙 목록으로 가르면 새 노트 종류가 생길 때마다 그 목록이 낡아 같은 버그가 다시 난다.
- **`needs_manual_check`와 `recovery_required`는 사람이 할 수 있는 일이 다르다.** 검증 실패는 본문을 건드리지 않고 끝나므로 조치는 다시 돌리는 것이고, `recovery_required`는 원본이 위태로우니 재정리를 주지 않고 백업 대조 후 `확인 완료`만 남긴다. 복구 필요 노트가 하나라도 있으면 정리 전체가 fail-close로 멈춘다.

### V5-B 스윙 트레이딩

- 코드는 `trading/`이고 `server.js`에 연결하지 않는다. Python 표준 라이브러리만 쓴다. 기준 문서는 `docs/trading/strategies/Swing Trading Agent Design v2 2.md`이고 **실측·완료 기록은 20.0절, 실험별 결과는 `trading/runs/<실험>/README.md`에 있다. 여기에 다시 쓰지 않는다.**
- **실전 경로는 구현하지 않는다.** PAPER config는 `KIS_PAPER_*`만 읽고 모의 호스트가 아니면 기동을 거부한다. 자격증명은 `trading/paper-credentials.env`(gitignore)에 사용자가 직접 넣고 나는 열지 않는다.
- **`bars_daily`는 지우지 않는다** — 적재분 `eodhd-15y-2026-08`은 908회 호출이고 EODHD 삭제 의무(해지 후 1개월) 대상이다. `edgar`·`delistings`·`universe` 단계는 공개 자료라 언제든 다시 만든다.
- 그 밖의 코어·위험 회계·홀드아웃·종료된 축 계약은 `trading/CLAUDE.md`에 있다(`trading/` 아래 작업 때 읽힌다).

## 구조 방향

- 새 기능은 독립 모듈에 두고 `server.js`에는 설정과 얇은 연결만 추가한다. 기존 대형 코드는 관련 영역을 실제로 수정할 때 회귀 테스트와 함께 점진적으로 옮긴다.
- 비용은 provider 공식 Billing에서 직접 확인한다. 로그인 정보·쿠키·관리자 키를 앱에 저장하거나 잔액 자동 조회를 만들지 않는다.
- 노트 구조 v4와 CODEX 마커 경계를 유지한다. 폴더·범용 ACL·`relative_path`는 아직 도입하지 않는다.
