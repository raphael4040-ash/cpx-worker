/**
 * 웹 면담용 케이스 조합 라우트.
 *
 * Cloudflare Worker에서 Gemini API로 나가는 요청이 구글 쪽 지역 차단
 * ("User location is not supported for the API use")에 걸리는 게 확인돼서,
 * 실제 Gemini 호출은 브라우저가 직접 한다 (Worker → Google 경로가 막혀도
 * 학생 브라우저 → Google 경로는 막히지 않는다). 이 Worker는 케이스를 뽑고
 * 시스템 프롬프트를 만들어 돌려주는 역할만 한다.
 *
 * 케이스 정답(dx·PE 소견)이 브라우저에 내려간다는 뜻이다. 다만 이 저장소
 * (cpx-worker) 자체가 이미 공개 GitHub 레포라 케이스 JSON은 어차피 공개돼
 * 있었다 — UI에 안 보이게 하는 것 이상의 은닉은 애초에 없었다.
 */
import { redFlagQuestions } from "./evalAudit.js";
import { buildCase, caseToPrompt, speakerOf } from "./sampleCase.js";
import { buildSystemPrompt } from "./interviewPrompt.js";
import { doorNote } from "./doorNote.js";
import { friendCard } from "./friendCard.js";
import { historyFacts } from "./historyMatch.js";
import indexData from "./cases/index.json";
import { pickScenarioId, scenarioList } from "./scenarioPick.js";
import personas from "./cases/personas.json";
import { CASES } from "./cases/manifest.js";

const DEFAULT_MODEL = "gemini-flash-latest";

// 물질오남용·자살·성폭력·가정폭력 같은 카드는 임상 실습 목적의 정상적인 대화인데도
// 기본 안전 임계값에 걸려 응답이 통째로 비는 경우가 있었다. 명백히 고위험(HIGH)인
// 것만 막는다. 브라우저가 Gemini 를 직접 호출하므로 이 설정도 함께 내려준다.
export const SAFETY_SETTINGS = [
  "HARM_CATEGORY_HARASSMENT",
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
].map((category) => ({ category, threshold: "BLOCK_ONLY_HIGH" }));

export async function handleInterviewStart(request, env, cors) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    /* 빈 바디 허용 — 무작위 케이스 */
  }

  const prepared = prepareInterview(body);
  if (prepared.error) return json(prepared.error, prepared.status, cors);

  return json(
    {
      topic: prepared.topic,
      systemPrompt: prepared.prompt("all"),
      model: env.GEMINI_MODEL || DEFAULT_MODEL,
      safetySettings: SAFETY_SETTINGS,
      speaker: prepared.speaker,
      door: prepared.door,
    },
    200,
    cors
  );
}

/**
 * 케이스를 뽑고(또는 지정 주제로 찾고) 조합해서, 단계별 시스템 프롬프트를 만드는 함수를 돌려준다.
 * /interview/start(전체 프롬프트를 브라우저에 줌)와 /interview/ai/start(단계별로 KV 에 저장)가 같이 쓴다.
 * 실패면 { error: {...}, status }.
 */
