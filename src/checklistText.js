/**
 * 주제별 채점표(refs/checklists/*.md)를 평가 프롬프트에 넣을 짧은 글로 바꾼다.
 *
 * 원본은 사람이 읽는 문서라 채점자용 안내문·체크박스·같은 문구의 '치명' 상투어가 길다.
 * 평가 때 한 번만 보내지만, 학생 면담마다 들어가므로 뜻은 그대로 두고 군더더기만 뺀다.
 * scripts/build-manifest.mjs 가 이 함수로 src/cases/checklists.js 를 만들고,
 * test/checklists.test.mjs 가 그 파일이 원본과 맞는지 본다.
 */
export function compactChecklist(md) {
  let t = String(md || "").replace(/\r\n?/g, "\n");
  const start = t.search(/^## /m);
  if (start > 0) t = t.slice(start); // 맨 앞 채점자용 안내문(공통 표의 어느 칸을 바꾸는지 — 아래 지시문이 대신한다)
  t = t
    .replace(/^## 치명적 오류.*$/m, "## 미흡 (해당하면 fatal=true)")
    .replace(/^이번 시나리오에서 아래 중 하나라도[^\n]*\n/m, "")
    .replace(
      /응급 진단 시나리오\(([^)]*)\)에서 \(가\) 응급 처치·입원·응급 검사의 필요성을 어디에서도 말하지 않고 귀가·외래 경과 관찰·대증 처방\(진통제·흡입제 등\)만 함, 또는 \(나\) 검사를 말했더라도 추정진단이 응급 진단과 어긋나고 검사 결과 전에 귀가·대증 처방을 계획함\(결과 전에는 귀가시키지 않겠다거나 입원·응급실 이송을 말했으면 해당하지 않는다\)/g,
      "응급 진단($1): 응급 처치·입원·응급 검사를 말하지 않고 귀가·외래 관찰·대증 처방만 함, 또는 추정진단이 어긋난 채 결과 전 귀가·대증 처방(입원·이송을 말했으면 제외)"
    )
    .replace(/^(\s*-\s*)치명:\s*/gm, "$1")
    .replace(/\s*\((?:I|II)-?\d*\s*대체[^)]*\)/g, "")
    .replace(/\s*—\s*판정은 SKILL\.md[^\n]*/g, "")
    .replace(/\s*—\s*topics\.md[^\n(]*/g, " ")
    .replace(/\s*\(topics\.md 기준\)/g, "")
    .replace(/^(\s*)- \[[ xX]\] /gm, "$1- ")
    .split("\n")
    // 채점 방법을 설명하는 문단(목록·제목·들여쓴 이어지는 줄이 아닌 줄)에 내부 파일 이름이 나오면 뺀다.
    .filter((line) => /^\s*(#|-|\||\d+\.)|^\s{2,}\S/.test(line) || !/SKILL\.md|topics\.md|checklist\.md/.test(line))
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return t;
}
