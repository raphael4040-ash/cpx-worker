// 2026-12-03 AI 면담 점검에서 나온 문제: 활력징후 숫자 누락(26-1), 묶어 말한 진찰의 일부만 답함(05·34-1·39),
// 벤조 시나리오가 술 질문에 수면제 금단으로 답함(17).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";
import { peLocalReply, peTurnNote, examClauses, isVitalsAsk, CONSENT_NOTE } from "../src/peMatch.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const personas = read("personas.json");
const peOf = (file, id) => caseToPrompt(buildCase(file, read(`${file}.json`), personas, id)).pe;
const keysOf = (reply) => (reply || "").split("\n").map((l) => (/^\((.*?):/.exec(l) || [])[1]);

test("활력징후만 재겠다고 하면 숫자로 답한다 (모델에 넘기지 않는다)", () => {
  const pe = peOf("26-1-polyuria", "pu-diuretic");
  const r = peLocalReply("활력징후 측정하겠습니다.", pe);
  assert.match(r, /^\(혈압 \d+\/\d+ mmHg, 맥박 \d+회\/분, 호흡 \d+회\/분, 체온 [\d.]+℃, 산소포화도 \d+%\)$/);
  assert.match(peLocalReply("바이탈 먼저 확인할게요.", pe), /혈압 \d+/);
  // 카드에 따로 적힌 혈압 소견은 그 칸으로 답한다
  assert.match(peLocalReply("기립 혈압 재겠습니다.", pe), /^\(기립 혈압:/);
  // 재는 말이 아니면 활력징후가 아니다
  assert.equal(isVitalsAsk("혈압이 높으셔서 걱정이네요."), false);
  assert.equal(isVitalsAsk("혈압 재고 배를 눌러 보겠습니다."), false);
});

test("카드에 이름이 있는 칸이 활력징후보다 먼저다", () => {
  const pe = { vitals: { sbp: 120, dbp: 80, hr: 70, rr: 14, temp: 36.5, spo2: 98 }, findings: { "체온·저체온 확인": "35.1℃" } };
  assert.equal(peLocalReply("체온·저체온 확인하겠습니다.", pe), "(체온·저체온 확인: 35.1℃)");
});

test("활력징후와 다른 진찰을 한 번에 말하면 둘 다 답한다", () => {
  const pe = peOf("05-hypertension", "htn-aldosteronism");
  const r = peLocalReply("혈압 재고 심음 청진하겠습니다.", pe);
  assert.match(r, /^\(혈압 \d+/);
  assert.match(r, /\n\(심음 청진:/);
});

test("26-1: 다리 부종·피부 탄력·점막을 묶어 말하면 점막까지 셋 다 답한다", () => {
  const pe = peOf("26-1-polyuria", "pu-diuretic");
  const r = peLocalReply("부종 있는지 다리를 눌러 보고, 피부 탄력과 점막을 보겠습니다.", pe);
  assert.deepEqual(keysOf(r).sort(), ["구강 점막", "피부 탄력", "하지 부종"].sort());
});

test("34-1: 유방 시진과 촉진, 앞가슴벽 누르기를 묶어 말하면 촉진·흉벽 소견도 답한다", () => {
  const pe = peOf("34-1-breast-pain", "bp-cyclic");
  const r = peLocalReply("유방 시진과 촉진, 그리고 앞가슴벽을 눌러 보겠습니다.", pe);
  const k = keysOf(r);
  for (const want of ["유방 시진", "유방 촉진(우측)", "유방 촉진(좌측)", "흉벽 압통"]) assert.ok(k.includes(want), `${want} 빠짐: ${r}`);
});

test("가슴벽 소견 이름을 그대로 말하면 그 칸이다 (흉벽 동의어가 방해하지 않는다)", () => {
  const pe = peOf("01-chest-pain", "chest-costo");
  assert.match(peLocalReply("가슴벽 촉진 하겠습니다.", pe) || "", /^\(가슴벽 촉진:/);
});

test("진찰 마디 나누기: 문장·쉼표·그리고·'~고'로 나누고, '시진과 촉진'은 한 마디로 둔다", () => {
  assert.deepEqual(examClauses("손가락 떨림이나 피부 땀을 보겠습니다. 그리고 갑상선 촉진하겠습니다."), [
    "손가락 떨림이나 피부 땀을 보겠습니다",
    "갑상선 촉진하겠습니다",
  ]);
  assert.deepEqual(examClauses("유방 시진과 촉진, 그리고 앞가슴벽을 눌러 보겠습니다."), ["유방 시진과 촉진", "앞가슴벽을 눌러 보겠습니다"]);
  assert.deepEqual(examClauses("혈압 재고 심음 청진하겠습니다."), ["혈압 재고", "심음 청진하겠습니다"]);
});

test("05: 서버가 다 못 맞추면 모델에 마디 목록·맞춘 소견·활력징후 반복 금지를 붙인다", () => {
  const pe = peOf("05-hypertension", "htn-aldosteronism");
  const q = "손가락 떨림이나 피부 땀을 보겠습니다. 그리고 갑상선 촉진하겠습니다.";
  assert.equal(peLocalReply(q, pe), null);
  const note = peTurnNote(q, pe);
  assert.match(note, /「손가락 떨림이나 피부 땀을 보겠습니다」 「갑상선 촉진하겠습니다」/);
  assert.match(note, /빠짐없이/);
  assert.match(note, /활력징후는 학생이 이번에 재겠다고 말하지 않았으면 다시 쓰지 않는다/);
  assert.match(note, /\(갑상선 촉진: /);
});

test("39: 골반 내진을 묶어 말하면 자궁·부속기 소견도 쓰라고 안내한다", () => {
  const pe = peOf("39-vaginal-discharge", "vd-pid");
  const note = peTurnNote("배를 진찰하고 골반 내진을 하겠습니다. 자궁경부를 움직일 때 통증이 있는지 보겠습니다.", pe);
  assert.match(note, /자궁 촉진과 부속기/);
});

test("진찰 하나만 말하면 안내를 붙이지 않고, 허락을 구하면 소견 없이 답하라는 안내를 붙인다", () => {
  const pe = peOf("05-hypertension", "htn-aldosteronism");
  assert.equal(peTurnNote("갑상선 촉진하겠습니다.", pe), "");
  // 2026-12-08: 허락을 구하는 말에 모델이 소견을 한꺼번에 읊어서, 환자로 짧게 답하라는 안내를 붙인다(nightCheck1208.test.mjs).
  assert.equal(peTurnNote("배를 눌러 봐도 될까요?", pe), CONSENT_NOTE);
});

test("진찰 프롬프트: 여러 진찰을 말하면 하나씩 빠짐없이 답한다는 규칙이 있다", () => {
  const kase = buildCase("34-1-breast-pain", read("34-1-breast-pain.json"), personas, "bp-cyclic");
  const pe = buildSystemPrompt(caseToPrompt(kase), { noPE: false, procedure: false, phase: "pe" });
  assert.match(pe, /말한 진찰마다\s*소견을 괄호로 하나씩, 말한 순서대로 빠짐없이 답한다/);
  assert.doesNotMatch(pe, /부위·소견 하나만 답한다/);
});

test("17 벤조: 술을 끊거나 줄인 적·술 금단 질문의 답이 따로 있고, 약 감량 답은 수면제 쪽으로만 적혀 있다", () => {
  const s = read("17-substance-abuse.json").scenarios.find((x) => x.id === "sub-benzo-ud");
  const keys = Object.keys(s.redFlags);
  const alcohol = keys.find((k) => /^술을 줄이거나 끊어/.test(k));
  assert.ok(alcohol, "술 감량·금단 질문 칸이 없다");
  assert.match(s.redFlags[alcohol], /떨리거나 그런 건 없어요/);
  assert.ok(keys.some((k) => /^수면제를 줄이거나 끊어보려/.test(k)));
  assert.ok(!keys.includes("줄이거나 끊어보려 한 적 있나"), "무엇을 줄였는지 없는 칸이 남아 있다");
  const prompt = buildSystemPrompt(caseToPrompt(buildCase("17-substance-abuse", read("17-substance-abuse.json"), personas, "sub-benzo-ud")), { noPE: false, procedure: false, phase: "history" });
  assert.match(prompt, /술을 줄이거나 끊어 본 적/);
});

test("34-1 흉벽통: 유방을 들어 올리고 흉벽을 누르면 들어 올린 상태의 압통을 답하고, 유방 촉진 정상 소견을 대신 주지 않는다", () => {
  const pe = peOf("34-1-breast-pain", "bp-chestwall");
  for (const q of ["유방을 들어 올리고 흉벽을 눌러 보겠습니다.", "유방을 들어 올리고 흉벽 누르기 하겠습니다."]) {
    const k = keysOf(peLocalReply(q, pe));
    assert.ok(k.includes("유방 조직을 들어올린 상태의 압통"), `${q}: ${k}`);
    assert.ok(!k.some((x) => /^유방 촉진/.test(x || "")), `${q}: ${k}`);
  }
  assert.match(peLocalReply("활력징후 확인하겠습니다.", pe), /^\(혈압 \d+/);
});

test("지남력 질문에는 오늘 날짜(한국 시간)를 알려 주고, 다른 말에는 붙이지 않는다", async () => {
  const { orientationNote } = await import("../src/peMatch.js");
  const now = Date.UTC(2026, 11, 2, 16, 30); // 한국 시간 12월 3일 01:30
  assert.match(orientationNote("오늘이 몇 년 몇 월 며칠인가요?", now), /2026년 12월 3일 목요일/);
  assert.match(orientationNote("여기가 어디인지 아세요?", now), /병원 진료실/);
  assert.equal(orientationNote("배를 눌러 보겠습니다.", now), "");
});
