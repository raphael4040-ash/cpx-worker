// 2027-01-02 면담 점검에서 나온 대화로 만든 시험
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPLAINING, matchFindings } from "../src/peMatch.js";

test("실신·출혈 같다는 설명도 진단 설명으로 본다 — 기립 혈압 소견을 다시 읊었다", () => {
  for (const t of ["잠깐 쓰러지는 미주신경성 실신 같아요. 기립성저혈압은 아닌지 확인할게요", "위에서 난 출혈인 것 같아요", "첫 발작 같아요"]) assert.match(t, EXPLAINING, t);
  for (const t of ["배 눌러볼게요", "누워서 혈압 재고 일어나서 다시 재볼게요"]) assert.doesNotMatch(t, EXPLAINING, t);
});
test("진찰을 말로 하면 카드 소견은 그대로 나온다", () => {
  assert.deepEqual(matchFindings("눈꺼풀 까볼게요", { "결막": "약간 창백" }).map((m) => m.key), ["결막"]);
});