export function prepareInterview(body, { admin = false } = {}) {
  const resolved = resolveTopic(body && body.topic);
  if (!resolved) {
    return { error: { error: "unknown_topic", hint: "topics.js 의 표기와 일치해야 합니다" }, status: 400 };
  }
  if (resolved._procedureCase) {
    // 술기 카드(situation·expectedSequence·distractors)는 일반 hpi/redFlags/pe 스키마와 전혀 달라서
    // 이 프롬프트 빌더가 아직 다루지 않는다. 지금은 Claude Code 플러그인 전용으로
    // 남겨두고, 웹 면담에서는 명시적으로 막는다.
    // "나쁜 소식 전하기"(_noPhysicalExam, awareness·news·reaction)는 2026-12-03 부터 웹 면담에서 받는다 (interviewPrompt.js badNewsLines).
    return { error: { error: "topic_not_supported", hint: "이 케이스는 아직 웹 면담에서 지원하지 않습니다" }, status: 400 };
  }

  const fileKey = resolved.file.replace(/\.json$/, "");
  const data = CASES[fileKey];
  if (!data) return { error: { error: "case_not_bundled", file: resolved.file }, status: 500 };

  // 시나리오 지정은 관리자 점검용이다. 관리자가 아니면 값이 와도 무시하고 무작위로 뽑는다(정답을 골라 연습하는 것을 막는다).
  const pick = pickScenarioId(body, admin, data.scenarios, fileKey);
  if (pick.error) return { error: pick.error, status: 400 };
  const scenarioId = pick.scenarioId;
  const kase = buildCase(fileKey, data, personas, scenarioId);
  if (kase.problems && kase.problems.length) {
    console.log("case build problems:", resolved.topicName, kase.problems);
  }
  const resolvedCase = caseToPrompt(kase);
  const flags = { noPE: !!resolved._noPhysicalExam, procedure: !!resolved._procedureCase };
  const openings = Array.isArray((resolvedCase.scenario || {}).opening) ? resolvedCase.scenario.opening : [];
  return {
    topic: resolvedCase.topic,
    // 환자 답에서 진단명을 찾아 지울 때만 쓴다 (dxGuard.js). 브라우저로는 내려주지 않는다.
    dx: resolvedCase.dx,
    prompt: (phase) => buildSystemPrompt(resolvedCase, { ...flags, phase }),
    // 진찰 단계를 모델 없이 답할 때 쓴다 (aiRoutes.js · peMatch.js).
    pe: { vitals: (resolvedCase.pe || {}).vitals || null, findings: (resolvedCase.pe || {}).findings || null, ...(flags.noPE ? { noPE: true } : {}) },
    // 첫 대사 후보 — 내원 이유를 처음 물었을 때 모델 없이 쓴다 (aiLimits.js isOpeningTurn).
    openings,
    // 면담 화면 지시문(이름·나이·성별·내원 사유·활력징후·과제). 진단은 담지 않는다 (doorNote.js).
    door: doorNote(resolvedCase, { noPE: flags.noPE }),
    // 친구 연습 채점 모드에서 사람이 환자를 맡을 때 읽는 카드(friendCard.js) — /interview/friend/start 만 쓴다.
    card: () => friendCard(resolvedCase, { noPE: flags.noPE }),
    topicFile: resolvedCase.topicFile,
    noPE: flags.noPE,
    // 정형 문진 질문(이름·나이·직업·술·담배·약 알레르기)을 모델 없이 답할 때 쓴다 (historyMatch.js).
    hx: historyFacts(kase, resolvedCase, fileKey),
    // 환자 답을 소리로 읽을 때 목소리 성별·나이를 맞추는 데만 쓴다 (cpx-tracker docs/voice.js).
    speaker: speakerOf(resolvedCase.person),
    // 평가 턴 보정(evalAudit.js)이 '이 주제의 위험 신호 질문을 했는지' 볼 때 쓴다.
    redFlagQs: redFlagQuestions(data.scenarios),
  };
}

/** 관리자 점검용 — 주제의 시나리오 목록 [{id, dx}]. 주제를 못 찾으면 null. */
export function listScenarios(topic) {
  const resolved = resolveTopic(topic || null);
  if (!topic || !resolved) return null;
  const data = CASES[resolved.file.replace(/\.json$/, "")];
  if (!data || !Array.isArray(data.scenarios)) return null;
  return scenarioList(data.scenarios);
}

// ---------------------------------------------------------------- helpers

/** topic 이 비어 있으면 무작위, 있으면 index.json 의 aliases 를 거쳐 찾는다. */
function resolveTopic(input) {
  const topics = indexData.topics;
  if (!input) {
    // 술기 카드는 무작위 풀에서도 뺀다 (위 topic_not_supported 안내 참고).
    const keys = Object.keys(topics).filter((k) => !topics[k]._procedureCase);
    const name = keys[Math.floor(Math.random() * keys.length)];
    return { topicName: name, ...topics[name] };
  }
  const canonical = topics[input] ? input : indexData.aliases[input];
  if (!canonical || !topics[canonical]) return null;
  return { topicName: canonical, ...topics[canonical] };
}

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...cors },
  });
}
