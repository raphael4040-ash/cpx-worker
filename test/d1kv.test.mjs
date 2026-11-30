// D1 위 KV 흉내(d1kv.js) 테스트 — node:sqlite 로 D1 바인딩 모양을 흉내 낸다.  cd cpx-worker && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { D1KV, purgeExpired, migrateFromKV, MIGRATED_KEY } from "../src/d1kv.js";

/** D1 바인딩의 prepare/bind/first/all/run/batch 만 흉내 낸다. */
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { meta: { changes: Number(r.changes) } };
    },
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())), raw: db };
}

function fakeKV(entries = {}) {
  const m = new Map(Object.entries(entries).map(([k, v]) => [k, typeof v === "object" ? v : { value: v }]));
  return {
    get: async (k) => m.get(k)?.value ?? null,
    list: async ({ cursor } = {}) => {
      const all = [...m.keys()].sort();
      const start = cursor ? Number(cursor) : 0;
      const page = all.slice(start, start + 2); // 작은 쪽수로 cursor 흐름까지 본다
      const keys = page.map((name) => (m.get(name).expiration ? { name, expiration: m.get(name).expiration } : { name }));
      return start + 2 >= all.length ? { keys, list_complete: true } : { keys, list_complete: false, cursor: String(start + 2) };
    },
  };
}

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

test("옮기기 전에는 D1 에 없는 키를 예전 KV 에서 읽고, 옮긴 뒤에는 보지 않는다", async () => {
  const kv = fakeKV({ "aikeys:u1": "sealed", "ai:limit:u2": "8" });
  const s = new D1KV(fakeD1(), kv);
  assert.equal(await s.get("aikeys:u1"), "sealed"); // 아직 옮기기 전
  await s.put("ai:limit:u2", "3"); // 배포 뒤 새로 쓴 값
  const r = await migrateFromKV(s, kv);
  assert.equal(r.seen, 2);
  assert.equal(r.copied, 1); // ai:limit:u2 는 D1 값이 이긴다
  assert.equal(await s.get("ai:limit:u2"), "3");
  assert.equal(await s.get("aikeys:u1"), "sealed");
  assert.ok(await s.get(MIGRATED_KEY));
  await s.delete("aikeys:u1");
  assert.equal(await s.get("aikeys:u1"), null); // 옮긴 뒤에는 예전 KV 에서 되살아나지 않는다
});

test("옮기기: 만료 시각을 그대로 옮기고, 이미 만료된 키와 여러 쪽(cursor)도 처리한다", async () => {
  const now = Math.floor(Date.now() / 1000);
  const kv = fakeKV({
    a: { value: "1", expiration: now + 100 },
    b: { value: "2", expiration: now - 1 },
    c: "3",
    d: "4",
    e: "5",
  });
  const s = new D1KV(fakeD1(), kv);
  const r = await migrateFromKV(s, kv);
  assert.equal(r.seen, 5);
  assert.equal(r.copied, 4);
  const keys = (await s.list({ prefix: "" })).keys;
  assert.deepEqual(keys.filter((k) => k.name !== MIGRATED_KEY).map((k) => k.name), ["a", "c", "d", "e"]);
  assert.equal(keys.find((k) => k.name === "a").expiration, now + 100);
});
