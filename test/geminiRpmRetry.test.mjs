// Gemini 분당 한도(429) — 예전에는 바로 503 ai_busy 를 돌려줬다. 이제 서버에서 잠깐 뒤 두 번까지 다시 부르고,
// 그래도 막히면 Workers AI 에 여유가 있을 때 그쪽으로 잇는다.  cd cpx-worker && node --test
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { _authCacheReset } from "../src/auth.js";
import { D1KV } from "../src/d1kv.js";
import { fakeD1 } from "./_fakeD1.mjs";

// 워커 코드는 카드 JSON 을 import 속성 없이 들여온다(wrangler 번들러는 괜찮다). node 에서 aiRoutes.js 를 불러오려고 속성을 채운다.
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

let realFetch;
let geminiCalls;
beforeEach(() => {
  realFetch = globalThis.fetch;
  geminiCalls = 0;
  _authCacheReset();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** gemini: 호출 차례마다 돌려줄 [status, body] 목록. 다 쓰면 마지막 것을 되풀이한다. */
function stubFetch(gemini) {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("firestore.googleapis.com")) {
      return new Response(JSON.stringify({ fields: { approved: { booleanValue: true } } }), { status: 200 });
    }
    if (u.includes("generativelanguage.googleapis.com")) {
      const [status, body] = gemini[Math.min(geminiCalls++, gemini.length - 1)];
      return new Response(JSON.stringify(body), { status });
    }
    throw new Error("unexpected fetch " + u);
  };
}

const RPM = [429, { error: { message: "Resource has been exhausted (e.g. check quota).", details: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }] } }];
const OK = [200, { candidates: [{ content: { parts: [{ text: "가족 중에는 아픈 사람 없어요." }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }];

async function setup({ workersAnswer = null } = {}) {
  const DB = fakeD1();
  const kv = new D1KV(DB);
  const sid = "sess-rpm-test";
  await kv.put(`ai:session:${sid}`, JSON.stringify({ uid: "u1", topic: "구토", backend: "gemini", prompts: { history: "SYS", pe: "SYS", eval: "SYS" } }));
  let workersCalls = 0;
  const env = {
    DB,
    GEMINI_API_KEY: "test-key-0123456789",
    GEMINI_RPM_BACKOFF_MS: "1",
    AI: {
      run: async () => {
        workersCalls++;
        if (workersAnswer == null) throw new Error("workers should not be called");
        return { response: workersAnswer, usage: { prompt_tokens: 10, completion_tokens: 5 } };
      },
    },
  };
  const req = () =>
    new Request("https://w/interview/ai/chat", {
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
  return { env, req, workers: () => workersCalls };
}

test("분당 한도에 두 번 걸려도 세 번째에 받으면 학생에게는 답이 간다 (503 없음)", async () => {
  stubFetch([RPM, RPM, OK]);
  const { env, req } = await setup();
  const res = await handleAiChat(req(), env, cfg, {});
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.reply, "가족 중에는 아픈 사람 없어요.");
  assert.equal(geminiCalls, 3);
});

test("세 번 다 분당 한도면 Workers AI 에 여유가 있을 때 그쪽으로 잇는다", async () => {
  stubFetch([RPM]);
  const { env, req, workers } = await setup({ workersAnswer: "없어요." });
  const res = await handleAiChat(req(), env, cfg, {});
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.reply, "없어요.");
  assert.equal(geminiCalls, 3);
  assert.equal(workers(), 1);
});

test("Workers AI 도 한도면 그때 503 ai_busy (화면이 보낸 말을 입력창에 돌려준다)", async () => {
  stubFetch([RPM]);
  const { env, req } = await setup();
  // Workers AI 하루 한도가 찬 것으로 둔다.
  env.AI_DAILY_NEURON_CAP = "1";
  const kv = new D1KV(env.DB);
  const { addNeurons } = await import("../src/neuronWindow.js");
  await addNeurons(kv, 50, { now: Date.now() });
  const res = await handleAiChat(req(), env, cfg, {});
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "ai_busy");
  assert.equal(geminiCalls, 3);
});

const EMPTY = [200, { candidates: [{ finishReason: "OTHER" }], usageMetadata: { promptTokenCount: 10 } }];

test("빈 답이 오면 한 번 더 불러 답을 받고, 또 비면 502 로 알린다", async () => {
  stubFetch([EMPTY, OK]);
  let s = await setup();
  let res = await handleAiChat(s.req(), s.env, cfg, {});
  assert.equal(res.status, 200);
  assert.match((await res.json()).reply, /아픈 사람 없어요/);
  assert.equal(geminiCalls, 2);

  geminiCalls = 0;
  stubFetch([EMPTY]);
  s = await setup();
  res = await handleAiChat(s.req(), s.env, cfg, {});
  assert.equal(res.status, 502);
  assert.equal(geminiCalls, 2);
});
