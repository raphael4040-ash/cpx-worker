// Gemini 하루 한도는 태평양 자정에 풀린다(geminiDay.js). 점검 면담(geminiOnly)은 Gemini 밖으로 넘어가지 않는다.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { geminiDay, nextGeminiResetIso, deadTtlSec } from "../src/geminiDay.js";
import { _authCacheReset } from "../src/auth.js";
import { D1KV } from "../src/d1kv.js";
import { fakeD1 } from "./_fakeD1.mjs";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".json")) return nextLoad(url, { ...context, importAttributes: { type: "json" } });
    return nextLoad(url, context);
  },
});
const { handleAiStart, handleAiChat } = await import("../src/aiRoutes.js");
const at = (s) => Date.parse(s);

test("겨울에는 한국 시간 오후 5시, 서머타임에는 오후 4시에 날짜가 바뀐다", () => {
  assert.equal(geminiDay(at("2026-12-23T16:59:00+09:00")), "2026-12-22");
  assert.equal(geminiDay(at("2026-12-23T17:00:00+09:00")), "2026-12-23");
  assert.equal(nextGeminiResetIso(at("2026-12-23T15:00:00+09:00")), "2026-12-23T08:00:00.000Z");
  assert.equal(nextGeminiResetIso(at("2026-12-23T17:00:00+09:00")), "2026-12-24T08:00:00.000Z");
  assert.equal(nextGeminiResetIso(at("2027-07-01T15:00:00+09:00")), "2027-07-01T07:00:00.000Z");
});

test("초기화 직후의 하루 한도 429 는 15분만 닫는다 (구글 초기화가 늦을 때)", () => {
  assert.equal(deadTtlSec(at("2026-12-23T17:05:00+09:00")), 900);
  assert.equal(deadTtlSec(at("2026-12-23T15:30:00+09:00")), 2 * 86400);
});

const cfg = { projectId: "proj", ownerUid: "owner" };
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (uid) => `x.${b64url({ aud: "proj", user_id: uid, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const DAY = [429, { error: { message: "quota", details: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] } }];

let realFetch, calls;
beforeEach(() => {
  realFetch = globalThis.fetch;
  calls = { gemini: 0, or: 0, workers: 0 };
  _authCacheReset();
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("firestore.googleapis.com")) return new Response(JSON.stringify({ fields: { approved: { booleanValue: true } } }), { status: 200 });
    if (u.includes("generativelanguage.googleapis.com")) { calls.gemini++; return new Response(JSON.stringify(DAY[1]), { status: DAY[0] }); }
    if (u.includes("openrouter.ai")) { calls.or++; return new Response(JSON.stringify({ choices: [{ message: { content: "네." } }], usage: { cost: 0.01 } }), { status: 200 }); }
    throw new Error("unexpected fetch " + u);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

async function setup() {
  const DB = fakeD1();
  const kv = new D1KV(DB);
  await kv.put("ai:or:enabled", "1"); // 충전금 스위치가 켜져 있어도
  const env = {
    DB, GEMINI_API_KEY: "test-key-0123456789", OPENROUTER_API_KEY: "or-test-key-0123456789", GEMINI_RPM_BACKOFF_MS: "1", AI_TESTER_UIDS: "u1", AI_UNLIMITED_UIDS: "u1",
    AI: { run: async () => { calls.workers++; return { response: "없어요.", usage: { prompt_tokens: 10, completion_tokens: 5 } }; } },
  };
  const post = (path, body, uid = "u1") => new Request(`https://w${path}`, { method: "POST", headers: { Authorization: `Bearer ${token(uid)}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const start = async (body, uid) => { const r = await handleAiStart(post("/interview/ai/start", { topic: "구토", ...body }, uid), env, cfg, {}); return { status: r.status, ...(await r.json()) }; };
  const chat = async (sessionId, uid) => {
    const r = await handleAiChat(post("/interview/ai/chat", { sessionId, messages: [{ role: "user", text: "어디가 불편해서 오셨어요?" }, { role: "assistant", text: "토해요." }, { role: "user", text: "가족 중에 비슷한 병 있는 분 계세요?" }] }, uid), env, cfg, {});
    return { status: r.status, ...(await r.json()) };
  };
  return { kv, start, chat };
}

test("geminiOnly 면담은 하루 한도가 차면 429 로 끝나고 Workers AI·OpenRouter 를 부르지 않는다", async () => {
  const { kv, start, chat } = await setup();
  const s = await start({ forceGemini: true, geminiOnly: true });
  assert.equal(s.status, 200, JSON.stringify(s));
  assert.equal(s.geminiOnly, true);
  const r = await chat(s.sessionId);
  assert.equal(r.status, 429);
  assert.equal(r.error, "daily_budget_exhausted");
  assert.deepEqual([calls.gemini, calls.workers, calls.or], [1, 0, 0]);
  assert.equal(await kv.get(`ai:gem:dead:${geminiDay()}`), "1"); // 태평양 날짜로 닫는다
  const again = await start({ forceGemini: true, geminiOnly: true });
  assert.equal(again.status, 429); // 다 쓴 날에는 시작도 하지 않는다
  assert.equal(again.resetsAt, nextGeminiResetIso());
});

test("geminiOnly 없이 Gemini 로 시작한 면담은 예전처럼 Workers AI 로 이어진다", async () => {
  const { start, chat } = await setup();
  const s = await start({ forceGemini: true });
  const r = await chat(s.sessionId);
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.deepEqual([calls.gemini, calls.workers, calls.or], [1, 1, 0]);
});

test("점검 계정이 아니면 geminiOnly 는 무시된다", async () => {
  const { start, chat } = await setup();
  const s = await start({ forceGemini: true, geminiOnly: true }, "student");
  assert.equal(s.status, 200, JSON.stringify(s));
  assert.equal(s.geminiOnly, undefined);
  const r = await chat(s.sessionId, "student");
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(calls.gemini, 0);
});
