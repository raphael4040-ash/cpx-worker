// 2026-12-08: 면담 화면 지시문(doorNote.js) — 실제 CPX 처럼 진료실에서 보는 환자 정보. 진단은 담지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".json")) return nextLoad(url, { ...context, importAttributes: { type: "json" } });
    return nextLoad(url, context);
  },
});
const { prepareInterview } = await import("../src/interviewRoutes.js");
const { CASES } = await import("../src/cases/manifest.js");

const webTopics = Object.values(CASES)
  .filter((d) => d && d.topic && !d._procedureCase)
  .map((d) => d.topic);

test("모든 웹 면담 주제의 모든 시나리오: 이름·나이·성별이 있고 주제·진단·자리표시·과제가 새지 않는다", () => {
  assert.ok(webTopics.length >= 50);
  for (const topic of webTopics) {
    const data = Object.values(CASES).find((d) => d.topic === topic);
    for (const sc of data.scenarios) {
      const r = prepareInterview({ topic, scenarioId: sc.id }, { admin: true });
      assert.ok(!r.error, `${topic} ${sc.id}`);
      const d = r.door;
      assert.ok(d.name && d.age > 0 && /^(남|여)$/.test(d.sex), `${topic} ${sc.id} ${JSON.stringify(d)}`);
      // 주호소는 학생이 물어서 알아낸다 — 내원 사유·첫마디·과제를 싣지 않는다(2026-12-08 사용자 결정).
      for (const k of ["reason", "reasonQuote", "task"]) assert.equal(d[k], undefined, `${topic} ${sc.id} ${k}`);
      const text = JSON.stringify(d);
      if (topic !== "나쁜 소식 전하기") assert.ok(!text.includes(topic), `${topic} ${sc.id} 주제 노출 ${text}`);
      assert.doesNotMatch(text, /\{\{|undefined|null/, `${topic} ${sc.id} ${text}`);
      if (topic !== "나쁜 소식 전하기") assert.ok(!text.includes(sc.dx), `${topic} ${sc.id} 진단 노출`);
    }
  }
});

test("진찰 있는 주제는 활력징후 네 가지 숫자, 나쁜 소식은 활력징후 없이 경과·전할 소식", () => {
  const ab = prepareInterview({ topic: "복통" }).door;
  for (const k of ["sbp", "dbp", "hr", "rr", "temp"]) assert.equal(typeof ab.vitals[k], "number", k);
  // 산소포화도는 시나리오에 있으면 싣는다(평가 보정이 보는 값과 학생이 보는 값을 맞춤)
  for (let i = 0; i < 20; i++) {
    const v = prepareInterview({ topic: "호흡곤란" }).door.vitals;
    if ("spo2" in v) assert.ok(v.spo2 >= 70 && v.spo2 <= 100, JSON.stringify(v));
  }
  const bn = prepareInterview({ topic: "나쁜 소식 전하기" }).door;
  assert.equal(bn.vitals, undefined);
  assert.ok(bn.background && bn.news, JSON.stringify(bn));
});

test("보호자가 대신 답하는 주제는 동반 보호자 관계를 알려 준다", () => {
  const d = prepareInterview({ topic: "성장 지연" }).door;
  assert.equal(d.companion.relation, "어머니");
  assert.equal(typeof d.companion.answersForPatient, "boolean");
  const m = prepareInterview({ topic: "의식장애" }).door;
  assert.ok(m.companion && m.companion.answersForPatient);
});

test("나쁜 소식: 결과를 듣는 사람이 가족이면 visitor 표시", () => {
  const fam = prepareInterview({ topic: "나쁜 소식 전하기", scenarioId: "bbn-postop-complication" }, { admin: true }).door;
  assert.equal(fam.visitor, true);
  const self = prepareInterview({ topic: "나쁜 소식 전하기", scenarioId: "bbn-lung-cancer" }, { admin: true }).door;
  assert.equal(self.visitor, undefined);
});
