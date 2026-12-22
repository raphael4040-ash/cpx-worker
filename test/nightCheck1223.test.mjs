// 2026-12-23 밤 실제 AI 면담에서 찾은 것 — "진찰" 단추 없는 진찰, 설명에 "모르겠어요", 약·알레르기 묶음, 학생 말을 소견 괄호로 옮긴 답.
import test from "node:test";
import assert from "node:assert/strict";
import { dropStudentEcho, isPeActionTurn, phaseFor, promptPhaseFor } from "../src/aiLimits.js";
import { dxTerms, guardReply } from "../src/dxGuard.js";
import { historyReply } from "../src/historyMatch.js";
import { isAdviceTurn, isResultTurn, peLocalReply, peTurnNote } from "../src/peMatch.js";

const u = (text) => ({ role: "user", text });

test("\"진찰\" 단추 없이 손 진찰을 말하면 진찰 단계로 본다", () => {
  assert.equal(phaseFor([u("어디가 아프세요?"), u("가슴에 청진기 댈게요")]), "pe");
  assert.equal(phaseFor([u("배 좀 눌러볼게요"), u("감사합니다")]), "pe");
  assert.equal(phaseFor([u("진찰")]), "pe");
  assert.equal(phaseFor([u("배 아프세요?"), u("배가 어떻게 아프신지 여쭤볼게요")]), "history");
  assert.equal(phaseFor([u("배 좀 만져봐도 될까요?")]), "history");
});

test("의심 진단을 설명하는 말에 환자가 반응한 답은 그대로 둔다", () => {
  const tb = dxTerms("폐결핵", "문진 지시문");
  const say = "지금 증상이랑 진찰로 봐서는 폐결핵이 제일 의심돼요. 폐암 가능성도 있어서 확인이 필요하고요.";
  assert.equal(guardReply("네, 알겠습니다.", tb, say, { phase: "history" }).hit, null);
  assert.equal(guardReply("폐결핵이요? 많이 안 좋은 병인가요?", tb, say, { phase: "history" }).hit, null);
  // 확인을 시키는 말은 지금처럼 막는다
  assert.ok(guardReply("네, 맞아요.", tb, "폐결핵이 의심되는데 맞나요?", { phase: "history" }).hit);
});

test("약과 알레르기를 함께 물으면 알레르기만 답하지 않는다", () => {
  const face = { name: "황금자", age: 58, job: "주부", smoke: "never", alcohol: "social", allergyNone: true };
  assert.ok(historyReply("알레르기 있어요?", face));
  assert.ok(historyReply("약 알레르기 있으세요?", face));
  for (const q of ["지금 드시고 있는 약이나 약 알러지 있으세요?", "드시는 거랑 알러지는요?", "먹고 계신 약하고 알레르기요"]) assert.equal(historyReply(q, face), null, q);
});

test("눌러 보면서 뗄 때도 아픈지 보면 촉진과 반발통을 함께 답한다", () => {
  const pe = { findings: { "복부 촉진": "전반적 압통", "반발통": "없음" } };
  const out = peLocalReply("살살 눌러볼게요, 뗄 때 더 아픈지도요", pe);
  assert.match(out, /촉진/);
  assert.match(out, /반발통/);
});

const ADVICE = [
  "당분간 무리하지 마시고 부부관계도 쉬시는 게 좋아요. 피가 생리처럼 많이 나오거나 배가 많이 아프면 밤이라도 바로 응급실 오세요. 일주일 뒤에 다시 뵐게요.",
  "드시는 우울증 약은 갑자기 끊지 마시고 산부인과 선생님이랑 상의해 볼게요.",
  "숨이 더 차거나 가슴 아프면 바로 저희 불러주세요.",
  "예전에 유방암이 있으셨고 살도 빠지고 밤에 아프셔서, 암이 허리뼈로 옮겨간 게 아닌지 꼭 확인해야 해요. 골다공증 골절일 수도 있고요.",
];

test("생활 안내·안전망에는 진찰 안내를 붙이지 않는다", () => {
  const pe = { findings: { "복부 촉진": "하복부 압통" } };
  for (const t of ADVICE) {
    assert.ok(isAdviceTurn(t), t);
    assert.equal(peTurnNote(t, pe), "", t);
    assert.equal(peLocalReply(t, pe), null, t);
    assert.equal(isPeActionTurn(t), false, t);
  }
  assert.ok(!isAdviceTurn("배 눌러볼게요. 아프면 알려 주세요."));
  assert.ok(!isAdviceTurn("뗄 때 더 아픈지도 확인해야 해요. 배 눌러볼게요."));
  assert.match(peLocalReply("배 눌러볼게요. 아프면 알려 주세요.", pe) || "", /압통/);
});

