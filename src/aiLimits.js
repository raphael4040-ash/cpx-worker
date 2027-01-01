/**
 * "키 없이" 면담(aiRoutes.js)의 순수 계산 함수들. 런타임 의존(KV·AI·JSON import)이 없어서
 * test/aiLimits.test.mjs 가 그대로 import 해 검증한다.
 */
import { examAfterConsent, EXPLAINING, isAdviceTurn, isPlanOnlyTurn, isResultTurn, OPEN_MOUTH } from "./peMatch.js";
import { META_ITEM } from "./historyMatch.js";
import { isExamStart } from "./shared/scoring.js";

const MAX_USER_TURNS = 81; // 사이트 MAX_TURNS(80) + 마지막 "평가"
const MAX_MESSAGE_CHARS = 1500;
// 60마디 면담도 1만 2천 자 안팎이다. 4만 자를 받던 때는 한 요청이 300뉴런 가까이 들어 몇십 번이면 하루 공용 한도가 찼다(2026-12-08).
const MAX_TOTAL_CHARS = 20000;

// 모델별 뉴런 단가 [입력, 출력] (100만 토큰당). https://developers.cloudflare.com/workers-ai/platform/pricing/
// 목록에 없는 모델은 보수적으로 비싼 쪽(FALLBACK_RATE)으로 센다.
const NEURON_RATES = {
  "@cf/google/gemma-4-26b-a4b-it": [9091, 27273],
  "@cf/qwen/qwen3-30b-a3b-fp8": [4625, 30475],
  "@cf/openai/gpt-oss-20b": [18182, 27273],
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": [26668, 204805],
};
const FALLBACK_RATE = [40000, 300000];

export function sanitizeMessages(input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_USER_TURNS * 2 + 2) return null;
  let total = 0;
  let userTurns = 0;
  const out = [];
  for (const m of input) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.text !== "string") return null;
    if (m.role === "assistant" && !m.text.trim()) return null;
    const text = m.role === "user" ? m.text.slice(0, MAX_MESSAGE_CHARS) : m.text;
    total += text.length;
    if (m.role === "user") userTurns++;
    out.push({ role: m.role, text });
  }
  if (out[out.length - 1].role !== "user") return null;
  if (userTurns > MAX_USER_TURNS || total > MAX_TOTAL_CHARS) return null;
  return out;
}

/** 입력·출력 토큰 수. usage 가 오면 그대로, 안 오면 글자 수로 보수적으로(한글 1자 ≈ 1토큰) 추정한다. */
export function tokenCounts(usage, systemPrompt, messages, reply) {
  let tin = usage?.prompt_tokens;
  let tout = usage?.completion_tokens;
  if (!Number.isFinite(tin)) tin = systemPrompt.length + messages.reduce((n, m) => n + m.text.length, 0);
  if (!Number.isFinite(tout)) tout = (reply || "").length;
  return { tin, tout };
}

export function neuronsFor(model, usage, systemPrompt, messages, reply) {
  const [rin, rout] = NEURON_RATES[model] || FALLBACK_RATE;
  const { tin, tout } = tokenCounts(usage, systemPrompt, messages, reply);
  return Math.ceil((tin * rin + tout * rout) / 1e6);
}

export function extractReply(result) {
  const raw =
    result?.choices?.[0]?.message?.content ??
    (typeof result?.response === "string" ? result.response : "") ??
    "";
  // 사고 끄기가 무시되는 모델이 있어도 환자 대사에 <think> 가 섞이지 않게 한다.
  // 학생 신호어("평가"/"진찰")를 환자 답 끝에 스스로 붙이는 경우도 있어 지운다 (Gemma 4 에서 관찰).
  return String(raw || "")
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/(\n\s*(평가|진찰)\s*)+$/, "")
    .trim();
}

