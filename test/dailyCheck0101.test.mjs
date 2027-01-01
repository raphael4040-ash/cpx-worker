// 2027-01-01 면담 점검에서 나온 대화로 만든 시험
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropDoneAdvice, isPeActionTurn } from "../src/aiLimits.js";
import { guardReply } from "../src/dxGuard.js";
import { peLocalReply } from "../src/peMatch.js";

const DIZZY = { vitals: {}, findings: { "Dix-Hallpike 검사": "오른쪽으로 시행할 때 회선성 안진", "누운 자세 머리 돌리기 검사(supine roll)": "유발되지 않는다", "자발 안진": "안정 시에는 없다", "소뇌기능(손가락코검사·빠른교대운동)": "이상 없음", "보행": "발작이 없을 때는 정상", "이경검사": "양측 고막 정상" } };
const BELLY = { vitals: {}, findings: { "복부 촉진": "우상복부에 압통이 뚜렷하다", "Murphy 징후": "양성", "늑골척추각 압통": "없음" } };

test("이름 대신 동작으로 말한 어지럼 진찰도 카드 소견으로 답한다", () => {
  for (const [q, want] of [
    ["고개 오른쪽으로 돌리고 뒤로 확 눕혀볼게요. 눈 뜨고 계세요", /회선성 안진/],
    ["반대쪽으로도 눕혀볼게요", /회선성 안진/],
    ["누운 채로 고개 왼쪽으로 돌려볼게요", /유발되지 않는다/],
    ["손가락으로 코 짚었다가 제 손가락 짚어보세요", /이상 없음/],
    ["눈 떨리는지 볼게요", /안정 시에는 없다/],
    ["귀 안 들여다볼게요", /고막 정상/],
    ["일자로 걸어보시겠어요", /발작이 없을 때는 정상/],
  ]) assert.match(peLocalReply(q, DIZZY) || "", want, q);
});

test("윗배를 누른 채 숨을 들이쉬게 하면 머피 징후로 답한다", () => {
  for (const q of ["오른쪽 윗배 누르고 있을 테니까 숨 크게 들이마셔보세요", "갈비뼈 아래 누른 채로 숨 들이쉬세요"]) assert.match(peLocalReply(q, BELLY) || "", /양성/, q);
  assert.match(peLocalReply("오른쪽 윗배 눌러볼게요", BELLY), /우상복부에 압통/);
  assert.doesNotMatch(peLocalReply("숨 크게 들이쉬세요", BELLY) || "", /양성/);
  assert.equal(peLocalReply("고개 돌리고 눕혀볼게요", BELLY), null);
});

test("말로 물어본 것은 동작 진찰로 답하지 않는다", () => {
  for (const q of ["고개 돌리고 누우면 어지러우세요?", "눈이 떨리는지 본 사람이 있어요?", "뒤로 눕혀도 괜찮으세요?"]) assert.equal(peLocalReply(q, DIZZY), null, q);
});

test("동작으로 시킨 진찰도 서술자 괄호를 받을 턴이다", () => {
  for (const q of ["제 손가락 끝만 눈으로 따라와주세요", "두 발 모으고 눈 감고 서보세요", "백에서 칠을 계속 빼보세요"]) assert.ok(isPeActionTurn(q), q);
  for (const q of ["약은 아침 식전에 드세요", "궁금하신 거 있으세요?", "일주일 뒤에 다시 봬요"]) assert.ok(!isPeActionTurn(q), q);
});

test("의심 진단 하나를 말하고 감별을 덧붙이면 환자가 그 병명만 되물을 수 있다", () => {
  const terms = ["두위현훈", "이석증"];
  const say = (student, reply) => guardReply(reply, terms, student, { phase: "pe", latinOk: [] }).reply;
  const back = "이석증이요? 하던 일은 해도 돼요?";
  assert.equal(say("귀 안에 있는 작은 돌이 제자리를 벗어난 이석증이에요. 중풍 같지는 않은데 전정신경염이나 메니에르병도 생각은 하고 있어요", back), back);
  assert.equal(say("이석증이 제일 의심돼요. 전정신경염이나 메니에르병일 수도 있고요", back), back);
  // 정답이 고른 병이 아니라 나열한 것 가운데 있으면 환자가 골라 주지 않는다.
  assert.doesNotMatch(say("전정신경염이 제일 의심돼요. 이석증이나 메니에르병도 볼게요", back), /이석증/);
  assert.doesNotMatch(say("전정신경염, 메니에르병, 이석증이 의심돼요", back), /이석증/);
  assert.doesNotMatch(say("이석증이에요? 전정신경염, 메니에르병이에요?", back), /이석증/);
});

test("이미 한 말을 그대로 해 보라는 개선점은 뺀다", () => {
  const messages = [{ role: "user", text: "피검사하고 배 초음파 지금 해볼게요. 괜찮으시겠어요?" }, { role: "user", text: "검사는 안 해도 돼요" }];
  const make = (...l) => `개선점\n${l.join("\n")}\n\n임상추론 코칭\n감별진단: 담낭염`;
  const same = '- "피검사하고 배 초음파 지금 해볼게요. 괜찮으시겠어요?"라며 환자에게 먼저 부드럽게 확인하는 말을 건네면 더 좋겠다.';
  const other = '- "금식하시고 수액부터 맞을게요"라고 안내하면 환자가 안심한다.';
  assert.equal(dropDoneAdvice(make(same, other), messages), make(other));
  assert.equal(dropDoneAdvice(make(same), messages), make(same));
  const critic = '- "검사는 안 해도 돼요"라고 안심시키기보다 검사를 권하는 말을 건네면 더 좋겠다.';
  assert.equal(dropDoneAdvice(make(critic, other), messages), make(critic, other));
});
