/**
 * 친구 연습 채점 모드(2026-12-09) — 사람이 환자를 맡을 때 읽는 환자 카드.
 *
 * AI 면담과 같은 케이스(caseToPrompt 결과)를 쓰되, 모델용 지시문이 아니라 사람이 연기하며 훑어볼 수 있게
 * 칸별로 나눠 내려준다. 진단·진찰 소견도 싣는다 — 이 카드는 환자 역·관찰자 기기에만 보이고,
 * 학생 기기에는 지시문(doorNote)만 간다(friendRoutes.js).
 *
 * 반환: { title, sections: [{ title, rows: [[라벨, 값]] , note? }] } — 값은 평문이다(사이트가 escape 해서 그린다).
 */
import { fillVitalsRefs } from "./peMatch.js";

const HPI_LABELS = {
  onset: "시작",
  character: "양상",
  location: "위치",
  radiation: "방사",
  aggravating: "악화 요인",
  relieving: "완화 요인",
  severity: "강도",
  course: "경과",
  timing: "시간 양상",
  frequency: "빈도",
  duration: "지속 시간",
  amount: "양",
  color: "색",
};

const QA_SECTIONS = [
  ["gynHx", "산부인과력"],
  ["obHx", "산과력"],
  ["dischargeHx", "분비물 양상"],
  ["dietActivity", "식사·활동"],
  ["peds", "소아 병력 (보호자가 답함)"],
  ["safetyAssessment", "안전 평가"],
];

// 카드 작성자 메모 "(…맞춘다)" 같은 괄호는 사람에게 필요 없다 (peMatch.js findingsReply 와 같은 기준).
const AUTHOR_NOTE = /\s*\([^()]*(?:맞춘다|맞춰|뽑은|슬롯|채운다|채워|작성자|모델이|프롬프트)[^()]*\)/g;
const clean = (v) =>
  String(v ?? "")
    .replace(/\{\{[^}]*\}\}/g, "")
    .replace(AUTHOR_NOTE, "")
    .replace(/\s+/g, " ")
    .trim();
const list = (v) => (Array.isArray(v) ? v.map(clean).filter(Boolean).join(", ") : clean(v));
const qaRows = (obj) =>
  obj && typeof obj === "object"
    ? Object.entries(obj)
        .filter(([q, a]) => a && !/^학생/.test(q))
        .map(([q, a]) => [clean(q), typeof a === "object" ? list(Object.values(a)) : clean(a)])
    : [];

/**
 * @param rc caseToPrompt 결과
 * @param opts.noPE 신체진찰 없는 주제(나쁜 소식 전하기)
 */
