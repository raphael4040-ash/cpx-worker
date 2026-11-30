// D1 위 KV 흉내(d1kv.js) 테스트 — node:sqlite 로 D1 바인딩 모양을 흉내 낸다.  cd cpx-worker && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { D1KV, purgeExpired } from "../src/d1kv.js";
import { fakeD1 } from "./_fakeD1.mjs";

test("get·put·delete: 문자열과 json, 덮어쓰기, 지우기", async () => {
  const s = new D1KV(fakeD1());
  assert.equal(await s.get("a"), null);
  await s.put("a", "1");
  assert.equal(await s.get("a"), "1");
  await s.put("a", JSON.stringify({ x: 2 }));
  assert.deepEqual(await s.get("a", "json"), { x: 2 });
  assert.deepEqual(await s.get("a", { type: "json" }), { x: 2 });
  await s.put("n", 5);
  assert.equal(await s.get("n"), "5");
  await s.delete("a");
  assert.equal(await s.get("a"), null);
});

test("만료: expirationTtl·expiration 이 지나면 안 보이고 list 에서도 빠지며, purgeExpired 가 지운다", async () => {
  const d1 = fakeD1();
  const s = new D1KV(d1);
  const now = Math.floor(Date.now() / 1000);
  await s.put("live", "1", { expirationTtl: 3600 });
  await s.put("dead", "1", { expiration: now - 5 });
  assert.equal(await s.get("dead"), null);
  assert.equal(await s.get("live"), "1");
  assert.deepEqual((await s.list({ prefix: "" })).keys.map((k) => k.name), ["live"]);
  assert.equal(await purgeExpired(s), 1);
  assert.equal(d1.raw.prepare("SELECT COUNT(*) c FROM kv").get().c, 1);
});

test("list: 접두사 범위만, 이름순, cursor 로 다음 쪽", async () => {
  const s = new D1KV(fakeD1());
  for (const k of ["ai:usage:2026-11-30:b", "ai:usage:2026-11-30:a", "ai:usage:2026-11-29:z", "ai:usage:2026-11-30:c", "other"]) await s.put(k, "{}");
  const p1 = await s.list({ prefix: "ai:usage:2026-11-30:", limit: 2 });
  assert.deepEqual(p1.keys.map((k) => k.name), ["ai:usage:2026-11-30:a", "ai:usage:2026-11-30:b"]);
  assert.equal(p1.list_complete, false);
  const p2 = await s.list({ prefix: "ai:usage:2026-11-30:", limit: 2, cursor: p1.cursor });
  assert.deepEqual(p2.keys.map((k) => k.name), ["ai:usage:2026-11-30:c"]);
  assert.equal(p2.list_complete, true);
});

test("incr: 없으면 0 에서, 있으면 더하고 새 값을 돌려준다. 만료 시각은 처음 정한 것 그대로, 만료된 키는 다시 시작", async () => {
  const d1 = fakeD1();
  const s = new D1KV(d1);
  assert.equal(await s.incr("c", 3, { expirationTtl: 100 }), 3);
  const exp1 = d1.raw.prepare("SELECT expires_at e FROM kv WHERE key='c'").get().e;
  assert.equal(await s.incr("c", 4, { expirationTtl: 9999 }), 7);
  assert.equal(d1.raw.prepare("SELECT expires_at e FROM kv WHERE key='c'").get().e, exp1); // 밀리지 않는다
  assert.equal(await s.get("c"), "7");
  d1.raw.prepare("UPDATE kv SET expires_at = 1 WHERE key='c'").run(); // 만료시킨다
  assert.equal(await s.incr("c", 2, { expirationTtl: 50 }), 2);
  assert.ok(d1.raw.prepare("SELECT expires_at e FROM kv WHERE key='c'").get().e > 1);
});

test("incr: 동시에 여러 번 올려도 빠지지 않는다", async () => {
  const s = new D1KV(fakeD1());
  await Promise.all(Array.from({ length: 50 }, () => s.incr("n", 2)));
  assert.equal(await s.get("n"), "100");
});
