/**
 * 친구 연습 채점 모드(2026-12-09) — 친구 둘(셋)이 의사·환자 역할극을 하고 사람이 채점표를 누른다. AI 는 부르지 않는다.
 *
 * POST /interview/friend/start { topic? }
 *   환자 역 기기가 부른다. 케이스를 AI 면담과 같은 방식으로 뽑아(prepareInterview) 환자 카드·지시문·주제별 세부 채점 기준과
 *   4자리 방 코드를 돌려준다. 지시문(doorNote — 이름·나이·성별·동반·활력징후, 주제·진단 없음)만 D1 에 3시간 둔다.
 * POST /interview/friend/door { code }
 *   학생 기기가 방 코드로 지시문만 받는다. 환자 카드·진단은 이 경로로 나가지 않는다.
 *
 * 실시간 연결은 없다 — 학생 기기는 지시문과 타이머만 보면 되고, 채점은 환자 역(관찰자) 기기 한 대에서 끝난다(사용자 결정).
 * D1 이 없으면 코드 없이 카드만 준다(학생은 환자 역 기기의 지시문을 보면 된다).
 */
import { prepareInterview } from "./interviewRoutes.js";
import { storeFor } from "./d1kv.js";
import { TOPIC_CHECKLISTS } from "./cases/checklists.js";

export const FRIEND_DOOR_TTL_SEC = 3 * 3600;
const KEY = (code) => `friend:door:${code}`;
const CODE_RE = /^\d{4}$/;

function newCode() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 10000;
  return String(n).padStart(4, "0");
}

export async function handleFriendStart(request, env, cors) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    /* 빈 바디 — 무작위 주제 */
  }
  // 시나리오 지정(관리자 점검용)은 받지 않는다 — 주제만 고르고 시나리오는 무작위.
  const prepared = prepareInterview({ topic: body && typeof body.topic === "string" ? body.topic : undefined });
  if (prepared.error) return json(prepared.error, prepared.status, cors);

  let code = null;
  const store = storeFor(env);
  if (store) {
    try {
      for (let i = 0; i < 6 && !code; i++) {
        const c = newCode();
        if (!(await store.get(KEY(c)))) code = c;
      }
      if (code) await store.put(KEY(code), JSON.stringify({ door: prepared.door }), { expirationTtl: FRIEND_DOOR_TTL_SEC });
    } catch (e) {
      console.warn(JSON.stringify({ evt: "friend_code_failed", detail: String((e && e.message) || e).slice(0, 200) }));
      code = null;
    }
  }

  return json(
    {
      topic: prepared.topic,
      door: prepared.door,
      card: prepared.card(),
      checklist: TOPIC_CHECKLISTS[prepared.topicFile] || "",
      noPE: !!prepared.noPE,
      code,
      expiresInSec: code ? FRIEND_DOOR_TTL_SEC : 0,
    },
    200,
    cors
  );
}

export async function handleFriendDoor(request, env, cors) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    /* 아래에서 bad_code */
  }
  const code = String((body && body.code) || "").trim();
  if (!CODE_RE.test(code)) return json({ error: "bad_code" }, 400, cors);
  const store = storeFor(env);
  if (!store) return json({ error: "not_configured" }, 503, cors);
  const saved = await store.get(KEY(code), "json");
  if (!saved || !saved.door) return json({ error: "not_found" }, 404, cors);
  return json({ door: saved.door }, 200, cors);
}

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...(cors || {}) },
  });
}
