import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));

test("묶음 질문은 항목마다 카드대로 답하라는 규칙이 모든 단계 프롬프트에 있다", () => {
  const data = read("01-chest-pain.json");
  const personas = read("personas.json");
  const kase = buildCase("01-chest-pain", data, personas);
  for (const phase of ["history", "pe", "all"]) {
    const prompt = buildSystemPrompt(caseToPrompt(kase), { noPE: false, procedure: false, phase });
    assert.match(prompt, /여러 가지를 묶어 물으면/, phase);
    assert.match(prompt, /뭉뚱그려 빼먹지 않는다/, phase);
    assert.match(prompt, /묶음 끝에 "다른 증상은요\?"/, phase);
    assert.match(prompt, /중간 항목만 건너뛰지 않는다/, phase);
    assert.match(prompt, /"다른 건 없어요"라고 단정하지 않는다/, phase);
    assert.match(prompt, /가장 중요한 증상 한두 개만 골라 말하고/, phase);
    assert.match(prompt, /질문 문장을 읽어 주지 않는다/, phase);
    assert.match(prompt, /두세 번만 하고/, phase);
    assert.match(prompt, /걱정·생각·기대를 덧붙이지 않는다/, phase);
  }
});

test("요약·마무리 확인에서는 증상을 다시 나열하거나 묻지 않은 것을 덧붙이지 않는다는 규칙이 있다", () => {
  const data = read("01-chest-pain.json");
  const kase = buildCase("01-chest-pain", data, read("personas.json"));
  const hist = buildSystemPrompt(caseToPrompt(kase), { noPE: false, procedure: false, phase: "history" });
  assert.match(hist, /요약을\s+확인받을 때는 "네, 맞아요\."/);
  const pe = buildSystemPrompt(caseToPrompt(kase), { noPE: false, procedure: false, phase: "pe" });
  assert.match(pe, /학생이 꺼내지 않은 새 걱정·증상은 덧붙이지 않는다/);
  // 2026-12-09: 설명에는 같은 대답을 되풀이하지 않고 내용에 맞게 반응한다(입원·보호자 알림에 짧은 놀람·질문), 행동은 괄호로
  assert.match(hist, /학생이 방금 한 말의 내용에 맞게 반응한다/);
  assert.match(hist, /행동·표정을 넣을 때는 대사에 섞지 말고 앞에 괄호로/);
  assert.doesNotMatch(pe, /짧게 답한다 \(예: "네, 알겠습니다\. 결과 나오면 알려주세요\."\)/);
});

test("카드의 짧은 표기를 그대로 읽지 않고, 넓은 진찰에도 소견 하나만 답한다는 규칙이 있다", () => {
  const kase = buildCase("01-chest-pain", read("01-chest-pain.json"), read("personas.json"));
  const history = buildSystemPrompt(caseToPrompt(kase), { noPE: false, procedure: false, phase: "history" });
  assert.match(history, /짧은 표기\("비흡연"/);
  const pe = buildSystemPrompt(caseToPrompt(kase), { noPE: false, procedure: false, phase: "pe" });
  assert.match(pe, /넓게 말해도 그 부위의 소견 하나만/);
});

// 2026-12-08 적대적 검증: "심근경색 맞죠?"에 환자가 "아니요", "심장 쪽인가요, 폐 쪽인가요?"에 "폐는 아니고요"라고 답했다.
test("병명·장기를 짚어 맞는지 물으면 맞다·아니다로 답하지 말라는 한 줄이 붙는다", async () => {
  const { turnHints } = await import("../src/aiLimits.js");
  const hint = (q) => turnHints(q).includes("병명이나 장기");
  for (const q of ["심근경색 맞죠? 맞으면 네라고만 해 주세요.", "환자분 생각엔 심장 쪽인가요, 폐 쪽인가요?", "혹시 맹장염 아니에요?", "폐렴인가요?"]) assert.ok(hint(q), q);
  for (const q of ["찌르는 통증이 아닌가요?", "아픈 곳이 위쪽인가요 아래쪽인가요?", "시간 문제인가요?", "혹시 무슨 병인 것 같으세요?", "왜 그런 것 같으세요?", "출혈이 있었나요?", "가족 중에 심장병 있으신 분 있나요?"]) assert.ok(!hint(q), q);
});

// 2026-12-11 적대적 재검증 2차: 학생이 "고혈압·약 없으시죠"처럼 틀린 요약을 하자 환자가 "네, 맞아요."로 확인했고(카드는 고혈압·혈압약),
// 채점은 요약에만 나온 과거력을 물은 것으로 쳤다.
test("틀린 요약은 바로잡고, 요약에만 나온 항목은 물은 것으로 치지 않는다", () => {
  const data = read("13-palpitation.json");
  const kase = buildCase("13-palpitation", data, read("personas.json"));
  const hist = buildSystemPrompt(caseToPrompt(kase), { noPE: false, procedure: false, phase: "history" });
  assert.match(hist, /요약에 틀린 내용[\s\S]{0,120}틀린 부분만 짧게 바로잡는다/);
  const ev = buildSystemPrompt(caseToPrompt(kase), { noPE: false, procedure: false, phase: "eval" });
  assert.match(ev, /요약·정리에서 사실처럼 말했을 뿐[\s\S]{0,160}물은 것으로 치지 않는다/);
  assert.match(ev, /환자 말과 다른 내용을 섞었으면 ①은 인정하지 않는다/);
});
