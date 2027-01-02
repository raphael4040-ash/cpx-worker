// 2027-01-02 채점 비교 — 평가 지시문이 보정 규칙(src/shared/scoring.js)과 같은 기준을 말하는지
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";

const read = (f) => JSON.parse(readFileSync(new URL("../src/cases/" + f, import.meta.url), "utf8"));
const evalPrompt = (key) => buildSystemPrompt(caseToPrompt(buildCase(key, read(key + ".json"), read("personas.json"))), { phase: "eval" });

test("평가 지시문: ICE 는 하나만 물으면 X, 성폭력은 두 가지만 센다", () => {
  const belly = evalPrompt("21-abdominal-pain");
  assert.match(belly, /둘이면 △, 하나뿐이거나 없으면 X/);
  assert.match(belly, /시진이나 타진만 빠졌으면 X 가 아니라 △/);
  const sv = evalPrompt("02-2-sexual-violence");
  assert.match(sv, /둘 다 물었으면 O, 하나면 △/);
  assert.doesNotMatch(sv, /하나뿐이거나/);
});
