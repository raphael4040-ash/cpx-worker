// 2026-12-09 3차 점검: "…괜찮으실까요? 양쪽 팔 혈압, … 보겠습니다."처럼 허락 뒤에 같은 말로 진찰을 이어 하면
// 환자가 "네"만 하고 소견을 주지 않았다. 허락이 맨 끝에 오는 말은 지금처럼 허락만 답한다(2026-12-08 결정).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { peLocalReply, peTurnNote, examAfterConsent, CONSENT_NOTE, CONSENT_THEN_EXAM_NOTE } from "../src/peMatch.js";
import { isPeActionTurn } from "../src/aiLimits.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const personas = read("personas.json");
const peOf = (file, id) => caseToPrompt(buildCase(file, read(`${file}.json`), personas, id)).pe;

test("허락 뒤에 이어 한 진찰은 진찰로 본다", () => {
  const t = "가슴 진찰을 하겠습니다. 괜찮으실까요? 양쪽 팔 혈압, 목 정맥, 심장과 폐 청진, 가슴 눌러 압통, 다리 부종을 보겠습니다.";
  assert.match(examAfterConsent(t), /^양쪽 팔 혈압/);
  assert.equal(isPeActionTurn(t), true);
  const pe = peOf("01-chest-pain", "chest-dissection");
  const local = peLocalReply(t, pe);
  const note = peTurnNote(t, pe);
  // 서버가 소견을 확실히 맞추면 바로 내고, 아니면 모델에 "허락하고 이어서 소견을 쓰라"고 한다.
  assert.ok(local ? /양팔 혈압|혈압/.test(local) : note.startsWith(CONSENT_THEN_EXAM_NOTE), local || note);
  assert.notEqual(note, CONSENT_NOTE);
});

test("어지럼: 허락 뒤 신경 진찰 목록도 진찰로 본다", () => {
  const t = "신경학적 진찰을 하겠습니다. 괜찮으실까요? 안진, 머리 충동 검사, 소뇌 기능, 롬버그 검사를 하겠습니다.";
  assert.ok(examAfterConsent(t));
  const pe = peOf("31-dizziness", "diz-orthostatic");
  assert.notEqual(peTurnNote(t, pe), CONSENT_NOTE);
});

test("허락이 끝에 오거나 뒤에 진찰이 없으면 지금처럼 허락만", () => {
  for (const t of [
    "심장 소리를 들어볼게요. 괜찮으시죠?",
    "이제 진찰을 하겠습니다. 배와 옆구리를 보고 만져볼 텐데 괜찮으실까요? 불편하면 말씀해 주세요.",
    "배를 눌러 봐도 될까요?",
    "진찰해도 될까요? 진찰 결과 담석이 의심되어 검사가 필요합니다.",
  ]) {
    assert.equal(examAfterConsent(t), "", t);
    assert.equal(isPeActionTurn(t), false, t);
  }
  const pe = peOf("21-abdominal-pain", "abd-ureter-stone");
  assert.equal(peLocalReply("배를 눌러 봐도 될까요?", pe), null);
});

test("진찰 여러 개 중 일부만 맞으면 맞은 하나만 답하지 않고 모델에 목록을 넘긴다", () => {
  const pe = peOf("31-dizziness", "diz-orthostatic");
  const t = "안진, 머리 충동 검사, 소뇌 기능, 롬버그 검사를 하겠습니다.";
  assert.equal(peLocalReply(t, pe), null);
  assert.match(peTurnNote(t, pe), /「안진」[\s\S]*「롬버그 검사/);
});
