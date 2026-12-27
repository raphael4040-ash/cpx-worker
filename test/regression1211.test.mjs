// 2026-12-11 회귀 점검(실제 AI 면담 9건)에서 나온 문제.
// - "뇌신경 검사를 하겠습니다"가 카드의 "뇌신경 진찰"에 안 맞아 모델이 절차 서술을 지어냈다.
// - 진찰 뒤 설명("진찰해 보니 … 걱정됩니다", "코 안을 보니 … 가능성을", "배를 만져 보니 …")에 소견 괄호가 다시 나가거나 답이 통째로 괄호에 들어갔다.
// - 묶음 질문에 알레르기만, 보호자에게 "어머님 성함"을 물으면 보호자 이름을 모델 없이 답했다.
// - Workers AI 답 앞에 "(환자로서)"·"(환자 반응: …)" 표시가 샜다.
// - 채점 보정: "어떤 것 때문에 아프신 것 같으세요?"(ICE 생각), "코 안을 보니 …"(진찰 결과 요약)를 못 읽어 잘못 깎였다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";
import { peLocalReply, peTurnNote } from "../src/peMatch.js";
import { isPeActionTurn, dropRoleTags } from "../src/aiLimits.js";
import { historyReply } from "../src/historyMatch.js";
import { CHECKS, dropFakeQuotes } from "../src/shared/scoring.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const cerebellar = read("31-dizziness.json").scenarios.find((s) => s.id === "diz-cerebellar");
const pe = { findings: { ...cerebellar.pe.findings, "경부 림프절": "단단한 림프절" }, vitals: { sbp: 170, dbp: 86, hr: 74, rr: 19, temp: 36.5, spo2: 97 } };

