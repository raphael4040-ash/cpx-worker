// 카운터 올리기(D1 incr)와 면담별 사용량 쓰기 시점.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addCounter, shouldFlushUsage, USAGE_FLUSH_TURNS } from "../src/kvBatch.js";
import { D1KV } from "../src/d1kv.js";
import { fakeD1 } from "./_fakeD1.mjs";

test("addCounter: 바로 더하고 새 값을 돌려주며, 0 이면 아무것도 쓰지 않는다", async () => {
  const s = new D1KV(fakeD1());
  assert.equal(await addCounter(s, "g", 3), 3);
  assert.equal(await addCounter(s, "g", 2), 5);
  assert.equal(await addCounter(s, "g", 0), null);
  assert.equal(await s.get("g"), "5");
  assert.equal(await addCounter(s, "z", 0), null);
  assert.equal(await s.get("z"), null);
});

test("shouldFlushUsage: 첫 턴·평가·몇 턴마다만", () => {
  assert.equal(shouldFlushUsage({ modelTurns: 1, localTurns: 0 }, "history"), true);
  assert.equal(shouldFlushUsage({ modelTurns: 1, localTurns: 1 }, "history"), false);
  assert.equal(shouldFlushUsage({ modelTurns: 3, localTurns: 0 }, "eval"), true);
  assert.equal(shouldFlushUsage({ modelTurns: USAGE_FLUSH_TURNS, localTurns: 0 }, "pe"), true);
});
