/**
 * 평가 턴의 채점 보정 — 사이트와 같은 규칙(src/shared/scoring.js, 원본은 cpx-tracker/docs/scoring.js)으로
 * 모델이 기록 블록에 적은 마크를 대화와 맞추고 점수를 계산해 {record, changes} 로 돌려준다.
 * 예전에는 사이트 화면만 보정해서, 옛 화면이나 터미널 점검 스크립트로 끝낸 면담은 점수가 달랐다(2026-11-30 점검).
 */
import { auditMarks, reconcileRecord, scoreRecord } from "./shared/scoring.js";

/** 채점문 끝의 기록 블록 — 사이트 docs/evalRecord.js 의 extractRecord 와 같은 기준. 울타리가 json 이거나 끝 쉼표가 남은 것까지는 읽는다. */
export function readRecord(reply) {
  const m = /```(?:cpx-record|json)\s*([\s\S]*?)(?:```|$)/.exec(String(reply || ""));
  if (!m) return null;
  try {
    const r = JSON.parse(m[1].trim().replace(/,(\s*[}\]])/g, "$1"));
    return r && typeof r === "object" && !Array.isArray(r) ? r : null;
  } catch {
    return null;
  }
}

export function auditEval(reply, messages, opts = {}) {
  const record = readRecord(reply);
  if (!record) return null;
  const history = (messages || []).map((x) => ({ role: x.role, text: String(x.text || "") }));
  const changes = badNewsMarksFromText(record, reply).concat(reconcileRecord(record, history)).concat(auditMarks(record, history, { redFlagQs: opts.redFlagQs || [], vitals: opts.vitals, age: opts.age, peTerms: opts.peTerms || [], text: reply }));
  const scored = scoreRecord(record);
  if (scored) for (const k of ["history", "pe", "ppi", "total", "grade"]) record[k] = scored[k];
  return { record, changes };
}

/** 이 주제의 모든 시나리오에서 답이 '있다' 쪽인 위험 신호 질문 — 사이트 공부 자료(flags)와 같은 기준. */
export function redFlagQuestions(scenarios) {
  const neg = /^(아뇨|아니|없|그런 (건|적)|안 |전혀)/;
  return (scenarios || []).flatMap((s) =>
    Object.entries(s.redFlags || {})
      .filter(([, a]) => !neg.test(String(a || "").trim()))
      .slice(0, 8)
      .map(([q]) => q)
  );
}

/**
 * 나쁜 소식 전하기(12)는 hpi·redflag·pmh·safety 칸을 SPIKES A~E 로 판정한다. 그런데 Gemma 가 본문에는
 * A~E 항목마다 O/△/X 를 적고도 기록 블록에는 이 네 칸을 "N"(해당없음)으로 적었다 — 지시문을 넣어도 그대로였다(2026-12-04 점검).
 * 이 칸의 N 은 점수 계산에서 △ 로 바뀌어 본문 판정과 어긋난다. 본문의 A~E 판정을 모아 칸을 채운다.
 *   A+B → hpi, C → redflag, D → pmh, E → safety. 모두 O 면 O, O 가 하나도 없고 X 가 있으면 X, 그 밖은 △.
 */
const BAD_NEWS_SECTIONS = { hpi: ["A", "B"], redflag: ["C"], pmh: ["D"], safety: ["E"] };
const SECTION_LABEL = { hpi: "준비·인식 확인과 소식 전달(A·B)", redflag: "감정 반응(C)", pmh: "시나리오별 핵심 내용(D)", safety: "마무리(E)" };
export function badNewsMarksFromText(record, reply) {
  const changes = [];
  if (!record || !record.marks || !/나쁜\s*소식/.test(String(record.topic || ""))) return changes;
  const text = String(reply || "").replace(/```cpx-record[\s\S]*?```/, "");
  // "### A. 준비와 인식 확인" 같은 머리글로 나눈다.
  const parts = {};
  let cur = null;
  for (const line of text.split("\n")) {
    const h = /^\s*(?:#{1,4}\s*)?([A-E])\s*[.)]\s*\S/.exec(line);
    if (h) { cur = h[1]; parts[cur] = parts[cur] || []; continue; }
    if (/^\s*#{1,4}\s/.test(line) || /^\s*(?:I{1,3}|II|III)\.\s/.test(line)) { cur = null; continue; }
    if (!cur) continue;
    const m = /[:：(]\s*(O|△|X)\b|[:：]\s*(O|△|X)\s*[(（]/.exec(line) || /^\s*[-•]\s.*?\s(O|△|X)\s*[(（]/.exec(line);
    if (m) parts[cur].push(m[1] || m[2] || m[3]);
  }
  for (const [key, secs] of Object.entries(BAD_NEWS_SECTIONS)) {
    if (String(record.marks[key] || "").trim().toUpperCase() !== "N") continue;
    const ms = secs.flatMap((x) => parts[x] || []);
    if (!ms.length) continue;
    const to = ms.every((x) => x === "O") ? "O" : !ms.includes("O") && ms.includes("X") ? "X" : "△";
    record.marks[key] = to;
    changes.push({ key, label: SECTION_LABEL[key], from: "N", to, reason: "나쁜 소식 전하기 항목은 해당없음이 아니다 — 본문의 판정으로 채움" });
  }
  return changes;
}
