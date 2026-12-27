// 2026-12-27 매일 면담 점검 — 설명 턴의 엉뚱한 괄호, 지어낸 검사 결과, 환자가 말한 신호어
import test from "node:test";
import fs from "node:fs";
import assert from "node:assert/strict";
import { dropRoleTags, dropScenarioIds, dropStudentEcho, dropTestResultNarration, isPeActionTurn, missingPeNarration } from "../src/aiLimits.js";
import { orientationNote, peLocalReply } from "../src/peMatch.js";

test("의심 진단을 말하며 감별을 확인하겠다는 말은 진찰이 아니다", () => {
  assert.ok(!isPeActionTurn("소변 내려가는 길에 돌이 걸린 요로결석 같아요. 맹장염이나 콩팥 염증도 확인할게요"));
  assert.ok(!isPeActionTurn("기면증 같아요. 수면무호흡도 확인할게요"));
  for (const t of ["무릎이 부은 것 같아요. 눌러볼게요", "심장 소리 들을게요", "피부 살짝 꼬집을게요", "제가 누를 테니까 버텨보세요"]) assert.ok(isPeActionTurn(t), t);
  assert.ok(!isPeActionTurn("더 하실 말씀 들을게요. 편하게 얘기하세요"));
});

test("진찰 시작 안내는 '진찰' 신호에만 남긴다", () => {
  const guide = "(진찰을 시작합니다. 활력징후는 지시문에 있습니다. 진찰할 부위와 방법을 말씀하세요.)";
  assert.equal(dropStudentEcho(guide, "진찰"), guide);
  assert.equal(dropStudentEcho(`${guide} 네.`, "요로결석 같아요"), "네.");
});

test("학생이 한 설명 문장에 '특이소견 없음'을 붙인 괄호는 뺀다", () => {
  const said = "작은 돌이면 물 많이 드시고 약 먹으면서 빠지길 기다리고, 크면 깨거나 빼내야 해요";
  assert.equal(dropStudentEcho(`(${said}: 특이소견 없음) 네, 알겠습니다.`, said), "네, 알겠습니다.");
  const exam = "(소리굽쇠를 엄지발가락에 대볼게요: 특이소견 없음)";
  assert.equal(dropStudentEcho(exam, "소리굽쇠를 엄지발가락에 대볼게요"), exam);
});

test("신경 검사 계획에 결과를 지어내면 뺀다", () => {
  assert.equal(dropTestResultNarration("(신경전도검사: 양측 하지의 감각신경에서 축삭 손상 소견 관찰됨)"), "네, 알겠습니다.");
  const pe = "(감각 검사: 양쪽 발바닥 감각 저하)";
  assert.equal(dropTestResultNarration(pe), pe);
});

test("환자가 신호어나 연기 지시를 말하지 않는다", () => {
  assert.equal(dropRoleTags("진찰"), "네, 알겠습니다.");
  assert.equal(dropRoleTags("(기대하던 것을 묻는 학생의 마지막 질문에 답한다) 피곤한 이유를 알고 싶어요."), "피곤한 이유를 알고 싶어요.");
  assert.equal(dropRoleTags("(학생을 바라보며) 네."), "(학생을 바라보며) 네.");
});

test("방광이 찼는지 보겠다는 말에 치골상부 소견을 답한다", () => {
  const pe = { findings: { "복부 촉진": "부드럽다", "치골상부 촉진·타진": "방광은 비어 있다", "하지 부종": "없음" } };
  const r = peLocalReply("아랫배 눌러서 방광 찼는지 볼게요", pe) || "";
  assert.match(r, /방광은 비어 있다/);
});

test("대답에 이름을 붙인 괄호는 대답만 남긴다", () => {
  assert.equal(dropRoleTags("(관절약 중단: 네, 알겠습니다.)\n(소변 양 측정: 네, 잘 챙겨볼게요.)").replace(/\s+/g, " "), "네, 알겠습니다. 네, 잘 챙겨볼게요.");
  assert.equal(dropRoleTags("(복부 촉진: 압통이 없다.)"), "(복부 촉진: 압통이 없다.)");
});

test("갑상선 앞에 붙인 목은 다른 부위로 세지 않고, 시작 안내만 온 답은 다시 받는다", () => {
  const pe = { findings: { "갑상선 촉진": "비대 없음", "손 떨림": "없음" } };
  assert.equal(peLocalReply("목 갑상선 만져볼게요", pe), "(갑상선 촉진: 비대 없음)");
  assert.ok(missingPeNarration("(진찰을 시작합니다. 활력징후는 지시문에 있습니다. 진찰할 부위와 방법을 말씀하세요.)"));
});

test("지남력이 정상인 카드는 날짜를 맞게 답하라고 안내한다", () => {
  const now = Date.parse("2026-12-27T15:00:00+09:00");
  assert.match(orientationNote("오늘 며칠이에요?", now, { "인지 — 지남력": "정상" }), /예: "12월 27일이요"/);
  assert.doesNotMatch(orientationNote("오늘 며칠이에요?", now, { "지남력": "날짜를 틀리게 말한다" }), /예:/);
});

test("지시문 예시에 특정 병 이름이 든 환자 대사가 없다 — 당뇨 설명에 '뇌출혈이요?'라고 되물었다", () => {
  const src = fs.readFileSync(new URL("../src/interviewPrompt.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /뇌출혈이요/);
});

test("환자 대답 앞의 검사 결과 안내는 빼고, 안내만 있는 답은 둔다", () => {
  assert.equal(dropRoleTags("(검사 결과는 이 자리에서 제공되지 않습니다) 네, 갈게요."), "네, 갈게요.");
  assert.equal(dropRoleTags("(검사 결과는 이 자리에서 제공되지 않습니다.)"), "(검사 결과는 이 자리에서 제공되지 않습니다.)");
});

test("채점문에서 시나리오 내부 이름만 빼고 기록 블록은 둔다", () => {
  const rec = '```cpx-record\n{"dx":"(mood-grief)"}\n```';
  assert.equal(dropScenarioIds(`정상 애도 반응(Mood-grief)과 우울장애(Major depressive disorder)\n${rec}`, ["mood-mdd", "mood-grief"]), `정상 애도 반응과 우울장애(Major depressive disorder)\n${rec}`);
  assert.equal(dropScenarioIds("흉부 X선(X-ray)", ["mood-grief"]), "흉부 X선(X-ray)");
});

test("변화 단계가 있는 카드는 중요도·자신감 점수에 숫자로 답하게 한다", () => {
  const src = fs.readFileSync(new URL("../src/interviewPrompt.js", import.meta.url), "utf8");
  assert.match(src, /고려\|준비.*lines\.push\(`중요도·자신감을 점수/);
});
