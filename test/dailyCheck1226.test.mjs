// 2026-12-26 매일 면담 점검 — "가슴 앞뒤로 청진할게요"에 "(숨을 깊게 쉬며) 네."만 오고 소견이 없었다.
import test from "node:test";
import assert from "node:assert/strict";
import { dropRoleTags, dropStudentEcho, isPeActionTurn, missingPeNarration, phaseFor } from "../src/aiLimits.js";
import { isAdviceTurn, isResultTurn, peLocalReply } from "../src/peMatch.js";

test("따라 하는 지문만 있는 답은 소견이 없는 것으로 보고 다시 받는다", () => {
  for (const s of ["(숨을 깊게 쉬며) 네.", "(입을 크게 벌리며) 아-", "네.", "(고개를 숙이고) 이렇게요?"]) assert.ok(missingPeNarration(s), s);
  for (const s of ["(폐음 청진: 양측 정상)", "(배를 만지자 인상을 쓰며) 아야. (복부 촉진: 우하복부 압통)", "(특이소견 없음)"]) assert.ok(!missingPeNarration(s), s);
});

test("입을 벌려 보라는 말부터 진찰 단계다", () => {
  assert.equal(phaseFor([{ role: "user", text: "어디가 불편하세요?" }, { role: "user", text: "입 크게 벌려보세요" }]), "pe");
});

const uri = { findings: { "비경 진찰": "양쪽 비강 점막이 붉게 부어 있다", "인두 시진": "인두 후벽이 붉다", "이경검사": "양쪽 고막 정상", "눈": "결막 충혈 없음" } };

test("코·목·귀 안에 불빛을 비추면 동공이 아니라 그 부위를 답한다", () => {
  assert.equal(peLocalReply("콧구멍 안에 불빛 비춰서 볼게요", uri), "(비경 진찰: 양쪽 비강 점막이 붉게 부어 있다)");
  assert.equal(peLocalReply("목 안에 불빛 비춰볼게요", uri), "(인두 시진: 인두 후벽이 붉다)");
  assert.equal(peLocalReply("귀 안에 불빛 비춰서 볼게요", uri), "(이경검사: 양쪽 고막 정상)");
  assert.equal(peLocalReply("눈에 불빛 비춰 볼게요", uri), "(동공 반사: 특이소견 없음)");
});

test("'아 해보세요', '입 크게 벌려보세요'는 목 안을 보는 진찰이다", () => {
  for (const s of ["아 해보세요", "아~ 해보세요", "입 크게 벌려보세요"]) {
    assert.equal(peLocalReply(s, uri), "(인두 시진: 인두 후벽이 붉다)", s);
    assert.ok(isPeActionTurn(s), s);
  }
  assert.equal(peLocalReply("입 벌리고 숨 크게 쉬세요", uri), null);
});

test("진찰 결과·생활 안내를 말한 턴에는 소견을 되풀이하지 않는다", () => {
  assert.ok(isResultTurn("검사 끝났습니다. 심장이 불규칙하게 뛰고 맥도 빠르시네요."));
  const advice = "쓰러지면 바로 119 부르세요. 담배도 끊으셔야 해요";
  assert.ok(isAdviceTurn(advice));
  assert.ok(!isResultTurn("맥이 불규칙한지 볼게요"));
  assert.equal(dropStudentEcho("(주의사항 안내: 담배 금지에 대해 들으며) 네, 알겠습니다.", advice), "네, 알겠습니다.");
});

test("환자 대답을 통째로 괄호에 넣으면 괄호를 벗긴다", () => {
  assert.equal(dropRoleTags("(네, 알겠습니다.)"), "네, 알겠습니다.");
  for (const s of ["(고개를 끄덕이며) 네.", "(환자가 고개를 끄덕입니다.)", "(복부 촉진: 압통이 없다.)"]) assert.equal(dropRoleTags(s), s);
});
