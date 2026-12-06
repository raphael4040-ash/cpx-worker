// 카드 소견 값에 작성자용 메모가 섞였는지 전 카드를 훑는다.  cd cpx-worker && node --test
// 서버가 진찰 소견을 값 그대로 읽어 주는 방식이라(peMatch.js), 메모가 있으면 학생에게 그대로 보인다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const DIR = new URL("../src/cases/", import.meta.url);
const NOTE = /(맞춘다|맞춰|뽑은|슬롯|채운다|채워|작성자|프롬프트|\{\{)/;

function* values(o, path) {
  if (typeof o === "string") yield [path, o];
  else if (Array.isArray(o)) for (const [i, v] of o.entries()) yield* values(v, `${path}[${i}]`);
  else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) yield* values(v, `${path}.${k}`);
}

test("모든 카드의 진찰 소견 값에 작성자 메모가 없다 (슬롯 {{…}} 은 추첨에서 채워지므로 제외)", () => {
  const bad = [];
  for (const f of readdirSync(DIR).filter((n) => n.endsWith(".json") && !/^(index|personas)\.json$/.test(n))) {
    const card = JSON.parse(readFileSync(new URL(f, DIR), "utf8"));
    (card.scenarios || []).forEach((s, i) => {
      for (const [p, v] of values((s.pe || {}).findings || {}, `${f}#${i}`)) {
        const text = v.replace(/\{\{[^}]*\}\}/g, "");
        if (NOTE.test(text)) bad.push(`${p}: ${v.slice(0, 80)}`);
      }
    });
  }
  assert.deepEqual(bad, []);
});

// 소견 값에 학생이 해야 할 행동·정답이 섞이면 진찰 답에 그대로 보인다 (2026-12-04 회귀 점검 02-2:
// "(골반 진찰: 동의를 받은 뒤에만 시행한다. …)", sv-minor 는 "무리하게 시행하지 않는 것이 옳은 판단").
const HOWTO = /(시행한다|옳은 판단|받은 뒤에만|구해야 한다|기록을 남긴다|을 우선한다|제한적임을 설명)/;

test("모든 카드의 진찰 소견 값에 학생용 지시·정답이 없다", () => {
  const bad = [];
  for (const f of readdirSync(DIR).filter((n) => n.endsWith(".json") && !/^(index|personas)\.json$/.test(n))) {
    const card = JSON.parse(readFileSync(new URL(f, DIR), "utf8"));
    (card.scenarios || []).forEach((s, i) => {
      for (const [p, v] of values((s.pe || {}).findings || {}, `${f}#${i}`)) {
        if (HOWTO.test(v)) bad.push(`${p}: ${v.slice(0, 80)}`);
      }
    });
  }
  assert.deepEqual(bad, []);
});