export function friendCard(rc, { noPE = false } = {}) {
  const p = rc.person || {};
  const s = rc.scenario || {};
  const sections = [];
  const push = (title, rows, note) => {
    const r = rows.filter(([, v]) => v);
    if (r.length) sections.push(note ? { title, rows: r, note } : { title, rows: r });
  };

  // 인물 — 말투와 태도는 성격·건강정보 수준에서 나온다.
  const who = [
    ["이름", `${p.name} · ${p.age}세 · ${p.sex}`],
    ["직업", clean(p.occupation)],
    ["성격", p.personality ? `${p.personality} — ${clean(p.personalityVoice)}` : ""],
    ["건강 지식", p.healthLiteracy ? `${p.healthLiteracy} — ${clean(p.healthLiteracyVoice)}` : ""],
  ];
  if (p.guardian) {
    const g = p.guardian;
    const rel = clean(typeof g.role === "object" ? g.role?.relation : g.role) || "보호자";
    who.push([
      "보호자",
      `${rel} · ${g.age}세 · ${g.sex}${g.personality ? ` · ${g.personality}(${clean(g.personalityVoice)})` : ""}`,
    ]);
    who.push(["누가 답하나", p.speaksForSelf === false ? "환자는 답하지 못함 — 보호자가 대신 답한다" : "환자 본인이 답한다"]);
    if (p.informantBlind) who.push(["보호자가 모르는 것", "환자의 지병·약·알레르기·가족력 — 물으면 '잘 몰라요'"]);
  }
  push("인물", who);

  // 연기 요령 — 먼저 말해도 되는 것 / 물어야 나오는 것이 가장 중요하다.
  const d = s.disclosure || {};
  push("연기 요령", [
    ["첫마디", Array.isArray(s.opening) ? s.opening.map(clean).filter(Boolean).map((o) => `"${o}"`).join(" 또는 ") : ""],
    ["먼저 말해도 됨", list(d.spontaneous)],
    ["물어야만 말함", list(d.onlyIfAsked)],
    ["처음 둘러대는 말", clean(s.coverStory)],
    ["변화 단계", clean(s.stage)],
    ["행동", clean(s._spBehavior)],
  ], "묻지 않은 것은 먼저 말하지 않습니다. 카드에 없는 것을 물으면 \"잘 모르겠어요\" 또는 \"없어요\"로 짧게 답하세요.");

  // 나쁜 소식 전하기 — 증상 대신 상황·아는 것·반응이 있다.
  if (s.news) {
    const ctx = s.context && typeof s.context === "object" ? s.context : {};
    const a = s.awareness || {};
    push("상황", [
      ["면담 대상", clean(s._role)],
      ...Object.entries(ctx).map(([k, v]) => [clean(k), clean(v)]),
      ["알고 있는 것", list(a.knows)],
      ["아직 모르는 것", list(a.doesNotKnow)],
      ["속마음", clean(a["속마음"])],
      ["의사가 전할 소식", clean(s.news.content)],
    ]);
    push("반응", [
      ["반응 순서", Array.isArray(s.reactionStages) ? s.reactionStages.map(clean).join(" → ") : ""],
      ...qaRows(s.reaction),
      ["환자가 묻는 질문", Array.isArray(s.questionsPatientAsks) ? s.questionsPatientAsks.map(clean).join(" / ") : ""],
    ]);
  }

  if (s.hpi) push("현병력", Object.entries(s.hpi).map(([k, v]) => [HPI_LABELS[k] || clean(k), clean(v)]));
  if (s.assoc) push("동반 증상", [["있음", list(s.assoc.positive)], ["없음 (물으면 없다고)", list(s.assoc.negative)]]);
  if (s.redFlags) push("위험 신호 질문 → 답 (물을 때만)", qaRows(s.redFlags));

  push("과거력·생활", [
    ["과거력", clean(s.pmh) || "특이 병력 없음"],
    ["복용 약", clean(s.meds) || "복용 약 없음"],
    ["알레르기", clean(s.allergy) || "없음"],
    ["가족력", clean(s.fh) || "특이사항 없음"],
    ["사회력", clean(s.sh)],
  ]);
  for (const [key, label] of QA_SECTIONS) if (s[key]) push(`${label} (물을 때만)`, qaRows(s[key]));

  // ICE — "생각(원인): … / 걱정: … / 기대: …" 세 칸(sampleCase.js scenarioIce). 옛 형식이면 한 줄로 둔다.
  const ice = clean(p.ice);
  const parts = ice.split(" / ");
  const iceRows =
    parts.length === 3 && /^생각/.test(parts[0])
      ? parts.map((x) => {
          const i = x.indexOf(":");
          return [x.slice(0, i).replace(/\(원인\)/, " (원인)").trim(), x.slice(i + 1).trim()];
        })
      : [["생각·걱정·기대", ice]];
  push("환자의 생각·걱정·기대 (물을 때만, 물은 칸만)", iceRows);

  // 진찰 — 학생이 진찰을 하겠다고 하면 해당 소견을 말해 준다.
  const pe = rc.pe || {};
  if (!noPE && (pe.vitals || pe.findings)) {
    const v = pe.vitals || {};
    const rows = [];
    if ("sbp" in v) {
      rows.push([
        "활력징후",
        `혈압 ${v.sbp}/${v.dbp} · 맥박 ${v.hr} · 호흡 ${v.rr} · 체온 ${v.temp}${v.spo2 != null ? ` · SpO2 ${v.spo2}` : ""}` +
          ("armDiff" in v ? ` · 양팔 수축기압 차이 ${v.armDiff}` : ""),
      ]);
    }
    for (const [k, val] of Object.entries(pe.findings || {})) {
      rows.push([clean(k), clean(fillVitalsRefs(typeof val === "object" ? list(Object.values(val)) : val, v))]);
    }
    if (Array.isArray(pe.negatives) && pe.negatives.length) rows.push(["음성 소견", list(pe.negatives)]);
    push("진찰 소견 (학생이 그 진찰을 할 때 알려 주기)", rows, "목록에 없는 진찰은 \"특이소견 없음\". 혈액·영상 검사 결과는 알려 주지 않습니다.");
  }

  push("진단 (학생에게 말하지 않기)", [["진단", clean(rc.dx)]]);
  return { title: rc.topic || "", sections };
}
