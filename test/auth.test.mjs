import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { authenticate, _authCacheReset } from "../src/auth.js";

const cfg = { projectId: "cpx-tracker", ownerUid: "OWNER" };
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (payload) => `${b64u({ alg: "RS256" })}.${b64u({ aud: "cpx-tracker", exp: Date.now() / 1000 + 3600, ...payload })}.sig`;
const req = (t) => ({ headers: new Headers(t ? { Authorization: `Bearer ${t}` } : {}) });
const resp = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });

const realFetch = globalThis.fetch;
let routes;
beforeEach(() => {
  _authCacheReset();
  routes = {};
  globalThis.fetch = async (url) => {
    for (const [k, v] of Object.entries(routes)) if (String(url).includes(k)) return typeof v === "function" ? v() : v.clone();
    throw new Error("unexpected fetch " + url);
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("토큰이 없으면 login_required", async () => {
  assert.equal((await authenticate(req(), cfg)).error, "login_required");
});

test("aud 가 없거나 다르면 bad_token (Firestore 를 부르지 않는다)", async () => {
  assert.equal((await authenticate(req(token({ sub: "u1", aud: undefined })), cfg)).error, "bad_token");
  assert.equal((await authenticate(req(token({ sub: "u1", aud: "other" })), cfg)).error, "bad_token");
});

test("Firestore 가 401/403 이면 bad_token", async () => {
  for (const s of [401, 403]) {
    _authCacheReset();
    routes = { "/users/": resp(s, {}) };
    assert.equal((await authenticate(req(token({ sub: "OWNER" })), cfg)).error, "bad_token");
  }
});

test("Firestore 가 5xx·429·네트워크 오류면 통과시키지 않는다 (관리자 uid 사칭 차단)", async () => {
  for (const r of [resp(500, {}), resp(503, {}), resp(429, {}), () => { throw new TypeError("network"); }]) {
    _authCacheReset();
    routes = { "/users/": r, "/config/app": resp(404, {}) };
    const out = await authenticate(req(token({ sub: "OWNER" })), cfg);
    assert.deepEqual([out.error, out.status], ["auth_unavailable", 503]);
  }
});

test("승인 설정을 읽지 못하면 미승인 계정은 막는다", async () => {
  routes = { "/users/": resp(200, { fields: {} }), "/config/app": resp(500, {}) };
  assert.equal((await authenticate(req(token({ sub: "u1" })), cfg)).error, "auth_unavailable");
});

test("정상: 승인된 계정, 새 계정(404), 승인제 꺼짐, 승인 필요", async () => {
  routes = { "/users/": resp(200, { fields: { approved: { booleanValue: true } } }) };
  assert.deepEqual(await authenticate(req(token({ sub: "u1" })), cfg), { uid: "u1", aiOff: false, verified: true });

  _authCacheReset();
  routes = { "/users/": resp(404, {}), "/config/app": resp(404, {}) };
  assert.deepEqual(await authenticate(req(token({ sub: "u2" })), cfg), { uid: "u2", aiOff: false, verified: false });

  _authCacheReset();
  routes = { "/users/": resp(200, { fields: {} }), "/config/app": resp(200, { fields: { requireApproval: { booleanValue: true } } }) };
  assert.equal((await authenticate(req(token({ sub: "u3" })), cfg)).error, "not_approved");

  _authCacheReset();
  routes = { "/users/": resp(200, { fields: { aiInterview: { booleanValue: false } } }) };
  assert.deepEqual(await authenticate(req(token({ sub: "OWNER" })), cfg), { uid: "OWNER", aiOff: false, verified: true });
});

test("실패 결과는 기억하지 않는다 — Firestore 가 돌아오면 바로 통과", async () => {
  const t = token({ sub: "u1" });
  routes = { "/users/": resp(503, {}) };
  assert.equal((await authenticate(req(t), cfg)).error, "auth_unavailable");
  routes = { "/users/": resp(200, { fields: { approved: { booleanValue: true } } }) };
  assert.deepEqual(await authenticate(req(t), cfg), { uid: "u1", aiOff: false, verified: true });
});

// 2026-12-11 적대적 검증 3차: 승인제가 꺼진 채 이메일 가입이 열려 있어 가짜 메일 계정으로 계정당 AI 한도를 우회할 수 있었다.
test("verified — 관리자 승인·메일 인증·구글 로그인 계정만 true", async () => {
  routes = { "/users/": resp(404, {}), "/config/app": resp(404, {}) };
  assert.equal((await authenticate(req(token({ sub: "e1", email_verified: false, firebase: { sign_in_provider: "password" } })), cfg)).verified, false);
  _authCacheReset();
  assert.equal((await authenticate(req(token({ sub: "e2", email_verified: true, firebase: { sign_in_provider: "password" } })), cfg)).verified, true);
  _authCacheReset();
  assert.equal((await authenticate(req(token({ sub: "g1", firebase: { sign_in_provider: "google.com" } })), cfg)).verified, true);
  _authCacheReset();
  routes = { "/users/": resp(200, { fields: { approved: { booleanValue: true } } }) };
  assert.equal((await authenticate(req(token({ sub: "a1", email_verified: false })), cfg)).verified, true, "관리자가 승인한 계정은 그대로");
  // 메일 인증 요구 전(2026-12-12 0시 KST)에 만든 계정은 그대로, 그 뒤 계정은 인증 필요
  _authCacheReset();
  routes = { "/users/": resp(200, { fields: {}, createTime: "2026-12-05T01:00:00Z" }), "/config/app": resp(404, {}) };
  assert.equal((await authenticate(req(token({ sub: "old1", email_verified: false })), cfg)).verified, true, "예전 계정");
  _authCacheReset();
  routes = { "/users/": resp(200, { fields: {}, createTime: "2026-12-11T15:00:01Z" }), "/config/app": resp(404, {}) };
  assert.equal((await authenticate(req(token({ sub: "new1", email_verified: false })), cfg)).verified, false, "새 계정");
});
