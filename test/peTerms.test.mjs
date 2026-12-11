// 평가 보정이 시나리오 진찰 소견 이름(session.pe.findings 키)을 진찰 동작으로 인정하는지 (2026-12-11 55주제 진찰 말 점검).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { auditEval } from "../src/evalAudit.js";
import { CHECKS, peTermParts } from "../src/shared/scoring.js";

const marks = () => ({ intro: "O", hpi: "O", ice: "O", redflag: "O", pmh: "O", safety: "O", consent: "O", vitals: "O", pe1: "O", pe2: "O", rapport: "O", order: "O", empathy: "O", summary: "O", language: "O", closing: "O" });
const reply = () => "채점\n```cpx-record\n" + JSON.stringify({ topic: "의식장애", marks: marks() }) + "\n```";

test("auditEval: peTerms 로 그 카드만의 진찰 이름을 말한 것도 진찰 동작·설명으로 본다", () => {
  const msgs = [
    { role: "user", text: "안녕하세요, 의사 김민수입니다." }, { role: "assistant", text: "네." },
    { role: "user", text: "진찰" }, { role: "assistant", text: "(진찰을 시작합니다.)" },
    { role: "user", text: "날개치기 떨림이 있는지 볼게요. 괜찮으세요?" }, { role: "assistant", text: "(없음)" },
    { role: "user", text: "평가" },
  ];
  assert.equal(auditEval(reply(), msgs, {}).record.marks.pe1, "X");
  const out = auditEval(reply(), msgs, { peTerms: ["고정자세 불수의운동(날개치기 떨림)"] });
  assert.equal(out.record.marks.pe1, "O");
  assert.equal(out.record.marks.consent, "O");
});

test("모든 카드의 진찰 소견 이름이 일반 낱말이나 그 카드의 peTerms 로 잡힌다 (한 글자 부위·메타 이름 빼고)", () => {
  const dir = new URL("../src/cases/", import.meta.url);
  const left = [];
  for (const f of readdirSync(dir).filter((f) => /^\d/.test(f) && f.endsWith(".json"))) {
    for (const s of JSON.parse(readFileSync(new URL(f, dir), "utf8")).scenarios || []) {
      const keys = Object.keys(s.pe?.findings || {});
      const parts = peTermParts(keys);
      for (const k of keys) {
        const said = `${k} 하겠습니다.`;
        if (CHECKS.examAct.test(said)) continue;
        if (!parts.some((p) => said.replace(/\s+/g, "").toLowerCase().includes(p))) left.push(k);
      }
    }
  }
  // 한 글자 부위(목·손·눈·혀)는 실제 말에선 조사가 붙어 잡힌다. "경과·대칭성·말초"는 너무 흔해 일부러 뺐다.
  const ok = /^(목|손|눈|혀|코·눈|질 진찰|경과|대칭성|말초|진찰 전 동의와 설명)$/;
  assert.deepEqual([...new Set(left.filter((k) => !ok.test(k)))], []);
});
