// 2026-12-18 최근 배포(#65~#74) 뒤 실면담 회귀 점검에서 찾은 것 — 진찰 묶음 소견 누락, '다음엔' 칸이 이미 물은 질문을 권함,
// 코칭에만 쓰고 비운 필수 검사 칸, 기흉 환자가 키·몸무게를 모른다고 답함.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { peLocalReply, peTurnNote, examClauses } from "../src/peMatch.js";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const vit = { sbp: 126, dbp: 68, hr: 116, rr: 23, temp: 36.4, spo2: 93 };
const pe = (file, id) => ({ ...read(file).scenarios.find((s) => s.id === id).pe, vitals: vit });
const ptx = pe("01-chest-pain.json", "chest-ptx");
const dissection = pe("01-chest-pain.json", "chest-dissection");
const gca = pe("14-headache.json", "ha-gca");

test("'폐 청진과 타진'에 청진만 답하지 않는다 — 기흉의 타진(과공명) 소견이 빠졌다", () => {
  assert.equal(peLocalReply("폐 청진과 타진을 하겠습니다.", ptx), null);
  const note = peTurnNote("폐 청진과 타진을 하겠습니다.", ptx);
  assert.match(note, /빠짐없이/);
  // 한 동작만 말하면 지금처럼 바로 답한다
  assert.match(peLocalReply("폐 청진을 하겠습니다.", ptx), /폐음 청진/);
});

test("앞 마디가 소견 이름이면 진찰 마디로 센다 — '기관 위치를 확인하고 가슴이 … 부푸는지'에 기관 위치만 답했다", () => {
  const t = "기관 위치를 확인하고 가슴이 양쪽으로 똑같이 부푸는지 보겠습니다.";
  assert.equal(peLocalReply(t, ptx), null);
  assert.match(peTurnNote(t, ptx), /기관 위치/);
  assert.match(peLocalReply("기관 위치를 확인하겠습니다.", ptx), /기관 위치/);
});

test("판막 부위를 늘어놓은 심장 청진은 한 마디로 바로 답한다", () => {
  const t = "심장 청진을 대동맥판, 폐동맥판, 삼첨판, 승모판 부위 순서로 하겠습니다.";
  assert.equal(examClauses(t).length, 1);
  assert.match(peLocalReply(t, dissection), /^\(심음 청진: [^)]*확장기 잡음/);
  assert.doesNotMatch(peLocalReply(t, dissection), /폐음/);
});

test("시력·시야와 검안경은 소견 칸에 맞는다 — 거대세포동맥염의 시력·시야 소견이 진찰 안내에서 빠졌다", () => {
  assert.match(peLocalReply("시력과 시야를 보겠습니다.", gca), /시력·시야/);
  assert.match(peLocalReply("검안경으로 눈 안쪽을 보겠습니다.", gca), /안저/);
  const t = "시력과 시야, 동공 반사를 보고 눈 안쪽을 검안경으로 보겠습니다.";
  const note = peTurnNote(t, gca);
  assert.match(note, /「시력과 시야」/);
  assert.match(note, /시력·시야/); // 이미 확인된 소견으로 넣는다
});

test("평가 프롬프트: '다음엔'은 이미 물은 것을 고르지 않고, 코칭 검사 칸의 필수 항목은 missedRequired 에도 쓴다", () => {
  const p = buildSystemPrompt(caseToPrompt(buildCase("01-chest-pain", read("01-chest-pain.json"), read("personas.json"))), { phase: "eval" });
  assert.match(p, /이미 물었거나 말한 것\(표현이 달라도 같은 내용\)은 고르지 않는다/);
  assert.match(p, /missedRequired 에도 똑같이 쓴다/);
});

test("기흉 카드: 키·몸무게를 물으면 숫자로 답할 수 있다", () => {
  const s = read("01-chest-pain.json").scenarios.find((x) => x.id === "chest-ptx");
  assert.match(s.pmh, /^특이 병력 없음/); // 인물 지병을 빼는 규칙(카드 '특이 병력 없음')은 그대로
  assert.match(s.pmh, /키 \d{3}cm, 몸무게 \d{2}kg/);
});

test("갈색세포종에 베타차단제를 먼저 쓰는 계획은 미흡(치명) 기준이다 — 2026-12-18 사용자 결정", async () => {
  const { TOPIC_CHECKLISTS } = await import("../src/cases/checklists.js");
  assert.match(TOPIC_CHECKLISTS["05-hypertension"], /## 미흡[\s\S]*갈색세포종 시나리오\(htn-pheo\)에서 알파차단제 없이 베타차단제를 먼저/);
});
