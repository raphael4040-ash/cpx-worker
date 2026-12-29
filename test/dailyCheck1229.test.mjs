// 2026-12-29 매일 면담 점검에서 찾은 것 — 두 손을 내밀게 했는데 손떨림 소견이 안 나왔다(음주 상담, 알코올 금단)
import test from "node:test";
import assert from "node:assert/strict";
import { peLocalReply } from "../src/peMatch.js";
import { dropMenstrualAdvice, plainTalk, dropTestResultNarration } from "../src/aiLimits.js";

const findings = { "손": "양손을 뻗으면 잔떨림이 뚜렷하다", "피부": "축축하다" };
test("두 손을 내밀게 하면 손떨림 소견이 나온다", () => {
  for (const q of ["두 손 앞으로 쭉 내밀어보세요", "양손 앞으로 펴보세요", "손 뻗어보세요. 떨리는지 볼게요", "팔 앞으로 뻗어보세요"]) assert.equal(peLocalReply(q, { findings }), "(손: 양손을 뻗으면 잔떨림이 뚜렷하다)", q);
  assert.match(peLocalReply("두 손 앞으로 내밀어보세요", { findings: { "안정 시 떨림": "있다", "자세 시 떨림": "양팔을 뻗으면 떨린다" } }), /^\(자세 시 떨림/);
});
test("다른 진찰을 같이 말했거나 카드에 떨림이 없으면 모델에 맡긴다", () => {
  for (const q of ["팔 앞으로 쭉 뻗어보세요. 손가락으로 코 짚어보세요", "팔 앞으로 뻗어서 버텨보세요", "손을 펴면 아프세요?"]) assert.equal(peLocalReply(q, { findings }), null, q);
  assert.equal(peLocalReply("두 손 앞으로 내밀어보세요", { findings: { "손": "손가락 마디가 부어 있다" } }), null);
});

test("검사를 안 한다고 했는데 붙은 '(그 검사: …)' 괄호는 뺀다", () => {
  assert.equal(dropTestResultNarration("(그 검사: 특이소견 없음) 네, 알겠습니다. 약 잘 챙겨 먹을게요."), "네, 알겠습니다. 약 잘 챙겨 먹을게요.");
  assert.equal(dropTestResultNarration("(롬버그 검사: 음성)"), "(롬버그 검사: 음성)");
});

test("60살부터는 개선점에서 월경·임신을 물으라는 줄을 뺀다", () => {
  const text = '개선점:\n- "월경은 하시는지, 임신 가능성은 있으신지 확인해 보셨어야 합니다."\n- "복용 중인 철분제가 있는지 여쭤보면 좋습니다."\n\n임상추론 코칭\n검사: 임신 반응 검사는 필요 없다.\n```cpx-record\n{}\n```';
  const out = dropMenstrualAdvice(text, 62, "실신");
  assert.doesNotMatch(out, /월경은/);
  assert.match(out, /철분제/);
  assert.match(out, /임신 반응 검사/);
  assert.equal(dropMenstrualAdvice(text, 44, "실신"), text);
  assert.equal(dropMenstrualAdvice(text, 62, "월경이상"), text);
  const only = "개선점\n- 월경력을 물어보세요.\n임상추론 코칭";
  assert.equal(dropMenstrualAdvice(only, 70, "두통"), only);
});

test("환자가 토혈이라고 말하면 쉬운 말로 바꾼다", () => {
  assert.equal(plainTalk("변비는 아니에요. 토혈이나 검은 변은 없어요."), "변비는 아니에요. 피 토한 것이나 검은 변은 없어요.");
  assert.equal(plainTalk("토혈은 없어요.", "토혈은요?"), "토혈은 없어요.");
});
