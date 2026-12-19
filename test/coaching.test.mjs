// 평가문 "임상추론 코칭"(2026-12-09) — 평가 단계 프롬프트에만 들어가고, 사이트(docs/coaching.js)가 찾는 제목·칸 이름을 그대로 쓴다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt, COACHING_LABELS } from "../src/interviewPrompt.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const chest = () => caseToPrompt(buildCase("01-chest-pain", read("01-chest-pain.json"), read("personas.json")));

test("평가 프롬프트에 임상추론 코칭 제목과 다섯 칸(감별진단·검사·처치·설명·놓친 단서·다음엔)이 기록 블록 앞에 있다", () => {
  for (const phase of ["eval", "all"]) {
    const p = buildSystemPrompt(chest(), { phase });
    const at = p.indexOf("   임상추론 코칭\n");
    assert.ok(at > 0, phase);
    for (const l of COACHING_LABELS) assert.ok(p.indexOf(`   ${l}: `, at) > at, `${phase} ${l}`);
    assert.ok(p.indexOf("```cpx-record") > at, "기록 블록은 코칭 뒤");
    assert.match(p, /이 5가지만 낸다/);
    assert.match(p, /코칭 내용으로 마크를 바꾸지 않는다/);
  }
});

test("문진·진찰 단계 프롬프트에는 코칭 지시가 없다", () => {
  for (const phase of ["history", "pe"]) assert.doesNotMatch(buildSystemPrompt(chest(), { phase }), /임상추론 코칭/, phase);
});

test("나쁜 소식·술기는 세 칸을 그 주제에 맞게 읽으라고 한다", () => {
  const news = buildSystemPrompt(caseToPrompt(buildCase("12-breaking-bad-news", read("12-breaking-bad-news.json"), read("personas.json"), "bbn-lung-cancer")), { noPE: true, phase: "eval" });
  assert.match(news, /나쁜 소식 전하기\)는 감별진단 칸에 전해야 했던 진단/);
  const proc = buildSystemPrompt(chest(), { procedure: true, phase: "eval" });
  assert.match(proc, /술기라 감별진단 칸에 시술 전에 확인할 적응증·금기/);
});

test("코칭은 학생 말을 인용할 수 있을 때만 감별을 칭찬하고, 추정 진단을 말했는지 본다 (2026-12-11)", () => {
  const p = buildSystemPrompt(chest(), { phase: "eval" });
  assert.match(p, /따옴표로 인용할 수 있어야 한다/);
  assert.match(p, /인용할 말이 없으면 칭찬하지 말고/);
  assert.match(p, /추정 진단\)을 환자에게 말했는지/);
  assert.match(p, /환자가 먼저 말한 단서나 진찰 소견은 학생이 "확인했다"가 아니라/);
});

test("학생이 말하지 않은 병을 학생이 의심했다고 쓰지 않게 단서를 주어로 쓰라고 한다 (2026-12-11 밤)", () => {
  for (const phase of ["eval", "all"]) {
    const p = buildSystemPrompt(chest(), { phase });
    assert.match(p, /"의심했다·생각했다·고려했다"고 쓰는 것도 같다/, phase);
    assert.match(p, /학생을 주어로 쓰지 말고 단서를 주어로 쓴다/, phase);
    assert.match(p, /충수염을 의심했으나"\(X\) → "오른쪽 아랫배 통증과 반발통은 충수염을 가리킨다"\(O\)/, phase);
  }
  for (const phase of ["history", "pe"]) assert.doesNotMatch(buildSystemPrompt(chest(), { phase }), /단서를 주어로/, phase);
});

test("코칭 마지막 '다음엔' 칸은 다음 면담에서 말할 문장 하나와 이유를 쓰게 한다 (2026-12-14)", () => {
  const p = buildSystemPrompt(chest(), { phase: "eval" });
  assert.match(p, /다음엔: 위 네 칸에서 가장 중요한 하나를 골라, 다음 면담에서 학생이 그대로 말할 문장 하나를 따옴표로/);
  assert.match(p, /개선점에 이미 쓴 문장을 되풀이하지 않는다/);
});

test("'놓친 단서' 칸은 환자가 꺼낸 말을 그대로 인용하고, 없으면 '없음'으로 쓰게 한다 (2026-12-19)", () => {
  for (const phase of ["eval", "all"]) {
    const p = buildSystemPrompt(chest(), { phase });
    assert.match(p, /놓친 단서: 환자가 먼저 꺼냈는데 학생이 이어 묻지 않고 넘어간 말 하나를/, phase);
    assert.match(p, /한 글자도 바꾸지 않고 쓴다/, phase);
    assert.match(p, /"없음 — 환자가 꺼낸 말을 잘 이어 물었다"/, phase);
    assert.ok(p.indexOf("   놓친 단서: ") < p.indexOf("   다음엔: "), phase);
  }
  for (const phase of ["history", "pe"]) assert.doesNotMatch(buildSystemPrompt(chest(), { phase }), /놓친 단서/, phase);
});
