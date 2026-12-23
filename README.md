# CPXpert 면담 워커

cpxpert.web.app 의 웹 면담을 처리하는 서버입니다. Cloudflare Workers 무료 플랜에서 돕니다.

- `/interview/start` — 케이스를 뽑아 본인 키(Gemini)로 면담할 때 쓸 시스템 프롬프트를 내줍니다.
- `/interview/ai/*` — "키 없이" 면담: Workers AI → 운영자 Gemini → OpenRouter 순으로 환자를 연기하고 채점합니다.
- `/interview/friend/*` — 친구 연습(사람이 환자·채점자를 맡는 모드): 환자 카드·채점 기준과 학생용 지시문을 내줍니다. AI 를 부르지 않습니다.

케이스 카드 원본(`src/cases`), 주제별 채점표(`refs/`), 카드 점검 도구(`tools/cards/`)도 이 저장소에 있습니다.
카드를 고친 뒤에는 `npm run check-cards`, 카드 파일을 추가·삭제했으면 `npm run manifest`.

예전에는 Claude Code 플러그인의 Stop 훅이 보낸 채점 결과를 기록하는 `/upload` 도 있었지만,
플러그인을 폐기하면서 2026-11-21 에 없앴습니다. 웹 면담의 기록은 브라우저가 로그인한 계정으로
Firestore 에 직접 씁니다.

---

## 저장소 — D1 (`cpx-store`)

면담 세션, 사용량 카운터(뉴런·Gemini·OpenRouter), 계정별 한도·키 보관은 D1 데이터베이스
`cpx-store`(바인딩 `DB`)에 둡니다. 코드는 `src/d1kv.js` 로 KV 와 같은 모양의 get/put 을 씁니다.

2026-11-30 까지는 KV(`RATE_LIMIT_KV`)를 썼는데, 무료 KV 쓰기 한도(하루 1,000회)에 걸려 면담이
멈춘 일(2026-11-21)이 있어 D1(무료 하루 쓰기 10만 행)으로 옮겼습니다. KV 연결은 걷어 냈고
네임스페이스 자체만 Cloudflare 에 남아 있습니다. **`DB` 바인딩이 없으면 키 없는 면담이 꺼집니다**
(`ai_not_configured`).

매일 UTC 00:15(한국 09:15)에 크론이 끝난 날의 사용량 요약을 남깁니다(`src/usageDaily.js`).

## "키 없이" 면담의 AI 순서

`/interview/ai/start` 는 면담을 시작할 때 아래 순서로 쓸 곳을 고릅니다. 면담 도중 한도가 차거나
제공자가 막히면 다음 순서로 넘어갑니다(`src/aiRoutes.js`).

1. **Workers AI** (`AI_MODEL`, 기본 `@cf/google/gemma-4-26b-a4b-it`) — 운영자 계정의 무료 한도
   (최근 24시간 합계 10,000 뉴런 중 `AI_DAILY_NEURON_CAP` 만큼). 남은 양이 `AI_SESSION_RESERVE`
   보다 적으면 새 면담은 다음으로 넘어갑니다.
2. **운영자 Gemini** (`GEMINI_MODEL`, 시크릿 `GEMINI_API_KEY`) — 구글 무료 한도 안에서.
   하루 429 를 받으면 구글이 초기화하는 태평양 자정(한국 오후 5시, 서머타임 오후 4시)까지 건너뜁니다
   (`src/geminiBackend.js`, `src/geminiDay.js`).
   키가 죽었거나(401·403·404) 이 지역에서 막히면(400) 얼마 동안 건너뛰고 다음 순서로 넘깁니다.
3. **OpenRouter** (`OPENROUTER_MODEL`, 시크릿 `OPENROUTER_API_KEY`) — 운영자 충전금. **기본은 꺼져 있습니다**: 키를 넣고
   관리자 화면(AI 사용량)의 스위치까지 켜야 씁니다. 402(잔액 없음)를 받으면 그날은 건너뜁니다(`src/openrouterBackend.js`).
   응답에 실린 사용 금액(`usage.cost`, 달러)을 면담별 기록에 `costUsd` 로 쌓아 관리자 사용량 화면에 보여 줍니다.

