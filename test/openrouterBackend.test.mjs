import { test } from "node:test";
import assert from "node:assert/strict";
import { openrouterConfigured, callOpenRouter, isOpenRouterDead, isOpenRouterBusy, DEFAULT_OPENROUTER_MODEL } from "../src/openrouterBackend.js";

const env = { OPENROUTER_API_KEY: "sk-or-v1-testtesttest" };

test("키가 없으면 꺼져 있다", () => {
  assert.equal(openrouterConfigured({}), false);
  assert.equal(openrouterConfigured(env), true);
});

test("요청 모양과 응답 변환", async () => {
  let sent;
  const fetchFn = async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ choices: [{ message: { content: "배가 아파요." } }], usage: { prompt_tokens: 100, completion_tokens: 5 } }), { status: 200 });
  };
  const r = await callOpenRouter(env, { system: "SYS", msgs: [{ role: "user", text: "어디가 불편하세요?" }], maxTokens: 512, temperature: 0.8 }, fetchFn);
  assert.equal(r.response, "배가 아파요.");
  assert.deepEqual(r.usage, { prompt_tokens: 100, completion_tokens: 5, cost: 0 });
  assert.equal(sent.body.model, DEFAULT_OPENROUTER_MODEL);
  assert.equal(sent.body.messages[0].role, "system");
  assert.equal(sent.body.messages[1].content, "어디가 불편하세요?");
  assert.match(sent.init.headers.Authorization, /^Bearer /);
});

test("응답의 usage.cost(달러)를 그대로 넘긴다 — 면담별 충전금 사용액 기록용", async () => {
  const fetchFn = async () => new Response(JSON.stringify({ choices: [{ message: { content: "네." } }], usage: { prompt_tokens: 5000, completion_tokens: 20, cost: 0.000345 } }), { status: 200 });
  const r = await callOpenRouter(env, { system: "", msgs: [], maxTokens: 1, temperature: 0 }, fetchFn);
  assert.equal(r.usage.cost, 0.000345);
});

test("충전금 부족 402 는 dead, 429 는 busy", async () => {
  const f402 = async () => new Response(JSON.stringify({ error: { message: "Insufficient credits" } }), { status: 402 });
  await assert.rejects(callOpenRouter(env, { system: "", msgs: [], maxTokens: 1, temperature: 0 }, f402), (e) => isOpenRouterDead(e.message) && !isOpenRouterBusy(e.message));
  const f429 = async () => new Response("{}", { status: 429 });
  await assert.rejects(callOpenRouter(env, { system: "", msgs: [], maxTokens: 1, temperature: 0 }, f429), (e) => isOpenRouterBusy(e.message));
});

test("200 안의 error 도 오류로 본다", async () => {
  const f = async () => new Response(JSON.stringify({ error: { code: 502, message: "upstream" } }), { status: 200 });
  await assert.rejects(callOpenRouter(env, { system: "", msgs: [], maxTokens: 1, temperature: 0 }, f), (e) => isOpenRouterBusy(e.message));
});
