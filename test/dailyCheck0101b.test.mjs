// 2027-01-01 추가 면담 점검에서 나온 대화로 만든 시험
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropTestResultNarration, plainTalk } from "../src/aiLimits.js";
import { historyBundleNote } from "../src/historyMatch.js";
import { matchFindings } from "../src/peMatch.js";

test("생각·걱정·바라는 것을 한 번에 물으면 하나씩 답하라고 알린다", () => {
  const note = historyBundleNote("왜 빠지는 것 같으세요? 뭐가 제일 걱정이세요? 오늘 뭘 바라세요?");
  assert.match(note, /걱정되는 점/);
  assert.match(note, /오늘 바라는 것/);
  assert.doesNotMatch(historyBundleNote("뭐가 제일 걱정이세요?"), /걱정되는 점/);
  assert.doesNotMatch(historyBundleNote("언제부터 아프셨어요? 어디가 아프세요?"), /걱정되는 점/);
});
test("통증 점수는 말로 풀고 날짜는 그대로 둔다", () => {
  assert.equal(plainTalk("통증은 1/10 정도예요."), "통증은 10점 만점에 1점 정도예요.");
  assert.match(plainTalk("지금은 7/10이에요."), /10점 만점에 7점/);
  for (const t of ["11/10에 시작했어요.", "9/10에 시작했어요.", "9/10부터 아팠어요."]) assert.equal(plainTalk(t), t);
});
test("눈꺼풀·겨드랑이·사타구니·간을 말로만 짚어도 카드 소견이 나온다", () => {
  const f = { "결막": "약간 창백하다", "경부 림프절": "뭉쳐서 만져진다", "쇄골상 림프절": "1cm 크기로 만져진다", "겨드랑이·서혜부 림프절": "겨드랑이에 몇 개 만져지고 서혜부는 특이소견 없음", "비장 촉진": "2cm 만져진다", "간 촉진": "커진 것 없음" };
  const keys = (q) => (matchFindings(q, f) || []).map((m) => m.key).join();
  for (const q of ["눈꺼풀 까서 빈혈 있나 볼게요", "눈꺼풀 안쪽 볼게요", "아래 눈꺼풀 뒤집어볼게요"]) assert.equal(keys(q), "결막", q);
  assert.equal(keys("쇄골 위도 만져볼게요"), "쇄골상 림프절");
  for (const q of ["겨드랑이 만져볼게요", "사타구니도 만져볼게요"]) assert.equal(keys(q), "겨드랑이·서혜부 림프절", q);
  assert.equal(keys("간도 만져볼게요"), "간 촉진");
  // 두 곳을 함께 말하거나 그 자리에 다른 칸이 있으면 림프절만 답하지 않는다.
  assert.equal(keys("목이랑 겨드랑이 만져볼게요"), "");
  assert.deepEqual(matchFindings("사타구니 만져볼게요", { "서혜부 림프절": "없음", "서혜부(탈장 부위)": "돌출" }).map((m) => m.key), ["서혜부(탈장 부위)"]);
});
test("이름 없는 '(검사: …)' 결과는 지어낸 것이라 뗀다", () => {
  assert.equal(dropTestResultNarration("(검사: 특이소견 없음) 네, 알겠습니다."), "네, 알겠습니다.");
  for (const t of ["(눈 비뚤어짐 검사: 없다)", "(이경검사: 양측 고막 정상)", "(소리굽쇠 검사: 정상)"]) assert.equal(dropTestResultNarration(t), t);
});
