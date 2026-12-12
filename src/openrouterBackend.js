/**
 * 운영자 OpenRouter 키 폴백 — Workers AI 무료 뉴런과 운영자 Gemini 무료 한도가 모두 떨어졌을 때 쓰는 세 번째 경로.
 * 같은 Gemma 4 26B 를 OpenRouter 선불 충전금으로 부른다 (충전금이 곧 지출 상한).
 *
 * 키는 Worker 시크릿 OPENROUTER_API_KEY 로만 들어간다 (`npx wrangler secret put OPENROUTER_API_KEY`).
 * 키가 없으면 이 경로는 꺼져 있다. 충전금이 없거나 떨어지면 OpenRouter 가 402 를 돌려주고,
 * aiRoutes.js 가 그날은 이 경로를 닫는다 (`ai:or:dead:{day}`) — 충전하면 다음 날(또는 관리자 초기화 후) 다시 열린다.
 *
 * 응답은 Workers AI 결과와 같은 모양({response, usage:{prompt_tokens, completion_tokens}})으로 바꿔 돌려준다.
 */

export const DEFAULT_OPENROUTER_MODEL = "google/gemma-4-26b-a4b-it";
const URL = "https://openrouter.ai/api/v1/chat/completions";

export function openrouterConfigured(env) {
  return typeof env.OPENROUTER_API_KEY === "string" && env.OPENROUTER_API_KEY.length > 10;
}

export function openrouterModel(env) {
  return env.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODEL;
}

/** OpenAI 형식 응답을 Workers AI 결과 모양으로 바꾼다. */
export function fromOpenRouterResponse(data) {
  const text = data?.choices?.[0]?.message?.content || "";
  const u = data?.usage || {};
  // usage.cost 는 이 호출로 충전금에서 빠진 금액(달러). OpenRouter 가 모든 응답에 넣어 준다.
  const cost = Number(u.cost);
  return { response: typeof text === "string" ? text : "", usage: { prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens, cost: Number.isFinite(cost) && cost > 0 ? cost : 0 } };
}

/** 한 번 호출. 실패하면 Error("openrouter_<status>: <요약>") 를 던진다. fetchFn 은 테스트용. */
export async function callOpenRouter(env, { system, msgs, maxTokens, temperature }, fetchFn = fetch) {
  const res = await fetchFn(URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "X-Title": "CPXpert",
    },
    body: JSON.stringify({
      model: openrouterModel(env),
      messages: [{ role: "system", content: system }, ...msgs.map((m) => ({ role: m.role, content: m.text }))],
      max_tokens: maxTokens,
      temperature,
      reasoning: { exclude: true },
    }),
  });
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.json())?.error?.message || "";
    } catch {
      /* 본문이 JSON 이 아니면 상태 코드만 쓴다 */
    }
    throw new Error(`openrouter_${res.status}: ${String(detail).replace(/sk-or-[\w-]+/g, "sk-or-***").slice(0, 200)}`);
  }
  const data = await res.json();
  // OpenRouter 는 상류 제공자 오류를 200 안의 error 로 돌려줄 때가 있다.
  if (data?.error) throw new Error(`openrouter_${Number(data.error.code) || 502}: ${String(data.error.message || "").slice(0, 200)}`);
  return fromOpenRouterResponse(data);
}

/**
 * 키가 맞는지와 남은 충전금을 확인한다 (토큰을 쓰지 않는다). 관리자 사용량 화면용.
 * /credits 는 계정 전체 충전·사용액, /key 는 이 키의 사용액·한도를 준다.
 */
export async function probeOpenRouter(env, fetchFn = fetch) {
  if (!openrouterConfigured(env)) return { configured: false };
  const headers = { Authorization: `Bearer ${env.OPENROUTER_API_KEY}` };
  const out = { configured: true, model: openrouterModel(env) };
  try {
    const res = await fetchFn("https://openrouter.ai/api/v1/credits", { headers });
    out.ok = res.ok;
    out.status = res.status;
    if (res.ok) {
      const d = (await res.json())?.data || {};
      out.credits = Number(d.total_credits) || 0;
      out.used = Number(d.total_usage) || 0;
      out.remaining = Math.round((out.credits - out.used) * 10000) / 10000;
    } else {
      try {
        out.detail = String((await res.json())?.error?.message || "").slice(0, 200);
      } catch {
        /* 무시 */
      }
    }
  } catch (err) {
    out.ok = false;
    out.status = 0;
    out.detail = String((err && err.message) || err).slice(0, 200);
  }
  return out;
}

/** 충전금 부족(402) — 그날은 이 경로를 닫는다. 키가 틀렸거나(401) 막혔을 때(403)도 같이 닫는다. */
export function isOpenRouterDead(msg) {
  return /^openrouter_40[123]\b/.test(String(msg));
}

/** 잠깐 뒤 다시 하면 되는 오류 (속도 제한 429, 상류 5xx). */
export function isOpenRouterBusy(msg) {
  return /^openrouter_(429|5\d\d)\b/.test(String(msg));
}
