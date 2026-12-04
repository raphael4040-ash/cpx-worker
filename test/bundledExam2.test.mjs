// 2026-12-04 전체 카드 AI 면담 점검: 묶어 말한 진찰 중 사전에 없는 부위(땀·떨림·눈·손)가 조용히 빠졌다.
// 12 나쁜 소식 평가는 하지 않은 일을 근거로 적고, 다른 진단을 전해도 감점하지 않았다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";
import { peLocalReply, peTurnNote } from "../src/peMatch.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const personas = read("personas.json");
const peOf = (file, id) => caseToPrompt(buildCase(file, read(`${file}.json`), personas, id)).pe;

test("땀을 같이 말했는데 소견 이름에 없으면 일부만 답하지 않고 모델에 넘긴다", () => {
  const pe = peOf("17-substance-abuse", "sub-opioid-tramadol");
  // 전에는 "(손 떨림: …)"만 돌려주고 땀(피부: 식은땀)이 빠졌다.
  assert.equal(peLocalReply("손을 앞으로 뻗어 보세요. 손 떨림과 땀을 보겠습니다.", pe), null);
  assert.match(peTurnNote("손 떨림과 땀을 보겠습니다.", pe), /손 떨림/);
  // 하나씩 말하면 그대로 로컬로 답한다
  assert.match(peLocalReply("손 떨림 보겠습니다.", pe), /^\(손 떨림:/);
});

test("손 떨림·땀·갑상선을 묶어 말하면 갑상선만 답하지 않는다 (다낭신)", () => {
  const pe = peOf("05-hypertension", "htn-pkd");
  assert.equal(peLocalReply("손 떨림과 땀을 보고 갑상선 촉진하겠습니다.", pe), null);
  assert.match(peLocalReply("갑상선 촉진하겠습니다.", pe), /^\(갑상선 촉진:/);
});

test("눈·손을 다른 진찰과 묶어 말하면 빠뜨리지 않는다", () => {
  const pe = { findings: { "비중격": "휘어짐 없음", "복수 확인": "이동 탁음 없음" } };
  assert.equal(peLocalReply("비중격과 눈을 보겠습니다.", pe), null);
  assert.equal(peLocalReply("복수 확인과 손을 보겠습니다.", pe), null);
  assert.equal(peLocalReply("비중격 보겠습니다.", pe), "(비중격: 휘어짐 없음)");
});

test("눈을 감거나 손을 떼는 동작은 부위로 보지 않는다", () => {
  const pe = { findings: { "Romberg 검사": "음성", "반발통": "없음", "복부 촉진": "부드러움" } };
  assert.match(peLocalReply("눈을 감고 서 보세요. 롬베르크 검사 하겠습니다.", pe) || "", /Romberg/);
  assert.match(peLocalReply("배를 눌렀다가 손을 뗄 때 아픈지 보겠습니다.", pe) || "", /반발통/);
});

test("나쁜 소식 평가: 지어낸 근거 금지, 다른 진단 통보는 치명", () => {
  const c = buildCase("12-breaking-bad-news", read("12-breaking-bad-news.json"), personas, "bbn-lung-cancer");
  const p = buildSystemPrompt(caseToPrompt(c), { noPE: true, phase: "eval" });
  assert.match(p, /의사가 전할 소식"과 다르면/);
  assert.match(p, /학생이 하지 않은 것\(환자 확인/);
  assert.match(p, /환자가 한 질문/);
});

test("나쁜 소식 평가: 증상 문진·전신 증상·과거력을 묻지 않았다고 깎지 않는다", () => {
  const c = buildCase("12-breaking-bad-news", read("12-breaking-bad-news.json"), personas, "bbn-lung-cancer");
  const p = buildSystemPrompt(caseToPrompt(c), { noPE: true, phase: "eval" });
  assert.match(p, /해당없음\(N\)이 아니라 A~E 로 매긴다/);
  assert.match(p, /A~E 항목 이름으로/);
});

test("나쁜 소식 평가: A~E 로 쓴 칸도 marks 에는 O/△/X 로 옮긴다 (N 금지)", () => {
  const c = buildCase("12-breaking-bad-news", read("12-breaking-bad-news.json"), personas, "bbn-lung-cancer");
  const p = buildSystemPrompt(caseToPrompt(c), { noPE: true, phase: "eval" });
  assert.match(p, /이 네 칸에 N 을 쓰지 않는다/);
});
