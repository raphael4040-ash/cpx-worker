/**
 * CPXpert 면담 워커 (Cloudflare Workers)
 *
 * 하는 일:
 *   1. /interview/start   — 케이스를 뽑아 본인 키(Gemini)용 시스템 프롬프트를 내준다 (interviewRoutes.js)
 *   2. /interview/ai/*    — "키 없이" 면담: Workers AI·운영자 Gemini 로 환자를 연기하고 채점한다 (aiRoutes.js)
 *
 * 예전에는 Claude Code 플러그인의 Stop 훅이 보낸 채점 결과를 기록하는 /upload 도 있었다.
 * 플러그인을 폐기하면서 2026-11-21 에 없앴다 (연결 코드·tokenVersion 도 함께 쓰지 않는다).
 */
import { handleInterviewStart } from "./interviewRoutes.js";
import { handleFriendStart, handleFriendDoor } from "./friendRoutes.js";
import { handleAiStart, handleAiChat, handleAiHandoff, handleAiStatus, handleAiUsage, handleAiUsageHistory, handleAiUsageDay, handleAiKeys, handleAiLimits, handleAiScenarios } from "./aiRoutes.js";
import { storeFor, purgeExpired } from "./d1kv.js";
import { rollupMissing } from "./usageDaily.js";
import { corsFor, allowRequest } from "./guards.js";

// Cloudflare 대시보드에서 환경변수(FIREBASE_PROJECT_ID)를 넣으면 그 값이 우선하고,
// 안 넣으면 아래 기본값을 쓴다. 웹앱에 그대로 노출되는 공개 식별자라 코드에 박아둬도 안전하다.
const DEFAULT_PROJECT_ID = "cpx-tracker";

// 기록판 주인(관리자)의 uid. firestore.rules 의 ownerUid()·사이트 app.js 와 같아야 한다(cpx-tracker/test/crossRepo.test.mjs 가 확인).
const DEFAULT_OWNER_UID = "S4b2Zqzff2XHNznL1Wcq6RiZVGv1";

// 배포된 워커가 최신인지 밖에서 확인하기 위한 버전 문자열.
// 이 파일을 고칠 때마다 함께 올린다 — 그래야 `curl .../health` 로 붙었는지 판별된다.
const WORKER_VERSION = "2026-12-03.2";

// CORS 헤더는 요청마다 guards.js 의 corsFor 가 만든다 (허용 목록에 있는 Origin 만 통과).

// /interview/start 는 로그인이 필요 없다 — 학생 브라우저가 세션을 시작하기 전부터 부르는
// 경로라서다. 그만큼 인증 없이 열려 있어, 외부에서 스크립트로 반복 호출하면 Cloudflare 무료
// 한도(하루 10만 요청)를 실제 학생 몫까지 갉아먹을 수 있다. guards.js 의 allowRequest 가 IP 당 요청 수를
// Rate Limiting 바인딩과 isolate 메모리 카운터로 센다(KV·D1 에 쓰지 않는다) — 아래 *_LIMIT 은 메모리 카운터의 값(10분 창)이다.
// 두 방식 모두 요청이 여러 서버로 흩어지면 엄격하게 막지 못한다(2026-11-30 확인, review/security-audit-2026-11-30.md).

// 키 없는 AI 면담 시작은 로그인이 필요하고 1인당 하루 횟수도 있지만, 계정을 여러 개 만들어 우회할 수 있다.
// 그래서 IP 당으로도 센다. 학교처럼 한 IP 에 학생이 몰려도 되게 넉넉히 잡았다.
const IV_LIMIT = { prefix: "iv", max: 20, windowSec: 600 };
const AI_START_LIMIT = { prefix: "aiStart", max: 30, windowSec: 600 };
// 계정별 키 보관(/interview/ai/keys) — 로그인 때 한 번 읽고 저장할 때 쓰므로 넉넉히 잡았다.
const AI_KEYS_LIMIT = { prefix: "aiKeysIp", max: 120, windowSec: 600 };

export default {
  async fetch(request, env) {
    const CORS = corsFor(request, env);
    // json() 은 CORS 를 모르는 곳에서도 쓰이므로, 응답이 나가기 직전에 한 번에 붙인다.
    const res = await handle(request, env, CORS);
    for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
    return res;
  },
  // 매일 예약 실행(wrangler.toml [triggers]) — 끝난 날의 면담 사용량 요약을 남긴다(usageDaily.js). AI 는 부르지 않는다.
  async scheduled(event, env, ctx) {
    const store = storeFor(env);
    if (!store) return;
    ctx.waitUntil(
      rollupMissing(store, event.scheduledTime || Date.now()).catch((e) =>
        console.warn(JSON.stringify({ evt: "usage_rollup_failed", detail: String(e && e.message ? e.message : e).slice(0, 200) }))
      )
    );
    // D1 에 둔 값은 스스로 사라지지 않는다 — 만료된 행을 하루 한 번 지운다(d1kv.js).
    if (env.DB) {
      ctx.waitUntil(
        purgeExpired(store).catch((e) =>
          console.warn(JSON.stringify({ evt: "d1_purge_failed", detail: String(e && e.message ? e.message : e).slice(0, 200) }))
        )
      );
    }
  },
};

