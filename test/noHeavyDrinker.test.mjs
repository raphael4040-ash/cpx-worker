import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase } from "../src/sampleCase.js";

// 2026-12-03 사용자 결정: 기억력 카드에 이어, 음주가 감별에 혼선을 주는 카드에서도 과음 인물을 막는다.
// 과음 인물이 떨림·경련·불안·불면·기분 변화를 호소하면 학생이 알코올 금단·알코올 유발 장애로 빠진다.
// 알코올이 바로 진단인 시나리오(금단 떨림·금단 경련·알코올 기분장애)와 술이 유발 인자인 심방세동은 그대로 둔다.
const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const personas = read("personas.json");

const NO_HEAVY = {
  "04-seizure": ["sz-gtc-first", "sz-vasovagal", "sz-hypoglycemia", "sz-hyponatremia"],
  "09-mood-change": ["mood-mdd", "mood-bipolar", "mood-grief", "mood-hypothyroid"],
  "10-memory-loss": ["mem-alzheimer", "mem-mci", "mem-vascular", "mem-pseudo", "mem-subjective"],
  "13-palpitation": ["pal-psvt", "pal-vt", "pal-hyperthyroid", "pal-panic"],
  "15-tremor": ["trm-parkinson", "trm-essential", "trm-hyperthyroid", "trm-drug"],
  "22-anxiety": ["anx-panic", "anx-gad", "anx-ptsd", "anx-hyperthyroid", "anx-caffeine"],
  "28-sleep-disorder": ["slp-shift-transient", "slp-depression", "slp-narcolepsy"],
  // 2026-12-05 사용자 결정: 황달도 과음 인물이면 알코올 간질환·췌장염으로 감별이 쏠린다. 간경변(과음이 진단)은 예외.
  "48-jaundice": ["jau-cholangitis", "jau-pancreatic-cancer", "jau-hepatitis-a", "jau-carotenemia"],
};

test("떨림·경련·불안·불면·기분·두근거림 카드: 과음 인물이 뽑히지 않는다", () => {
  for (const [file, ids] of Object.entries(NO_HEAVY)) {
    const data = read(`${file}.json`);
    for (const id of ids) {
      for (let i = 0; i < 150; i++) {
        const k = buildCase(file, data, personas, id);
        assert.notEqual(k.person.alcohol.id, "heavy", `${id}: ${k.person.alcohol.label}`);
        assert.ok(!k.problems.some((x) => /alcohol/.test(x)), `${id}: ${k.problems}`);
      }
    }
  }
});

test("술 이야기가 필요한 카드(본태떨림·PTSD·첫 경련·저혈당 경련)는 '가끔 마심'으로 고정된다", () => {
  for (const [file, id] of [["15-tremor", "trm-essential"], ["22-anxiety", "anx-ptsd"], ["04-seizure", "sz-gtc-first"], ["04-seizure", "sz-hypoglycemia"]]) {
    const data = read(`${file}.json`);
    for (let i = 0; i < 100; i++) {
      const a = buildCase(file, data, personas, id).person.alcohol;
      assert.equal(a.id, "social", `${id}: ${a.label}`);
    }
  }
});

test("알코올이 진단이거나 유발 인자인 시나리오는 그대로 술을 마신다", () => {
  for (const [file, id, re] of [
    ["15-tremor", "trm-alcohol-withdrawal", /소주 한 병 이상/],
    ["04-seizure", "sz-alcohol-withdrawal", /소주 한 병 이상/],
    ["09-mood-change", "mood-alcohol", /매일 소주/],
  ]) {
    const a = buildCase(file, read(`${file}.json`), personas, id).person.alcohol;
    assert.match(a.label, re, `${id}: ${a.label}`);
  }
  // 심방세동(holiday heart)은 과음이 나올 수 있어야 한다.
  const data = read("13-palpitation.json");
  const seen = new Set();
  for (let i = 0; i < 300; i++) seen.add(buildCase("13-palpitation", data, personas, "pal-af").person.alcohol.id);
  assert.ok(seen.has("heavy"), `pal-af: ${[...seen]}`);
});
