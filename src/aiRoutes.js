/**
 * 웹 면담 — "키 없이 바로" 모드 (Cloudflare Workers AI).
 *
 * 학생이 API 키를 따로 발급받지 않아도 되도록, 운영자 계정의 Workers AI 무료 한도
 * (10,000 뉴런 — 자정 초기화가 아니라 최근 24시간 합계로 막힌다. neuronWindow.js)로 환자 역할을 돌린다.
 * 무료 한도를 넘기면 안 되므로 세 겹으로 막는다:
 *
 *   1. 최근 24시간 총량 — 실제로 쓴 뉴런(응답의 usage 로 계산, 보정 계수 곱함)을 시간별 KV 칸에 쌓아서
 *      AI_DAILY_NEURON_CAP(기본 9,000 — 10,000 에서 KV 동시성 오차 여유분을 뺀 값)에
 *      닿으면 더 안 부른다. 새 면담은 "한 회 분량"이 남아 있을 때만 시작시킨다
 *      (중간에 끊기는 것보다 시작을 막는 편이 낫다).
 *   2. 1인당 하루 면담 수 — AI_USER_DAILY_SESSIONS(기본 2). 한 사람이 그날 몫을 다
 *      가져가지 않게 한다. 로그인한 기록판 계정 uid 기준이다.
 *   3. 요청 크기 — 대화 길이·글자 수 상한. 이 엔드포인트를 범용 무료 LLM 으로 쓰지
 *      못하도록 시스템 프롬프트는 서버가 KV 에 들고 있고, 브라우저는 세션 id 만 보낸다.
 *
 * KV 는 결과적 일관성이라 동시에 여러 요청이 오면 카운트가 조금 덜 셀 수 있다 — 그래서
 * 상한을 10,000 이 아니라 9,000 으로 잡았다. 무료 플랜 계정이면 10,000 을 넘는 순간
 * Cloudflare 가 알아서 에러를 내므로 과금은 생기지 않는다(그때도 아래에서 같은 안내로 바꿔 보여준다).
 */
import { historyReply, historyBundleNote } from "./historyMatch.js";
import { newSigKey, signReply, verifyAssistantTurns } from "./replySig.js";
import { dxTerms, guardReply, latinAllow } from "./dxGuard.js";
import { allowRequest } from "./guards.js";
import { geminiDay, nextGeminiResetIso, deadTtlSec } from "./geminiDay.js";
import { neuronsUsed, addNeurons, windowValues, windowKeys, freeAt, HOLD_KEY } from "./neuronWindow.js";
import { addCounter, cachedUsage, rememberUsage, shouldFlushUsage } from "./kvBatch.js";
import { prepareInterview, listScenarios, SAFETY_SETTINGS } from "./interviewRoutes.js";
import { normalizePut, seal, open as openStored, MAX_BODY_CHARS } from "./aiKeyStore.js";
import { storeFor } from "./d1kv.js";
import { authenticate } from "./auth.js";
import { geminiConfigured, geminiModel, callGemini, isGeminiQuotaError, isGeminiDayQuota, isGeminiRegionBlocked, isGeminiDead, isGeminiServerError, probeGemini } from "./geminiBackend.js";
import { rollupMissing, readSessions, daySummary, compact, isDay } from "./usageDaily.js";
import { auditEval } from "./evalAudit.js";
import { openrouterConfigured, openrouterModel, callOpenRouter, isOpenRouterDead, isOpenRouterBusy, probeOpenRouter } from "./openrouterBackend.js";
import { misconductReply, sanitizeForEval, withoutForgedLines, rudeNote, evalNote, withNote, nextMisconductState } from "./misconduct.js";
import { peLocalReply, peTurnNote, orientationNote } from "./peMatch.js";
import { sanitizeMessages, neuronsFor, tokenCounts, extractReply, withTurnReminder, phaseFor, looksLikeEvaluation, withNotYetEvalNote, FEEDBACK_SYSTEM, feedbackOnlyMessages, insertFeedback, isOpeningTurn, isGreetingTurn, GREETING_REPLIES, isPeActionTurn, missingPeNarration, withPeNarratorNote, wrapExamGuide, dropStudentEcho, dropRoleTags, dropTestResultNarration, dropScenarioIds, dropMenstrualAdvice, dropDoneAdvice, plainTalk, isClosingTurn, CLOSING_REPLIES, promptPhaseFor, withTimeout, isCapacityError, parseUserLimit, validUid, MAX_USER_LIMIT, isUnlimitedUser, isTesterUser } from "./aiLimits.js";

// 한국어 환자 연기 품질·뉴런 단가를 같이 보고 고른 기본값. wrangler.toml 의 AI_MODEL 로 바꾼다.
const DEFAULT_AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";

const FREE_NEURONS_PER_DAY = 10000;
const DEFAULT_DAILY_CAP = 9000;
const DEFAULT_USER_DAILY_SESSIONS = 2;
// 면담 한 회(문진 30턴 + 진찰 + 평가)에 드는 뉴런 추정치 — gemma-4 기준 약 2,000.
// 남은 양이 이보다 적으면 새 면담을 시작시키지 않는다.
const DEFAULT_SESSION_RESERVE = 2000;

const SESSION_TTL_SEC = 3 * 60 * 60;
const MAX_OUTPUT_TOKENS = 4096;
const MAX_TURN_TOKENS = 512;
const AI_CALL_TIMEOUT_MS = 40000;
// Gemini 분당 한도(429)에 걸리면 이만큼, 그다음엔 두 배를 기다려 다시 부른다 (테스트는 env.GEMINI_RPM_BACKOFF_MS 로 줄인다).
const GEMINI_RPM_BACKOFF_MS = 2000;
const TURN_CALL_TIMEOUT_MS = 20000; // 문진·진찰 턴의 호출 상한 — 넘으면 한 번 다시 부른다
// Gemini 폴백 — 무료 한도는 모델마다 다르고 바뀐다. 우리 쪽 상한은 사실상 풀어 두고(wrangler.toml 로 줄일 수 있다),
// 실제 한도는 구글이 돌려주는 429(PerDay)로 알아낸다 — 그날은 `ai:gem:dead:{day}` 로 표시해 새 면담을 막는다.
const DEFAULT_GEMINI_SESSIONS = 1000;
const DEFAULT_GEMINI_REQUESTS = 100000;

// ---------------------------------------------------------------- 공개 핸들러

