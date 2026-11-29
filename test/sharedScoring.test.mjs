import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { auditEval, redFlagQuestions } from "../src/evalAudit.js";

const site = new URL("../../cpx-tracker/docs/scoring.js", import.meta.url);
test("워커의 scoring.js 사본이 사이트 원본과 같다 — 다르면 npm run manifest", { skip: !existsSync(site) && "옆에 cpx-tracker 가 없음" }, () => {
  assert.equal(readFileSync(new URL("../src/shared/scoring.js", import.meta.url), "utf8"), readFileSync(site, "utf8"));
});

test("평가 보정: 기록 블록을 읽어 대화로 마크를 맞추고 점수를 붙인다", () => {
  const marks = Object.fromEntries(["intro", "hpi", "ice", "redflag", "pmh", "safety", "consent", "vitals", "pe1", "pe2", "rapport", "order", "empathy", "summary", "language", "closing"].map((k) => [k, "O"]));
  const reply = "채점표…\n```cpx-record\n" + JSON.stringify({ topic: "복통", missedRequired: "", fatalReason: "", marks, fatal: false, summary: "x" }) + "\n```";
  const messages = [{ role: "user", text: "안녕하세요." }, { role: "assistant", text: "네" }, { role: "user", text: "평가" }];
  const out = auditEval(reply, messages, { redFlagQs: [] });
  assert.ok(out && out.record && Array.isArray(out.changes));
  assert.ok(out.changes.length > 0); // 빈 면담에 O 를 준 것은 낮춘다
  assert.equal(typeof out.record.total, "number");
  assert.equal(auditEval("기록 블록 없음", messages), null);
});

test("위험 신호 질문: 답이 '있다' 쪽인 것만", () => {
  const qs = redFlagQuestions([{ redFlags: { "열이 나나요?": "네, 38도요", "피를 토했나요?": "아뇨, 없어요" } }]);
  assert.deepEqual(qs, ["열이 나나요?"]);
});
