// 2026-12-08 밤 AI 면담 점검에서 나온 진찰 단계 문제.
// - 허락을 구하는 말("…만져볼 텐데 괜찮으실까요? 불편하면 말씀해 주세요.")에 진찰 전 소견이 나갔다.
// - "양쪽 팔 혈압"이 카드의 "양팔 혈압"에 안 맞아 모델이 양팔 값을 지어내며 좌우를 뒤집었다.
// - "양쪽 손목 맥박을 동시에 만져"가 활력징후 숫자로 읽혀 말초 맥박 소견이 빠졌다.
// - 진찰 뒤 설명·교육·인사에 "(…: 특이소견 없음)"이 붙었다(peTurnNote), 설명 속 소견 이름에 소견이 다시 나갔다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";
import { peLocalReply, peTurnNote, isVitalsAsk, CONSENT_NOTE } from "../src/peMatch.js";
import { isClosingTurn, isPeActionTurn } from "../src/aiLimits.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const personas = read("personas.json");
const caseOf = (file, id) => caseToPrompt(buildCase(file, read(`${file}.json`), personas, id));
const peOf = (file, id) => caseOf(file, id).pe;

test("허락을 구하는 말에는 소견을 내지 않고, 모델에도 소견 없이 답하라고 한다", () => {
  const pe = peOf("21-abdominal-pain", "abd-ureter-stone");
  const t = "이제 진찰을 하겠습니다. 배와 옆구리를 보고 만져볼 텐데 괜찮으실까요? 불편하면 말씀해 주세요.";
  assert.equal(peLocalReply(t, pe), null);
  assert.equal(peTurnNote(t, pe), CONSENT_NOTE);
  assert.equal(peTurnNote("진찰하겠습니다. 손과 눈, 입안, 가슴을 보고 심장 소리를 들어볼게요. 괜찮으시죠?", pe), CONSENT_NOTE);
  // 서술 괄호를 강제로 다시 받지 않는다 (환자가 "네, 괜찮아요"로 답해도 된다)
  assert.equal(isPeActionTurn(t), false);
  assert.equal(isPeActionTurn("배를 눌러 보겠습니다. 아프시면 말씀해 주세요."), true);
  // 진찰 동작 뒤의 "아프면 말씀하세요"는 허락이 아니다 — 소견을 낸다
  assert.match(peLocalReply("등 쪽 늑골척추각을 양쪽 두드려 보겠습니다.", pe), /늑골척추각 압통/);
});

test("양쪽 팔 혈압은 카드의 양팔 혈압 칸으로, 차이 숫자를 채워 답한다", () => {
  const kase = caseOf("01-chest-pain", "chest-dissection");
  const pe = kase.pe;
  for (const t of ["양쪽 팔 혈압을 재서 비교하겠습니다.", "두 팔 혈압 재 보겠습니다.", "양팔 혈압 측정하겠습니다."]) {
    assert.match(peLocalReply(t, pe), new RegExp(`^\\(양팔 혈압: 우측 수축기 혈압이 좌측보다 뚜렷하게 낮다\\(차이 ${pe.vitals.armDiff} mmHg\\)\\)$`), t);
  }
  // 모델에 주는 진찰 지시문에도 차이 숫자가 들어 있다 (비워 두면 모델이 값을 지어냈다)
  const prompt = buildSystemPrompt(kase, { noPE: false, procedure: false, phase: "pe" });
  assert.match(prompt, new RegExp(`양팔 혈압: [^\\n]*차이 ${pe.vitals.armDiff} mmHg`));
  assert.doesNotMatch(prompt, /차이는 활력징후의/);
});