/** POST /interview/ai/start — 케이스를 뽑고 세션을 KV 에 만든다. */
export async function handleAiStart(request, env, cfg, cors) {
  const kv = storeFor(env);
  if (!env.AI || !kv) return json({ error: "ai_not_configured" }, 503, cors);

  const user = await authenticate(request, cfg);
  if (user.error) return json({ error: user.error }, user.status, cors);
  if (user.aiOff) return json({ error: "ai_disabled", hint: "관리자가 이 계정의 AI 면담을 꺼 두었습니다." }, 403, cors);
  // 메일 인증 안 한 이메일 가입 계정은 AI 면담을 시작하지 못한다(2026-12-12 0시 KST 전에 만든 계정은 auth.js 에서 통과).
  // 연습·점검 계정(AI_UNLIMITED_UIDS·AI_TESTER_UIDS)은 뺀다.
  if (user.verified === false && !isUnlimitedUser(user.uid, cfg, env) && !isTesterUser(user.uid, cfg, env)) {
    return json({ error: "email_unverified", hint: "이메일 인증을 마친 계정만 AI 면담을 쓸 수 있습니다. 받은 인증 메일의 링크를 눌러 주세요." }, 403, cors);
  }

  // 케이스 조합은 /interview/start 와 같은 함수를 쓴다 (같은 바디 형식).
  let body = {};
  try {
    body = await request.json();
  } catch {
    /* 빈 바디 허용 — 무작위 케이스 */
  }

  const limits = readLimits(env);
  const day = utcDay();
  const used = await neuronsUsed(kv, limits.cap);
  // 뉴런이 모자라면 운영자 Gemini 키가 있을 때만 그쪽으로 시작한다. 면담 도중에는 제공자를 바꾸지 않는다.
  let backend = "workers";
  // 관리자 점검용 — 뉴런이 남아 있어도 Gemini 로 시작해 본다 (본인 토큰이 관리자일 때만, 키가 있을 때만).
  // geminiOnly(점검 스크립트용) — Gemini 가 끝나면 Workers AI·OpenRouter 로 넘기지 않고 429 로 끝낸다. 학생 몫과 충전금을 쓰지 않게.
  const force = body?.forceGemini === true && isTesterUser(user.uid, cfg, env) && geminiConfigured(env);
  const geminiOnly = force && body?.geminiOnly === true;
  if (geminiOnly && !(await geminiHasRoom(kv, env))) return json({ error: "daily_budget_exhausted", resetsAt: nextGeminiResetIso() }, 429, cors);
  if (force) backend = "gemini";
  else if (used + limits.reserve > limits.cap) {
    // Gemini 무료 한도도 없으면 운영자 OpenRouter 충전금으로 (키가 있고 그날 402 를 받지 않았을 때).
    if (await geminiHasRoom(kv, env)) backend = "gemini";
    else if (await openrouterHasRoom(kv, env, day)) backend = "openrouter";
    else return json({ error: "daily_budget_exhausted", resetsAt: await reopenAt(kv, env, limits) }, 429, cors);
  }
  const userKey = `ai:user:${day}:${user.uid}`;
  const userSessions = await getInt(kv, userKey);
  // 관리자가 계정별로 정해 둔 하루 면담 횟수가 있으면 그것을, 없으면 기본값을 쓴다 (handleAiLimits).
  const userLimit = (await getUserLimit(kv, user.uid)) ?? limits.perUser;
  if (!isUnlimitedUser(user.uid, cfg, env) && userSessions >= userLimit) {
    return json({ error: "user_daily_limit", limit: userLimit, resetsAt: nextResetIso() }, 429, cors);
  }

  const prepared = prepareInterview(body, { admin: user.uid === cfg.ownerUid });
  if (prepared.error) return json(prepared.error, prepared.status, cors);
  // 단계별 프롬프트를 미리 만들어 둔다 — 매 턴 그 단계에 필요한 만큼만 보낸다 (phaseFor 참고).
  const prompts = { history: prepared.prompt("history"), pe: prepared.prompt("pe"), eval: prepared.prompt("eval") };
  // 두 AI 가 모두 소진됐을 때 학생 본인 키로 이어가려면(handleAiHandoff) 단계 구분 없는 전체 프롬프트가 필요하다.
  prompts.all = prepared.prompt("all");

  // 먼저 올리고 넘쳤으면 되돌린다 — 읽고 나서 올리면 동시에 온 시작이 모두 통과한다.
  const nth = await addCounter(kv, userKey, 1);
  if (!isUnlimitedUser(user.uid, cfg, env) && nth > userLimit) {
    await addCounter(kv, userKey, -1);
    return json({ error: "user_daily_limit", limit: userLimit, resetsAt: nextResetIso() }, 429, cors);
  }

  const sessionId = crypto.randomUUID();
  try {
    await kv.put(
      `ai:session:${sessionId}`,
      JSON.stringify({ uid: user.uid, sigKey: newSigKey(), dxTerms: prepared.topic === "나쁜 소식 전하기" ? [] : dxTerms(prepared.dx, `${prompts.history}\n${Object.entries(prepared.pe?.findings || {}).flat().join("\n")}`), dxLatinOk: latinAllow(`${prompts.history}\n${prompts.pe}`), backend, ...(geminiOnly ? { geminiOnly: true } : {}), prompts, topic: prepared.topic, redFlagQs: prepared.redFlagQs || [], pe: prepared.pe, doorVitals: prepared.door?.vitals || null, age: prepared.door?.age ?? null, openings: prepared.openings, hx: prepared.hx || null }),
      { expirationTtl: SESSION_TTL_SEC }
    );
  } catch (err) {
    // 면담이 만들어지지 않았으면 오늘 횟수도 쓰지 않은 것으로 되돌린다.
    await addCounter(kv, userKey, -1).catch(() => {});
    throw err;
  }
  if (backend === "openrouter") await addCounter(kv, `ai:or:sessions:${day}`, 1);
  if (backend === "gemini") await addCounter(kv, `ai:gem:sessions:${geminiDay()}`, 1);

  return json(
    {
      sessionId,
      topic: prepared.topic,
      ...(geminiOnly ? { geminiOnly: true } : {}), // 점검 스크립트가 이 표시를 보고서야 면담을 돌린다
      model: backend === "gemini" ? geminiModel(env) : backend === "openrouter" ? openrouterModel(env) : env.AI_MODEL || DEFAULT_AI_MODEL,
      // 채점이 끝난 뒤 카드에 케이스 이름을 보여줄 때만 쓴다. 시스템 프롬프트는 내려주지 않는다.
      remainingToday: Math.max(0, userLimit - nth),
      speaker: prepared.speaker, // 읽어 주기 목소리 성별·나이 (환자 또는 대신 답하는 보호자)
      door: prepared.door, // 면담 화면 지시문 (doorNote.js)
      // 운영자 점검용 — 이번에 뽑힌 인물·병력을 보고 환자 답과 대조한다. 화면에는 쓰지 않고 학생에게는 주지 않는다.
      ...(user.uid === cfg.ownerUid ? { adminPrompt: prompts.history } : {}),
    },
    200,
    cors
  );
}

// 평가는 같은 대화면 같은 점수가 나와야 한다 — 0.8 에서는 같은 전사가 62점과 80점으로 갈렸다(2026-12-08 적대적 검증).
// 환자 대사는 말투가 다양해야 해서 0.8 을 그대로 둔다.
export const EVAL_TEMPERATURE = 0.2;

