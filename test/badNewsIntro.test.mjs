// 2026-12-07: 나쁜 소식 전하기(12) 도입 칸이 후했다. 공통 환자 확인 표현("관계"·"본인"·"맞으시죠")이
// SPIKES 준비 단계의 동석자·관계 질문에도 걸려, 성함·생년월일 확인 없이 도입 O 가 남을 수 있었다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { auditMarks } from "../src/shared/scoring.js";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";

const KEYS = ["intro", "hpi", "ice", "redflag", "pmh", "safety", "consent", "vitals", "pe1", "pe2", "rapport", "order", "empathy", "summary", "language", "closing"];
const rec = (topic = "나쁜 소식 전하기") => ({ topic, marks: Object.fromEntries(KEYS.map((k) => [k, "O"])) });
const run = (said, topic) => {
  const r = rec(topic);
  const history = said.flatMap((q) => [{ role: "user", text: q }, { role: "assistant", text: "네." }]);
  const changes = auditMarks(r, history, {});
  return { mark: r.marks.intro, change: changes.find((c) => c.key === "intro") };
};

const OPEN = "안녕하세요, 저는 오늘 검사 결과를 설명드릴 의사 김민수입니다. 오늘 어떻게 오셨어요?";

test("동석자 관계·본인 의사·'맞으시죠'는 나쁜 소식의 환자 확인이 아니다 — 도입 O 를 △ 로", () => {
  const out = run([
    OPEN,
    "같이 오신 분은 어떤 관계세요? 본인이 직접 들으시겠어요?",
    "검사 결과 들으러 오신 거 맞으시죠?",
    "지금까지 검사에 대해 어떻게 알고 계세요?",
    "말씀드리기 어려운 결과입니다. 폐암으로 확인되었습니다.",
  ]);
  assert.equal(out.mark, "△");
  assert.match(out.change.reason, /소식 전 환자 확인/);
});

test("소식 전에 성함·생년월일이나 '○○ 님 맞으시죠?'로 확인하면 도입 O 를 그대로 둔다", () => {
  for (const id of ["성함과 생년월일 말씀해 주시겠어요?", "박영수 님 맞으시죠?", "환자분 본인 맞으세요?", "환자분과 어떤 관계세요?"]) {
    const out = run([OPEN, id, "지금까지 어떻게 알고 계세요?"]);
    assert.equal(out.mark, "O", id);
  }
});

test("자기소개의 '제 이름은'은 환자 확인으로 세지 않는다", () => {
  const out = run(["안녕하세요, 제 이름은 김민수입니다. 오늘 어떻게 오셨어요?", "편하게 앉으셨어요?", "어떻게 알고 계세요?"]);
  assert.equal(out.mark, "△");
});

test("소식을 전한 뒤에야 확인하면 늦다 — 첫 네 마디 안에서만 센다", () => {
  const out = run([OPEN, "편하게 앉으셨어요?", "어떻게 알고 계세요?", "폐암으로 확인되었습니다.", "아, 성함이 어떻게 되시죠?"]);
  assert.equal(out.mark, "△");
});

test("다른 주제의 도입 판정은 그대로다", () => {
  const out = run(["안녕하세요, 저는 의사 김민수입니다. 같이 오신 분은 어떤 관계세요?", "어디가 불편해서 오셨어요?"], "가슴통증");
  assert.equal(out.mark, "O");
});

test("나쁜 소식 평가 프롬프트의 도입 줄은 소식 전 환자 확인을 요구한다", () => {
  const dir = new URL("../src/cases/", import.meta.url);
  const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
  const c = buildCase("12-breaking-bad-news", read("12-breaking-bad-news.json"), read("personas.json"), "bbn-lung-cancer");
  const p = buildSystemPrompt(caseToPrompt(c), { noPE: true, phase: "eval" });
  assert.match(p, /1\. 도입 \(5점\): 자기소개\(2\) \/ 소식 전 환자 확인/);
  assert.match(p, /동석자와의 관계·면담 환경 확인은 A 이지 환자 확인이 아니다/);
  const other = buildSystemPrompt(caseToPrompt(buildCase("01-chest-pain", read("01-chest-pain.json"), read("personas.json"))), { phase: "eval" });
  assert.match(other, /1\. 도입 \(5점\): 자기소개·신분확인\(2\) \/ 환자 확인\(1\)/);
});