test("손목 맥박을 양쪽으로 짚으면 말초 맥박 소견, 그냥 맥박을 재면 활력징후", () => {
  const pe = peOf("01-chest-pain", "chest-dissection");
  assert.match(peLocalReply("양쪽 손목 맥박을 동시에 만져 보겠습니다.", pe), /^\(말초 맥박: 우측 요골동맥이 좌측보다 약하게 만져짐\)$/);
  assert.match(peLocalReply("요골동맥 맥박 양쪽 비교하겠습니다.", pe), /^\(말초 맥박:/);
  assert.match(peLocalReply("맥박 재겠습니다.", pe), /^\(혈압 \d+\/\d+ mmHg, 맥박/);
  assert.match(peLocalReply("활력징후 측정하겠습니다.", pe), /^\(혈압 \d+/);
  assert.equal(isVitalsAsk("양쪽 손목 맥박을 동시에 만져 보겠습니다."), false);
});

test("진찰 뒤 설명·교육에는 소견을 내지 않고 진찰 안내도 붙이지 않는다", () => {
  const pe = peOf("01-chest-pain", "chest-dissection");
  const explain = "지금 증상과 진찰을 보면, 찢어지는 통증이고 양팔 혈압 차이가 있어서 대동맥박리가 가장 의심됩니다.";
  assert.equal(peLocalReply(explain, pe), null);
  assert.equal(peTurnNote(explain, pe), "");
  const edu = "매우 위험할 수 있는 상태라 지금 바로 응급 치료를 시작하고, 흉부외과 선생님께 연락해서 응급 수술이 필요할 수 있습니다. 집에 가시면 안 되고 입원하셔야 합니다.";
  assert.equal(peTurnNote(edu, pe), "");
  assert.equal(peTurnNote("네, 검사 진행하겠습니다. 수고하셨습니다.", pe), "");
  // 여러 진찰을 묶어 말하면 지금처럼 안내를 붙인다
  assert.match(peTurnNote("심장 청진하고, 폐 청진하겠습니다.", pe), /학생이 이번에 말한 진찰: 「심장 청진하고」 「폐 청진하겠습니다」/);
});

test("청소년 면담의 끝인사도 인사로 받는다", () => {
  const m = (t) => [{ role: "user", text: "진찰" }, { role: "assistant", text: "(진찰을 시작합니다.)" }, { role: "user", text: t }];
  assert.equal(isClosingTurn(m("오늘 와 줘서 고마워요. 수고했어요.")), true);
  assert.equal(isClosingTurn(m("와 주셔서 감사합니다.")), true);
  assert.equal(isClosingTurn(m("수고 많으셨습니다.")), true);
  assert.equal(isClosingTurn(m("배를 눌러 보겠습니다.")), false);
});

test("의식장애 GCS 점수가 서술과 맞는다 (부르면 눈 뜸=눈 3, 웅얼거림=언어 2)", () => {
  const raw = readFileSync(new URL("36-altered-consciousness.json", dir), "utf8");
  assert.doesNotMatch(raw, /큰 소리로 부르면 잠깐 눈을 뜨고 웅얼거리다 곧 감는다\. GCS 눈 2점, 언어 3점/);
  assert.match(raw, /큰 소리로 부르면 잠깐 눈을 뜨고 웅얼거리다 곧 감는다\. GCS 눈 3점, 언어 2점, 운동 5점으로 10점/);
});

test("평가 보정: 지시문의 이상 활력징후를 대화에서 다루지 않으면 활력징후 칸을 △ 로 (2026-12-09)", async () => {
  const { auditEval } = await import("../src/evalAudit.js");
  const marks = { intro: "O", hpi: "O", ice: "O", redflag: "O", pmh: "O", safety: "O", consent: "O", vitals: "O", pe1: "O", pe2: "O", rapport: "O", order: "O", empathy: "O", summary: "O", language: "O", closing: "O" };
  const reply = "채점\n```cpx-record\n" + JSON.stringify({ topic: "가슴통증", marks }) + "\n```";
  const msgs = [{ role: "user", text: "안녕하세요, 의사 김민수입니다." }, { role: "assistant", text: "네." }, { role: "user", text: "진찰" }, { role: "assistant", text: "(진찰을 시작합니다.)" }, { role: "user", text: "심장 청진하겠습니다." }, { role: "assistant", text: "(심음 청진: 정상)" }, { role: "user", text: "평가" }];
  const out = auditEval(reply, msgs, { vitals: { sbp: 194, dbp: 96, hr: 102, rr: 18, temp: 36.7, spo2: 97 }, age: 68 });
  assert.equal(out.record.marks.vitals, "△");
  assert.equal(auditEval(reply, msgs, {}).record.marks.vitals, "O");
});

test("인물 지병이 카드 병력과 같은 병이면 인물 약을 덧붙이지 않는다 (대동맥박리 + 고혈압)", async () => {
  const { sameDiseaseAsCard } = await import("../src/sampleCase.js");
  for (let i = 0; i < 20; i++) {
    const c = caseOf("01-chest-pain", "chest-dissection");
    assert.doesNotMatch(c.person.medsResolved, /암로디핀/, c.person.medsResolved);
    assert.match(c.person.medsResolved, /혈압약을 불규칙하게/);
  }
  assert.equal(sameDiseaseAsCard({ id: "htn", label: "고혈압" }, "고혈압 진단 10년, 조절 잘 안 됨"), true);
  assert.equal(sameDiseaseAsCard({ id: "dm", label: "당뇨병" }, "당뇨 5년. 수술력 없음"), true);
  assert.equal(sameDiseaseAsCard({ id: "htn", label: "고혈압" }, "고혈압·당뇨 없음"), false);
  assert.equal(sameDiseaseAsCard({ id: "dm", label: "당뇨병" }, "어릴 때 심장 판막 이상을 들은 적 있음"), false);
});
