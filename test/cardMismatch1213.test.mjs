import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase } from "../src/sampleCase.js";
import { peLocalReply, isVitalsAsk, orientationNote } from "../src/peMatch.js";

// 2026-12-12 최근 카드 AI 면담 검수에서 카드와 어긋난 응답 4건.
const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(`${f}.json`, dir), "utf8"));
const personas = read("personas");
const peOf = (file, id) => {
  const k = buildCase(file, read(file), personas, id);
  return { vitals: k.vitals, findings: k.findings };
};

test("갈색세포종: 자세를 바꿔 재는 혈압은 활력징후가 아니라 기립 혈압 소견이다", () => {
  const pe = peOf("05-hypertension", "htn-pheo");
  for (const q of ["일어선 상태로 혈압도 재겠습니다", "누웠다가 일어서서 혈압을 재 보겠습니다", "일어서서 혈압 재볼게요",
    "누운 상태와 선 상태에서 혈압 재겠습니다", "앉았다 일어선 뒤 혈압을 다시 재겠습니다", "기립 혈압을 재겠습니다"]) {
    assert.equal(isVitalsAsk(q), false, q);
    assert.match(peLocalReply(q, pe) || "", /^\(기립 혈압: 일어서면 수축기압이 24/, q);
  }
  // 그냥 혈압은 그대로 활력징후 숫자.
  assert.match(peLocalReply("혈압 재겠습니다", pe), /^\(혈압 \d+\/\d+ mmHg/);
});

test("기립 칸이 없는 카드에서는 자세 바꾼 혈압에 활력징후 숫자를 읽지 않는다", () => {
  const pe = peOf("34-1-breast-pain", "bp-chestwall");
  assert.equal(peLocalReply("일어선 상태로 혈압 재겠습니다", pe), null);
});

test("흉벽통: 유방을 들어 옮기거나 밀어 두고 그 아래 흉벽을 누르면 들어올린 상태의 압통이 나온다", () => {
  const pe = peOf("34-1-breast-pain", "bp-chestwall");
  for (const q of ["유방을 들어 옮긴 상태로 그 아래 흉벽을 눌러보겠습니다", "유방을 옆으로 밀어 놓고 아래 흉벽을 눌러 보겠습니다",
    "유방을 들어서 아래쪽 가슴벽 눌러볼게요", "유방을 들어올리고 흉벽을 눌러볼게요"]) {
    const r = peLocalReply(q, pe) || "";
    assert.match(r, /유방 조직을 들어올린 상태의 압통/, q);
    assert.doesNotMatch(r, /유방 촉진\(양측\)/, q);
  }
  // 아래·흉벽 말 없이 유방만 들고 만지면 예전처럼 유방 촉진.
  assert.match(peLocalReply("유방을 들고 촉진하겠습니다", pe) || "", /유방 촉진\(양측\)/);
});

test("알코올: '지금 날짜와 여기가 어딘지'에도 지남력 안내가 붙고, 카드의 지남력 소견을 그대로 싣는다", () => {
  const { findings } = peOf("17-substance-abuse", "sub-alcohol-ud");
  const now = Date.UTC(2026, 11, 12, 3);
  const n = orientationNote("지금 날짜와 여기가 어딘지 말씀해 주시겠어요? 100에서 7씩 빼 보시겠어요?", now, findings);
  assert.match(n, /2026년 12월 12일 토요일/);
  assert.match(n, /인지 — 지남력: 사람·장소·시간 모두 정확하다/);
  // 시간·장소가 나뉜 카드는 둘 다 싣는다.
  const split = orientationNote("오늘이 며칠이에요?", now, { "인지 — 시간 지남력": "날짜를 틀린다", "인지 — 장소 지남력": "병원 이름을 모른다" });
  assert.match(split, /시간 지남력: 날짜를 틀린다 \/ 인지 — 장소 지남력: 병원 이름을 모른다/);
  // 지남력 칸이 없으면 예전 안내만.
  assert.doesNotMatch(orientationNote("여기가 어디인지 아세요?", now, {}), /지남력 소견 —/);
  assert.equal(orientationNote("배를 눌러 보겠습니다.", now, findings), "");
});

test("다뇨 카드: 과음 인물이 뽑히지 않는다(과음 자체가 다뇨 원인이라 감별이 흐려진다)", () => {
  const data = read("26-1-polyuria");
  for (const s of data.scenarios) {
    for (let i = 0; i < 150; i++) {
      const k = buildCase("26-1-polyuria", data, personas, s.id);
      assert.notEqual(k.person.alcohol.id, "heavy", `${s.id}: ${k.person.alcohol.label}`);
    }
  }
});