셋 다 쓸 수 없으면 `daily_budget_exhausted`(429)를 돌려주고, 학생은 본인 Gemini 키로 이어갈 수
있습니다(`/interview/ai/handoff`). 1인당 하루 면담 수는 `AI_USER_DAILY_SESSIONS`(관리자는 무제한).

점검 계정(`AI_TESTER_UIDS`)과 관리자는 `/interview/ai/start` 에 `forceGemini: true` 를 보내 Gemini 로 바로 시작할 수
있습니다. `geminiOnly: true` 를 함께 보내면 Gemini 가 끝났을 때 다른 AI 로 넘기지 않고 429 로 끝냅니다(학생 몫의
뉴런과 OpenRouter 충전금을 쓰지 않는 점검용).

### 시크릿 (대시보드 또는 `wrangler secret put` 으로만 넣습니다)

| 이름 | 용도 |
|---|---|
| `GEMINI_API_KEY` | 2순위 운영자 Gemini. 없으면 이 단계를 건너뜁니다. |
| `OPENROUTER_API_KEY` | 3순위 OpenRouter. 없거나 관리자 화면의 스위치가 꺼져 있으면 이 단계를 건너뜁니다. |
| `KEY_ENCRYPTION_SECRET` | 계정별 키 보관(`/interview/ai/keys`) 암호화. 없으면 새 저장을 거부합니다(403 `save_disabled`, 2026-12-03부터). |

**이 저장소는 공개이니 키·토큰을 `wrangler.toml` 이나 코드에 넣지 마세요.**
`wrangler.toml` 의 `[vars]` 에 있는 `FIREBASE_PROJECT_ID`·`FIREBASE_API_KEY` 는 웹앱에도
노출되는 공개 식별자라 평문으로 두어도 됩니다.

---

## 평가문 구성

평가 턴(사용자가 "평가"를 누른 뒤)에만 채점 지시가 프롬프트에 들어갑니다(`src/interviewPrompt.js`, 문진·진찰 턴에는 없음).
모델이 내는 평가문은 점수표와 근거, 잘한 점·개선점, **임상추론 코칭**(감별진단·검사·처치·설명·놓친 단서·다음엔 다섯 칸, 점수와 무관한 조언),
그리고 맨 끝의 `cpx-record` 기록 블록입니다.

- 기록 블록이 없거나 깨진 채점(길이 한도에 잘림 등)은 면담을 잠그지 않고 502 `eval_unreadable` 로 알려 다시 "평가"하게 합니다
  (두 번까지. 그 뒤에는 글이라도 보여 줍니다).
- **대화 확인 보정** — 모델이 적은 마크를 실제 대화와 맞추고 점수를 다시 계산합니다(`src/evalAudit.js`).
  규칙은 사이트와 같은 `src/shared/scoring.js` 이고, 원본은 사이트 저장소의 `docs/scoring.js` 입니다
  (`node scripts/sync-scoring.mjs` 로 복사). 진찰 낱말은 시나리오 진찰 소견 이름(`pe.findings` 키)도 인정합니다.
- **임상추론 코칭** — 사이트(`docs/coaching.js`)가 "임상추론 코칭" 제목과 다섯 칸 이름(`COACHING_LABELS`)으로 찾아 따로 그립니다.
  칸 이름을 바꾸면 사이트도 함께 바꿉니다. 학생이 하지 않은 말·감별·의심을 했다고 쓰지 않도록 규칙을 두었습니다
  (`test/coaching.test.mjs`). 코칭 내용으로 마크를 바꾸지 않습니다.
- 나쁜 소식 전하기는 SPIKES 기준으로, 술기·상담 주제는 코칭 칸을 그 주제에 맞게 읽습니다.

## 배포 — `main` 에 푸시하면 자동

`main` 에 `src/`·`test/`·`wrangler.toml`·`package.json` 변경이 들어오면 GitHub Actions
(`.github/workflows/deploy.yml`)가 다음을 합니다.

1. `node --test` — 테스트가 하나라도 실패하면 배포하지 않습니다.
2. `wrangler deploy`(v4) — `wrangler.toml` 의 바인딩(D1 `DB`, Workers AI `AI`, 레이트리밋 4개),
   크론, placement 를 그대로 반영해 다중 모듈로 올립니다.

