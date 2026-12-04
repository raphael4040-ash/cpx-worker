// 2026-12-04: Gemma 가 나쁜 소식 평가에서 본문에는 A~E 판정을 적고 기록 블록에는 hpi·redflag·pmh 를 N 으로 적었다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { badNewsMarksFromText, auditEval } from "../src/evalAudit.js";

const body = `## I. 병력청취
### A. 준비와 인식 확인 (10점)
- 면담 환경: O ("조용한 방")
- 기대 확인: O ("어떻게 알고")
### B. 소식 전달 (10점)
- 예고 문장: O ("말씀드리기 어려운")
- 핵심 사실: O ("폐암")
### C. 감정 반응 (10점)
- 침묵: △ (조금 더)
- 감정 인정: O ("놀라셨")
### D. 시나리오별 핵심 내용 (12점)
- 다음 단계: O ("PET-CT")
- 지지체계: △ (부족)
## 계획과 마무리
### E. 마무리 (7점)
- 일정: O
- 상담 연계: X (없음)
## III. PPI
- 라포 형성: O
`;
const rec = (m) => ({ topic: "나쁜 소식 전하기", marks: { intro: "O", hpi: "N", ice: "O", redflag: "N", pmh: "N", safety: m, consent: "N", vitals: "N", pe1: "N", pe2: "N", rapport: "O", order: "O", empathy: "O", summary: "O", language: "O", closing: "X" } });

test("본문 A~E 판정으로 N 칸을 채운다", () => {
  const r = rec("N");
  const ch = badNewsMarksFromText(r, body);
  assert.equal(r.marks.hpi, "O");
  assert.equal(r.marks.redflag, "△");
  assert.equal(r.marks.pmh, "△");
  assert.equal(r.marks.safety, "△");
  assert.equal(r.marks.consent, "N");
  assert.equal(ch.length, 4);
});

test("모델이 이미 O/△/X 로 적은 칸은 건드리지 않고, 다른 주제는 그대로 둔다", () => {
  const r = rec("X");
  badNewsMarksFromText(r, body);
  assert.equal(r.marks.safety, "X");
  const other = { topic: "가슴통증", marks: { hpi: "N" } };
  assert.deepEqual(badNewsMarksFromText(other, body), []);
  assert.equal(other.marks.hpi, "N");
});

test("auditEval 점수에도 반영된다", () => {
  const reply = body + "\n```cpx-record\n" + JSON.stringify(rec("N")) + "\n```";
  const out = auditEval(reply, [{ role: "user", text: "평가" }]);
  assert.equal(out.record.marks.hpi, "O");
  assert.ok(out.changes.some((c) => c.key === "hpi" && c.to === "O"));
});

import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";
test("나쁜 소식 평가 프롬프트는 공통 칸 이름 대신 SPIKES 이름을 보여 준다", () => {
  const dir = new URL("../src/cases/", import.meta.url);
  const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
  const c = buildCase("12-breaking-bad-news", read("12-breaking-bad-news.json"), read("personas.json"), "bbn-lung-cancer");
  const p = buildSystemPrompt(caseToPrompt(c), { noPE: true, phase: "eval" });
  assert.match(p, /\[hpi\] A\. 준비와 인식 확인 \+ B\. 소식 전달 \(20점\)/);
  assert.match(p, /\[safety\] E\. 마무리 \(7점\)/);
  assert.match(p, /hpi=A\+B 준비/);
  assert.doesNotMatch(p, /2\. 주호소&현병력 \(20점\)/);
  const other = buildSystemPrompt(caseToPrompt(buildCase("01-chest-pain", read("01-chest-pain.json"), read("personas.json"))), { phase: "eval" });
  assert.match(other, /2\. 주호소&현병력 \(20점\)/);
});