test("학생 설명을 괄호에 옮겨 적은 부분은 뺀다", () => {
  const say = "드시던 항생제 때문에 생긴 약 발진으로 보여요. 그 약은 오늘부터 드시지 마세요.";
  assert.equal(dropStudentEcho(`(${say}) 네, 알겠습니다. 약 안 먹으면 되는 거죠?`, say), "네, 알겠습니다. 약 안 먹으면 되는 거죠?");
  assert.equal(dropStudentEcho("(당분간 무리하지 마시고 부부관계도 쉬시는 게 좋아요: 특이소견 없음) 네, 조심할게요.", ADVICE[0]), "네, 조심할게요.");
  assert.equal(dropStudentEcho("(특이소견 없음)", "끝났어요. 왼쪽 난소 쪽에 덩어리가 만져지고 거기가 많이 아프시네요."), "(환자가 고개를 끄덕입니다.)");
  assert.equal(dropStudentEcho("(우울증 약 상담 및 조절: 특이소견 없음)", ADVICE[1]), "(환자가 고개를 끄덕입니다.)");
});

test("진짜 소견과 환자의 행동 지문은 그대로 둔다", () => {
  for (const [q, a] of [
    ["겨드랑이 임파선 만져볼게요", "(겨드랑이 촉진: 특이소견 없음)"],
    ["피부를 살짝 문질러서 벗겨지는지도 볼게요", "(문질러도 표피가 벗겨지지 않습니다.)"],
    ["정강이 꾹 눌러볼게요", "(정강이 꾹 눌러볼게요: 함요부종)"],
    ["입원하셔야 해요.", "(놀란 표정으로) 입원까지 해야 해요?"],
  ]) assert.equal(dropStudentEcho(a, q), a);
});

test("진찰 단추를 안 눌러도 지시문은 진찰 모드로 넘어간다", () => {
  assert.equal(promptPhaseFor([u("어디가 아프세요?"), u("배 좀 눌러볼게요")]), promptPhaseFor([u("어디가 아프세요?"), u("진찰"), u("배 좀 눌러볼게요")]));
});

test("소견 이름이 없는 앞 마디(\"얼굴 부은 데 있나 보고\")도 조용히 사라지지 않는다", () => {
  const pe = { findings: { "폐음 청진": "정상" } };
  const t = "얼굴 부은 데 있나 보고 숨소리도 들어볼게요";
  assert.equal(peLocalReply(t, pe), null);
  assert.match(peTurnNote(t, pe), /얼굴 부은 데 있나 보고/);
  assert.match(peLocalReply("윗옷 올리고 숨소리 들어볼게요", pe), /정상/);
});

test("진찰에서 본 것을 알려 주는 말은 다시 진찰로 읽지 않는다", () => {
  const pe = { findings: { "공막": "황색", "복부 타진": "이동 탁음", "하지": "압흔 부종" } };
  for (const t of [
    "끝났어요. 왼쪽 난소 쪽에 덩어리가 만져지고 거기가 많이 아프시네요.",
    "다 됐어요, 옷 내리셔도 돼요. 눈이 많이 노랗고 배에 물이 차 있네요. 다리도 부으셨고요.",
    "잘했어 도윤아! 어머님, 종아리가 단단하고 두꺼운데 힘은 약하고, 일어날 때 손으로 무릎을 짚고 일어나네요.",
    "진찰은 끝났어요. 폐 윗부분에서 소리가 좀 거칠게 들리고 목에 작은 멍울이 만져지네요.",
  ]) {
    assert.ok(isResultTurn(t), t);
    assert.equal(peTurnNote(t, pe), "", t);
    assert.equal(peLocalReply(t, pe), null, t);
    assert.equal(isPeActionTurn(t), false, t);
    assert.equal(promptPhaseFor([u("진찰"), u(t)]), "history", t);
  }
  for (const t of ["배에 물이 차 있는지 두드려볼게요", "다리 부은 데도 눌러볼게요", "눈 흰자 좀 볼게요, 아래로 당길게요", "숨 크게 들이마셔 보세요"]) assert.ok(!isResultTurn(t), t);
});
