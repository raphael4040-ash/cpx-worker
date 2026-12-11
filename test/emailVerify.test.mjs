// 2026-12-11 적대적 검증 3차(사용자 결정): 승인제가 꺼진 채 이메일 가입이 열려 있어, 가짜 메일 계정을 계속 만들어
// 계정당 하루 AI 면담 한도를 우회할 수 있었다. 메일 인증을 안 한 이메일 가입 계정은 AI 면담을 시작하지 못한다.
// 관리자가 승인한 계정·구글 로그인·연습 계정(AI_UNLIMITED_UIDS·AI_TESTER_UIDS)은 그대로.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { _authCacheReset } from "../src/auth.js";
import { _memReset } from "../src/guards.js";
import { fakeD1 } from "./_fakeD1.mjs";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".json")) return nextLoad(url, { ...context, importAttributes: { type: "json" } });
    return nextLoad(url, context);
  },
});
const { handleAiStart, handleAiStatus } = await import("../src/aiRoutes.js");

const cfg = { projectId: "proj", ownerUid: "owner" };
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const tok = (p) => `x.${b64url({ aud: "proj", exp: Math.floor(Date.now() / 1000) + 3600, ...p })}.sig`;
let realFetch;
let usersDoc;
beforeEach(() => {
  realFetch = globalThis.fetch;
  _authCacheReset();
  _memReset();
  usersDoc = { fields: {} };
  globalThis.fetch = async (url) => {
    if (String(url).includes("/config/app")) return new Response(JSON.stringify({ fields: { requireApproval: { booleanValue: false } } }), { status: 200 });
    if (String(url).includes("firestore.googleapis.com")) return new Response(JSON.stringify(usersDoc), { status: 200 });
    throw new Error("unexpected fetch " + url);
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
const env = (extra = {}) => ({ DB: fakeD1(), AI: { run: async () => ({ response: "네" }) }, ...extra });
const start = (t, e = env()) =>
  handleAiStart(new Request("https://w/interview/ai/start", { method: "POST", headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, body: JSON.stringify({ topic: "복통" }) }), e, cfg, {});

test("메일 인증 안 한 이메일 가입 계정은 AI 면담을 시작하지 못한다", async () => {
  const r = await start(tok({ user_id: "e1", email_verified: false, firebase: { sign_in_provider: "password" } }));
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "email_unverified");
});

test("메일 인증·구글 로그인·승인 계정·연습 계정은 시작한다", async () => {
  for (const [name, t, e] of [
    ["인증", tok({ user_id: "e2", email_verified: true, firebase: { sign_in_provider: "password" } })],
    ["구글", tok({ user_id: "g1", email_verified: true, firebase: { sign_in_provider: "google.com" } })],
    ["연습 계정", tok({ user_id: "tester", email_verified: false, firebase: { sign_in_provider: "password" } }), env({ AI_UNLIMITED_UIDS: "tester" })],
  ]) {
    _authCacheReset();
    const r = await start(t, e);
    assert.equal(r.status, 200, name);
  }
  _authCacheReset();
  usersDoc = { fields: { approved: { booleanValue: true } } };
  const r = await start(tok({ user_id: "a1", email_verified: false, firebase: { sign_in_provider: "password" } }));
  assert.equal(r.status, 200, "관리자가 승인한 계정");
});

test("상태 응답은 인증이 필요한 계정에만 needsEmailVerify", async () => {
  const st = async (t) => (await (await handleAiStatus(env(), {}, new Request("https://w/s", { method: "POST", headers: { Authorization: `Bearer ${t}` } }), cfg)).json()).mine;
  assert.equal((await st(tok({ user_id: "e3", email_verified: false }))).needsEmailVerify, true);
  _authCacheReset();
  assert.equal((await st(tok({ user_id: "e4", email_verified: true }))).needsEmailVerify, false);
});
