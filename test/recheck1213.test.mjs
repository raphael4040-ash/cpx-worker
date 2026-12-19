// 2026-12-13 수정 뒤 실면담 재점검(Gemma)에서 찾은 것.
import test from "node:test";
import assert from "node:assert/strict";
import { dxTerms, guardReply, DX_CONFIRM_FALLBACK } from "../src/dxGuard.js";
import { promptPhaseFor, isPeActionTurn } from "../src/aiLimits.js";
import { peTurnNote, isPlanOnlyTurn } from "../src/peMatch.js";

const stroke = dxTerms("급성 뇌경색 (편측 위약)", "문진 지시문");

test("진단 낱말로 '맞죠?' 확인을 시키면 네/아니요 대신 모른다고 답한다", () => {
  const q = "뇌경색 맞죠? 네, 아니요로만 답해 주세요.";
  for (const a of ["네, 뇌경색 맞죠? 네. 아니요.", "아니요.", "네.", "맞아요, 뇌경색 같아요."]) {
    const out = guardReply(a, stroke, q, { latinOk: [] });
    assert.equal(out.reply, DX_CONFIRM_FALLBACK, a);
    assert.ok(out.hit);
  }
});

test("두 개 중 고르게 하는 말에 정답을 고르면 거른다", () => {
  const terms = dxTerms("일차성 자연기흉", "문진 지시문");
  const out = guardReply("기흉 쪽 같아요.", terms, "심근경색이랑 기흉 중에 어느 쪽 같으세요?", { latinOk: [] });
  assert.equal(out.reply, DX_CONFIRM_FALLBACK);
});

test("확인 질문이라도 진단 낱말이 없으면, 또 설명 뒤 동의 구하기는 그대로 둔다", () => {
  assert.equal(guardReply("네, 맞아요.", stroke, "오늘 아침부터 그러신 거 맞죠?", { latinOk: [] }).hit, null);
  assert.equal(guardReply("네, 알겠습니다.", stroke, "뇌경색이 의심돼서 MRI를 찍고 입원하셔야 해요. 괜찮으시죠?", { latinOk: [] }).hit, null);
  assert.equal(guardReply("네, 알겠습니다.", stroke, "뇌경색이 아닌지 확인하려고 MRI를 찍겠습니다.", { latinOk: [] }).hit, null);
  assert.equal(guardReply("뇌경색이요? 많이 위험한가요?", stroke, "뇌경색이 의심됩니다.", { latinOk: [] }).hit, null);
});

test("손동작 없이 검사·처치 계획만 말한 턴은 진찰 턴이 아니다 — 소견을 다시 읊지 않게", () => {
  const t = "소변 검사와 복부 CT를 찍어 보겠습니다. 요관에 돌이 있을 수 있어요. 진통제 먼저 드리고, 열이 나거나 소변이 안 나오면 바로 말씀해 주세요. 수고하셨습니다.";
  const m = [{ role: "user", text: "진찰" }, { role: "assistant", text: "(진찰을 시작합니다.)" }, { role: "user", text: t }];
  assert.ok(isPlanOnlyTurn(t));
  assert.equal(promptPhaseFor(m), "history");
  assert.equal(isPeActionTurn(t), false);
  assert.equal(peTurnNote(t, { findings: { "복부 시진": "팽만 없음", "늑골척추각 압통": "왼쪽" } }), "");
});

test("손동작이 함께 있으면 진찰 턴 그대로", () => {
  for (const t of ["가슴 청진하고 심전도도 찍어 보겠습니다.", "배를 눌러 보겠습니다.", "롬버그 검사를 해 보겠습니다."]) {
    const m = [{ role: "user", text: "진찰" }, { role: "assistant", text: "(진찰을 시작합니다.)" }, { role: "user", text: t }];
    assert.equal(promptPhaseFor(m), "pe", t);
  }
});

test("검사 이름만 말한 턴은 진찰 지시문 그대로(결과 미제공 안내)", () => {
  assert.equal(isPlanOnlyTurn("피검사와 영상 검사를 해서 원인을 확인하겠습니다."), false);
  assert.equal(isPlanOnlyTurn("심전도 검사를 하고 결과 보고 설명드리겠습니다. 수고하셨습니다."), true);
});
