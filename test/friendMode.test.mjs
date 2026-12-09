// 2026-12-09: 친구 연습 채점 모드 — 사람이 읽는 환자 카드(friendCard.js)와 방 코드 지시문(friendRoutes.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { fakeD1 } from "./_fakeD1.mjs";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".json")) return nextLoad(url, { ...context, importAttributes: { type: "json" } });
    return nextLoad(url, context);
  },
});
const { prepareInterview } = await import("../src/interviewRoutes.js");
const { handleFriendStart, handleFriendDoor } = await import("../src/friendRoutes.js");
const { CASES } = await import("../src/cases/manifest.js");

const post = (body) => new Request("https://x/interview/friend/start", { method: "POST", body: JSON.stringify(body) });

test("모든 웹 면담 시나리오: 카드에 인물·진단 칸이 있고 자리표시({{ }})·작성자 메모가 남지 않는다", () => {
  let n = 0;
  for (const data of Object.values(CASES)) {
    if (!data || !data.topic || data._procedureCase) continue;
    for (const sc of data.scenarios) {
      const r = prepareInterview({ topic: data.topic, scenarioId: sc.id }, { admin: true });
      if (r.error) continue;
      const card = r.card();
      const titles = card.sections.map((s) => s.title);
      assert.equal(titles[0], "인물", `${data.topic} ${sc.id}`);
      assert.ok(titles.at(-1).startsWith("진단"), `${data.topic} ${sc.id}`);
      const text = JSON.stringify(card);
      assert.ok(!/\{\{|\}\}/.test(text), `${data.topic} ${sc.id} 자리표시`);
      assert.ok(!/undefined|\[object Object\]/.test(text), `${data.topic} ${sc.id} ${text.match(/.{40}(undefined|\[object Object\]).{20}/)?.[0]}`);
      for (const s of card.sections) for (const [k, v] of s.rows) assert.ok(k && v, `${data.topic} ${sc.id} ${s.title}`);
      if (!r.noPE) assert.ok(titles.some((t) => t.startsWith("진찰 소견")), `${data.topic} ${sc.id} 진찰`);
      n++;
    }
  }
  assert.ok(n > 250, String(n));
});

test("나쁜 소식 전하기: 상황·반응 칸이 있고 진찰 칸은 없다", () => {
  const r = prepareInterview({ topic: "나쁜 소식 전하기" });
  const titles = r.card().sections.map((s) => s.title);
  assert.ok(titles.includes("상황") && titles.includes("반응"));
  assert.ok(!titles.some((t) => t.startsWith("진찰")));
  assert.equal(r.noPE, true);
});

test("start → door: 방 코드로는 지시문만 나가고 카드·진단·주제는 나가지 않는다", async () => {
  const env = { DB: fakeD1() };
  const res = await handleFriendStart(post({ topic: "가슴통증" }), env, {});
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.match(j.code, /^\d{4}$/);
  assert.equal(j.topic, "가슴통증");
  assert.ok(j.card.sections.length > 3);
  assert.match(j.checklist, /병력청취/);
  const res2 = await handleFriendDoor(new Request("https://x", { method: "POST", body: JSON.stringify({ code: j.code }) }), env, {});
  assert.equal(res2.status, 200);
  const d = await res2.json();
  assert.deepEqual(Object.keys(d), ["door"]);
  assert.deepEqual(d.door, j.door);
  const dx = j.card.sections.at(-1).rows[0][1];
  assert.ok(!JSON.stringify(d).includes(dx));
  assert.ok(!JSON.stringify(d).includes("가슴통증"));
});

test("door: 잘못되거나 없는 코드", async () => {
  const env = { DB: fakeD1() };
  const call = (code) => handleFriendDoor(new Request("https://x", { method: "POST", body: JSON.stringify({ code }) }), env, {});
  assert.equal((await call("12a4")).status, 400);
  assert.equal((await call("0000")).status, 404);
});

test("D1 이 없으면 코드 없이 카드만 준다", async () => {
  const res = await handleFriendStart(post({}), {}, {});
  const j = await res.json();
  assert.equal(j.code, null);
  assert.ok(j.card && j.door && j.topic);
});

test("시나리오 지정은 무시한다 (관리자 점검용 값)", async () => {
  const seen = new Set();
  for (let i = 0; i < 30; i++) {
    const j = await (await handleFriendStart(post({ topic: "가슴통증", scenarioId: "chest-mi" }), {}, {})).json();
    seen.add(j.card.sections.at(-1).rows[0][1]);
  }
  assert.ok(seen.size > 1);
});