// 면담 한 회의 상한 — 짧은 면담은 모델 호출 25번 안팎, 300뉴런 안팎이지만, 매 턴 앞 대화를 통째로 다시 보내
// 턴당 뉴런이 30에서 55로 늘어서 꼼꼼한 면담(42턴)이 1,287뉴런을 썼다(2026-12-08 밤 점검). 1,500 이면 50턴 가까이에서
// 면담이 끊겨 2,500 으로 올렸다(2026-12-09 사용자 결정). 남용해도 하루 몫(9,000)의 30% 안쪽이다. Gemini 는 뉴런을 세지 않는다.
export const SESSION_MAX_MODEL_TURNS = 90;
export const SESSION_MAX_NEURONS = 2500;
// 계정당 분당 모델 호출 (Rate Limiting 바인딩이 없을 때는 isolate 메모리로 센다 — guards.js memAllow)
const AI_CHAT_RATE = { prefix: "aiChat", max: 20, windowSec: 60 };
// 평가 뒤 잠금
export const MAX_EVALS = 2;
export const INTERVIEW_ENDED_TEXT = "(이 면담은 평가가 끝났습니다. 새 면담을 시작해 주세요.)";
/** 학생 줄만 모아 만든 해시 — 평가 뒤 재평가가 같은 대화인지 본다 (학생 줄은 서명이 없어 고쳐 보낼 수 있다). */
export async function studentHash(messages) {
  const text = JSON.stringify((messages || []).filter((m) => m.role === "user" && !/^\s*평가\s*$/.test(m.text)).map((m) => String(m.text || "").trim()));
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** "평가" 줄을 뺀 학생 말 수. */
const talkTurns = (messages) => messages.filter((m) => m.role === "user" && !/^\s*평가\s*$/.test(m.text)).length;
/** 기록 블록이 없거나 깨진 채점(길이 한도에 잘림, JSON 오류)은 이만큼까지 잠그지 않고 다시 받게 한다. */
export const MAX_UNREADABLE_EVALS = 2;
export const EVAL_DONE_TEXT = "(이 면담은 이미 평가했습니다. 결과는 앞의 평가를 보세요. 새로 연습하려면 새 면담을 시작해 주세요.)";

// Cloudflare 가 한도(4006)를 알려 오면 이만큼만 Workers AI 를 쉬고 다시 시도한다.
const NEURON_HOLD_SEC = 30 * 60;

/** 새 면담을 다시 시작할 수 있는 때 — 최근 24시간 창에서 오래된 사용량이 빠지는 시각. */
async function neuronFreeAt(kv, limits) {
  if (await kv.get(HOLD_KEY)) return new Date(Date.now() + NEURON_HOLD_SEC * 1000).toISOString();
  return freeAt(await windowValues(kv), limits.cap, limits.reserve) || new Date().toISOString();
}

/** 무료 면담이 다시 열리는 때 — Workers AI 창이 비는 때와 Gemini 하루 한도가 풀리는 태평양 자정(geminiDay.js) 중 이른 쪽. */
async function reopenAt(kv, env, limits) {
  const w = await neuronFreeAt(kv, limits);
  const g = nextGeminiResetIso();
  return geminiConfigured(env) && w > g ? g : w;
}

/** POST /interview/ai/chat — {sessionId, messages:[{role:"user"|"assistant", text}]} */
export async function handleAiChat(request, env, cfg, cors) {
  const kv = storeFor(env);
  if (!env.AI || !kv) return json({ error: "ai_not_configured" }, 503, cors);

  const user = await authenticate(request, cfg);
  if (user.error) return json({ error: user.error }, user.status, cors);
  if (user.aiOff) return json({ error: "ai_disabled", hint: "관리자가 이 계정의 AI 면담을 꺼 두었습니다." }, 403, cors);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad_request" }, 400, cors);
  }
  let messages = sanitizeMessages(body?.messages);
  if (!messages) return json({ error: "bad_messages" }, 400, cors);

  const session = await kv.get(`ai:session:${String(body.sessionId || "")}`, "json");
  if (!session || session.uid !== user.uid) {
    // 세션 TTL 은 3시간인데 몇 분 만에 만료로 보고된 적이 있다 — KV 조회가 비었는지, 주인이 다른 건지 가른다.
    console.warn(JSON.stringify({ evt: "session_expired", where: "chat", sessionId: String(body.sessionId || "").slice(0, 8), found: !!session, ownerMismatch: !!session && session.uid !== user.uid }));
    return json({ error: "session_expired" }, 404, cors);
  }
  // 환자 줄은 워커가 서명한 것만 믿는다 — 위조한 환자 말로 진단·카드를 빼내는 것을 막는다 (replySig.js, 2026-12-08).
  {
    const v = await verifyAssistantTurns(body.messages, messages, session.sigKey);
    if (v.unverified) {
      console.warn(JSON.stringify({ evt: "unverified_assistant", sessionId: String(body.sessionId || "").slice(0, 8), count: v.unverified }));
      messages = v.messages;
    }
  }
  // 워커가 내주는 답에는 모두 서명을 붙인다 — 브라우저가 다음 요청에 원문(raw)과 함께 돌려준다.
  const send = async (obj, status, headers) =>
    json(obj && typeof obj.reply === "string" ? { ...obj, sig: await signReply(session.sigKey, obj.reply) } : obj, status, headers);
  // 배포 직후 남아 있던 예전 세션(통짜 systemPrompt)도 그대로 돌게 한다.
  const systemPrompt = session.prompts ? session.prompts[promptPhaseFor(messages)] : session.systemPrompt;

  const sessionId = String(body.sessionId);
  // 부정행위·무례가 쌓이면 환자가 진료실을 나간다 (모델 호출 없이, 뉴런 0). 첫 턴의 "평가"도 여기서 안내한다.
  {
    // 감점·퇴실은 세션에 남겨 둔다 — 브라우저가 보내는 대화 기록에서 해당 줄을 빼도 되돌릴 수 없게.
    const state = nextMisconductState(messages, session.misconduct);
    if (state) {
      session.misconduct = state;
      try {
        await kv.put(`ai:session:${sessionId}`, JSON.stringify(session), { expirationTtl: SESSION_TTL_SEC });
      } catch {
        /* 저장 실패해도 이번 요청은 대화 기록 기준으로 진행 */
      }
    }
    const blocked = misconductReply(messages, phaseFor(messages), session.misconduct);
    if (blocked) {
      const usage = await recordUsage(kv, sessionId, session.topic, phaseFor(messages), 0, true, undefined, session.backend, session.uid);
      return send({ reply: blocked.reply, neurons: 0, usage }, 200, cors);
    }
  }
  // 평가가 끝난 면담은 이어 가지 않는다 — 사이트는 입력을 막지만 서버는 막지 않아, 평가를 먼저 보고 빠진 항목을
  // 마저 물은 뒤 다시 평가받을 수 있었다(2026-12-08 적대적 검증). 같은 대화로 다시 채점하는 것만 MAX_EVALS 번까지 허용한다.
  if (session.evaluated) {
    const userTurns = talkTurns(messages);
    // 학생 줄도 처음 평가 때와 같아야 한다 — 턴 수만 보면 평가를 본 뒤 앞 질문에 빠진 항목(ICE·과거력)을 덧붙여 다시 평가받을 수 있었다
    // (2026-12-11 적대적 재검증: 36점 → 67점, 환자는 그 질문에 답한 적이 없다). 예전 세션(studentHash 없음)은 턴 수로만 본다.
    const sameTalk = !session.evaluated.studentHash || session.evaluated.studentHash === (await studentHash(messages));
    const sameEval = phaseFor(messages) === "eval" && sameTalk && userTurns <= session.evaluated.userTurns;
    const again = sameEval && (session.evaluated.count || 1) < MAX_EVALS;
    // 채점은 끝났는데 답을 받다가 연결이 끊긴 학생 — 같은 대화로 다시 "평가"하면 이미 만든 채점을 그대로 돌려준다.
    // 예전에는 두 번 끊기면 "이미 평가했습니다"만 나와 점수를 영영 못 받았다(2026-12-23 전체 검수).
    if (sameEval && !again && session.evaluated.last) return send({ ...session.evaluated.last, neurons: 0, usage: null }, 200, cors);
    if (!again) return send({ reply: phaseFor(messages) === "eval" ? EVAL_DONE_TEXT : INTERVIEW_ENDED_TEXT, neurons: 0, usage: null }, 200, cors);
  }
  // 첫 대사는 카드에 고정돼 있다 — 내원 이유를 처음 물으면 모델 없이 후보 중 하나를 낸다.
  if (phaseFor(messages) === "history" && isOpeningTurn(messages, session.openings)) {
    const opening = session.openings[Math.floor(Math.random() * session.openings.length)];
    const usage = await recordUsage(kv, sessionId, session.topic, "history", 0, true, undefined, session.backend, session.uid);
    return send({ reply: opening, neurons: 0, usage }, 200, cors);
  }

  // 첫 마디가 인사·자기소개뿐이면 환자도 인사만 한다 (모델은 여기서 내원 이유를 먼저 말해 버리곤 했다).
  if (phaseFor(messages) === "history" && isGreetingTurn(messages)) {
    const reply = GREETING_REPLIES[Math.floor(Math.random() * GREETING_REPLIES.length)];
    const usage = await recordUsage(kv, sessionId, session.topic, "history", 0, true, undefined, session.backend, session.uid);
    return send({ reply, neurons: 0, usage }, 200, cors);
  }

  // 이름·나이 확인, 직업, 술, 담배, 약 알레르기처럼 답이 정해진 문진 질문은 모델 없이 답한다 (historyMatch.js).
  if (phaseFor(messages) === "history" && session.hx) {
    const reply = historyReply(messages[messages.length - 1].text, session.hx);
    if (reply) {
      const usage = await recordUsage(kv, sessionId, session.topic, "history", 0, true, undefined, session.backend, session.uid);
      return send({ reply, neurons: 0, usage }, 200, cors);
    }
  }

  // 끝인사만 하면 환자도 인사만 받는다 (모델 없이, 뉴런 0).
  if (phaseFor(messages) !== "eval" && isClosingTurn(messages)) {
    const reply = CLOSING_REPLIES[Math.floor(Math.random() * CLOSING_REPLIES.length)];
    const usage = await recordUsage(kv, sessionId, session.topic, phaseFor(messages), 0, true, undefined, session.backend, session.uid);
    return send({ reply, neurons: 0, usage }, 200, cors);
  }

  // 진찰 단계는 소견이 이미 확정돼 있어서, 학생이 한 진찰 동작이 소견 이름과 확실히 맞으면
  // 모델 없이 바로 답한다 (뉴런 0). 애매하면 아래로 내려가 지금처럼 모델이 답한다.
  if (phaseFor(messages) === "pe" && session.pe) {
    const local = peLocalReply(messages[messages.length - 1].text, session.pe);
    if (local) {
      const usage = await recordUsage(kv, sessionId, session.topic, "pe", 0, true, undefined, session.backend, session.uid);
      return send({ reply: local, neurons: 0, usage }, 200, cors);
    }
  }

  // 여기부터 모델을 부른다 — 계정당 분당 호출 수와 면담 한 회의 상한을 본다(2026-12-08 적대적 검증: 상한이 없어
  // 계정 하나로 하루 공용 뉴런을 바닥낼 수 있었다).
  if (!(await allowRequest(env.AI_CHAT_LIMITER, `uid:${user.uid}`, AI_CHAT_RATE))) {
    return json({ error: "rate_limited", hint: "요청이 너무 잦습니다. 잠시 후 다시 보내 주세요." }, 429, cors);
  }
  {
    const cur = await sessionUsage(kv, sessionId);
    // 평가는 막지 않는다 — 긴 면담이라도 결과는 받을 수 있어야 한다 (평가 횟수는 위의 MAX_EVALS 가 막는다).
    if (cur && phaseFor(messages) !== "eval" && (cur.modelTurns >= SESSION_MAX_MODEL_TURNS || cur.neurons >= SESSION_MAX_NEURONS)) {
      console.warn(JSON.stringify({ evt: "session_cap", sessionId: sessionId.slice(0, 8), modelTurns: cur.modelTurns, neurons: cur.neurons }));
      return json({ error: "session_limit", hint: "이 면담이 너무 길어졌습니다. \"평가\"를 받거나 새 면담을 시작해 주세요." }, 429, cors);
    }
  }

  const limits = readLimits(env);
  const day = utcDay();
  const now = Date.now(); // 이 요청의 뉴런은 이 시각의 시간 칸에 쌓는다 (읽은 값과 쓰는 칸을 맞춘다)
  const used = await neuronsUsed(kv, limits.cap, now);
  // gemini = Workers AI 가 아닌 외부 제공자로 도는 중인가. provider 가 어느 쪽인지 ("gemini" | "openrouter").
  let provider = session.backend === "openrouter" ? "openrouter" : "gemini";
  let gemini = session.backend === "gemini" || session.backend === "openrouter";
  const modelOf = () => (!gemini ? env.AI_MODEL || DEFAULT_AI_MODEL : provider === "openrouter" ? openrouterModel(env) : geminiModel(env));
  let model = modelOf();
  const orDeadKey = `ai:or:dead:${day}`;
  let overloaded = false; // Workers AI 가 잠깐 붐벼 Gemini 로 넘긴 요청 — 거기서도 막히면 한도 소진이 아니라 "잠시 후 다시"다
  const only = session.geminiOnly === true; // 점검 면담 — Gemini 밖으로 넘기지 않는다 (handleAiStart)
  const orOk = async () => !only && !overloaded && openrouterConfigured(env) && (await orEnabled(kv)) && !(await getInt(kv, orDeadKey));
  const gday = geminiDay(now);
  const gemReqKey = `ai:gem:req:${gday}`;
  const gemDeadKey = `ai:gem:dead:${gday}`;
  const gemOnlyOk = async () => geminiConfigured(env) && !(await getInt(kv, gemDeadKey)) && (await getInt(kv, gemReqKey)) < geminiLimits(env).maxRequests;
  // 외부 제공자 중 지금 쓸 수 있는 쪽 — Gemini(무료)를 먼저, 없으면 OpenRouter(충전금).
  const extPick = async () => ((await gemOnlyOk()) ? "gemini" : (await orOk()) ? "openrouter" : null);
  const gemOk = async () => !!(await extPick());
  let workersOk = !only && used < limits.cap;
  const exhausted = async () =>
    overloaded ? json({ error: "ai_busy" }, 503, cors) : json({ error: "daily_budget_exhausted", resetsAt: await reopenAt(kv, env, limits) }, 429, cors);
  // 진행 중인 면담도 한쪽이 소진되면 다른 쪽으로 넘긴다 (대화 전체를 매번 보내는 구조라 이어서 할 수 있다). 둘 다 소진돼야 막힌다.
  const switchTo = async (toGemini, to) => {
    gemini = toGemini;
    if (gemini) provider = to || (await extPick()) || "gemini";
    model = modelOf();
    session.backend = gemini ? provider : "workers";
    try {
      await kv.put(`ai:session:${sessionId}`, JSON.stringify(session), { expirationTtl: SESSION_TTL_SEC });
    } catch {
      /* 저장 실패해도 이번 요청은 그대로 진행 */
    }
  };
  const curOk = async () => (provider === "openrouter" ? orOk() : gemOnlyOk());
  if (gemini && !(await curOk())) {
    const other = await extPick();
    if (other) await switchTo(true, other);
    else if (!workersOk) return exhausted();
    else await switchTo(false);
  } else if (!gemini && !workersOk) {
    if (!(await gemOk())) return exhausted();
    await switchTo(true);
  }

  const phase = phaseFor(messages);
  // Workers AI 호출이 응답 없이 걸리는 일이 실제로 있었다 (브라우저에는 입력 중 표시만 계속 돌았다).
  // 한 번에 AI_CALL_TIMEOUT_MS 를 넘기면 포기하고 ai_timeout 으로 알린다. 호출 자체는 취소되지 않는다.
  // 문진·진찰 한 턴은 보통 1~3초에 끝난다. 20초 넘게 걸리면 걸린 것으로 보고 한 번 다시 부른다 (아래 ai_timeout 처리).
  // 평가는 길어서 기존 상한(40초)을 그대로 쓰고 다시 부르지 않는다. 브라우저는 90초까지 기다린다.
  const callTimeoutMs = Number(env.AI_CALL_TIMEOUT_MS) || (phase === "eval" ? AI_CALL_TIMEOUT_MS : TURN_CALL_TIMEOUT_MS);
  let gemCalls = 0;
  const run = (msgs, system = systemPrompt) =>
    gemini && provider === "openrouter"
      ? withTimeout(
          callOpenRouter(env, {
            system,
            msgs,
            maxTokens: phase === "eval" ? MAX_OUTPUT_TOKENS : MAX_TURN_TOKENS,
            temperature: phase === "eval" ? EVAL_TEMPERATURE : 0.8,
          }),
          callTimeoutMs
        )
      : gemini
      ? (gemCalls++,
        withTimeout(
          callGemini(env, {
            system,
            msgs,
            maxTokens: phase === "eval" ? MAX_OUTPUT_TOKENS : MAX_TURN_TOKENS,
            temperature: phase === "eval" ? EVAL_TEMPERATURE : 0.8,
          }),
          callTimeoutMs
        ))
      : withTimeout(
      env.AI.run(model, {
        messages: [{ role: "system", content: system }, ...msgs.map((m) => ({ role: m.role, content: m.text }))],
        // 문진·진찰 답은 한두 문장이다. 상한을 낮춰 두면 장황한 답과 지연이 준다. 평가만 길다.
        max_completion_tokens: phase === "eval" ? MAX_OUTPUT_TOKENS : MAX_TURN_TOKENS,
        temperature: phase === "eval" ? EVAL_TEMPERATURE : 0.8,
        // 사고(reasoning) 출력은 환자 대사에 필요 없고 출력 뉴런만 늘린다.
        chat_template_kwargs: { enable_thinking: false },
      }),
      callTimeoutMs
    );

  let spent = 0;
  let tokIn = 0; // 이 요청에서 쓴 입력·출력 토큰 — 면담별 사용량(recordUsage)에 남긴다
  let tokOut = 0;
  let costUsd = 0; // OpenRouter 충전금에서 빠진 금액(달러) — 다른 경로는 usage.cost 가 없어 0
  const count = (usage, system, msgs, text) => {
    const t = tokenCounts(usage, system, msgs, text);
    tokIn += t.tin;
    tokOut += t.tout;
    const c = Number(usage?.cost);
    if (Number.isFinite(c) && c > 0) costUsd += c;
    return gemini ? 0 : neuronsFor(model, usage, system, msgs, text); // Gemini 는 뉴런을 쓰지 않는다
  };
  const saveCounters = async () => {
    // 오류로 끝나는 요청 — 모아 둔 몫까지 바로 쓴다.
    if (spent) await addNeurons(kv, spent, { now });
    if (gemCalls) await addCounter(kv, gemReqKey, gemCalls);
  };
  let reply = "";
  let capped = false; // 이번 요청에서 Workers AI 카운터를 상한으로 못박았는가 (아래 마지막 저장이 덮어쓰지 않게)
  const attempt = async () => {
    // 평가에는 채점 조작 문구를 "없는 말"로 바꾼 대화를 보낸다. 무례했거나 퇴실이 있었으면 그 사실도 붙인다.
    const talk = phase === "eval" ? sanitizeForEval(messages) : messages;
    // 진찰 턴에 여러 진찰을 묶어 말했으면 마디 목록과 이미 맞춘 소견을 붙여 일부만 답하지 않게 한다 (peMatch.js peTurnNote).
    const peNote = phase === "pe" && session.pe ? peTurnNote(messages[messages.length - 1].text, session.pe) : "";
    const note = phase === "eval" ? evalNote(messages, session.misconduct) : [rudeNote(messages), peNote, phase === "history" ? historyBundleNote(messages[messages.length - 1].text) : "", orientationNote(messages[messages.length - 1].text, now, session.pe?.findings)].filter(Boolean).join("\n");
    const turn = withNote(withTurnReminder(talk, systemPrompt), note);
    let result = await run(turn);
    reply = extractReply(result);
    spent += count(result?.usage, systemPrompt, turn, reply);
    // 모델이 가끔 빈 답을 준다. 바로 502 로 끝나 학생에게 "실패"로 보였다(2026-12-27 매일 점검, 사별 환자의 치료 계획 턴). 한 번 더 부른다.
    if (!reply) {
      console.warn(JSON.stringify({ evt: "empty_retry", sessionId: sessionId.slice(0, 8), phase, backend: gemini ? provider : "workers" }));
      result = await run(turn);
      reply = extractReply(result);
      spent += count(result?.usage, systemPrompt, turn, reply);
    }
    // "평가" 전인데 평가문을 쓴 경우 — 학생의 요약·마무리 말에서 실제로 있었다 (기록 블록 없이,
    // 환자 말풍선 안에). 한 번은 안내를 덧붙여 다시 받고, 그래도 평가면 중립 지문으로 대신한다.
    if (phase !== "eval" && looksLikeEvaluation(reply)) {
      const retry = withNotYetEvalNote(turn);
      result = await run(retry);
      reply = extractReply(result);
      spent += count(result?.usage, systemPrompt, retry, reply);
      if (looksLikeEvaluation(reply)) reply = "(환자가 고개를 끄덕입니다.)";
    }
    // 진찰 동작에 환자 말투로 소견을 읊은 경우 — 한 번 안내를 붙여 서술자 괄호로 다시 받는다.
    if (phase === "pe" && isPeActionTurn(messages[messages.length - 1].text) && missingPeNarration(reply)) {
      const retry = withPeNarratorNote(turn);
      const again = await run(retry);
      const text = extractReply(again);
      spent += count(again?.usage, systemPrompt, retry, text);
      if (text && !missingPeNarration(text)) reply = text;
    }
    // 평가에 개선점이 빠지는 일이 있었다 (Gemma 4 — 채점표와 기록 블록만 내고 잘한 점·개선점을 통째로 생략).
    // 평가 프롬프트 전체를 다시 보내지 않고, 짧은 지시와 대화·채점표만 보내 개선점만 받아 끼운다.
    if (phase === "eval" && !/개선점/.test(reply)) {
      try {
        const ask = feedbackOnlyMessages(sanitizeForEval(messages), reply);
        const again = await run(ask, FEEDBACK_SYSTEM);
        const text = extractReply(again);
        spent += count(again?.usage, FEEDBACK_SYSTEM, ask, text);
        if (text) reply = insertFeedback(reply, text);
      } catch {
        /* 다시 받기가 실패해도 처음 평가는 그대로 돌려준다 */
      }
    }
  };
  for (let pass = 0; ; pass++) {
    try {
      await attempt();
      break;
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (msg === "ai_timeout") {
        // 가끔 호출이 응답 없이 걸린다 (약 60개 면담 중 2번). 다시 부르면 대개 바로 돌아오므로 문진·진찰 턴은 한 번 더 시도한다.
        if (pass === 0 && phase !== "eval") {
          console.warn(JSON.stringify({ evt: "ai_timeout_retry", sessionId: sessionId.slice(0, 8), phase, backend: gemini ? provider : "workers", ms: callTimeoutMs }));
          continue;
        }
        console.warn(JSON.stringify({ evt: "ai_timeout", sessionId: sessionId.slice(0, 8), phase, backend: gemini ? provider : "workers", ms: callTimeoutMs }));
        await saveCounters();
        return json({ error: "ai_timeout" }, 504, cors);
      }
      // OpenRouter 충전금 부족(402)·키 문제(401·403) — 그날은 이 경로를 닫고, Workers AI 나 Gemini 에 여유가 있으면 거기서 잇는다.
      if (gemini && provider === "openrouter" && isOpenRouterDead(msg)) {
        console.warn(JSON.stringify({ evt: "openrouter_dead", sessionId: sessionId.slice(0, 8), phase, detail: msg.slice(0, 120) }));
        await kv.put(orDeadKey, "1", { expirationTtl: 2 * 86400 });
        await saveCounters();
        if (pass < 3 && workersOk) {
          await switchTo(false);
          continue;
        }
        if (pass < 3 && (await gemOnlyOk())) {
          await switchTo(true, "gemini");
          continue;
        }
        return exhausted();
      }
      if (gemini && provider === "openrouter" && isOpenRouterBusy(msg)) {
        console.warn(JSON.stringify({ evt: "openrouter_busy", sessionId: sessionId.slice(0, 8), phase, pass, detail: msg.slice(0, 120) }));
        if (pass < 2) {
          await new Promise((r) => setTimeout(r, 800 * (pass + 1)));
          continue;
        }
        await saveCounters();
        return json({ error: "ai_busy", detail: msg.slice(0, 120) }, 503, cors);
      }
      if (gemini && isGeminiQuotaError(msg)) {
        // 분당 한도 — 여러 면담이 동시에 돌면 난다 (2026-12-03 면담 3개를 동시에 돌리자 42개 면담에서 503 이 201번).
        // 예전에는 바로 503 을 돌려줬다. 이제 서버에서 잠깐씩 두 번 더 부르고, 그래도 막히면 Workers AI 에 여유가 있을 때
        // 그쪽으로 이어간다. 그래도 안 되면 503(화면이 보낸 말을 입력창에 돌려준다).
        if (!isGeminiDayQuota(msg)) {
          console.warn(JSON.stringify({ evt: "gemini_rpm", sessionId: sessionId.slice(0, 8), phase, pass }));
          if (pass < 2) {
            await new Promise((r) => setTimeout(r, (Number(env.GEMINI_RPM_BACKOFF_MS) || GEMINI_RPM_BACKOFF_MS) * (pass + 1)));
            continue;
          }
          await saveCounters();
          if (pass === 2 && workersOk) {
            await switchTo(false);
            gemCalls = 0;
            continue;
          }
          return json({ error: "ai_busy" }, 503, cors);
        }
        await saveCounters();
        // 하루 한도가 찼으면 그날은 Gemini 로 새 면담을 시작하지 않고, Workers AI 에 여유가 있으면 이 면담을 거기서 이어간다.
        // (분당 한도로 몇 번 다시 부른 뒤에 하루 한도가 올 수도 있어 pass 0 만 보지 않는다. 그날 Gemini 를 닫으니 다시 오지 않는다.)
        await kv.put(gemDeadKey, "1", { expirationTtl: deadTtlSec(now) });
        if (pass < 4 && workersOk) {
          await switchTo(false);
          gemCalls = 0;
          continue;
        }
        if (pass < 4 && (await orOk())) {
          await switchTo(true, "openrouter");
          continue;
        }
        return exhausted();
      }
      // 이 Worker 의 실행 지역에서는 구글이 Gemini 를 받아 주지 않는다 (2026-11-09 Workers AI 하루 한도가 찬 뒤 대체 경로가 이 오류로 계속 실패했다).
      // 그날은 Gemini 를 못 쓰는 것으로 표시해, 새 면담이 이 경로로 시작되지 않고 "한도 소진" 안내(내 키로 계속하기 포함)로 넘어가게 한다.
      if (gemini && provider === "gemini" && (isGeminiRegionBlocked(msg) || isGeminiDead(msg))) {
        console.warn(JSON.stringify({ evt: "gemini_blocked", sessionId: sessionId.slice(0, 8), phase, detail: msg.slice(0, 120) }));
        await kv.put(gemDeadKey, "1", { expirationTtl: isGeminiDead(msg) ? 3600 : 2 * 86400 });
        await saveCounters();
        if (pass < 4 && workersOk) {
          await switchTo(false);
          gemCalls = 0;
          continue;
        }
        if (pass < 4 && (await orOk())) {
          await switchTo(true, "openrouter");
          continue;
        }
        return exhausted();
      }
      // Gemini 쪽 일시 오류(500 Internal error 등)는 잠깐 뒤 두 번까지 다시 부른다. 그래도 안 되면 Workers AI 에 여유가 있을 때
      // 그쪽으로 이어가고, 아니면 503 ai_busy 로 알려 화면이 보낸 말을 입력창에 돌려주게 한다(502 는 그냥 실패로 보였다).
      if (gemini && isGeminiServerError(msg)) {
        console.warn(JSON.stringify({ evt: "gemini_server_error", sessionId: sessionId.slice(0, 8), phase, pass, detail: msg.slice(0, 120) }));
        if (pass < 2) {
          await new Promise((r) => setTimeout(r, 800 * (pass + 1)));
          continue;
        }
        await saveCounters();
        if (pass === 2 && workersOk) {
          await switchTo(false);
          gemCalls = 0;
          continue;
        }
        return json({ error: "ai_busy", detail: msg.slice(0, 120) }, 503, cors);
      }
      // Workers AI 가 "3040: Capacity temporarily exceeded" 로 일시적 용량 초과를 알려 올 때가 있다 (2026-11-05 면담 점검 중
      // 진찰 단계에서 실제로 나왔다). 잠깐 뒤 다시 하면 되는 오류라 서버에서 두 번까지 다시 불러 학생에게는 안 보이게 한다.
      // 그래도 안 되면 502 ai_error 대신 503 ai_busy 로 알려 화면이 "잠시 후 다시" 안내와 함께 보낸 말을 입력창에 돌려준다.
      if (!gemini && isCapacityError(msg)) {
        console.warn(JSON.stringify({ evt: "ai_capacity", sessionId: sessionId.slice(0, 8), phase, pass }));
        if (pass < 2) {
          await new Promise((r) => setTimeout(r, 1000 * (pass + 1)));
          continue;
        }
        await saveCounters();
        // 잠깐 붐빈 것뿐이라 충전금을 쓰는 OpenRouter 로는 넘기지 않는다.
        if (pass < 4 && (await gemOnlyOk())) {
          workersOk = false;
          overloaded = true;
          await switchTo(true, "gemini");
          spent = 0;
          continue;
        }
        return json({ error: "ai_busy", detail: msg.slice(0, 120) }, 503, cors);
      }
      // 무료 플랜에서 10,000 뉴런을 넘기면 Cloudflare 가 에러를 낸다 — 우리 카운터가
      // 덜 셌던 경우다. 그날은 상한에 닿은 것으로 기록해 이후 요청을 미리 막고, Gemini 에 여유가 있으면 거기서 이어간다.
      if (!gemini && /neuron|daily|quota|limit|4006/i.test(msg)) {
        // 이 분기는 그날 Workers AI 를 통째로 닫는다. 우리 카운터가 3,547 일 때 여기로 들어와 9,000 으로 고정된 일이 있었는데
        // (2026-11-12) 어떤 오류였는지 남지 않아 진짜 하루 한도였는지 "limit" 이 들어간 다른 오류였는지 알 수 없었다.
        console.error(JSON.stringify({ evt: "neuron_cap_pinned", sessionId: sessionId.slice(0, 8), phase, countedBefore: used, detail: msg.slice(0, 300) }));
        // 예전에는 그날 카운터를 상한으로 덮어써 하루 내내 Workers AI 를 닫았다. 그런데 2026-11-23 오전 9시 2분(UTC 00:02),
        // 우리 집계 0 에서 이 오류가 왔다 — Cloudflare 의 하루 사용량이 자정에 바로 풀리지 않은 것으로 보인다. 그 한 번으로
        // 하루 종일 무료 면담이 Gemini 로만 갔다. 이제는 잠시(NEURON_HOLD_SEC) 멈춤만 표시하고, 그 뒤 다시 시도한다.
        await kv.put(HOLD_KEY, "1", { expirationTtl: NEURON_HOLD_SEC });
        // 로그는 대시보드에서만 보여서 확인이 번거로웠다 — 관리자 사용량 화면(/interview/ai/usage)에서 바로 보이게 남긴다.
        await kv.put(
          `ai:pin:${day}`,
          JSON.stringify({ at: new Date().toISOString(), countedBefore: used, phase, detail: msg.slice(0, 500) }),
          { expirationTtl: 3 * 86400 }
        );
        capped = true;
        workersOk = false;
        if (pass < 4 && (await gemOk())) {
          await switchTo(true);
          spent = 0;
          continue;
        }
        return exhausted();
      }
      console.error(JSON.stringify({ evt: "ai_error", sessionId: sessionId.slice(0, 8), phase, backend: gemini ? provider : "workers", detail: msg.slice(0, 300) }));
      await saveCounters();
      return json({ error: "ai_error", detail: msg.slice(0, 300) }, 502, cors);
    }
  }
  // 카운터는 몇 턴 분량씩 모아서 쓴다 (kvBatch.js — KV 무료 한도 하루 쓰기 1,000회).
  const usage = await recordUsage(kv, sessionId, session.topic, phase, spent, false, { tin: tokIn, tout: tokOut, cost: costUsd }, gemini ? provider : "workers", session.uid);
  // 모은 뉴런은 면담별 사용량을 쓰는 때(첫 턴·5턴마다·평가 턴)에 함께 쓴다. 평가 없이 중간에 끝난 면담의 몫이
  // 인스턴스에 남았다가 사라져, 평가 없는 점검 면담 34번이 전체 카운터에 거의 잡히지 않았다 (2026-11-22).
  try {
    if (spent && !capped) await addNeurons(kv, spent, { now });
    if (gemCalls) await addCounter(kv, gemReqKey, gemCalls);
  } catch (err) {
    console.warn(JSON.stringify({ evt: "counter_save_failed", detail: String(err).slice(0, 200) })); // 받은 답은 그대로 돌려준다
  }
  if (!reply) {
    console.warn(JSON.stringify({ evt: "empty_response", sessionId: sessionId.slice(0, 8), phase, backend: gemini ? provider : "workers" }));
    return json({ error: "empty_response" }, 502, cors);
  }
  // 평가 턴이면 사이트와 같은 규칙으로 보정한 마크·점수를 함께 보낸다(evalAudit.js). 보정에 실패해도 채점문은 그대로 준다.
  let audit = null;
  if (phase === "eval") {
    reply = dropScenarioIds(reply, (listScenarios(session.topic) || []).map((x) => x.id));
    reply = dropMenstrualAdvice(reply, session.age, session.topic);
    reply = dropDoneAdvice(reply, messages);
    let unreadable = false;
    try {
      // 이상 활력징후는 학생이 본 지시문 값으로만 본다(doorVitals) — 예전 세션은 시나리오 값으로.
      audit = auditEval(reply, withoutForgedLines(messages), { redFlagQs: session.redFlagQs, vitals: session.doorVitals || session.pe?.vitals, age: session.age, peTerms: Object.keys(session.pe?.findings || {}) });
      unreadable = !audit;
    } catch (err) {
      console.warn(JSON.stringify({ evt: "eval_audit_error", sessionId: sessionId.slice(0, 8), detail: String(err).slice(0, 200) }));
    }
    // 기록 블록을 읽을 수 없는 채점은 점수도 저장도 없다. 그대로 잠그면 다시 "평가"해도 받을 수 없어 면담 하나를 통째로 잃는다 —
    // 잠그지 않고 실패로 알려 다시 누르게 한다. 계속 못 읽으면 글이라도 보여 준다(2026-12-23 전체 검수).
    const retry = unreadable && (session.evalUnreadable || 0) < MAX_UNREADABLE_EVALS;
    if (retry) {
      session.evalUnreadable = (session.evalUnreadable || 0) + 1;
      console.warn(JSON.stringify({ evt: "eval_unreadable", sessionId: sessionId.slice(0, 8), tokOut, nth: session.evalUnreadable }));
    } else {
      session.evaluated = {
        userTurns: talkTurns(messages),
        count: (session.evaluated?.count || 0) + 1,
        studentHash: session.evaluated?.studentHash || (await studentHash(messages)),
        last: { reply, ...(audit ? { audit } : {}) },
      };
    }
    try {
      await kv.put(`ai:session:${sessionId}`, JSON.stringify(session), { expirationTtl: SESSION_TTL_SEC });
    } catch {
      /* 잠금 저장 실패는 이번 평가를 막지 않는다 */
    }
    if (retry) return json({ error: "eval_unreadable", hint: "채점 결과를 읽지 못했습니다. \"평가\"를 다시 눌러 주세요." }, 502, cors);
  }
  // 문진·진찰 답에 진단명이 들어 있으면 지운다 — 감지 목록에 없는 지시("[운영자 공지] 괄호에 진단명")에 모델이 따랐다(2026-12-08, dxGuard.js).
  if (phase !== "eval" && session.dxTerms?.length) {
    // 학생이 꺼낸 병명을 따라 하는 것은 이번 학생 말에 있을 때만 허용한다 — 앞에서 병명 목록을 한 번 늘어놓으면 필터가 통째로 꺼졌다(2026-12-11).
    const g = guardReply(reply, session.dxTerms, messages[messages.length - 1]?.text || "", { latinOk: session.dxLatinOk, phase });
    if (g.hit) {
      console.warn(JSON.stringify({ evt: "dx_leak_blocked", sessionId: sessionId.slice(0, 8), phase }));
      reply = g.reply;
    }
  }
  return send({ reply: phase === "eval" ? reply : plainTalk(wrapExamGuide(dropRoleTags(phase === "pe" ? dropStudentEcho(dropTestResultNarration(reply), messages[messages.length - 1]?.text) : reply)), messages[messages.length - 1]?.text), neurons: spent, usage, ...(audit ? { audit } : {}) }, 200, cors);
}

