// CORS 허용 목록과 IP 레이트리밋 테스트.  cd cpx-worker && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { allowedOrigins, corsFor, allowRequest, memAllow, _memReset } from "../src/guards.js";

const req = (origin) => new Request("https://w.test/x", { headers: origin ? { Origin: origin } : {} });

test("CORS: 허용 목록에 있는 Origin 만 그대로 되돌려 준다", () => {
  for (const o of ["https://cpxpert.web.app", "https://cpxpert.firebaseapp.com", "http://localhost:8123"]) {
    assert.equal(corsFor(req(o), {})["Access-Control-Allow-Origin"], o);
  }
  // 옛 GitHub Pages 주소는 더 받지 않는다
  for (const o of ["https://cpx-practice.github.io", "https://raphael4040-ash.github.io"]) {
    assert.equal(corsFor(req(o), {})["Access-Control-Allow-Origin"], undefined);
  }
  assert.equal(corsFor(req("https://evil.example"), {})["Access-Control-Allow-Origin"], undefined);
  // 접두사만 같은 도메인은 통과하면 안 된다
  assert.equal(corsFor(req("https://cpxpert.web.app.evil.example"), {})["Access-Control-Allow-Origin"], undefined);
  assert.equal(corsFor(req("http://cpxpert.web.app"), {})["Access-Control-Allow-Origin"], undefined);
});

test("CORS: Origin 이 없는 호출(훅의 curl)은 헤더 없이도 통하고, Vary 는 항상 붙는다", () => {
  const h = corsFor(req(null), {});
  assert.equal(h["Access-Control-Allow-Origin"], undefined);
  assert.equal(h.Vary, "Origin");
  assert.match(h["Access-Control-Allow-Headers"], /Authorization/);
});

test("CORS: ALLOWED_ORIGINS 환경변수로 바꿀 수 있고, 비어 있으면 기본값을 쓴다", () => {
  const env = { ALLOWED_ORIGINS: " https://a.example , https://b.example " };
  assert.deepEqual(allowedOrigins(env), ["https://a.example", "https://b.example"]);
  assert.equal(corsFor(req("https://a.example"), env)["Access-Control-Allow-Origin"], "https://a.example");
  assert.equal(corsFor(req("https://cpxpert.web.app"), env)["Access-Control-Allow-Origin"], undefined);
  assert.ok(allowedOrigins({ ALLOWED_ORIGINS: " , " }).includes("https://cpxpert.web.app"));
});

test("요청 제한: 바인딩이 막으면 막고, 통과해도 메모리 카운터가 따로 센다 — KV 는 쓰지 않는다", async () => {
  _memReset();
  const opt = { prefix: "t1", max: 3, windowSec: 60 };
  const allow = { limit: async () => ({ success: true }) };
  for (let i = 0; i < 3; i++) assert.equal(await allowRequest(allow, "9.9.9.9", opt), true);
  assert.equal(await allowRequest(allow, "9.9.9.9", opt), false); // 바인딩은 통과시켰지만 메모리 카운터가 막는다
  assert.equal(await allowRequest(allow, "8.8.8.8", opt), true); // 다른 IP
  assert.equal(await allowRequest({ limit: async () => ({ success: false }) }, "7.7.7.7", opt), false);
  assert.equal(await allowRequest({ limit: async () => { throw new Error("x"); } }, "6.6.6.6", opt), true);
  assert.equal(await allowRequest(undefined, "5.5.5.5", opt), true);
  assert.equal(await allowRequest(allow, "", opt), true);
});

test("메모리 카운터: 창이 끝나면 다시 센다", () => {
  _memReset();
  const opt = { prefix: "t2", max: 1, windowSec: 10 };
  assert.equal(memAllow("1.1.1.1", opt, 0), true);
  assert.equal(memAllow("1.1.1.1", opt, 5000), false);
  assert.equal(memAllow("1.1.1.1", opt, 10001), true);
});