test("'뇌신경 검사'도 카드의 '뇌신경 진찰' 칸에 맞는다", () => {
  for (const q of ["뇌신경 검사를 하겠습니다.", "뇌신경 진찰을 하겠습니다.", "뇌신경을 보겠습니다."]) {
    assert.match(String(peLocalReply(q, pe)), /^\(뇌신경 진찰:/, q);
  }
});

test("진찰 뒤 설명은 소견을 받는 턴이 아니다", () => {
  const talks = [
    "진찰해 보니 눈 떨림이 있고 왼쪽 손발 협조가 잘 안 되고 걸을 때 왼쪽으로 쓰러지려 하셔서, 소뇌 뇌졸중이 가장 걱정됩니다. 전정신경염과도 구별해야 합니다.",
    "코 안을 보니 오른쪽에 혹이 보이고, 목에 단단한 멍울이 만져졌습니다. 종양 가능성을 꼭 확인해야 합니다.",
    "배를 만져 보니 오른쪽 윗배를 누르고 숨을 쉴 때 아파서 숨을 멈추셨는데, 급성 담낭염이 가장 걱정됩니다.",
  ];
  for (const t of talks) {
    assert.equal(peLocalReply(t, pe), null, t);
    assert.equal(peTurnNote(t, pe), "", t);
    assert.equal(isPeActionTurn(t), false, t);
  }
  // 진찰 동작은 그대로 진찰이다.
  assert.equal(isPeActionTurn("목의 림프절을 만져 보겠습니다."), true);
  assert.ok(peLocalReply("목의 림프절을 만져 보겠습니다.", pe));
});

test("묶음 질문·보호자에게 환자 이름 묻기는 모델에 넘긴다", () => {
  const f = { name: "정막례", age: 57, alcohol: "none", smoke: "never", allergyNone: true };
  assert.equal(historyReply("간 질환이나 위궤양 진단받으신 적 있으세요? 진통제나 아스피린, 피 묽게 하는 약 드시나요? 약 알레르기는요?", f), null);
  assert.equal(historyReply("어머님과는 따님 되시는 거죠? 어머님 성함도 확인하겠습니다.", f), null);
  assert.equal(historyReply("약 알레르기는요?", f), "아뇨, 알레르기는 없어요.");
  assert.match(historyReply("안녕하세요, 저는 의사 김민수입니다. 성함과 나이 확인해도 될까요?", f), /정막례이고요, 57살이에요/);
  assert.equal(historyReply("담배 피우세요? 술은요?", f), "술도 안 마시고 담배도 안 피워요.");
});

test("역할 표시를 뗀다", () => {
  assert.equal(dropRoleTags("(환자로서) 네, 괜찮아요."), "네, 괜찮아요.");
  assert.equal(dropRoleTags("(환자 반응: (조금 놀라며) 담낭염요? 심한 건가요?)"), "(조금 놀라며) 담낭염요? 심한 건가요?");
  assert.equal(dropRoleTags("(복부 촉진: 우상복부 압통)"), "(복부 촉진: 우상복부 압통)");
  assert.equal(dropRoleTags("(고개를 끄덕이며) 네."), "(고개를 끄덕이며) 네.");
});

test("채점 보정 낱말: 원인 질문·진찰 결과 알림", () => {
  assert.match("어떤 것 때문에 아프신 것 같으세요?", CHECKS.iceIdea);
  assert.match("왜 아프신 것 같으세요?", CHECKS.iceIdea);
  assert.match("코 안을 보니 오른쪽에 혹이 보이고 쉽게 피가 나며", CHECKS.peSummary);
  assert.match("목에 단단한 멍울이 만져졌습니다", CHECKS.peSummary);
  assert.doesNotMatch("배를 보겠습니다", CHECKS.peSummary);
});

test("'항목 (O): 근거' 형식에서도 대화에 없는 인용을 뺀다", () => {
  const out = dropFakeQuotes('3. ICE (O): 생각("왜 아픈지 궁금해요"), 걱정("가장 걱정되시는 건요?")\n잘한 점\n- "이렇게 물어보세요"', [{ role: "user", text: "가장 걱정되시는 건요?" }]);
  assert.doesNotMatch(out.split("\n")[0], /궁금해요/);
  assert.match(out, /가장 걱정되시는 건요/);
  assert.match(out, /이렇게 물어보세요/);
});

test("지시문: 설명 반응 예시는 학생이 그 말을 했을 때만, 코칭은 대화에 나온 것만", () => {
  const resolved = caseToPrompt(buildCase("14-headache", read("14-headache.json"), read("personas.json")));
  const p = buildSystemPrompt(resolved, { phase: "all" });
  assert.match(p, /학생이 꺼내지 않은 병 이름·입원·수술을 먼저 말하지 않는다/);
  assert.match(p, /"계획했다·안내했다"는 학생이 대화에서 그 검사 이름을 말했을 때만/);
  assert.match(p, /학생이 이미 한 질문·검사·설명\(같은 뜻 포함\)을 다시 하라고 쓰지 않는다/);
});

test("조급형 인물은 일 없는 사람에게 일 핑계를 대지 않는다", () => {
  const p = read("personas.json").personalities.find((x) => x.id === "hurried");
  assert.match(p.voice, /일이 없는 인물이면 일 핑계를 대지 않는다/);
});

test("하루 안에 시작된 급성 환자는 체중 질문이 없어도 Red Flag 를 깎지 않는다(2026-12-11 사용자 결정)", async () => {
  const { auditMarks, acuteOnset } = await import("../src/shared/scoring.js");
  const marks = Object.fromEntries(["intro", "hpi", "ice", "redflag", "pmh", "safety", "consent", "vitals", "pe1", "pe2", "rapport", "order", "empathy", "summary", "language", "closing"].map((k) => [k, "O"]));
  const talk = (onset) => [
    { role: "user", text: "언제부터 그러셨어요?" },
    { role: "assistant", text: onset },
    { role: "user", text: "열은 없으세요?" },
    { role: "assistant", text: "열은 없어요." },
  ];
  const weightCap = (h, topic = "두통") => auditMarks({ topic, marks: { ...marks } }, h).some((c) => c.key === "redflag" && /체중/.test(c.reason));
  assert.equal(weightCap(talk("2시간 전부터 그랬는데, 갑자기 시작됐어요.")), false);
  assert.equal(weightCap(talk("어젯밤부터 아프기 시작했는데요.")), false);
  assert.equal(weightCap(talk("8개월 전부터 그랬어요.")), true);
  assert.equal(weightCap(talk("2일 전 아침에 처음 그랬어요.")), true);
  // 말로 하는 대사라 한글 숫자로도 나온다(2026-12-23).
  assert.equal(weightCap(talk("두 시간 전에 갑자기 시작됐어요.")), false);
  assert.equal(weightCap(talk("두 달 전부터 그랬어요. 하루에 두 시간쯤 자요.")), true);
  // 채점표·공부 자료에 체중이 없는 실신·어지럼은 며칠 된 환자여도 깎지 않는다(2026-12-23).
  assert.equal(weightCap(talk("사흘 전에 그랬어요."), "실신"), false);
  assert.equal(weightCap(talk("8개월 전부터 그랬어요."), "어지럼"), false);
  assert.equal(acuteOnset([{ role: "assistant", text: "48시간 전부터요." }]), false);
  assert.equal(acuteOnset([{ role: "user", text: "2시간 전부터요?" }]), false);
});