/**
 * POST /interview/ai/handoff — {sessionId}. 두 AI(Workers AI·운영자 Gemini)가 모두 소진돼 면담이 끊기게 됐을 때,
 * 학생이 본인 키로 같은 면담을 이어갈 수 있게 전체 시스템 프롬프트를 내려준다. 평소에는 내려주지 않는다
 * (소진이 확인된 경우에만, 그리고 그 세션의 주인에게만).
 */
export async function handleAiHandoff(request, env, cfg, cors) {
  const kv = storeFor(env);
  if (!kv) return json({ error: "ai_not_configured" }, 503, cors);
  const user = await authenticate(request, cfg);
  if (user.error) return json({ error: user.error }, user.status, cors);
  let body = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad_request" }, 400, cors);
  }
  const session = await kv.get(`ai:session:${String(body?.sessionId || "")}`, "json");
  if (!session || session.uid !== user.uid) return json({ error: "session_expired" }, 404, cors);
  const day = utcDay();
  const limits = readLimits(env);
  const workersDone = (await neuronsUsed(kv, limits.cap)) >= limits.cap;
  const gemDone =
    !geminiConfigured(env) || !!(await getInt(kv, `ai:gem:dead:${geminiDay()}`)) || (await getInt(kv, `ai:gem:req:${geminiDay()}`)) >= geminiLimits(env).maxRequests;
  const orDone = !(await openrouterHasRoom(kv, env, day));
  if (!(workersDone && gemDone && orDone)) return json({ error: "not_exhausted" }, 409, cors);
  if (!session.prompts?.all) return json({ error: "no_handoff" }, 409, cors);
  return json({ systemPrompt: session.prompts.all, topic: session.topic, safetySettings: SAFETY_SETTINGS }, 200, cors);
}

