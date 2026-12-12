// 충전금(OpenRouter)으로 돈 면담은 응답의 usage.cost(달러)를 면담별 사용량에 costUsd 로 쌓는다 — 관리자 화면의 "면담당 얼마" 용.
// cd cpx-worker && node --test
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { _authCacheReset } from "../src/auth.js";
import { D1KV } from "../src/d1kv.js";
import { fakeD1 } from "./_fakeD1.mjs";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".json")) return nextLoad(url, { ...context, importAttributes: { type: "json" } });
    return nextLoad(url, context);
  },
});
const { handleAiChat } = await import("../src/aiRoutes.js");

const cfg = { projectId: "proj", ownerUid: "owner" };
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = `x.${b64url({ aud: "proj", user_id: "u1", exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("OpenRouter 면담의 사용 금액이 면담 기록(costUsd)에 남는다", async () => {
  _authCacheReset();
  let orCalls = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("firestore.googleapis.com")) return new Response(JSON.stringify({ fields: { approved: { booleanValue: true } } }), { status: 200 });
    if (u.includes("openrouter.ai")) {
      orCalls++;
      return new Response(JSON.stringify({ choices: [{ message: { content: "가족 중에는 없어요." } }], usage: { prompt_tokens: 4000, completion_tokens: 12, cost: 0.000271 } }), { status: 200 });
    }
    throw new Error("unexpected fetch " + u);
  };
  const DB = fakeD1();
  const kv = new D1KV(DB);
  const sid = "sess-or-cost";
  await kv.put(`ai:session:${sid}`, JSON.stringify({ uid: "u1", topic: "구토", backend: "openrouter", prompts: { history: "SYS", pe: "SYS", eval: "SYS" } }));
  await kv.put("ai:or:enabled", "1");
  const env = {
    DB,
    OPENROUTER_API_KEY: "sk-or-v1-testtesttest",
    AI: { run: async () => { throw new Error("workers should not be called"); } },
  };
  const req = new Request("https://w/interview/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: sid,
      messages: [
        { role: "user", text: "어디가 불편해서 오셨어요?" },
        { role: "assistant", text: "토해요." },
        { role: "user", text: "가족 중에 비슷한 병 있는 분 계세요?" },
      ],
    }),
  });
  const res = await handleAiChat(req, env, cfg, {});
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(orCalls, 1);
  const day = new Date().toISOString().slice(0, 10);
  const rec = await kv.get(`ai:usage:${day}:${sid}`, "json");
  assert.equal(rec.costUsd, 0.000271);
  assert.equal(rec.byPhase.history.costUsd, 0.000271);
  assert.equal(rec.neurons, 0);
});
