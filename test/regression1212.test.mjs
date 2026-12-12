import { test } from "node:test";
import assert from "node:assert/strict";
import { historyBundleNote } from "../src/historyMatch.js";
import { auditEval } from "../src/evalAudit.js";

// 2026-12-12 어제 수정 뒤 실면담 점검: 묶음 질문 맨 앞 항목(열)을 건너뜀, 말한 검사를 "빠진 필수 검사"로 적음.
test("쉼표로 셋 이상 묶은 문진 질문은 항목 목록을 붙인다", () => {
  assert.match(historyBundleNote("열, 숨참, 가슴 통증, 쌕쌕거림은요? 밤에 더 심하세요?"), /열 \/ 숨참 \/ 가슴 통증 \/ 쌕쌕거림/);
  assert.match(historyBundleNote("혹시 열, 오한, 근육통 있으세요?"), /열 \/ 오한 \/ 근육통/);
  for (const t of ["전에 앓은 병이나 드시는 약, 알레르기 있으세요?", "네, 그렇군요, 알겠습니다, 그럼 다음으로", "안녕하세요, 저는 학생의사 김민수입니다. 성함과 나이가 어떻게 되세요?"])
    assert.equal(historyBundleNote(t), "");
});

test("평가 보정은 학생이 말한 검사를 빠진 필수 검사에서 뺀다(사이트와 같은 규칙)", () => {
  const marks = Object.fromEntries(["intro", "hpi", "ice", "redflag", "pmh", "safety", "consent", "vitals", "pe1", "pe2", "rapport", "order", "empathy", "summary", "language", "closing"].map((k) => [k, "O"]));
  const reply = "```cpx-record\n" + JSON.stringify({ topic: "두근거림", missedRequired: "12유도 심전도", fatalReason: "", marks, fatal: false, summary: "x" }) + "\n```";
  const out = auditEval(reply, [{ role: "user", text: "심전도 검사를 하겠습니다." }, { role: "assistant", text: "네" }, { role: "user", text: "평가" }], { redFlagQs: [] });
  assert.equal(out.record.missedRequired, "");
  assert.ok(!out.changes.some((c) => c.label === "Safety Netting" && /필수 검사/.test(c.reason)));
});