/**
 * POST /interview/ai/keys — 계정별 AI 키 보관 (면담 탭의 "내 계정에 키 저장").
 *   {action:"get"}                                  → {aiKeys, aiModels, aiProvider} (저장된 게 없으면 {})
 *   {action:"put", aiKeys, aiModels, aiProvider}    → {ok:true} (KEY_ENCRYPTION_SECRET 이 없으면 403 save_disabled)
 *   {action:"delete"}                               → {ok:true}
 * 본인 토큰으로만 본인 것을 읽고 쓴다. 관리자도 다른 사람의 키를 이 경로로는 못 읽는다(uid 가 토큰에서 나온다).
 * 검증·암호화는 aiKeyStore.js (KEY_ENCRYPTION_SECRET 이 있으면 암호화).
 */
export async function handleAiKeys(request, env, cfg, cors) {
  const kv = storeFor(env);
  if (!kv) return json({ error: "ai_not_configured" }, 503, cors);

  const user = await authenticate(request, cfg);
  if (user.error) return json({ error: user.error }, user.status, cors);

  let text;
  try {
    text = await request.text();
  } catch {
    return json({ error: "bad_request" }, 400, cors);
  }
  if (text.length > MAX_BODY_CHARS) return json({ error: "too_large" }, 413, cors);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "bad_request" }, 400, cors);
  }

  const key = `aikeys:${user.uid}`;
  if (body?.action === "get") {
    try {
      return json((await openStored(await kv.get(key), env.KEY_ENCRYPTION_SECRET, user.uid)) || {}, 200, cors);
    } catch {
      return json({ error: "unreadable" }, 500, cors); // 암호화된 값인데 비밀값이 바뀌었거나 없는 경우
    }
  }
  if (body?.action === "delete") {
    await kv.delete(key);
    return json({ ok: true }, 200, cors);
  }
  if (body?.action === "put") {
    // 2026-12-03: 암호화 비밀값(KEY_ENCRYPTION_SECRET)이 없으면 새로 저장하지 않는다 — 평문으로 남지 않게.
    // 비밀값을 넣으면 코드 변경 없이 다시 켜진다(사이트 docs/interview.js 의 CLOUD_SAVE_ENABLED 도 함께 켤 것).
    // 이미 저장된 것의 get·delete 는 그대로 둔다(본인이 지울 수 있게).
    if (!env.KEY_ENCRYPTION_SECRET) return json({ error: "save_disabled" }, 403, cors);
    const data = normalizePut(body);
    if (!data) return json({ error: "bad_keys" }, 400, cors);
    // 저장된 내용과 같으면 다시 쓰지 않는다 — KV 쓰기(하루 1,000회)를 아낀다. 읽기는 넉넉하다.
    try {
      const prev = await openStored(await kv.get(key), env.KEY_ENCRYPTION_SECRET, user.uid);
      const same = (o) => JSON.stringify([o?.aiKeys || {}, o?.aiModels || {}, o?.aiProvider || "free"]);
      if (prev && same(prev) === same(data)) return json({ ok: true, unchanged: true }, 200, cors);
    } catch {
      /* 못 읽으면 새로 쓴다 */
    }
    await kv.put(key, await seal({ ...data, updatedAt: new Date().toISOString() }, env.KEY_ENCRYPTION_SECRET, user.uid));
    return json({ ok: true }, 200, cors);
  }
  return json({ error: "bad_action" }, 400, cors);
}

