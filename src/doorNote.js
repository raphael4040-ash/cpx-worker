/**
 * 면담 지시문 — 실제 CPX 처럼 진료실에 들어가면 보이는 환자 정보(이름·나이·성별·내원 사유·활력징후·과제).
 * 2026-12-08 사용자 요청: 문 앞에서 따로 읽는 화면이 아니라 면담 화면 안에서 시간이 흐르는 채로 본다(사이트 interview.js).
 *
 * 진단·시나리오 이름은 담지 않는다. 내원 사유는 주제 이름(= 주호소)을 쓰되, 숨은 사정을 찾아내는 것이 과제인 주제
 * (폭력·물질·자살·음주·금연)는 주제 이름이 곧 답이라 환자의 첫마디(오프닝)를 그대로 보여 준다.
 */

// 주제 이름을 보여 주면 숨은 사정이 드러나는 주제 — 환자 첫마디로 대신한다.
export const OWN_WORDS_TOPICS = new Set(["가정폭력", "성폭력", "물질오남용", "자살", "음주 상담", "금연 상담"]);

const BAD_NEWS = "나쁜 소식 전하기";
// 진단보다 설명·상담이 과제인 주제 — 과제 문장에 "추정 진단"을 넣지 않는다.
const COUNSEL_TOPICS = new Set(["예방접종", "산전 진찰", "음주 상담", "금연 상담"]);
const strip = (t) => String(t || "").replace(/\{\{[^}]*\}\}/g, "").replace(/\s+/g, " ").trim();

/**
 * @param rc caseToPrompt 결과 (person·scenario·pe 가 채워진 케이스)
 * @param opts.noPE 신체진찰 없는 주제(나쁜 소식 전하기)
 * @param opts.openings 채워진 첫마디 후보 (prepareInterview 의 openings)
 */
export function doorNote(rc, { noPE = false, openings = [] } = {}) {
  const p = rc.person || {};
  const s = rc.scenario || {};
  const topic = rc.topic || "";
  const out = { name: p.name || "", age: p.age ?? null, sex: p.sex || "" };

  // 보호자 동반 — 관계 이름은 시나리오 informant 가 먼저다(카드 자리표시는 채워진 값).
  if (p.guardian) {
    const inf = s.informant && typeof s.informant === "object" ? s.informant : null;
    const role = p.guardian.role;
    const rel = strip(inf?.relation) || strip(typeof role === "object" ? role?.relation : role) || "보호자";
    out.companion = { relation: rel, answersForPatient: p.speaksForSelf === false };
  }

  if (topic === BAD_NEWS) {
    const ctx = s.context && typeof s.context === "object" ? s.context : {};
    out.reason = "검사 결과 설명";
    // 결과를 듣는 사람이 환자 본인이 아니라 가족인 시나리오(_role 이 있는 것) — 화면에 "면담 대상 · 환자의 보호자"로 적는다.
    if (s._role) out.visitor = true;
    if (strip(ctx["경과"])) out.background = strip(ctx["경과"]);
    if (strip(ctx["동행"])) out.withWhom = strip(ctx["동행"]);
    if (strip(s.news?.content)) out.news = strip(s.news.content);
    // 결과를 듣는 사람이 환자 본인이 아니라 가족인 시나리오도 있어 "환자에게"라고 쓰지 않는다.
    out.task = "결과를 알리고 앞으로의 계획을 설명하세요.";
    return out;
  }

  const first = strip(openings[0]);
  if (OWN_WORDS_TOPICS.has(topic) && first) out.reasonQuote = first;
  else out.reason = topic;

  const v = !noPE && rc.pe && rc.pe.vitals;
  if (v && "sbp" in v) out.vitals = { sbp: v.sbp, dbp: v.dbp, hr: v.hr, rr: v.rr, temp: v.temp };
  out.task = COUNSEL_TOPICS.has(topic)
    ? "병력을 듣고 필요한 신체진찰을 한 뒤, 환자에게 필요한 설명과 상담을 하세요."
    : "병력을 듣고 필요한 신체진찰을 한 뒤, 환자에게 추정 진단과 앞으로의 계획을 설명하세요.";
  return out;
}
