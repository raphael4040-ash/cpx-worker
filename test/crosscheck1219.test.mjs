// 2026-12-19 시나리오·카드·채점표 재대조(12-03 대조 이후 바뀐 카드·채점표)에서 고친 것.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const sc = (f, id) => read(f).scenarios.find((s) => s.id === id);

test("기흉 과거력 칸에 저자 라벨(—)이 없다 — 카드 검사기(lint) 통과", () => {
  const s = sc("01-chest-pain.json", "chest-ptx");
  assert.doesNotMatch(s.pmh, /\s[—–]\s/);
  assert.match(s.pmh, /키 \d{3}cm, 몸무게 \d{2}kg/);
});

test("성경험 변주가 있는 월경 카드의 공부 요점은 내진 대신 복부·직장 진찰을 알려 준다 (채점표 33-1·33-2 와 같음)", () => {
  for (const [f, id] of [["33-1-menstrual-abnormality.json", "men-pcos"], ["33-2-dysmenorrhea.json", "dys-torsion"], ["33-2-dysmenorrhea.json", "dys-primary"]]) {
    const s = sc(f, id);
    assert.ok(s.variations.sexLife.some((t) => /성경험은 없/.test(t)), id);
    assert.match(s.studyNotes["골반 진찰"], /성경험이 없으면 내진 대신 복부·직장 진찰/, id);
  }
});

test("채점표가 HINTS·누운 자세 머리 돌리기를 요구하는 어지럼 카드에 그 소견이 있다", () => {
  for (const id of ["diz-vestibular-neuritis", "diz-cerebellar"]) {
    assert.ok(sc("31-dizziness.json", id).pe.findings["눈 비뚤어짐 검사(교대 가림)"], id);
  }
  assert.ok(sc("31-dizziness.json", "diz-bppv").pe.findings["누운 자세 머리 돌리기 검사(supine roll)"]);
});

test("신증후군 채점 기준의 소염진통제 중단은 먹고 있을 때만 (약 없는 변주가 있음)", async () => {
  const s = sc("41-obesity.json", "ob-nephrotic");
  assert.ok(s.variations.drugChart.some((t) => /새로 시작한 약 없음/.test(t)));
  const { TOPIC_CHECKLISTS } = await import("../src/cases/checklists.js");
  assert.match(TOPIC_CHECKLISTS["41-obesity"], /신증후군\(ob-nephrotic\)은 신장내과 의뢰·저염식·소염진통제를 먹고 있으면 중단/);
});