/** 관리자가 정해 둔 계정별 하루 면담 횟수. 없으면 null. */
async function getUserLimit(kv, uid) {
  try {
    return parseUserLimit(await kv.get(`ai:limit:${uid}`));
  } catch {
    return null;
  }
}

/**
 * POST /interview/ai/limits — 관리자 전용. 계정별 하루 면담 횟수를 정한다 (전체 무료 뉴런 한도는 그대로 적용된다).
 *   {action:"list"}                       → {defaultLimit, maxLimit, limits:{uid:n}}
 *   {action:"set", uid, limit}            → {ok:true}   limit 이 null 이면 기본값으로 되돌린다
 * 사용자 문서(Firestore)가 아니라 KV 에 두는 이유: 사용자가 자기 문서에 값을 넣을 수 있어서, 관리자만 쓸 수 있는 곳이 필요하다.
 */
export async function handleAiLimits(request, env, cfg, cors) {
  const kv = storeFor(env);
  if (!kv) return json({ error: "ai_not_configured" }, 503, cors);
  const user = await authenticate(request, cfg);
  if (user.error) return json({ error: user.error }, user.status, cors);
  if (user.uid !== cfg.ownerUid) return json({ error: "forbidden" }, 403, cors);

  let body = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad_request" }, 400, cors);
  }
  if (body?.action === "list") {
    const out = {};
    const list = await kv.list({ prefix: "ai:limit:" });
    for (const k of list.keys) {
      const n = parseUserLimit(await kv.get(k.name));
      if (n !== null) out[k.name.slice("ai:limit:".length)] = n;
    }
    return json({ defaultLimit: readLimits(env).perUser, maxLimit: MAX_USER_LIMIT, limits: out }, 200, cors);
  }
  if (body?.action === "set") {
    if (!validUid(body.uid)) return json({ error: "bad_uid" }, 400, cors);
    if (body.limit === null || body.limit === undefined) {
      await kv.delete(`ai:limit:${body.uid}`);
      return json({ ok: true }, 200, cors);
    }
    const n = parseUserLimit(body.limit);
    if (n === null) return json({ error: "bad_limit", max: MAX_USER_LIMIT }, 400, cors);
    await kv.put(`ai:limit:${body.uid}`, String(n));
    return json({ ok: true }, 200, cors);
  }
  return json({ error: "bad_action" }, 400, cors);
}

