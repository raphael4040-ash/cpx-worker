// 2026-12-23 전체 검수: Workers AI 가 잠깐 붐빌 때의 넘기기와, 시작에 실패한 면담의 하루 횟수.   node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { _authCacheReset } from "../src/auth.js";
import { _memReset } from "../src/guards.js";
import { _resetWindow } from "../src/neuronWindow.js";
import { D1KV } from "../src/d1kv.js";
import { fakeD1 } from "./_fakeD1.mjs";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".json")) return nextLoad(url, { ...context, importAttributes: { type: "json" } });
    return nextLoad(url, context);
  },
});
const { handleAiChat, handleAiStart } = await import("../src/aiRoutes.js");

const cfg = { projectId: "proj", ownerUid: "owner" };
const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = `x.${b({ aud: "proj", user_id: "u1user", exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const post = (body) => new Request("https://w/", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

/** 다시 부르기 전의 1~2초 기다림만 줄이고, 호출 상한 타이머는 그대로 둔다. */
async function withFakes(fetchImpl, fn) {
  const realFetch = globalThis.fetch, realTimeout = globalThis.setTimeout, realWarn = console.warn;
  globalThis.fetch = async (url) =>
    String(url).includes("firestore") ? new Response(JSON.stringify({ fields: { approved: { booleanValue: true } } }), { status: 200 }) : fetchImpl(String(url));
  globalThis.setTimeout = (f, ms, ...a) => realTimeout(f, ms > 10000 ? ms : 1, ...a);
  console.warn = () => {};
  _authCacheReset();
  _memReset();
  _resetWindow();
  try {
    return await fn();
  } finally {
    Object.assign(globalThis, { fetch: realFetch, setTimeout: realTimeout });
    console.warn = realWarn;
  }
}

async function overloadedChat(env, fetchImpl) {
  const DB = fakeD1();
  const kv = new D1KV(DB);
  await kv.put("ai:or:enabled", "1");
  await kv.put("ai:session:s1", JSON.stringify({ uid: "u1user", topic: "복통", backend: "workers", dxTerms: [], prompts: { history: "SYS", pe: "SYS", eval: "SYS" } }));
  const AI = { run: async () => { throw new Error("3040: Capacity temporarily exceeded, please try again."); } };
  return withFakes(fetchImpl, async () => {
    const r = await handleAiChat(post({ sessionId: "s1", messages: [{ role: "user", text: "언제부터 아프셨어요?" }] }), { DB, AI, ...env }, cfg, {});
    return { status: r.status, body: await r.json(), session: await kv.get("ai:session:s1", "json") };
  });
}

test("잠깐 붐빈 것으로는 충전금을 쓰는 OpenRouter 로 넘기지 않는다", async () => {
  const called = [];
  const out = await overloadedChat({ OPENROUTER_API_KEY: "y".repeat(30) }, (url) => { called.push(url); throw new Error("부르면 안 된다"); });
  assert.equal(out.status, 503);
  assert.equal(out.body.error, "ai_busy");
  assert.equal(out.session.backend, "workers");
  assert.deepEqual(called, []);
});

test("붐벼서 넘긴 Gemini 도 막혀 있으면 한도 소진이 아니라 '잠시 후 다시'로 알린다", async () => {
  const blocked = () => new Response(JSON.stringify({ error: { message: "User location is not supported for the API use." } }), { status: 400 });
  const out = await overloadedChat({ GEMINI_API_KEY: "x".repeat(30) }, blocked);
  assert.equal(out.status, 503);
  assert.equal(out.body.error, "ai_busy");
});

test("면담을 저장하지 못해 시작에 실패하면 오늘 횟수를 쓰지 않는다", async () => {
  const DB = fakeD1();
  let broken = true;
  const flaky = {
    ...DB,
    prepare: (sql) => {
      const wrap = (st) => ({ ...st, bind: (...a) => (broken && a.some((x) => String(x).startsWith("ai:session:")) ? { ...st.bind(...a), run: async () => { throw new Error("D1_ERROR"); } } : wrap(st.bind(...a))) });
      return wrap(DB.prepare(sql));
    },
  };
  const env = { DB: flaky, AI: { run: async () => ({ response: "네" }) }, AI_USER_DAILY_SESSIONS: "2" };
  await withFakes(() => { throw new Error("부르면 안 된다"); }, async () => {
    for (let i = 0; i < 3; i++) await assert.rejects(handleAiStart(post({ topic: "복통" }), env, cfg, {}), /D1_ERROR/);
    broken = false;
    const r = await handleAiStart(post({ topic: "복통" }), env, cfg, {});
    assert.equal(r.status, 200);
  });
});
