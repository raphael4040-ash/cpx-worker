import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { compactChecklist } from "../src/checklistText.js";
import { TOPIC_CHECKLISTS } from "../src/cases/checklists.js";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";

const refs = new URL("../refs/checklists/", import.meta.url);
const cases = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, cases), "utf8"));

test("묶어 둔 주제별 채점표가 refs/checklists 원본과 같다 — 다르면 npm run manifest", () => {
  for (const f of readdirSync(refs).filter((x) => x.endsWith(".md"))) {
    const key = f.replace(/\.md$/, "");
    if (!TOPIC_CHECKLISTS[key]) continue; // 카드가 없는 채점표(술기 등)
    assert.equal(TOPIC_CHECKLISTS[key], compactChecklist(readFileSync(new URL(f, refs), "utf8")), key);
  }
});

test("주제 기준은 평가 프롬프트에만 들어간다", () => {
  const r = caseToPrompt(buildCase("01-chest-pain", read("01-chest-pain.json"), read("personas.json")));
  const ev = buildSystemPrompt(r, { phase: "eval" });
  assert.match(ev, /=== 이 주제의 세부 기준 ===/);
  assert.match(ev, /CT 폐동맥 조영술/);
  assert.match(ev, /fatal 을 true/);
  for (const ph of ["history", "pe"]) assert.doesNotMatch(buildSystemPrompt(r, { phase: ph }), /이 주제의 세부 기준/, ph);
});

test("Safety Netting 판정에 주제 기준의 필수 검사(④)를 보라는 규칙이 있다", () => {
  const r = caseToPrompt(buildCase("01-chest-pain", read("01-chest-pain.json"), read("personas.json")));
  assert.match(buildSystemPrompt(r, { phase: "eval" }), /④ 검사 계획/);
  assert.match(buildSystemPrompt(r, { phase: "eval" }), /missedRequired 에 적는다/);
});

test("간추린 채점표에 채점자용 안내문·체크박스·내부 파일 이름이 남지 않는다", () => {
  for (const [k, t] of Object.entries(TOPIC_CHECKLISTS)) {
    assert.doesNotMatch(t, /- \[ \]|SKILL\.md|checklist\.md/, k);
    assert.ok(t.length < 2500, `${k} ${t.length}`);
  }
});

test("평가 기록 블록에 미흡 사유(fatalReason) 칸이 있다", () => {
  const r = caseToPrompt(buildCase("37-dyslipidemia", read("37-dyslipidemia.json"), read("personas.json")));
  const ev = buildSystemPrompt(r, { phase: "eval" });
  assert.match(ev, /"fatalReason":""/);
  assert.match(ev, /스타틴 중단을 그대로 두고/);
});