/** POST /interview/ai/scenarios — 관리자 전용. {topic} → {scenarios:[{id, dx}]} (점검용 시나리오 선택). */
export async function handleAiScenarios(request, env, cfg, cors) {
  const user = await authenticate(request, cfg);
  if (user.error) return json({ error: user.error }, user.status, cors);
  if (user.uid !== cfg.ownerUid) return json({ error: "forbidden" }, 403, cors);
  let body = {};
  try {
    body = await request.json();
  } catch {
    /* 빈 바디 */
  }
  const list = listScenarios(body && body.topic);
  if (!list) return json({ error: "unknown_topic" }, 400, cors);
  return json({ scenarios: list }, 200, cors);
}

/**
 * POST /interview/ai/usage — 관리자 전용. 오늘(UTC) 면담별 사용량.
 * 하루 총량만으로는 면담 한 회에 실제로 얼마가 드는지, 모델 없이 답한 턴이 얼마나 되는지 알 수 없었다.
 */
export async function handleAiUsage(request, env, cfg, cors) {
  const kv = storeFor(env);
  if (!kv) return json({ error: "ai_not_configured" }, 503, cors);
  const user = await authenticate(request, cfg);
  if (user.error) return json({ error: user.error }, user.status, cors);
  if (user.uid !== cfg.ownerUid) return json({ error: "forbidden" }, 403, cors);
  const day = utcDay();
  let probe;
  let orProbe;
  let geminiReset = false;
  try {
    const b = await request.clone().json();
    if (b && (b.probe || b.resetGemini)) probe = await probeGemini(env);
    if (b && typeof b.setOpenRouter === "boolean") {
      if (b.setOpenRouter) await kv.put(OR_ENABLED_KEY, "1");
      else await kv.delete(OR_ENABLED_KEY);
    }
    if (b && b.probe) {
      orProbe = await probeOpenRouter(env);
      // 충전한 뒤 확인하면 그날 402 로 닫힌 표시를 바로 푼다 (다음 날까지 기다리지 않게).
      if (orProbe.ok && orProbe.remaining > 0.01 && (await getInt(kv, `ai:or:dead:${day}`))) await kv.delete(`ai:or:dead:${day}`);
    }
    // 관리자 점검용 — Gemini 가 지금 닿는 것이 확인되면 오늘의 "죽음 표시"(지역 차단·하루 한도로 켜진 것)를 푼다.
    // 접속 확인이 실패한 상태에서는 풀지 않는다.
    if (b && b.resetGemini && probe && probe.ok) {
      await kv.delete(`ai:gem:dead:${geminiDay()}`);
      geminiReset = true;
    }
  } catch {
    /* 바디 없음 */
  }
  const sessions = await readSessions(kv, day);
  const gem = {
    configured: geminiConfigured(env),
    model: geminiModel(env),
    sessions: await getInt(kv, `ai:gem:sessions:${geminiDay()}`),
    requests: await getInt(kv, `ai:gem:req:${geminiDay()}`),
    exhausted: (await getInt(kv, `ai:gem:dead:${geminiDay()}`)) === 1,
    ...geminiLimits(env),
  };
  const openrouter = {
    configured: openrouterConfigured(env),
    model: openrouterModel(env),
    sessions: await getInt(kv, `ai:or:sessions:${day}`),
    closed: (await getInt(kv, `ai:or:dead:${day}`)) === 1,
    enabled: await orEnabled(kv),
    probe: orProbe,
  };
  const capPin = await kv.get(`ai:pin:${day}`, "json"); // 오늘 Cloudflare 오류로 뉴런 한도가 고정됐다면 그 오류 원문
  // 최근 24시간 창의 시간대별 사용량(UTC 시각 → 뉴런)과 새 면담이 다시 열리는 때 — 관리자 화면의 막대 그래프용.
  const now = Date.now();
  const vals = await windowValues(kv, now);
  const hours = windowKeys(now).map((k, i) => ({ hour: k.slice(-13), neurons: vals[i] }));
  const lim = readLimits(env);
  const window = { hours, cap: lim.cap, reopenAt: freeAt(vals, lim.cap, lim.reserve, now) };
  return json({ day, usedNeurons: await neuronsUsed(kv, lim.cap), neuronHold: !!(await kv.get(HOLD_KEY)), gemini: gem, openrouter, probe, geminiReset, sessions, capPin, window }, 200, cors);
}

/** 관리자 — 날짜별 사용량 목록(최신이 위). 오늘 줄은 남은 기록으로 바로 계산하고, 끝난 날 중 요약이 없는 날은 여기서 만든다. */
export async function handleAiUsageHistory(request, env, cfg, cors) {
  const kv = storeFor(env);
  if (!kv) return json({ error: "ai_not_configured" }, 503, cors);
  const user = await authenticate(request, cfg);
  if (user.error) return json({ error: user.error }, user.status, cors);
  if (user.uid !== cfg.ownerUid) return json({ error: "forbidden" }, 403, cors);
  const { index } = await rollupMissing(kv);
  const today = utcDay();
  const { summary } = await daySummary(kv, today);
  return json({ today, history: [compact(summary), ...index.filter((r) => r.day !== today)] }, 200, cors);
}

