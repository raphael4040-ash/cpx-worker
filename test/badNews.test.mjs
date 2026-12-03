// "나쁜 소식 전하기"(12) 웹 면담 — 2026-12-03 에 열었다. 프롬프트에 카드의 반응·소식이 실리고, 채점은 신체진찰 없이(II 해당없음) 한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCase, caseToPrompt } from "../src/sampleCase.js";
import { buildSystemPrompt } from "../src/interviewPrompt.js";
import { peLocalReply, peTurnNote, NO_PE_REPLY } from "../src/peMatch.js";
import { reconcileRecord, auditMarks, scoreRecord } from "../src/shared/scoring.js";

const dir = new URL("../src/cases/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const personas = read("personas.json");
const bbn = read("12-breaking-bad-news.json");
const index = read("index.json");

test("index: 나쁜 소식 전하기는 술기 카드가 아니다 (웹 면담이 막는 것은 _procedureCase 뿐)", () => {
  const t = index.topics["나쁜 소식 전하기"];
  assert.ok(t._noPhysicalExam);
  assert.ok(!t._procedureCase);
  const skills = Object.entries(index.topics).filter(([, v]) => String(v.topicId || "").startsWith("49"));
  assert.equal(skills.length, 3);
  for (const [name, v] of skills) assert.ok(v._procedureCase, name);
});

test("모든 시나리오: 문진 프롬프트에 아는 것·전할 소식·반응이 있고 평가용 기준은 없다", () => {
  for (const s of bbn.scenarios) {
    const kase = buildCase("12-breaking-bad-news", bbn, personas, s.id);
    assert.deepEqual(kase.problems, [], s.id);
    const r = caseToPrompt(kase);
    const h = buildSystemPrompt(r, { noPE: true, phase: "history" });
    assert.match(h, /이미 알고 있는 것/, s.id);
    assert.match(h, /아직 모르는 것/, s.id);
    assert.match(h, /의사가 전할 소식\(내부 전용/, s.id);
    assert.match(h, /학생의 전달 방식에 따른 반응/, s.id);
    assert.match(h, /반응 규칙:\n  default:/, s.id);
    assert.doesNotMatch(h, /\(평가용\)/, s.id);
    assert.doesNotMatch(h, /\{\{/, s.id); // 슬롯이 다 채워졌다
    if (s._role) assert.match(h, /면담 대상: /, s.id);
  }
});

test("평가 프롬프트: SPIKES 칸 대응, 신체진찰 N, 평가용 기준이 들어간다", () => {
  const kase = buildCase("12-breaking-bad-news", bbn, personas, "bbn-lung-cancer");
  const e = buildSystemPrompt(caseToPrompt(kase), { noPE: true, phase: "eval" });
  assert.match(e, /이 주제의 세부 기준 \(나쁜 소식 전하기\)/);
  assert.match(e, /hpi\(주호소&현병력, 20\) → 아래 A/);
  assert.match(e, /consent·vitals·pe1·pe2 는 모두 "N"/);
  assert.match(e, /II 항목\(consent·vitals·pe1·pe2\)은 모두 N/);
  assert.match(e, /\(평가용\) 꼭 전해야 할 것: 암이 맞다는 사실/);
  assert.match(e, /### A\. 준비와 인식 확인/);
  assert.match(e, /비어 있지 않으면 pmh 는 O 가 아니다/);
  assert.match(e, /"topic":"나쁜 소식 전하기"/);
});

test("다른 주제의 프롬프트는 그대로다", () => {
  const data = read("01-chest-pain.json");
  const e = buildSystemPrompt(caseToPrompt(buildCase("01-chest-pain", data, personas)), { phase: "eval" });
  assert.doesNotMatch(e, /의사가 전할 소식|나쁜 소식 전하기/);
  assert.match(e, /신체진찰을 안 했으면 II 항목은 모두 X/);
  assert.match(e, /비어 있지 않으면 safety 는 O 가 아니다/);
});

test("진찰 신호: 신체진찰이 없는 카드는 고정 안내, 다른 말은 모델에게", () => {
  const pe = { vitals: null, findings: null, noPE: true };
  assert.equal(peLocalReply("진찰", pe), NO_PE_REPLY);
  assert.equal(peLocalReply("괜찮으세요?", pe), null);
  assert.equal(peTurnNote("가슴 청진해 볼게요", pe), "");
});

const marks = (o = {}) => ({
  intro: "O", hpi: "O", ice: "O", redflag: "O", pmh: "O", safety: "O",
  consent: "X", vitals: "X", pe1: "X", pe2: "X",
  rapport: "O", order: "O", empathy: "O", summary: "O", language: "O", closing: "O", ...o,
});
const talk = [
  "안녕하세요, 저는 의사 김민수입니다. 성함이 어떻게 되세요?",
  "검사 결과 들으러 오셨죠. 지금까지 어떻게 들으셨어요?",
  "좋지 않은 결과를 말씀드려야 할 것 같습니다. 조직검사에서 폐암으로 나왔습니다.",
  "많이 놀라셨죠. 걱정되시는 게 뭐예요? 어떻게 생각하세요? 어떤 도움을 받고 싶으세요?",
  "정리하면, 추가 검사를 하고 다음 주 진료 때 결과를 말씀드릴게요. 맞으세요?",
  "궁금하시면 언제든 연락 주세요. 조심히 들어가세요.",
].flatMap((t) => [{ role: "user", text: t }, { role: "assistant", text: "네." }]);

test("채점: 나쁜 소식 전하기는 II 가 해당없음(만점), 문진 질문 수·병력·검사 가능 확인으로 깎지 않는다", () => {
  const rec = { topic: "나쁜 소식 전하기", marks: marks(), fatal: false };
  const changes = reconcileRecord(rec).concat(auditMarks(rec, talk, { redFlagQs: [] }));
  for (const k of ["consent", "vitals", "pe1", "pe2"]) assert.equal(rec.marks[k], "N", k);
  for (const k of ["hpi", "pmh", "safety", "redflag"]) assert.equal(rec.marks[k], "O", k);
  assert.ok(!changes.some((c) => ["hpi", "pmh", "safety"].includes(c.key)), JSON.stringify(changes));
  const sc = scoreRecord(rec);
  assert.equal(sc.pe, 20);
  assert.equal(sc.total, 100);
});

test("채점: 빠진 다음 단계(missedRequired)는 safety 가 아니라 pmh(시나리오별 핵심 내용)를 낮춘다", () => {
  const rec = { topic: "나쁜 소식 전하기", marks: marks({ consent: "N", vitals: "N", pe1: "N", pe2: "N" }), missedRequired: "PET-CT 등 병기 검사 설명 없음" };
  reconcileRecord(rec);
  assert.equal(rec.marks.pmh, "△");
  assert.equal(rec.marks.safety, "O");
});

test("채점: 다른 주제는 예전 규칙 그대로 (진찰 안 하면 II 는 X, 문진이 적으면 hpi 를 깎음)", () => {
  const rec = { topic: "가슴통증", marks: marks(), missedRequired: "심전도" };
  reconcileRecord(rec);
  auditMarks(rec, talk.slice(0, 4), { redFlagQs: [] });
  assert.equal(rec.marks.safety, "△"); // 빠진 필수 검사는 예전처럼 safety 를 낮춘다
  assert.equal(rec.marks.hpi, "X");
  assert.equal(rec.marks.pe1, "X");
  assert.equal(scoreRecord(rec).pe, 0);
});
