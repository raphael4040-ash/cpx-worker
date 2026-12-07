import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { buildCase, caseToPrompt, cardSaysNoPmh } from "../src/sampleCase.js";

// 2026-12-03 전체 카드 면담: 인물 카드의 배경질환이 카드의 "특이 병력 없음"을 덮어
// 카페인 불안 환자가 우울증 약을, 임신 오조 환자가 갑상선 약을 먹는다고 답했다.
const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const personas = read("personas.json");
const PERSONA_MEDS = personas.backgroundIllness.flatMap((x) => x.meds || []);

test("카드가 '특이 병력 없음'이면 인물 지병·약이 붙지 않는다 (카페인 불안·임신 오조·측두동맥염)", () => {
  for (const [file, id] of [["22-anxiety", "anx-caffeine"], ["07-vomiting", "vom-hyperemesis"], ["14-headache", "ha-gca"]]) {
    const data = read(`${file}.json`);
    for (let i = 0; i < 200; i++) {
      const p = caseToPrompt(buildCase(file, data, personas, id));
      assert.equal(p.person.backgroundIllness, "없음", `${id}: ${p.person.backgroundIllness}`);
      assert.match(p.scenario.pmh, /^특이 병력 없음/, `${id}: ${p.scenario.pmh}`);
      for (const m of PERSONA_MEDS) assert.ok(!p.scenario.meds.includes(m), `${id}: ${p.scenario.meds}`);
    }
  }
});

test("모든 카드: 과거력에 '없음' 문장이 있으면 requiredRisk 로 요구한 지병 말고는 배경질환이 없다", () => {
  const files = readdirSync(dir).filter((f) => /^\d.*\.json$/.test(f));
  let checked = 0;
  for (const f of files) {
    const data = read(f);
    for (const sc of data.scenarios || []) {
      for (let i = 0; i < 20; i++) {
        const k = buildCase(f.replace(/\.json$/, ""), data, personas, sc.id);
        if (!cardSaysNoPmh(sc, k.slots)) continue;
        checked++;
        const ill = k.person.illness;
        if (ill.id === "none") continue;
        assert.ok(k.person.forcedRisk.includes(ill.label), `${sc.id}: ${ill.label} (요구 ${k.person.forcedRisk})`);
      }
    }
  }
  assert.ok(checked > 1000, `확인한 조합이 너무 적음: ${checked}`);
});

test("카드가 요구한 지병은 '특이 병력 없음' 카드여도 남는다 (폐렴: 흡연 또는 당뇨병)", () => {
  const data = read("18-fever.json");
  let dm = 0;
  for (let i = 0; i < 300; i++) {
    const k = buildCase("18-fever", data, personas, "fev-pneumonia");
    if (k.person.forcedRisk.includes("당뇨병")) {
      dm++;
      assert.equal(k.person.illness.label, "당뇨병");
      assert.match(caseToPrompt(k).scenario.pmh, /당뇨병/);
    }
  }
  assert.ok(dm > 0, "당뇨병 요구가 한 번도 안 뽑힘");
});

test("카드에 구체적 병력이 있으면 인물 지병은 예전처럼 붙을 수 있다", () => {
  // 회귀 방지: 규칙이 '없음' 카드에만 걸려야 한다.
  const files = readdirSync(dir).filter((f) => /^\d.*\.json$/.test(f));
  let some = 0;
  for (const f of files) {
    const data = read(f);
    for (const sc of data.scenarios || []) {
      for (let i = 0; i < 10; i++) {
        const k = buildCase(f.replace(/\.json$/, ""), data, personas, sc.id);
        if (!cardSaysNoPmh(sc, k.slots) && k.person.illness.id !== "none") some++;
      }
    }
  }
  assert.ok(some > 50, `구체적 병력 카드에서 지병이 거의 안 붙음: ${some}`);
});

test("기억력 저하 카드: 과음 인물이 뽑히지 않는다 (알코올성 인지저하와 감별 혼선)", () => {
  const data = read("10-memory-loss.json");
  for (const sc of data.scenarios) {
    for (let i = 0; i < 100; i++) {
      const p = buildCase("10-memory-loss", data, personas, sc.id).person;
      assert.notEqual(p.alcohol.id, "heavy", `${sc.id}: ${p.alcohol.label}`);
    }
  }
});

test("카드 병력이 있으면 그게 먼저, 인물 지병·약은 '그 밖에'로 뒤에 온다 (객혈·조기진통)", () => {
  // 2026-12-04 회귀 면담: 지병이 앞에 오면 환자가 갑상선약만 말하고 어릴 때 결핵·이전 조산을 빠뜨렸다.
  for (const [file, id, key] of [["03-hemoptysis", "hem-bronchiectasis", /어릴 때/], ["24-prenatal-care", "pre-preterm-labor", /조산/]]) {
    const data = read(`${file}.json`);
    let withIll = 0;
    for (let i = 0; i < 200; i++) {
      const k = buildCase(file, data, personas, id);
      const p = caseToPrompt(k);
      assert.match(p.scenario.pmh, key, `${id}: ${p.scenario.pmh}`);
      if (k.person.illness.id === "none") continue;
      withIll++;
      const pmh = p.scenario.pmh;
      assert.ok(pmh.search(key) < pmh.indexOf(k.person.illness.label), `${id}: ${pmh}`);
      assert.match(pmh, /그 밖에/);
      for (const m of k.person.illness.meds || []) {
        const at = p.scenario.meds.indexOf(m);
        if (at > 0) assert.ok(p.scenario.meds.indexOf("그 밖에") < at && p.scenario.meds.includes("그 밖에"), `${id}: ${p.scenario.meds}`);
      }
    }
    assert.ok(withIll > 0, `${id}: 지병 붙은 조합이 없음`);
  }
});

test("대신 답하는 사람이 병력을 모르는 카드는 인물 지병·약을 붙이지 않는다 (36 진정제 중독 동거인)", () => {
  // 2026-12-07 7차 점검: 동거 친구가 "이상지질혈증이 있고 콜레스테롤 약을 먹는다"고 답했다.
  const data = read("36-altered-consciousness.json");
  for (let i = 0; i < 200; i++) {
    const k = buildCase("36-altered-consciousness", data, personas, "alt-sedative");
    const p = caseToPrompt(k);
    assert.equal(k.person.illness.id, "none", k.person.illness.label);
    assert.match(p.person.backgroundIllness, /모름/, p.person.backgroundIllness);
    assert.equal(p.person.informantBlind, true);
    assert.equal(p.scenario.pmh, "동거인이 알지 못함. 가족 연락이 필요함", p.scenario.pmh);
    assert.match(p.scenario.meds, /^동거인이 알지 못함/, p.scenario.meds);
    for (const m of PERSONA_MEDS) assert.ok(!p.scenario.meds.includes(m), p.scenario.meds);
  }
});
