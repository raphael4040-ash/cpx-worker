// 2026-12-28 매일 면담 점검에서 찾은 것
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSystemPrompt } from "../src/interviewPrompt.js";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { dropRoleTags, plainTalk } from "../src/aiLimits.js";

test("환자가 카드 표기를 그대로 읽으면 쉬운 말로 바꾼다", () => {
  assert.equal(plainTalk("배뇨통은 없어요."), "소변볼 때 통증은 없어요.");
  assert.equal(plainTalk("배뇨통이나 혈뇨는 없고, 잔뇨감이 드는 건 없어요."), "소변볼 때 통증이나 피 섞인 소변은 없고, 소변이 남은 느낌이 드는 건 없어요.");
  assert.equal(plainTalk("활동성 출혈은 없어요."), "피 나는 것은 없어요.");
  assert.equal(plainTalk("질 출혈이나 배 아픈 건 없어요."), "아래로 피 비치는 것이나 배 아픈 건 없어요.");
  assert.equal(plainTalk("의식 소실은 없었어요."), "정신을 잃은 적은 없었어요.");
  assert.equal(plainTalk("가슴 통증이나 객혈, 체중감소는 없어요."), "가슴 통증이나 피 섞인 가래, 살 빠진 것은 없어요.");
  assert.equal(plainTalk("열은 안 나고, 체중 감소도 없어요."), "열은 안 나고, 살 빠진 것도 없어요.");
  assert.equal(plainTalk("심한 배뇨통은 없어요."), "소변볼 때 심하게 아픈 것은 없어요.");
  assert.equal(plainTalk("체중 감소나 밤에 땀 나는 건 없어요."), "살 빠진 것이나 밤에 땀 나는 건 없어요.");
  assert.equal(plainTalk("특이사항은 없어요."), "그런 건 없어요.");
  assert.equal(plainTalk("그런 분은 없어요. 특이사항은 없어요. 다들 건강하세요."), "그런 분은 없어요. 다들 건강하세요.");
  assert.equal(plainTalk("재태 38주에 출생체중 3.1 킬로그램으로 자연분만했어요."), "38주에 몸무게 3.1 킬로그램으로 자연분만했어요.");
});

test("학생이 먼저 쓴 말과 괄호 안 소견은 그대로 둔다", () => {
  assert.equal(plainTalk("혈뇨는 없어요.", "혈뇨는 있으세요?"), "혈뇨는 없어요.");
  assert.equal(plainTalk("(외음부: 활동성 출혈은 없다) 네."), "(외음부: 활동성 출혈은 없다) 네.");
});

test("소견 괄호를 감싼 별표를 뺀다", () => {
  assert.equal(dropRoleTags("*(복부 촉진: 부드럽고 간·비장 종대 없음)* *(심음·폐음 청진: 정상, 잡음 없음)*"), "(복부 촉진: 부드럽고 간·비장 종대 없음) (심음·폐음 청진: 정상, 잡음 없음)");
});

test("성폭력 채점 지시문은 원인을 묻지 않은 것을 깎지 않게 한다 (다른 주제는 그대로)", () => {
  const read = (f) => JSON.parse(readFileSync(new URL(`../src/cases/${f}.json`, import.meta.url), "utf8"));
  const prompt = (f) => buildSystemPrompt(caseToPrompt(buildCase(f, read(f), read("personas"))), { phase: "eval" });
  const sv = prompt("02-2-sexual-violence");
  assert.doesNotMatch(sv, /Ideas 환자가 생각하는 원인/);
  assert.match(sv, /Concerns 가장 걱정되는 점.*\(3\) Expectations 오늘 진료에서 바라는 것.*\(3\)\. 이 주제는 생각\(원인\)을 채점하지 않는다/);
  assert.match(prompt("01-chest-pain"), /Ideas 환자가 생각하는 원인/);
});