async function handle(request, env, CORS) {
  if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

  const url = new URL(request.url);
  if (url.pathname === "/health") {
    // 요청 제한 바인딩이 붙어 동작하는지 밖에서 확인한다(고정 키 하나만 센다 — 학생 IP 와 섞이지 않는다).
    let limiter = "none";
    if (env.IV_LIMITER) {
      try {
        limiter = JSON.stringify(await env.IV_LIMITER.limit({ key: "health-probe" }));
      } catch (e) {
        limiter = "error: " + String((e && e.message) || e).slice(0, 200);
      }
    }
    return json({ ok: true, version: WORKER_VERSION, limiter });
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    // 웹 면담(본인 키) — 케이스 조합·프롬프트 생성만 여기서 하고, 실제 Gemini 호출은 브라우저가
    // 직접 한다(Worker→Google 경로가 구글 지역 차단에 걸려서). 별도 파일(interviewRoutes.js).
    if (url.pathname === "/interview/start") {
      const ip = request.headers.get("CF-Connecting-IP") || "";
      const allowed = await allowRequest(env.IV_LIMITER, ip, IV_LIMIT);
      if (!allowed) {
        return json({ error: "rate_limited", hint: "요청이 너무 잦습니다. 잠시 후 다시 시도해주세요." }, 429);
      }
      return await handleInterviewStart(request, env, CORS);
    }
    // 친구 연습 채점 모드 — 사람이 환자를 맡는다. AI 를 부르지 않는다(friendRoutes.js). 면담 시작과 같은 IP 제한을 쓴다.
    if (url.pathname === "/interview/friend/start" || url.pathname === "/interview/friend/door") {
      const ip = request.headers.get("CF-Connecting-IP") || "";
      if (!(await allowRequest(env.IV_LIMITER, ip, IV_LIMIT))) {
        return json({ error: "rate_limited", hint: "요청이 너무 잦습니다. 잠시 후 다시 시도해주세요." }, 429);
      }
      return url.pathname.endsWith("/start") ? await handleFriendStart(request, env, CORS) : await handleFriendDoor(request, env, CORS);
    }
    // "키 없이 바로" 면담 — Workers AI 무료 한도 안에서만 돈다 (aiRoutes.js 참고).
    if (url.pathname.startsWith("/interview/ai/")) {
      const cfg = {
        projectId: env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID,
        ownerUid: env.OWNER_UID || DEFAULT_OWNER_UID,
      };
      if (url.pathname === "/interview/ai/status") return await handleAiStatus(env, CORS, request, cfg);
      if (url.pathname === "/interview/ai/start") {
        const ip = request.headers.get("CF-Connecting-IP") || "";
        if (!(await allowRequest(env.AI_START_LIMITER, ip, AI_START_LIMIT))) {
          return json({ error: "rate_limited", hint: "요청이 너무 잦습니다. 잠시 후 다시 시도해주세요." }, 429);
        }
        return await handleAiStart(request, env, cfg, CORS);
      }
      if (url.pathname === "/interview/ai/keys") {
        const ip = request.headers.get("CF-Connecting-IP") || "";
        if (!(await allowRequest(env.AI_KEYS_LIMITER, ip, AI_KEYS_LIMIT))) {
          return json({ error: "rate_limited", hint: "요청이 너무 잦습니다. 잠시 후 다시 시도해주세요." }, 429);
        }
        return await handleAiKeys(request, env, cfg, CORS);
      }
      if (url.pathname === "/interview/ai/chat") return await handleAiChat(request, env, cfg, CORS);
      if (url.pathname === "/interview/ai/handoff") return await handleAiHandoff(request, env, cfg, CORS);
      if (url.pathname === "/interview/ai/usage") return await handleAiUsage(request, env, cfg, CORS);
      if (url.pathname === "/interview/ai/usage/history") return await handleAiUsageHistory(request, env, cfg, CORS);
      if (url.pathname === "/interview/ai/usage/day") return await handleAiUsageDay(request, env, cfg, CORS);
      if (url.pathname === "/interview/ai/limits") return await handleAiLimits(request, env, cfg, CORS);
      if (url.pathname === "/interview/ai/scenarios") return await handleAiScenarios(request, env, cfg, CORS);
    }
    return json({ error: "not_found" }, 404);
  } catch (err) {
    // 내부 오류 문구는 로그에만 남기고 밖으로는 내보내지 않는다(2026-11-30 점검).
    console.warn(JSON.stringify({ evt: "internal_error", path: url.pathname, detail: String((err && err.message) || err).slice(0, 300) }));
    return json({ error: "internal" }, 500);
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }, // CORS 헤더는 fetch 진입점에서 붙인다
  });
}
