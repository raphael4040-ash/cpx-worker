import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize, compact, upsertIndex, rollupMissing, daySummary, DAILY_INDEX } from "../src/usageDaily.js";

// 아주 작은 KV 흉내 — list·entries·get·put 만.
function fakeKv(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  let writes = 0;
  return {
    m,
    get writes() { return writes; },
    async get(k, t) { const v = m.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; },
    async put(k, v) { writes++; m.set(k, v); },
    async entries({ prefix }) { return [...m].filter(([k]) => k.startsWith(prefix)); },
    async list({ prefix }) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
}

const S = (uid, backend, neurons, topic) => ({ uid, backend, neurons, tokensIn: 100, tokensOut: 10, modelTurns: 3, localTurns: 2, topic, startedAt: "2026-11-28T01:00:00Z" });

test("하루 요약: 합계와 계정별·주제별", () => {
  const s = summarize("2026-11-28", [S("a", "workers", 300, "기침"), S("a", "gemini", 0, "기침"), S("b", "openrouter", 0, "구토")]);
  assert.equal(s.sessions, 3);
  assert.equal(s.neurons, 300);
  assert.equal(s.tokensIn, 300);
  assert.equal(s.gemini, 1);
  assert.equal(s.openrouter, 1);
  assert.deepEqual(s.users.a, { sessions: 2, neurons: 300, tokensIn: 200, tokensOut: 20, costUsd: 0, gemini: 1, openrouter: 0 });
  assert.deepEqual(s.topics, { 기침: 2, 구토: 1 });
  assert.equal(compact(s).users, 2);
});

test("충전금 사용액(달러): 합계·계정별·목록·짧은 줄", () => {
  const or1 = { ...S("b", "openrouter", 0, "구토"), costUsd: 0.0123 };
  const or2 = { ...S("b", "openrouter", 0, "기침"), costUsd: 0.0001 };
  const s = summarize("2026-11-28", [S("a", "workers", 300, "기침"), or1, or2]);
  assert.equal(s.costUsd, 0.0124);
  assert.equal(s.users.b.costUsd, 0.0124);
  assert.equal(s.users.a.costUsd, 0);
  assert.deepEqual(s.list.map((x) => x.costUsd), [0, 0.0123, 0.0001]);
  assert.equal(compact(s).costUsd, 0.0124);
  assert.equal(compact({ day: "2026-10-01", sessions: 1 }).costUsd, 0); // 이 칸이 없던 예전 요약
});

test("목록: 같은 날은 바꾸고 최신이 위", () => {
  let idx = upsertIndex([], { day: "2026-11-27", sessions: 1 });
  idx = upsertIndex(idx, { day: "2026-11-28", sessions: 2 });
  idx = upsertIndex(idx, { day: "2026-11-27", sessions: 5 });
  assert.deepEqual(idx.map((r) => [r.day, r.sessions]), [["2026-11-28", 2], ["2026-11-27", 5]]);
});

test("빠진 날만 만든다 — 어제·그제, 이미 있으면 다시 쓰지 않는다", async () => {
  const now = Date.parse("2026-11-29T00:15:00Z");
  const kv = fakeKv({
    "ai:usage:2026-11-28:s1": S("a", "workers", 300, "기침"),
    "ai:usage:2026-11-28:s2": S("b", "workers", 200, "구토"),
    "ai:usage:2026-11-27:s3": S("a", "workers", 100, "기침"),
  });
  const r1 = await rollupMissing(kv, now);
  assert.deepEqual(r1.built, ["2026-11-27", "2026-11-28"]);
  assert.deepEqual(r1.index.map((x) => [x.day, x.sessions, x.neurons]), [["2026-11-28", 2, 500], ["2026-11-27", 1, 100]]);
  const w = kv.writes;
  const r2 = await rollupMissing(kv, now);
  assert.deepEqual(r2.built, []);
  assert.equal(kv.writes, w);
  assert.ok(JSON.parse(kv.m.get(DAILY_INDEX)).length === 2);
});

test("날짜 세부: 기록이 지워진 날은 저장된 요약, 기록이 있는 날은 면담 목록도", async () => {
  const kv = fakeKv({
    "ai:daily:2026-10-01": summarize("2026-10-01", [S("a", "workers", 50, "기침")]),
    "ai:usage:2026-11-29:s9": S("c", "workers", 70, "두근거림"),
  });
  const old = await daySummary(kv, "2026-10-01");
  assert.equal(old.summary.sessions, 1);
  // 원본이 지워져도 요약에 넣어 둔 면담 목록이 나온다
  assert.equal(old.sessions.length, 1);
  assert.equal(old.sessions[0].topic, "기침");
  assert.equal(old.summary.list, undefined);
  const today = await daySummary(kv, "2026-11-29");
  assert.equal(today.summary.neurons, 70);
  assert.equal(today.sessions.length, 1);
});