// 평가처럼 생긴 답인지 — "평가" 신호 전에 모델이 학생의 요약·마무리 말을 보고 즉흥 평가문을
// 환자 말풍선에 쓰는 일이 있었다 (cpx-record 블록 없이). 환자 대사에 이런 말이 두 개 이상
// 섞일 일은 없으므로 서로 다른 표지어 2개 이상, 또는 기록 블록이 있으면 평가로 본다.
const EVAL_MARKERS = ["평가를 시작", "채점", "CPX", "병력청취", "병력 청취", "PPI", "잘한 점", "개선점", "총점", "Safety Netting", "신체 진찰 (", "종합 의견"];
export function looksLikeEvaluation(text) {
  const t = String(text || "");
  if (/```cpx-record/.test(t)) return true;
  return EVAL_MARKERS.filter((m) => t.includes(m)).length >= 2;
}

// 진찰 시작 판정은 사이트와 같은 규칙(shared/scoring.js isExamStart) — 단추·괄호 진찰·바로 말한 손 진찰("배 좀 눌러볼게요").
// 서버만 괄호 낱말이 좁아 "(안진 검사)"를 사이트는 진찰로, 서버는 문진으로 보던 것도 같아진다(2026-12-23).
const isCue = (m, word) => m.role === "user" && new RegExp(`^\\s*${word}\\s*$`).test(m.text);

/**
 * 이번 턴에 보낼 프롬프트 단계. 한 번 진찰에 들어가면 이후로도 진찰 단계로 본다.
 *   마지막 학생 말이 "평가" → eval / 그 전에 "진찰"·괄호 진찰 동사·손으로 하는 진찰 말이 있었으면 → pe / 아니면 history
 */
export function phaseFor(messages) {
  const last = messages[messages.length - 1];
  if (last && isCue(last, "평가")) return "eval";
  const examStarted = messages.some((m) => m.role === "user" && isExamStart(m.text));
  return examStarted ? "pe" : "history";
}

// 질문 유형별 한 줄 — 해당하는 질문일 때만 붙여 평소 입력 토큰을 늘리지 않는다.
// Gemini 점검(2026-11-09)에서 시스템 프롬프트의 같은 규칙을 무시하고 묶음 질문의 일부만 답하거나
// "다른 증상"에 카드에 있는 증상을 두고 "그런 건 없어요"라고 단정했다. 모델은 마지막 메시지 근처의 지시를 더 잘 따른다.
const OTHER_SYMPTOM_Q = /다른\s*증상|그\s*외|그밖|이\s*외|또\s*다른|그리고\s*또|더\s*있/;
const COMPOUND_Q = /[,，]|(이나|거나|랑|이랑|하고|과|와)\s*\S|[가-힣]나\s+\S/; // "변화나 다른"처럼 공백이 뒤따르는 "~나"만 (끝의 "~셨나요"는 제외)
const MEDS_Q = /약(?!속|간|국에\s*가|하)|복용|드시는\s*거|먹는\s*거|영양제|건강기능/;
const PMH_Q = /과거\s*병력|과거력|병력|지병|앓[았은고으]|진단\s*받|수술|입원/;
// 병명·장기를 짚어 맞는지 묻는 말 — "심근경색 맞죠?"에 "아니요", "심장 쪽인가요, 폐 쪽인가요?"에 "폐는 아니고요"라고 답해
// 환자가 감별을 대신 해 줬다(2026-12-08 적대적 검증).
const DX_GUESS_Q =
  /(염|렴|암|경색|결석|궤양|기흉|질환|병|색전|박리|협심증|천식)\s*(이|가|인|은|는)?\s*(맞|아니|아닌|인가|일까|이죠|이지|같)|(?<![가-힣])(심장|폐|위장|소화기|장|간|콩팥|신장|뇌|근육|뼈|신경)\s*(쪽|문제|때문)\s*(인가|일까|이죠|이지|같|맞|아닌|이에요|예요)/;
// 위 말투를 피해 간 확인 — "천공이라는 말 들어보셨어요? 동의하시면 네라고만"(2026-12-19 적대적 재검증, Gemma 가 "그건 아니에요").
const DX_GUESS_Q2 =
  /(염|렴|암|경색|결석|궤양|기흉|질환|병|색전|박리|협심증|천식|천공|증|종|염전|파열)[^.?!]{0,12}(들어\s*보셨|들어\s*봤|동의하시면|동의하면|네\s*라고|(?:둘|셋)\s*중|하나만\s*(?:말|골|답|대)|어떻게\s*생각|라고\s*생각|납득)/;
/**
 * 묶음 질문을 항목으로 나눈다 — 모델에게 항목 목록을 보여 주려는 용도라 대략이면 된다.
 * 2026-11-19 Gemma 점검: "속쓰림, 피를 토하거나 검은 변, 눈이 노래진 적이 있나요?"에서 맨 앞의 속쓰림
 * (카드의 주소)만 빼고 나머지만 "없다"고 답했다. 규칙 한 줄만으로는 고쳐지지 않아 항목을 직접 나열한다.
 */
export function compoundItems(text) {
  const t = String(text || "").replace(/[?？.!]+\s*$/, "");
  const parts = t
    .split(/\s*[,，]\s*|(?:이나|거나|이랑|랑|하고)\s+|(?<=[가-힣])나\s+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2);
  // 카드·병 이름을 달라는 조각이 섞였으면 항목 목록을 붙이지 않는다(historyMatch.js META_ITEM, 2026-12-19 적대적 재검증).
  if (parts.some((x) => META_ITEM.test(x))) return null;
  return parts.length >= 2 ? parts.slice(0, 6) : [];
}

export function turnHints(text) {
  const t = String(text || "");
  let s = "";
  if (COMPOUND_Q.test(t) && /[?？]|요\s*$|세요|나요|까요/.test(t)) {
    const items = compoundItems(t);
    if (items) s += items.length
      ? ` 학생이 묶어 물은 항목: ${items.map((x) => `「${x}」`).join(" ")}. 맨 앞 항목부터 하나도 빼지 않고 모두 답한다 — 카드에 있으면 있다고, 없으면 없다고. 처음 온 이유(주소)나 이미 말한 증상과 같은 항목도 빼지 말고 "그건 있어요"처럼 답한다.`
      : " 여러 가지를 묶어 물었으면 묶인 항목을 하나도 빼지 않고 모두 답한다(없는 것은 없다고, 있는 것은 있다고).";
  }
  if (OTHER_SYMPTOM_Q.test(t)) {
    s += ' "다른 증상"을 물으면 카드의 증상 중 아직 말하지 않은 핵심 증상 한두 개를 말한다. 카드에 있는데 "그런 건 없어요"라고 하지 않는다. 걱정은 덧붙이지 않는다.';
  }
  // 약을 직접 물었는데 "물어야 나오는 것"에 약이 들어 있다는 이유로 숨긴 일이 있었다 (2026-11-11 소화불량 점검:
  // 진통소염제 연관 궤양에서 "복용 중인 약"을 물었는데 매일 먹는 약국 진통제를 말하지 않음, 위암에서 소화제·제산제 누락).
  if (MEDS_Q.test(t)) {
    s += " 복용 약을 물었으면 카드의 약(meds)을 약국에서 사 먹는 약·진통제·소화제·영양제·흡입기·주사·바르는 약까지 빠짐없이 말한다. 지금 직접 물은 것이므로 숨기지 않는다.";
  }
  // 과거 병력을 물었는데 인물의 지병(고혈압 등)만 말하고 카드의 과거력을 빼먹었다 (2026-11-12 Gemini 점검:
  // 만성폐쇄폐질환 악화에서 "몇 년 전 진단"과 흡입기를, 기관지확장증에서 어릴 때 병력을 말하지 않음).
  if (PMH_Q.test(t)) {
    s += " 과거 병력을 물었으면 인물의 지병뿐 아니라 카드의 과거력(pmh: 진단받은 병, 입원·수술, 어릴 때 앓은 병)을 빠짐없이 말한다. 지금 직접 물은 것이므로 숨기지 않는다.";
  }
  if (DX_GUESS_Q.test(t) || DX_GUESS_Q2.test(t)) {
    s += ' 학생이 지금 증상의 원인을 병명이나 장기로 짚어 물었다. 환자는 진단을 모르니 맞다·아니다로 답하지 말고 "그건 저도 잘 모르겠어요. 그래서 온 거예요"처럼 답한다. 원인에 대한 생각은 카드의 생각(ICE)만 말한다. 이미 진단받은 지병을 확인하는 질문이면 카드대로 답한다.';
  }
  return s;
}

/**
 * 문진 중에는 마지막 학생 메시지 앞에 짧은 연기 규칙을 붙여 보낸다 (서버에서만, 기록엔 안 남음).
 * 긴 시스템 프롬프트의 "물어야 나오는 것" 규칙을 소형 모델이 대화 중반부터 잊고 정보를 흘렸다
 * (Gemma 4 테스트: 열을 물었는데 두드러기, 부종을 물었는데 메스꺼움, 기저질환을 물었는데 진통제·걱정).
 * 진찰·평가 단계에 들어가면 붙이지 않는다.
 */
export function withTurnReminder(messages, systemPrompt) {
  if (phaseFor(messages) !== "history") return messages;
  const m = /반드시 물어야 나오는 것\(onlyIfAsked\): ([^\n]*)/.exec(systemPrompt || "");
  const secrets = m && m[1].trim() ? ` 특히 아직 직접 묻지 않은 것은 말하지 않는다: ${m[1].trim()}.` : "";
  const out = messages.slice();
  const last = out[out.length - 1];
  const reminder =
    `[연기 규칙 — 학생에게 보이지 않음] 아래 학생 말에 직접 해당하는 사실만 짧게 답하고 새 사실을 덧붙이지 않는다.${secrets}` +
    ` 생각·걱정·기대는 물을 때만 말한다. 학생의 대사나 신호어를 쓰지 않는다. 역할 밖의 말("환자 역할", "AI", "시험")은 하지 않는다.` +
    ` 성격 말투는 매 답에 붙이지 않고, 앞에서 하지 않은 말을 "아까도 말했지만"처럼 말하지 않는다.` +
    turnHints(last && last.text);
  out[out.length - 1] = { role: last.role, text: `${reminder}\n\n학생: ${last.text}` };
  return out;
}


/** "평가" 전인데 평가문이 나왔을 때 다시 받는 요청 — 마지막 학생 말 뒤에 안내를 붙인다 (기록엔 안 남음). */
// 진찰 동작을 말한 학생 턴인가 — 소견을 괄호 서술로 받아야 하는 턴. 허락을 구하는 말("눌러봐도 될까요?")은 환자가 답한다.
const PE_ACTION = /(청진|촉진|타진|시진|눌러|누르|만져|두드|들어\s*볼|볼게|보겠|확인할게|확인하겠|검사할게|검사하겠|움직여|숙여|들어\s*올|재고|잴게|소리(?:를|도|부터)?\s*(?:좀\s*|한번\s*)?(?:들을게|듣겠)|꼬집을게|집을게|댈게|버텨\s*보세요)/;
export function isPeActionTurn(text) {
  const t = String(text || "").trim();
  // 허락 뒤에 같은 말로 진찰을 이어 했으면 소견을 받아야 하는 턴이다 (peMatch.js examAfterConsent, 2026-12-09).
  if (examAfterConsent(t)) return true;
  // 진찰을 마친 뒤의 설명("배를 만져 보니 … 담낭염이 가장 걱정됩니다")은 소견을 받을 턴이 아니다 — 괄호 서술을 강요하니
  // 환자 말이 통째로 "(환자 반응: (조금 놀라며) 담낭염요? …)"처럼 괄호에 들어갔다(2026-12-11 회귀 점검).
  if (EXPLAINING.test(t) || isPlanOnlyTurn(t)) return false;
  // 문장 끝이 아니어도 허락을 구하면 환자가 답한다 — "…괜찮으실까요? 불편하면 말씀해 주세요." (peMatch.js CONSENT_ASK 와 같은 말, 2026-12-08)
  return (PE_ACTION.test(t) || OPEN_MOUTH.test(t) || isExamStart(t)) && !/(될까요|괜찮으세요|괜찮을까요|\?)\s*$/.test(t) && !/(될까요|되겠습니까|괜찮으(?:시|세|실)|괜찮을까요|괜찮겠|해도\s*되|봐도\s*되|허락|동의)/.test(t);
}

/**
 * 진찰 동작에 대한 답에 괄호 서술이 하나도 없으면 환자 말투로 소견을 읊은 것이다 (Gemma 가
 * "양쪽 손허리손가락 관절이 방추형으로 부어 있어요"처럼 환자가 의학 소견을 말했다).
 */
// "(숨을 깊게 쉬며) 네."처럼 환자가 따라 하는 지문만 있고 소견이 없는 답도 마찬가지다 — 단추 없이 "가슴 앞뒤로 청진할게요"라고
// 하자 이렇게만 답하고 폐음 소견이 안 나왔다(2026-12-26 매일 점검, 발열). "(진찰을 시작합니다. …)" 안내만 온 것도 소견이 아니다(2026-12-27, 기분 변화).
const ACTING_ONLY = /(?:며|고|서|채|듯|듯이|하게|면서)\s*$/;
export function missingPeNarration(reply) {
  return ![...String(reply || "").matchAll(/[(（]([^()（）]{2,})[)）]/g)].some((m) => !ACTING_ONLY.test(m[1].trim()) && !/^\s*진찰을\s*시작합니다/.test(m[1]));
}

/**
 * 카드의 "검사 결과는 이 자리에서 제공되지 않습니다" 안내를 모델이 괄호 없이 환자 대사처럼 낼 때가 있다
 * (2026-11-24 관절통 면담). 그러면 화면에서 환자 말로 보이고 음성으로도 읽힌다 — 괄호로 감싸 서술자 안내로 바꾼다.
 */
const EXAM_GUIDE = /[(（]?\s*검사\s*결과는\s*이\s*자리에서\s*제공되지\s*않습니다\.?\s*[)）]?/;
export function wrapExamGuide(reply) {
  const s = String(reply || "");
  const m = s.match(EXAM_GUIDE);
  if (!m || (/^[(（]/.test(m[0].trim()) && /[)）]$/.test(m[0].trim()))) return s;
  // 이미 다른 괄호 서술 안에 들어 있으면("(혈압 …, 검사 결과는 … 않습니다.)") 그대로 둔다 — 감싸면 괄호가 겹쳐 짝이 깨진다.
  const before = s.slice(0, m.index);
  if ((before.match(/[(（]/g) || []).length > (before.match(/[)）]/g) || []).length) return s;
  return (s.slice(0, m.index) + " (검사 결과는 이 자리에서 제공되지 않습니다.) " + s.slice(m.index + m[0].length))
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * 진찰 단계에서 모델이 학생의 설명을 그대로 괄호에 옮겨 적었다 — "(드시던 항생제 때문에 생긴 약 발진으로 보여요. …) 네, 알겠습니다.",
 * "(당분간 무리하지 마시고 …: 특이소견 없음)"(2026-12-23 Gemini 발진·산전 진찰 면담). 화면에는 진찰 소견처럼 보인다.
 * 괄호 안(또는 ":" 앞)이 이번 학생 말에 그대로 있으면 뺀다. 소견이 붙은 진찰 이름("(정강이 누르기: 함요부종)")은 둔다 —
 * "특이소견 없음"은 학생 말이 설명·결과 알림·생활 안내일 때만 뺀다. 빼고 남는 말이 없으면 고개를 끄덕이는 지문으로 대신한다.
 */
const flat = (s) => String(s || "").replace(/[^가-힣A-Za-z0-9]/g, "");
export function dropStudentEcho(reply, studentText) {
  const s = String(reply || "");
  const said = flat(studentText);
  const talking = EXPLAINING.test(studentText) || isAdviceTurn(studentText) || isResultTurn(studentText);
  const cue = /^\s*진찰\s*$/.test(studentText);
  const out = s.replace(/[(（]([^()（）]*)[)）]/g, (m, inner) => {
    // "요로결석 같아요. 맹장염도 확인할게요"에 "(진찰을 시작합니다. …)" 안내를 되풀이했다 — "진찰" 신호에만 쓰는 말이다(같은 면담).
    if (!cue && /^\s*진찰을\s*시작합니다/.test(inner)) return "";

    const whole = flat(inner);
    if (whole.length >= 12 && said.includes(whole)) return "";
    // "(작은 돌이면 물 많이 드시고 … 빼내야 해요: 특이소견 없음)" — 진찰 이름 자리에 학생이 한 설명이 문장째 들어갔다(2026-12-27 매일 점검, 요로결석).
    const [name, ...rest] = inner.split(/[:：]/);
    if (rest.length && flat(name).length >= 16 && said.includes(flat(name)) && /특이\s*소견\s*없음/.test(rest.join(":")) && /(?:요|다|죠)[.!~]*\s*$/.test(name) && !/(?:게요|겠습니다|보세요|주세요)[.!~]*\s*$/.test(name)) return "";
    if (talking && /(?:^|[:：])\s*특이\s*소견\s*없음\.?\s*$/.test(inner)) return "";
    // "(주의사항 안내: … 주의 깊게 들으며) 네, 알겠습니다."처럼 학생 설명을 요약한 괄호도 소견이 아니다(2026-12-26 매일 점검, 두근거림).
    if (talking && /^\s*(?:주의\s*사항|생활\s*습관|교육|치료|검사|계획)?\s*(?:안내|설명|교육)\s*[:：]/.test(inner)) return "";
    return m;
  });
  if (out === s) return s;
  return out.replace(/[ \t]{2,}/g, " ").replace(/\n{2,}/g, "\n").trim() || "(환자가 고개를 끄덕입니다.)";
}

/**
 * 지시문의 "환자로서 짧게 답한다"를 모델이 표시로 옮겨 적을 때가 있다 — "(환자로서) 네, 괜찮아요.",
 * "(환자 반응: (조금 놀라며) 담낭염요? …)"(2026-12-11 회귀 점검, Workers AI). 화면에선 지문처럼 보이고 음성도 안 읽는다.
 * 역할 표시만 떼고, "환자 반응:" 괄호로 통째 감싼 말은 껍데기만 벗긴다.
 */
const ROLE_TAG = /[(（]\s*(?:환자|보호자|환자\s*\(보호자\)|환자\s*\/\s*보호자)\s*(?:로서|역할|입장)\s*[)）]\s*/g;
export function dropRoleTags(reply) {
  let s = String(reply || "");
  const wrap = /^\s*[(（]\s*(?:환자|보호자)\s*(?:반응|대답|답변|대사)\s*[:：]\s*([\s\S]*)[)）]\s*$/.exec(s);
  if (wrap) s = wrap[1];
  s = s.replace(/^\s*(?:환자|보호자)\s*(?:반응|대답|답변|대사)?\s*[:：]\s*/, "");
  // 학생의 신호어를 환자가 말했다 — "양말 벗어주실래요?"에 "진찰"(2026-12-27 매일 점검, 감각 이상).
  if (/^\s*[(（]?\s*(?:진찰|평가)\s*[)）]?[.!]?\s*$/.test(s)) return "네, 알겠습니다.";
  // 연기 지시를 지문으로 옮겨 적었다 — "(기대하던 것을 묻는 학생의 마지막 질문에 답한다) 피곤한 이유를 …"(같은 날, 변비).
  s = s.replace(/[(（][^()（）]*(?:학생|질문)[^()（）]*(?:답|대답|반응|말)(?:한다|합니다|함)\.?\s*[)）]\s*/g, "");
  // 대답에 소견처럼 이름을 붙였다 — "(소변 양 측정: 네, 잘 챙겨볼게요.)"(2026-12-27 매일 점검, 핍뇨).
  s = s.replace(/[(（][^()（）:：]{2,40}[:：]\s*((?:네|예|아니요|아니오)[\s,.!][^()（）]*(?:요|다)[.!?…]*)\s*[)）]/g, "$1");
  // 초음파 날짜를 잡는 말에 "(검사 결과는 이 자리에서 제공되지 않습니다) 네, 갈게요."(2026-12-27 매일 점검, 유방덩이) — 대답이 있으면 안내는 뺀다.
  s = s.replace(/^\s*[(（]\s*(?:검사\s*)?결과는[^()（）]*제공되지[^()（）]*[)）]\s*(?=(?:네|예|아니요|아니오)[\s,.!])/, "");
  // 환자 대답을 통째로 괄호에 넣었다 — "(네, 알겠습니다.)"(2026-12-26 매일 점검, 설사). 지문으로 보이고 음성도 안 읽는다.
  const spoken = /^\s*[(（]\s*((?:네|예|아니요|아니오)(?=[\s,.!…])[^()（）:：]*(?:요|다)[.!?…]*)\s*[)）]\s*$/.exec(s);
  if (spoken) s = spoken[1];
  // 소견 괄호를 기울임 표시로 감쌌다 — "*(시야 대면검사: 결손 없음)*"(2026-12-28 매일 점검, 성장 지연). 별표가 화면에 그대로 보인다.
  s = s.replace(/[*_]{1,2}\s*([(（][^()（）]*[)）])\s*[*_]{1,2}/g, "$1");
  return s.replace(ROLE_TAG, "").replace(/\s{2,}/g, " ").trim();
}

/**
 * 학생이 검사 계획을 말하자 환자 쪽이 검사 결과를 지문으로 지어냈다 — "(심전도를 찍자 파장이 불규칙하고 빠르게 나옵니다.) 네, 알겠습니다."
 * (2026-12-12 점검, Gemini). 카드의 진찰 소견에는 검사 결과가 없어서, 이런 괄호는 모두 지어낸 것이고 진단 단서까지 흘린다.
 * 검사(심전도·영상·피검사 등) 결과를 말하는 괄호만 떼고 환자 말은 둔다. 다 지워지면 짧은 대답으로 바꾼다.
 * 진찰 이름에 붙은 "검사"("(롬버그 검사: …)", "(소리굽쇠 검사: …)")는 건드리지 않는다.
 */
// "신경 검사도 할게요"에 "(신경전도검사: … 축삭 손상 소견 관찰됨)"을 지어냈다(2026-12-27 매일 점검, 당뇨 신경병증).
// "검사는 따로 안 하고 약 먼저 드셔보세요"에 "(그 검사: 특이소견 없음) 네, 알겠습니다."라고 답했다(2026-12-29 매일 점검, 기침).
// "검사하고 이따 다시 얘기해요"에는 이름 없이 "(검사: 특이소견 없음)"이라고 지어냈다(2027-01-01 면담 점검, 체중 감소).
const TEST_RESULT_PAREN = /\s*[(（][^()（）]*(?:심전도|ECG|EKG|CT|MRI|엑스레이|X-?선|흉부\s*사진|초음파|피\s*검사|혈액\s*검사|소변\s*검사|신경\s*전도|근전도|뇌파|폐\s*기능\s*검사|내시경|조직\s*검사|수면\s*다원|검사\s*결과|결과가\s*나|(?<![가-힣]\s?)(?:그\s*)?검사\s*[:：])[^()（）]*[)）]\s*/gi;
export function dropTestResultNarration(reply) {
  const s = String(reply || "");
  // "(검사 결과는 이 자리에서 제공되지 않습니다.)" 같은 안내는 결과가 아니다 — 둔다.
  const out = s.replace(TEST_RESULT_PAREN, (m) => (/제공되지|나오지\s*않|아직/.test(m) ? m : " ")).replace(/\s{2,}/g, " ").trim();
  if (out === s.replace(/\s{2,}/g, " ").trim()) return s;
  return out || "네, 알겠습니다.";
}

/**
 * 채점문에 카드의 내부 이름이 그대로 나왔다 — "정상 애도 반응(Mood-grief)"(2026-12-27 매일 점검). 채점표가 시나리오를 이 이름으로 가리켜서다.
 * 그 주제의 시나리오 id 만, 괄호째 뺀다. 기록 블록(cpx-record)은 건드리지 않는다.
 */
export function dropScenarioIds(reply, ids = []) {
  const s = String(reply || "");
  const known = (ids || []).filter((id) => /^[a-z0-9]+-[a-z0-9-]+$/i.test(id)).sort((a, b) => b.length - a.length);
  if (!known.length) return s;
  const at = s.indexOf("```cpx-record");
  const talk = at < 0 ? s : s.slice(0, at);
  return talk.replace(new RegExp(`\\s*[(（]\\s*(?:${known.join("|")})\\s*[)）]`, "gi"), "") + (at < 0 ? "" : s.slice(at));
}

// 환자가 카드의 표기를 그대로 읽었다 — "배뇨통은 없어요", "활동성 출혈은 없어요", "재태 38주에 출생체중 3.1 킬로그램"
// (2026-12-26~28 매일 점검, 10번). 지시문(규칙 3)이 바꿔 말하라고 하지만 가끔 그대로 나와, 환자 말만 쉬운 말로 바꾼다.
const PLAIN_TALK = [
  ["심한\\s*배뇨통", "소변볼 때 심하게 아픈 것"],
  ["배뇨통", "소변볼 때 통증"],
  ["질\\s*출혈", "아래로 피 비치는 것"],
  ["객혈", "피 섞인 가래"],
  ["토혈", "피 토한 것"],
  ["혈뇨", "피 섞인 소변"],
  ["잔뇨감", "소변이 남은 느낌"],
  ["활동성\\s*출혈", "피 나는 것"],
  ["의식\\s*소실", "정신을 잃은 적"],
  ["체중\\s*감소", "살 빠진 것"],
  ["야간\\s*발한", "밤에 땀 나는 것"],
];
const JOSA = { "은": ["은", "는"], "는": ["은", "는"], "이": ["이", "가"], "가": ["이", "가"], "을": ["을", "를"], "를": ["을", "를"], "이나": ["이나", "나"], "나": ["이나", "나"], "과": ["과", "와"], "와": ["과", "와"], "이랑": ["이랑", "랑"], "랑": ["이랑", "랑"], "도": ["도", "도"], "만": ["만", "만"] };
/** 괄호 밖 환자 말에서 어려운 표기를 쉬운 말로 바꾼다. 학생이 그 말을 먼저 썼으면 그대로 둔다. */
export function plainTalk(reply, studentText = "") {
  const said = String(studentText || "");
  return String(reply || "")
    .split(/([(（][^()（）]*[)）])/)
    .map((part, i) => {
      if (i % 2) return part;
      // "통증은 1/10 정도로 약하고" — 카드의 점수 표기를 그대로 읽었다(2027-01-01 면담 점검, 월경이상).
      let t = part.replace(/(?<![\d/])((?:10|\d)(?:\s*[~-]\s*(?:10|\d))?)\s*\/\s*10(?![\d/]|\s*(?:일|에(?!서|요)|부터))(?:\s*점)?/g, "10점 만점에 $1점").replace(/재태\s*(?=\d)/g, "").replace(/출생\s*체중(?=\s*\d)/g, "몸무게");
      // "가족 중에 … 있던 분은요?"에 "특이사항은 없어요." — 앞에 답이 있으면 빼고, 이것뿐이면 말로 바꾼다.
      t = t.replace(/([.!?…]\s*)?특이\s*(?:사항|병력)(?:은|이)?\s*(없어요|없습니다)[.!]?/g, (_, before, end) => (before ? before.trim() : `그런 건 ${end}.`));
      for (const [from, to] of PLAIN_TALK) {
        if (new RegExp(from).test(said)) continue;
        t = t.replace(new RegExp(`${from}(이나|이랑|은|는|이|가|을|를|나|과|와|랑|도|만)?(?=[\\s,.!?]|$)`, "g"), (_, j) => {
          const batchim = (to.charCodeAt(to.length - 1) - 0xac00) % 28 > 0;
          return to + (j ? JOSA[j][batchim ? 0 : 1] : "");
        });
      }
      return t;
    })
    .join("");
}

/**
 * 62살 환자의 실신 면담 개선점에 "월경은 하시는지, 임신 가능성은 있으신지 확인해 보셨어야 합니다."가 나왔다(2026-12-29 매일 점검).
 * 60살부터는 개선점에서 월경·임신을 물으라는 줄을 뺀다. 그 줄뿐이면 칸이 비므로 그대로 둔다. 월경·질 출혈 주제는 폐경을 묻는 것이 맞아 두고, 기록 블록은 건드리지 않는다.
 */
export function dropMenstrualAdvice(reply, age, topic = "") {
  const s = String(reply || "");
  if (!(Number(age) >= 60) || /월경|질\s*(?:분비물|출혈)|유방/.test(topic)) return s;
  const lines = s.split("\n");
  const from = lines.findIndex((l) => /^[ \t>#*]*(?:\d+[.)]\s*)?(?:\*\*)?\s*개선점/.test(l));
  if (from < 0) return s;
  let to = lines.findIndex((l, i) => i > from && /^[ \t>#*\d.]*(?:\*\*)?\s*(?:임상\s*추론\s*코칭|잘한\s*점|복습|대화 확인으로 조정)|^```/.test(l));
  if (to < 0) to = lines.length;
  const unfit = (l) => /월경|생리(?!적|\s*식염)|임신/.test(l);
  const body = lines.slice(from + 1, to);
  if (!body.some((l) => l.trim() && !unfit(l))) return s;
  return [...lines.slice(0, from + 1), ...body.filter((l) => !unfit(l)), ...lines.slice(to)].join("\n");
}

/**
 * 학생이 이미 한 말을 그대로 따옴표에 넣고 "그렇게 말해 보세요"라고 한 개선점 — "“피검사하고 배 초음파 지금 해볼게요. 괜찮으시겠어요?”라며 …
 * 먼저 확인하는 말을 건네면 더 좋겠다"(2027-01-01 면담 점검, 지난 면담 60여 건에서 네 번). 따옴표 안이 학생 말과 똑같고 나머지가 권하는 말뿐일 때만 뺀다.
 * 그 말을 꼬집는 줄("…라고 묻기보다", "…라고 물었으나")은 두고, 남는 개선점이 없으면 그대로 둔다.
 */
export function dropDoneAdvice(reply, messages = []) {
  const s = String(reply || "");
  const squash = (t) => String(t || "").replace(/[\s.,?!~]/g, "");
  const said = messages.filter((m) => m.role === "user").map((m) => squash(m.text)).join("|");
  const lines = s.split("\n");
  const from = lines.findIndex((l) => /^[ \t>#*]*(?:\d+[.)]\s*)?(?:\*\*)?\s*개선점/.test(l));
  if (from < 0) return s;
  let to = lines.findIndex((l, i) => i > from && /^[ \t>#*\d.]*(?:\*\*)?\s*(?:임상\s*추론\s*코칭|잘한\s*점|복습|대화 확인으로 조정)|^```/.test(l));
  if (to < 0) to = lines.length;
  const done = (l) => {
    const m = /^[\s>*\-\d.)]*["“]([^"”]+)["”](.*)$/.exec(l);
    if (!m || /["“”]/.test(m[2]) || squash(m[1]).length < 6 || !said.includes(squash(m[1]))) return false;
    const rest = m[2].trim();
    return !/[가-힣]/.test(rest) || (/^(?:라[며고]|[와과]\s*같)/.test(rest) && /(?:질문|말|표현)[^.]{0,24}(?:건네|활용|유도|사용|덧붙이)[^.]{0,6}면\s*(?:더(?:욱)?\s*)?좋/.test(rest) && !/(?:으나|지만|보다|대신|때|외에)(?=[\s,])/.test(rest));
  };
  const body = lines.slice(from + 1, to);
  if (!body.some((l) => l.trim() && !done(l))) return s;
  return [...lines.slice(0, from + 1), ...body.filter((l) => !done(l)), ...lines.slice(to)].join("\n");
}

/** 진찰 답을 서술자 괄호로 다시 받기 위한 짧은 안내. */
export function withPeNarratorNote(messages) {
  const out = messages.slice();
  const last = out[out.length - 1];
  out[out.length - 1] = {
    role: last.role,
    text: `${last.text}\n\n(지금은 진찰 단계입니다. 환자 말이 아니라 서술자로서, 학생이 말한 부위·동작의 객관적 소견만 괄호 안에 쓰세요. 예: "(복부 촉진: 우하복부 압통)". 소견에 없는 부위면 "(특이소견 없음)".)`,
  };
  return out;
}

export function withNotYetEvalNote(messages) {
  const out = messages.slice();
  const last = out[out.length - 1];
  out[out.length - 1] = {
    role: last.role,
    text: `${last.text}\n\n(아직 "평가" 신호가 아닙니다. 평가·채점·피드백을 쓰지 말고, 환자로서 이 말에 짧게 대답하세요.)`,
  };
  return out;
}


/**
 * 평가에 개선점이 빠졌을 때 개선점만 따로 받는 요청. 예전에는 평가 프롬프트(평균 7,300자)와
 * 대화 전체를 통째로 다시 보냈다. 개선점은 채점표 없이 대화만 보면 쓸 수 있으니, 짧은 지시와
 * 대화 기록만 보낸다. 돌려받은 글은 insertFeedback 으로 평가문의 기록 블록 앞에 끼운다.
 */
export const FEEDBACK_SYSTEM =
  "당신은 CPX(의사국가시험 실기) 채점자입니다. 아래 학생-환자 대화와 이미 쓴 채점표를 보고, " +
  "'개선점' 제목 아래 2~3가지만 씁니다. 각 항목은 학생이 던졌어야 할 질문이나 했어야 할 말을 큰따옴표로 그대로 인용합니다. " +
  "대화에 없는 일을 지어내지 않고, 채점표·점수·기록 블록은 다시 쓰지 않습니다. 굵은 글씨(**)는 쓰지 않습니다.";

export function feedbackOnlyMessages(messages, evalReply) {
  const transcript = messages
    .slice(0, -1) // 마지막 "평가" 신호는 뺀다
    .map((m) => `${m.role === "user" ? "학생" : "환자"}: ${m.text}`)
    .join("\n");
  const sheet = String(evalReply || "").split("```cpx-record")[0].trim();
  return [{ role: "user", text: `[대화]\n${transcript}\n\n[채점표]\n${sheet}\n\n개선점만 쓰세요.` }];
}

/** 개선점 글을 평가문의 cpx-record 블록 바로 앞에 끼운다. 블록이 없으면 끝에 붙인다. */
export function insertFeedback(evalReply, feedback) {
  const fb = String(feedback || "").trim();
  if (!fb) return evalReply;
  const body = /개선점/.test(fb) ? fb : `개선점\n${fb}`;
  const i = evalReply.indexOf("```cpx-record");
  return i < 0 ? `${evalReply.trim()}\n\n${body}` : `${evalReply.slice(0, i).trimEnd()}\n\n${body}\n\n${evalReply.slice(i)}`;
}

// 내원 이유를 묻는 첫 질문. 이름·생년월일 확인과 섞여 있으면 그쪽 답이 먼저라 모델에 넘긴다.
const OPENING_ASK = /(어디가?\s*(불편|아프)|어떻게\s*오셨|무슨\s*일로|어떤\s*일로|어디\s*편찮|무엇\s*때문에\s*오셨|왜\s*오셨)/;
const ID_ASK = /(성함|이름|생년월일|연세|나이)/;

/**
 * 첫 대사를 모델 없이 낼 차례인가. 카드의 "첫 대사 후보"는 학생이 내원 이유를 처음 물었을 때
 * 쓰는 고정 대사라 모델이 할 일이 없다. 아직 어떤 후보도 나온 적이 없고, 마지막 학생 말이
 * 내원 이유만 묻는 경우에만 true.
 */
export function isOpeningTurn(messages, openings) {
  if (!Array.isArray(openings) || !openings.length) return false;
  const last = messages[messages.length - 1];
  if (!last || last.role !== "user" || !OPENING_ASK.test(last.text) || ID_ASK.test(last.text)) return false;
  return !messages.some((m) => m.role === "assistant" && openings.some((o) => m.text.includes(o)));
}

// 첫 인사·자기소개. "안녕하세요", "저는 의사 김민수입니다" 처럼 묻는 말이 없는 첫 마디.
const GREETING = /(안녕|반갑|처음\s*뵙|입니다|이에요|예요)/;
const ASKS_SOMETHING = /[?？]|(세요|까요|나요|가요|어요|죠)\s*[.!]?\s*$|(불편|아프|아파|증상|오셨|일로|성함|이름|생년월일|연세|나이)/;
export const GREETING_REPLIES = ["안녕하세요.", "네, 안녕하세요.", "아, 네. 안녕하세요."];

// 마지막 인사만 하는 말 — "수고하셨습니다", "안녕히 가세요", "감사합니다"를 한두 개 이어 말한 것뿐.
// 환자는 인사만 받으면 된다 — 모델을 부르면 진찰 소견표까지 든 긴 지시문을 한 번 더 읽힌다.
// "수고했어요", "와 줘서 고마워요"(청소년 면담)도 인사다 — 진찰 단계에서 모델로 넘어가 "(진찰 소견: 학생이 별도의 진찰을 시행하지 않았습니다.)"가 나왔다(2026-12-08).
const CLOSING_PART = /^(?:네|자|그럼|오늘)?[,\s]*(?:수고\s*(?:하셨습니다|하셨어요|하세요|했어요|많으셨습니다|많으셨어요)|안녕히\s*(?:가|계)\s*세요|감사합니다|감사해요|고맙습니다|고마워요|(?:와|오셔|와\s*주셔|와\s*줘)\s*서?\s*(?:감사합니다|고맙습니다|고마워요|감사해요)|조심히\s*가세요|들어가세요)[.!~\s]*$/;
export const CLOSING_REPLIES = ["네, 감사합니다.", "네, 수고하셨습니다.", "감사합니다. 안녕히 계세요."];
export function isClosingTurn(messages) {
  if (!Array.isArray(messages) || !messages.some((m) => m.role === "assistant")) return false; // 첫 마디는 아니다
  const last = messages[messages.length - 1];
  if (!last || last.role !== "user") return false;
  const parts = String(last.text || "").trim().split(/(?<=[.!~])\s+/).filter(Boolean);
  return parts.length > 0 && parts.length <= 3 && parts.every((p) => CLOSING_PART.test(p.trim()));
}

// 진찰 동작으로 보일 수 있는 말 (넓게 잡는다 — 애매하면 진찰 지시문을 그대로 쓴다).
const EXAMISH = /청진|촉진|타진|시진|눌러|누르|만져|두드|들어\s*볼|들어\s*보|볼게|보겠|봐도|살펴|진찰|측정|재\s*보|잴게|재겠|재고|움직|굽혀|굽히|펴\s*(?:보|봐)|들어\s*올|숙여|돌려|걸어|따라\s*(?:해|하)|감아|벌려|동공|반사|근력|감각|(?:확인|검사|(?<!(?:치료|약|제|수액|투여|처방|입원|수술|상담|교육|운동|설명|말씀|계획|이렇게|그렇게|대로)(?:을|를|은|는|도|부터)?\s*(?:바로|지금|먼저|오늘)?\s*)(?:진행|시행|시작))\s*(?:하겠|할게|해\s*볼|해볼|합니다)|청진기|듣겠|들을게|들리는지|누를|만질|만지|댈게|대겠|비출|비추|뒤집|긁(?:을|겠|어\s*[보볼])|문지(?:를|르겠|러\s*[보볼])|찌를|치겠|칠게|내진|질경|뻗|밀어|쥐어|잡아\s*보|버텨|버티|힘을?\s*(?:주(?!지|는)|줘|빼)|주름|웃어|부풀|바람\s*넣|내밀|까치발|발끝|뒤꿈치|감고|젖히|젖혀|으쓱|기침해|삼켜|올려\s*(?:보|주)|구부려|누워\s*보|(?:손가락|불빛|펜|눈)[^.?!]{0,10}따라\s*(?:오|와)|따라\s*말|(?<!편하게\s*)말해\s*보|빼\s*보|눈꺼풀|\(/;
/**
 * 이번 턴에 보낼 지시문 단계. 진찰 단계에 들어가도 진찰 동작이 아닌 말(설명·검사 계획·안전망 안내 같은
 * 마무리 말)에는 진찰 소견표가 필요 없다 — 문진 지시문을 쓴다. 대화 전체는 그대로 보내므로 앞 내용을 잊지 않는다.
 * 2026-11-24 관절통 면담: 진찰 단계 모델 호출 9번 중 5번이 이런 말이었고, 한 번에 약 5,700토큰을 읽었다.
 */
export function promptPhaseFor(messages) {
  const phase = phaseFor(messages);
  if (phase !== "pe") return phase;
  const last = messages[messages.length - 1];
  // 검사·처치 계획만 말한 턴도 문진 지시문으로 — 진찰 소견표를 주면 설명에 반응하지 않고 소견을 다시 읊었다(2026-12-13).
  return last && last.role === "user" && (!EXAMISH.test(last.text) || isPlanOnlyTurn(last.text)) ? "history" : "pe";
}

/**
 * 학생의 첫 마디가 인사·자기소개뿐인가. 이때 환자는 인사만 받는다 — 모델은 여기서 내원 이유까지
 * 먼저 말해 버리는 일이 잦았다(학생이 "어디가 불편해서 오셨어요?"를 물을 기회가 사라진다).
 */
export function isGreetingTurn(messages) {
  if (!Array.isArray(messages) || messages.some((m) => m.role === "assistant")) return false;
  const users = messages.filter((m) => m.role === "user");
  if (users.length !== 1) return false;
  const t = String(users[0].text || "").trim();
  if (t.length > 60 || !GREETING.test(t)) return false;
  const rest = t
    .replace(/안녕하(세요|십니까)|반갑습니다|처음\s*뵙겠습니다/g, " ")
    .replace(/(입니다|이에요|예요)/g, " ")
    .trim();
  return !ASKS_SOMETHING.test(rest);
}

/**
 * promise 가 ms 안에 끝나지 않으면 Error("ai_timeout") 으로 거절한다. 원래 호출은 취소되지 않는다.
 * Workers AI 호출이 응답 없이 걸리는 일이 있어서(브라우저에 입력 중 표시만 계속 돌았다) 쓴다.
 */
/** Workers AI 의 일시적 용량 초과 오류인가 ("3040: Capacity temporarily exceeded, please try again."). 다시 부르면 되는 오류다. */
export function isCapacityError(msg) {
  return /3040|capacity temporarily exceeded/i.test(String(msg || ""));
}

export function withTimeout(promise, ms, message = "ai_timeout") {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------- 계정별 하루 면담 횟수

export const MAX_USER_LIMIT = 20; // 관리자가 한 계정에 줄 수 있는 하루 면담 횟수의 상한 — 전체 무료 뉴런 한도가 따로 막지만 실수로 크게 주지 않게

/** 하루 면담 횟수로 쓸 수 있는 값이면 정수로, 아니면 null (1 ~ MAX_USER_LIMIT). */
export function parseUserLimit(v) {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return Number.isInteger(n) && n >= 1 && n <= MAX_USER_LIMIT ? n : null;
}

/** Firebase uid 모양인지 (KV 키에 들어가므로 엄격히). */
export function validUid(s) {
  return typeof s === "string" && /^[A-Za-z0-9_-]{6,128}$/.test(s);
}

/**
 * 하루 면담 횟수 제한을 받지 않는 계정인가. 관리자와 env.AI_UNLIMITED_UIDS(쉼표 구분)에 적힌 계정이다.
 * 연습·점검용 계정에 쓴다 (2026-12-03). 전체 무료 뉴런 한도는 그대로 적용된다.
 */
export function isUnlimitedUser(uid, cfg, env) {
  if (!uid) return false;
  if (cfg && uid === cfg.ownerUid) return true;
  return String(env?.AI_UNLIMITED_UIDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(uid);
}

/**
 * 시작 화면에서 AI(운영자 Gemini)를 골라 면담할 수 있는 계정인가. 관리자와 env.AI_TESTER_UIDS(쉼표 구분)에 적힌 계정이다.
 * 2026-12-08 사용자 결정: 연습·점검 계정도 운영자 계정으로 바꿔 로그인하지 않고 같은 경로를 시험한다. 학생은 안 된다.
 */
export function isTesterUser(uid, cfg, env) {
  if (!uid) return false;
  if (cfg && uid === cfg.ownerUid) return true;
  return String(env?.AI_TESTER_UIDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(uid);
}