토큰은 저장소 시크릿 `CLOUDFLARE_API_TOKEN` 에 있습니다. 수동으로 다시 돌리려면 Actions 탭에서
**Deploy Worker → Run workflow**. 즉 **`main` 에 머지하는 것이 곧 운영 배포**입니다.

배포가 됐는지는 `/health` 의 `version`(= `src/worker.js` 의 `WORKER_VERSION`)으로 확인합니다.
워커를 고칠 때 이 상수도 같이 올리세요.

```bash
curl https://cpx-upload.<계정>.workers.dev/health
```

### 로컬에서 직접 배포해야 할 때

작업 PC 의 node 는 한컴 번들 32비트(`ia32`)뿐이라 wrangler 가 돌지 않습니다(`workerd` 는 64비트
전용). 64비트 Node 가 있는 곳이라면 `npx wrangler deploy` 가 Actions 와 같은 결과를 냅니다.

예전에 쓰던 REST API 직접 업로드 스크립트(`deploy.sh`, `scripts/deploy_multi.py`)는 D1·레이트리밋
바인딩과 크론을 옮기지 못해 2026-12-03 에 지웠습니다. 대시보드에 `worker.js` 를 붙여넣는 방법도
다중 모듈 구조가 된 뒤로는 동작하지 않습니다.

---

## 배포 후 할 일

웹앱의 면담 서버 주소가 이 워커 주소와 같아야 합니다.

## 테스트

```bash
node --test
```

Node 가 없어도 `main` 에 푸시하면 Actions 가 배포 전에 먼저 돌립니다.
워커 로그는 대시보드의 워커 페이지 → **Logs** 에서 봅니다(`[observability]` 켜짐. 오류 경로에서만
sessionId·단계·오류 이름을 남기고 대화 내용은 남기지 않습니다).

## 레이트리밋

Cloudflare Rate Limiting 바인딩(KV 를 쓰지 않음)으로 요청 수를 제한합니다(`src/guards.js`). 앞의 셋은 IP 당, `AI_CHAT_LIMITER` 는 계정당입니다.

| 바인딩 | 경로 | 한도 |
|---|---|---|
| `IV_LIMITER` | `/interview/start`, `/interview/friend/*` (로그인 불필요) | 10회/분 |
| `AI_START_LIMITER` | `/interview/ai/start` | 10회/분 |
| `AI_KEYS_LIMITER` | `/interview/ai/keys` | 30회/분 |
| `AI_CHAT_LIMITER` | `/interview/ai/chat` 의 모델 호출 (모델 없이 답하는 턴은 세지 않음) | 20회/분 |

한도는 `wrangler.toml` 의 `[[ratelimits]]` 에서 바꿉니다(창은 10초 또는 60초만 됩니다).

## CORS (브라우저 접근 허용 목록)

브라우저에서 이 워커를 부를 수 있는 사이트는 `src/guards.js` 의 허용 목록으로 제한됩니다
(기본: `cpxpert.web.app`, `cpxpert.firebaseapp.com`, 로컬 개발 서버 `localhost:8123`·`127.0.0.1:8123`).
목록에 없는 사이트의 스크립트는 응답을 읽지 못합니다. 바꾸려면 `wrangler.toml` 의 `[vars]` 에
`ALLOWED_ORIGINS`(쉼표 구분)를 적습니다 — **웹앱 주소를 옮길 때는 반드시 여기도 함께 고쳐야
합니다**, 안 그러면 면담이 전부 막힙니다.

## 엔드포인트

| 경로 | 설명 |
|---|---|
| `POST /interview/start` | 본인 키 면담용 시스템 프롬프트 (로그인 불필요, IP 당 요청 제한) |
| `POST /interview/ai/*` | "키 없이" 면담 — start·chat·handoff·status·usage(·history·day)·keys·limits·scenarios (`src/aiRoutes.js`) |
| `POST /interview/friend/start` | 친구 연습 — 케이스를 뽑아 환자 카드·지시문·주제별 세부 채점 기준과 4자리 방 코드를 줍니다. 지시문만 D1 에 3시간 둡니다 (`src/friendRoutes.js`) |
| `POST /interview/friend/door` | 친구 연습 — 학생 기기가 방 코드로 지시문만 받습니다(환자 카드·진단은 나가지 않음) |
| `GET /health` | 헬스체크 (`version` = `src/worker.js` 의 `WORKER_VERSION`) |
