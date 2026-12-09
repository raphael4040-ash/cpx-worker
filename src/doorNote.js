/**
 * 면담 지시문 — 실제 CPX 처럼 진료실에 들어가면 보이는 환자 정보(이름·나이·성별·동반·활력징후).
 * 2026-12-08 사용자 요청: 문 앞에서 따로 읽는 화면이 아니라 면담 화면 안에서 시간이 흐르는 채로 본다(사이트 interview.js).
 * 같은 날 사용자 결정: 내원 사유(주호소)와 과제는 싣지 않는다 — 주호소는 학생이 환자에게 물어서 알아내야 한다.
 * 그래서 주제 이름·진단·시나리오 이름은 담지 않는다(무작위 면담에서 주제가 드러나지 않게).
 * 나쁜 소식 전하기만 예외로, 전할 내용(경과·결과)이 없으면 면담을 할 수 없어 그것을 싣는다.
 */

const BAD_NEWS = "나쁜 소식 전하기";
const strip = (t) => String(t || "").replace(/\{\{[^}]*\}\}/g, "").replace(/\s+/g, " ").trim();

/**
 * @param rc caseToPrompt 결과 (person·scenario·pe 가 채워진 케이스)
 * @param opts.noPE 신체진찰 없는 주제(나쁜 소식 전하기)
 */
export function doorNote(rc, { noPE = false } = {}) {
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
    // 결과를 듣는 사람이 환자 본인이 아니라 가족인 시나리오(_role 이 있는 것) — 화면에 "면담 대상 · 환자의 보호자"로 적는다.
    if (s._role) out.visitor = true;
    if (strip(ctx["경과"])) out.background = strip(ctx["경과"]);
    if (strip(ctx["동행"])) out.withWhom = strip(ctx["동행"]);
    if (strip(s.news?.content)) out.news = strip(s.news.content);
    return out;
  }

  const v = !noPE && rc.pe && rc.pe.vitals;
  if (v && "sbp" in v) {
    out.vitals = { sbp: v.sbp, dbp: v.dbp, hr: v.hr, rr: v.rr, temp: v.temp };
    // 산소포화도도 시나리오에 있으면 싣는다 — 평가 보정은 이상한 SpO2 를 다뤘는지 보는데, 지시문에 없으면
    // 학생은 본 적 없는 값으로 활력징후가 깎였다(2026-12-09 점검, 호흡곤란 SpO2 92).
    if (Number.isFinite(Number(v.spo2))) out.vitals.spo2 = Number(v.spo2);
  }
  return out;
}