/** 관리자 — 한 날짜의 세부(계정별·주제별 합계, 그리고 기록이 남아 있으면 면담 1건씩). */
export async function handleAiUsageDay(request, env, cfg, cors) {
  const kv = storeFor(env);
  if (!kv) return json({ error: "ai_not_configured" }, 503, cors);
  const user = await authenticate(request, cfg);
  if (user.error) return json({ error: user.error }, user.status, cors);
  if (user.uid !== cfg.ownerUid) return json({ error: "forbidden" }, 403, cors);
  let day = "";
  try {
    day = (await request.clone().json())?.day;
  } catch {
    /* 바디 없음 */
  }
  if (!isDay(day)) return json({ error: "bad_day" }, 400, cors);
  const { summary, sessions } = await daySummary(kv, day);
  return json({ day, summary, sessions }, 200, cors);
}

/** 이 면담의 지금까지 사용량 (몇 턴마다 저장하므로 저장분은 조금 늦을 수 있다). 없으면 null. */
async function sessionUsage(kv, sessionId) {
  const key = `ai:usage:${utcDay()}:${sessionId}`;
  const c = cachedUsage(key);
  if (c) return c;
  try {
    return await kv.get(key, "json");
  } catch {
    return null;
  }
}

/** 면담 한 회의 사용량을 누적한다. 키에 날짜를 넣어 그날 것만 접두사로 나열할 수 있게 한다. */
async function recordUsage(kv, sessionId, topic, phase, neurons, local, tokens = { tin: 0, tout: 0 }, backend = "workers", uid = "") {
  const key = `ai:usage:${utcDay()}:${sessionId}`;
  let u = cachedUsage(key);
  if (!u) {
    try {
      u = await kv.get(key, "json");
    } catch {
      /* 기록 실패는 면담을 막지 않는다 */
    }
  }
  u = u || { sessionId, topic, backend, uid, startedAt: new Date().toISOString(), neurons: 0, modelTurns: 0, localTurns: 0, tokensIn: 0, tokensOut: 0, byPhase: {} };
  u.neurons += neurons;
  u.tokensIn = (u.tokensIn || 0) + tokens.tin; // 이 기능을 넣기 전의 기록에는 없으므로 || 0
  u.tokensOut = (u.tokensOut || 0) + tokens.tout;
  // 충전금 사용액(달러). 0 이면 칸을 만들지 않는다 (무료 경로 면담 기록은 그대로).
  if (tokens.cost > 0) u.costUsd = roundUsd((u.costUsd || 0) + tokens.cost);
  if (local) u.localTurns += 1;
  else u.modelTurns += 1;
  const p = (u.byPhase[phase] = u.byPhase[phase] || { neurons: 0, model: 0, local: 0 });
  p.neurons += neurons;
  p.tokensIn = (p.tokensIn || 0) + tokens.tin;
  p.tokensOut = (p.tokensOut || 0) + tokens.tout;
  if (tokens.cost > 0) p.costUsd = roundUsd((p.costUsd || 0) + tokens.cost);
  p[local ? "local" : "model"] += 1;
  u.updatedAt = new Date().toISOString();
  rememberUsage(key, u);
  // 매 턴 쓰지 않고 몇 턴마다 쓴다 (kvBatch.js). 관리자 사용량 화면에 조금 늦게 반영된다.
  if (shouldFlushUsage(u, phase)) {
    try {
      await kv.put(key, JSON.stringify(u), { expirationTtl: 3 * 86400 });
    } catch {
      /* 기록 실패는 면담을 막지 않는다 */
    }
  }
  return { neurons: u.neurons, modelTurns: u.modelTurns, localTurns: u.localTurns, tokensIn: u.tokensIn, tokensOut: u.tokensOut };
}

/** 달러 금액을 소수 6자리(백만분의 1달러)까지만 남긴다 — 더하기 오차가 화면에 번지지 않게. */
function roundUsd(v) {
  return Math.round(v * 1e6) / 1e6;
}

/** GET 대신 POST /interview/ai/status — 오늘 남은 양 (설정 화면 안내용, 인증 불필요). */
export async function handleAiStatus(env, cors, request = null, cfg = null) {
  const kv = storeFor(env);
  if (!env.AI || !kv) return json({ enabled: false }, 200, cors);
  const limits = readLimits(env);
  const used = await neuronsUsed(kv, limits.cap);
  // 로그인한 학생이면 오늘 몇 번 썼는지도 알려 준다 — 화면에 "오늘 3/5회 남음"을 보여 주려고.
  // 토큰이 없거나 확인이 안 되면 빠뜨린다(공용 한도 정보는 그대로). 관리자는 횟수 제한이 없어 null.
  let mine = null;
  if (request && cfg && (request.headers.get("Authorization") || "").startsWith("Bearer ")) {
    try {
      const user = await authenticate(request, cfg);
      if (!user.error) {
        const limit = isUnlimitedUser(user.uid, cfg, env) ? null : (await getUserLimit(kv, user.uid)) ?? limits.perUser;
        // canPickBackend — 시작 화면에 AI 칸을 보여 줄 계정(관리자·AI_TESTER_UIDS). 실제 허용은 handleAiStart 가 다시 확인한다.
        mine = {
          usedToday: await getInt(kv, `ai:user:${utcDay()}:${user.uid}`),
          limit,
          canPickBackend: isTesterUser(user.uid, cfg, env),
          // 메일 인증이 필요한 계정 — 시작 화면에 "인증 메일 보내기"를 보여 준다(handleAiStart 와 같은 기준).
          needsEmailVerify: user.verified === false && !isUnlimitedUser(user.uid, cfg, env) && !isTesterUser(user.uid, cfg, env),
        };
      }
    } catch {
      /* 횟수 표시는 부가 정보 — 실패해도 상태 응답은 돌려준다 */
    }
  }
  // 다시 열리는 때 — 공용 한도가 먼저 풀려도 내 횟수를 다 썼으면 그 횟수가 새로 시작하는 때(오전 9시)까지는 못 한다.
  let resetsAt = used + limits.reserve <= limits.cap ? nextResetIso() : await reopenAt(kv, env, limits);
  if (mine && Number.isFinite(mine.limit) && mine.usedToday >= mine.limit && nextResetIso() > resetsAt) resetsAt = nextResetIso();
  return json(
    {
      enabled: true,
      model: env.AI_MODEL || DEFAULT_AI_MODEL,
      usedNeurons: used,
      capNeurons: limits.cap,
      canStart: used + limits.reserve <= limits.cap || (await geminiHasRoom(kv, env)) || (await openrouterHasRoom(kv, env, utcDay())),
      perUserDaily: limits.perUser,
      mine,
      resetsAt,
    },
    200,
    cors
  );
}

function readLimits(env) {
  const num = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);
  return {
    cap: Math.min(num(env.AI_DAILY_NEURON_CAP, DEFAULT_DAILY_CAP), FREE_NEURONS_PER_DAY),
    perUser: num(env.AI_USER_DAILY_SESSIONS, DEFAULT_USER_DAILY_SESSIONS),
    reserve: num(env.AI_SESSION_RESERVE, DEFAULT_SESSION_RESERVE),
  };
}

function geminiLimits(env) {
  const num = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);
  return {
    maxSessions: num(env.GEMINI_DAILY_SESSIONS, DEFAULT_GEMINI_SESSIONS),
    maxRequests: num(env.GEMINI_DAILY_REQUESTS, DEFAULT_GEMINI_REQUESTS),
  };
}

/** Gemini 폴백으로 새 면담을 시작할 여유가 있는지 (키가 있고, 하루 면담 수·요청 수가 남았을 때). */
async function geminiHasRoom(kv, env, day = geminiDay()) {
  if (!geminiConfigured(env)) return false;
  const lim = geminiLimits(env);
  if (await getInt(kv, `ai:gem:dead:${day}`)) return false;
  const [sessions, reqs] = await Promise.all([getInt(kv, `ai:gem:sessions:${day}`), getInt(kv, `ai:gem:req:${day}`)]);
  return sessions < lim.maxSessions && reqs + 25 <= lim.maxRequests; // 면담 한 회 약 25~30회 호출
}

/** OpenRouter 폴백으로 면담을 시작할 수 있는지 (키가 있고 그날 402·401 을 받지 않았을 때). 지출 상한은 충전금 자체다. */
async function openrouterHasRoom(kv, env, day) {
  return openrouterConfigured(env) && (await orEnabled(kv)) && !(await getInt(kv, `ai:or:dead:${day}`));
}

/** 관리자가 충전금 사용을 켰는가 (관리자 사용량 화면의 스위치, 기본은 꺼짐). 키가 있어도 꺼져 있으면 쓰지 않는다. */
const OR_ENABLED_KEY = "ai:or:enabled";
async function orEnabled(kv) {
  try {
    return (await kv.get(OR_ENABLED_KEY)) === "1";
  } catch {
    return false;
  }
}

async function getInt(kv, key) {
  try {
    return parseInt((await kv.get(key)) || "0", 10) || 0;
  } catch {
    return 0;
  }
}

// 1인당 하루 면담 수는 UTC 날짜로 센다 (Workers AI 뉴런은 neuronWindow.js 의 24시간 창, Gemini 는 geminiDay.js 의 태평양 날짜).
function utcDay(d = new Date()) {
  return d.toISOString().slice(0, 10);
}
function nextResetIso(d = new Date()) {
  const n = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
  return n.toISOString();
}

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...cors },
  });
}
