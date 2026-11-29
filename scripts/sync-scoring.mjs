// 채점 보정 규칙(scoring.js)은 사이트(cpx-tracker/docs/scoring.js)가 원본이다. 워커도 평가 턴에 같은 규칙으로
// 마크·점수를 맞춰 보내도록 그대로 복사해 둔다 — 화면 버전이나 부르는 경로(터미널 점검 스크립트 등)에 따라 점수가 갈리지 않게.
// npm run manifest 가 함께 돌린다. test/sharedScoring.test.mjs 가 두 파일이 같은지 본다.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const src = new URL("../../cpx-tracker/docs/scoring.js", import.meta.url);
const dst = new URL("../src/shared/scoring.js", import.meta.url);
if (!existsSync(src)) {
  console.log("cpx-tracker 가 옆에 없어 scoring.js 를 복사하지 않았다");
} else {
  const text = readFileSync(src, "utf8");
  if (!existsSync(dst) || readFileSync(dst, "utf8") !== text) writeFileSync(dst, text);
  console.log("scoring.js 사본을 맞췄다");
}
