/**
 * 평가 턴의 채점 보정 — 사이트와 같은 규칙(src/shared/scoring.js, 원본은 cpx-tracker/docs/scoring.js)으로
 * 모델이 기록 블록에 적은 마크를 대화와 맞추고 점수를 계산해 {record, changes} 로 돌려준다.
 * 예전에는 사이트 화면만 보정해서, 옛 화면이나 터미널 점검 스크립트로 끝낸 면담은 점수가 달랐다(2026-11-30 점검).
 */
import { auditMarks, reconcileRecord, scoreRecord } from "./shared/scoring.js";

export function auditEval(reply, messages, opts = {}) {
  const m = /```cpx-record\s*([\s\S]*?)```/.exec(String(reply || ""));
  if (!m) return null;
  let record;
  try {
    record = JSON.parse(m[1].trim());
  } catch {
    return null;
  }
  if (!record || typeof record !== "object") return null;
  const history = (messages || []).map((x) => ({ role: x.role, text: String(x.text || "") }));
  const changes = reconcileRecord(record).concat(auditMarks(record, history, { redFlagQs: opts.redFlagQs || [] }));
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
