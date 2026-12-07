// 시나리오의 studyNotes 는 공부 자료(사이트 scripts/build-study.mjs)에만 쓰는 학생용 요점이다.  cd cpx-worker && node --test
// 진찰 소견(pe.findings)에 넣으면 AI 환자가 정답을 읽어 주므로(2026-12-06, 02-2) 따로 두고, 면담·평가 프롬프트에는 들어가지 않아야 한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const personas = read("personas.json");

test("studyNotes 는 면담·진찰·평가 프롬프트와 진찰 답(pe)에 들어가지 않는다", () => {
  let checked = 0;
  for (const f of readdirSync(dir).filter((n) => /^\d.*\.json$/.test(n))) {
    const data = read(f);
    for (const sc of data.scenarios || []) {
      if (!sc.studyNotes) continue;
      const p = caseToPrompt(buildCase(f.replace(/\.json$/, ""), data, personas, sc.id));
      const texts = [...["history", "pe", "eval", "all"].map((phase) => buildSystemPrompt(p, { phase })), JSON.stringify(p.pe)];
      for (const note of Object.values(sc.studyNotes)) {
        for (const t of texts) assert.ok(!t.includes(note), `${sc.id}: "${note}" 가 프롬프트에 들어감`);
      }
      checked++;
    }
  }
  assert.ok(checked >= 3, `studyNotes 가 있는 시나리오 ${checked}개`);
});
