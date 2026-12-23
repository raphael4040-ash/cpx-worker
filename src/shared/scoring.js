// 웹 면담 채점 점수 계산.
//
// AI 가 직접 소계·총점을 적게 하면 틀린다 — Gemma 4 테스트에서 항목 합이 26점인데
// "47 / 60"으로 적고, 형식 예시에 있던 숫자(78·45)에 끌려간 총점이 그대로 기록에 저장됐다.
// 그래서 AI 는 항목별 O/△/X(해당없음은 N)만 cpx-record 의 marks 로 내고, 점수·소계·
// 총점·등급은 여기서 계산한다.
//
// 항목과 배점은 cpx-worker/src/interviewPrompt.js 의 CHECKLIST·MARK_KEYS 와 같아야 한다.

// 친구 연습(사람이 채점) 기록 표시 — friend.js 가 기록의 aiModel 에 넣는다.
// 2026-12-09 사용자 결정: 기록 탭·놓친 항목 카드엔 남기고, 점수 추이·주제별 점수·비교는 AI 채점 기록만으로 계산한다
// (사람마다 채점 기준이 달라 AI 점수와 한 그래프에 섞이면 추이가 흔들린다).
export const FRIEND_MODEL = "friend/관찰자 채점";
export const isFriendRecord = (r) => !!r && r.aiModel === FRIEND_MODEL;

export const SECTIONS = [
  {
    key: "history",
    title: "I. 병력청취",
    items: [
      ["intro", "도입", 5],
      ["hpi", "주호소&현병력", 20],
      ["ice", "ICE (환자의 생각·걱정·기대)", 6],
      ["redflag", "Red Flag/감별진단", 10],
      ["pmh", "과거력·약물력·가족력·사회력", 12],
      ["safety", "Safety Netting", 7],
    ],
  },
  {
    key: "pe",
    title: "II. 신체진찰",
    items: [
      ["consent", "진찰 전 설명·동의", 3],
      ["vitals", "활력징후 확인", 5],
      ["pe1", "핵심 진찰 수기 1", 6],
      ["pe2", "핵심 진찰 수기 2", 6],
    ],
  },
  {
    key: "ppi",
    title: "III. PPI",
    items: [
      ["rapport", "라포 형성", 4],
      ["order", "질문 순서", 4],
      ["empathy", "경청·공감", 4],
      ["summary", "요약·확인", 4],
      ["language", "언어사용", 2],
      ["closing", "마무리 인사", 2],
    ],
  },
];

const RATIO = { O: 1, "△": 0.5, X: 0, N: 1 }; // N(해당없음)은 체크리스트 규칙대로 만점
// 해당없음이 성립하는 항목은 신체진찰뿐이다 (진찰이 없는 케이스, 핵심 수기가 1개뿐인 케이스).
// 병력청취·PPI 항목에 모델이 "판단 불가"의 뜻으로 N 을 붙여 공짜 만점이 되는 일이 있어서(언어사용 N → 2/2) △ 로 본다.
const NA_ALLOWED = new Set(["consent", "vitals", "pe1", "pe2"]);

function normMark(v) {
  const s = String(v ?? "").trim().toUpperCase();
  if (s === "O" || s === "○") return "O";
  if (s === "△" || s === "Δ" || s === "▲" || s === "TRIANGLE") return "△";
  if (s === "X") return "X";
  if (s === "N" || s === "N/A" || s === "-") return "N";
  return null;
}

/** 기록에 남길 항목별 표시 — 아는 항목 키와 O/△/X/N 만 (모델이 엉뚱한 값을 넣어도 저장되지 않게). */
export function cleanMarks(marks) {
  if (!marks || typeof marks !== "object") return null;
  const out = {};
  for (const sec of SECTIONS) for (const [k] of sec.items) {
    const m = normMark(marks[k]);
    if (m) out[k] = m;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 최근 기록에서 자주 깎이는 항목 — 홈 화면 추천용. rows 는 최신순, 항목 표시(marks)가 있는 기록만 센다.
 * 최근 n개 중 그 항목이 min 번 이상 채점됐고 평균 비율이 under 미만인 것을 낮은 순으로 돌려준다.
 * N(해당없음)은 세지 않는다. lastTopic 은 그 항목이 가장 최근에 깎인(O 가 아닌) 기록의 주제.
 */
export function weakItems(rows, { n = 10, min = 3, under = 0.7 } = {}) {
  const recent = (rows || []).filter((r) => r && r.marks && typeof r.marks === "object").slice(0, n);
  const out = [];
  for (const sec of SECTIONS) for (const [k, label] of sec.items) {
    let sum = 0;
    let cnt = 0;
    let lastTopic = null;
    for (const r of recent) {
      const m = normMark(r.marks[k]);
      if (!m || m === "N") continue;
      if (BAD_NEWS_LABELS[k] && isBadNews(r)) continue; // 나쁜 소식 전하기의 이 칸은 SPIKES 항목이라 같은 이름의 병력 칸과 섞지 않는다
      sum += RATIO[m];
      cnt++;
      if (m !== "O" && lastTopic === null) lastTopic = r.topic || null;
    }
    if (cnt >= min && sum / cnt < under) out.push({ key: k, label, ratio: sum / cnt, count: cnt, lastTopic });
  }
  return out.sort((a, b) => a.ratio - b.ratio);
}

/**
 * 같은 주제의 바로 앞 기록과 이번 채점을 견준다 — 채점 결과 창의 "지난번과 비교".
 * rows 는 최신순(이번 기록은 아직 저장 전이라 들어 있지 않다), sameTopic(r) 로 같은 주제인지 판단한다.
 * 앞 기록이 없으면 null. 항목 표시가 양쪽에 있으면 오른 항목·내린 항목 이름도 준다.
 */
export function compareWithPrevious(rows, sameTopic, record) {
  const prev = (rows || []).find((r) => r && typeof r.totalScore === "number" && sameTopic(r));
  if (!prev || typeof record?.total !== "number") return null;
  const out = { prevScore: prev.totalScore, delta: record.total - prev.totalScore, better: [], worse: [] };
  const a = prev.marks && typeof prev.marks === "object" ? prev.marks : null;
  const b = record.marks && typeof record.marks === "object" ? record.marks : null;
  if (a && b) {
    for (const sec of SECTIONS) for (const [k, label] of sec.items) {
      const x = normMark(a[k]);
      const y = normMark(b[k]);
      if (!x || !y || x === "N" || y === "N" || x === y) continue;
      (RATIO[y] > RATIO[x] ? out.better : out.worse).push({ label, from: x, to: y });
    }
  }
  return out;
}

export function gradeFromTotal(total) {
  if (total >= 90) return "우수";
  if (total >= 80) return "양호";
  if (total >= 70) return "보통 (개선 필요)";
  return "미흡";
}

/**
 * record.marks 가 있으면 점수를 계산해 {history, pe, ppi, total, grade, rows} 를 돌려준다.
 * 항목 표시가 빠지거나 이상하면 X 로 본다(점수를 부풀리지 않는 쪽).
 * marks 가 아예 없으면 null — 호출부는 AI 가 적은 숫자를 그대로 쓴다(예전 형식 호환).
 */
export function scoreRecord(record) {
  const marks = record && typeof record.marks === "object" && record.marks ? record.marks : null;
  if (!marks) return null;
  const result = { rows: [] };
  let total = 0;
  for (const sec of SECTIONS) {
    let items = sec.items;
    // 핵심 수기가 1개뿐인 케이스(pe2 가 N)는 12점을 수기 1에 몰아준다 (체크리스트 규칙).
    if (sec.key === "pe" && normMark(marks.pe2) === "N") {
      items = items.filter(([k]) => k !== "pe2").map((it) => (it[0] === "pe1" ? ["pe1", "핵심 진찰 수기", 12] : it));
    }
    let sub = 0;
    let max = 0;
    for (const [k, label, pts] of items) {
      let m = normMark(marks[k]) || "X";
      if (m === "N" && !NA_ALLOWED.has(k)) m = "△";
      const got = pts * RATIO[m];
      sub += got;
      max += pts;
      result.rows.push({ section: sec.title, key: k, label, mark: m, got, pts });
    }
    sub = Math.round(sub);
    result[sec.key] = sub;
    result.rows.push({ section: sec.title, subtotal: true, got: sub, pts: max });
    total += sub;
  }
  result.total = total;
  // 치명적 오류가 있으면 점수는 그대로 두고 등급만 미흡으로 고정한다 (플러그인 채점 규칙과 같음).
  result.grade = record.fatal ? "미흡" : gradeFromTotal(total);
  return result;
}

/**
 * 등급이 미흡으로 고정된 이유 한 줄. 워커가 cpx-record 에 fatalReason 을 달도록 하지만
 * 모델이 빠뜨리면 어느 기준인지 모른다는 사실만 알린다(점수가 높은데 미흡이면 학생이 이유를 찾아야 해서).
 */
export function fatalReason(record) {
  const r = String((record && record.fatalReason) || "").replace(/\s+/g, " ").trim();
  return r ? r.slice(0, 200) : "이 주제의 '미흡' 기준(치명적 오류)에 해당한다고 채점됐습니다. 아래 개선점을 확인하세요.";
}

const EMPTY_NOTE = /^(?:미흡\s*기준에?\s*)?(?:해당\s*(?:사항|항목|기준|하는\s*(?:항목|기준)|되는\s*(?:항목|기준))?\s*(?:이|은)?\s*없(?:음|습니다)|해당(?:하|되)지\s*않(?:음|습니다)|없(?:음|습니다)|특이\s*사항\s*없음|(?:누락|빠진\s*(?:검사|것))\s*없음|모두\s*(?:시행|언급|말)\S*|n\/?a|null|false|none|-|—|"")\s*(?:\([^)]*\))?\.?$/i;
const noteOf = (v) => {
  const s = String(v || "").replace(/\s+/g, " ").trim();
  return EMPTY_NOTE.test(s) ? "" : s;
};

/**
 * 모델이 기록 블록에 스스로 적은 근거와 표시가 어긋나면 근거 쪽으로 맞춘다 (record 를 고친다).
 * 점검에서 같은 틀린 계획이 한 번은 미흡, 한 번은 보통이었고, 필수 검사가 빠졌다고 적고도 safety 에 O 를 줬다(2026-11-29).
 * - missedRequired(빠지거나 어긋난 필수 검사)가 있는데 safety 가 O → △
 * - fatalReason(해당한 미흡 기준)이 있는데 fatal 이 false → true
 * 바꾼 내역은 auditMarks 와 같은 모양({label, from, to, reason})으로 돌려준다.
 */
/** 이 주제의 필수 검사 가운데 학생 계획에서 빠지거나 어긋난 것(모델이 기록 블록에 적은 값). 없으면 빈 문자열. */
export function missedRequired(record) {
  return testsOnly(record).slice(0, 200);
}

// 모델이 필수 검사 칸에 문진 누락("가족력, 과거력 질문 누락")을 적어 Safety Netting 이 "필수 검사 누락"으로 깎였다(2026-12-08 밤 점검).
// 검사 낱말 없이 문진·병력만 말하는 조각은 뺀다. 나쁜 소식 전하기는 이 칸이 '꼭 전해야 할 내용'이라 그대로 둔다.
const HISTORY_ITEM = /질문|문진|병력|과거력|가족력|사회력|약물력|복용력|투약력|월경력|ICE|생각|걱정|기대|물어|묻|확인하지\s*않/;
const TEST_WORD = /검사|촬영|CT|MRI|X-?ray|엑스레이|초음파|심전도|ECG|EKG|혈액|소변|배양|내시경|생검|조직|수치|CRP|ESR|hCG|β|TSH|혈당|당화|PSA|선별|평가\s*도구|척도|설문|심리|투과|조영|스캔|천자/i;
function testsOnly(record) {
  const note = noteOf(record && record.missedRequired);
  if (!note || isBadNews(record)) return note;
  const parts = note.split(/\s*[,，/;·]\s*|\s+및\s+|\s+그리고\s+/).filter(Boolean);
  const kept = parts.filter((x) => TEST_WORD.test(x) || !HISTORY_ITEM.test(x));
  // 앞 조각("가족력")이 뒤 조각("과거력 질문 누락")의 꼬리말에 기대는 경우가 있어, 문진 조각이 하나라도 있으면 꼬리말 없는 이름만 남은 것도 뺀다
  const histAny = parts.some((x) => !TEST_WORD.test(x) && HISTORY_ITEM.test(x));
  const final = histAny ? kept.filter((x) => TEST_WORD.test(x)) : kept;
  return final.length === parts.length ? note : final.join(", ");
}

// "나쁜 소식 전하기"(12)는 신체진찰이 없고(II 는 해당없음·만점), 공통 칸 몇 개를 SPIKES 항목으로 바꿔 채점한다
// (cpx-worker refs/checklists/12-breaking-bad-news.md: A+B→hpi, C→redflag, D 시나리오별 핵심 내용→pmh, E 마무리→safety).
const BAD_NEWS_TOPICS = new Set(["나쁜 소식 전하기"]);
const PE_KEYS = ["consent", "vitals", "pe1", "pe2"];
// 나쁜 소식 전하기는 공통 칸 넷을 SPIKES 항목으로 채점한다(워커 BAD_NEWS_CHECKLIST) — 화면에 보일 이름.
export const BAD_NEWS = "나쁜 소식 전하기";
export const BAD_NEWS_LABELS = {
  hpi: "준비·인식 확인과 소식 전달",
  redflag: "감정 반응",
  pmh: "시나리오별 핵심 내용",
  safety: "마무리",
};
const isBadNews = (record) => BAD_NEWS_TOPICS.has(String((record && record.topic) || "").trim());

// 학생이 이미 말한 검사를 빠졌다고 적는 일 — "심전도와 피검사를 하겠습니다"에 "12유도 심전도 … 누락"(2026-12-12 점검).
// 빠진 검사 조각에서 꾸밈말("12유도", "검사", "계획")을 걷은 이름이 학생 말에 그대로 있으면 그 조각만 뺀다.
// 이름이 조금이라도 다르면("흉부 X선" ↔ "가슴 사진") 그대로 둔다 — 빠뜨린 것을 지우는 쪽이 더 나빠서다.
const TEST_ALIAS = [
  [/심장\s*초음파/g, "심초음파"],
  [/갑상샘/g, "갑상선"],
  [/엑스레이|엑스선|X-?ray|X\s*선/gi, "x선"],
  [/가슴\s*x선|가슴\s*사진/g, "흉부x선"],
  [/ECG|EKG/gi, "심전도"],
  [/피\s*검사|혈액\s*검사|혈검/g, "혈액"],
];
const TEST_FILLER = /\d+\s*유도|검사|계획|시행|측정|누락|미시행|미언급|언급|확인|필요|없음|않음|\([^)]*\)|\s(?:을|를|의|등|및)(?=\s|$)|(?:을|를)(?=\s|$)/g;
const testNorm = (s) => TEST_ALIAS.reduce((t, [re, to]) => t.replace(re, to), String(s || "")).toLowerCase();
const testCore = (s) => testNorm(s).replace(TEST_FILLER, " ").replace(/\s+/g, "");
const REFUSE_TEST = /안\s*(?:해|하|할)|필요\s*없|생략|빼|말고/;
// 검사 계획을 말한 줄만 본다 — "소변은 어떠세요?" 같은 문진에 검사 이름이 섞여 지워지지 않게.
const PLAN_TEST = /검사|하겠|할게|해\s*(?:볼게|보겠)|찍|받아\s*보|받으시|드릴게|드리겠/;
const PLAN_THING = /검사|CT|MRI|엑스레이|X-?ray|초음파|내시경|심전도|촬영|치료|수술|입원|처방|약(?:을|은|도|으로)|수액|항생제/i;
// 지난 검사를 묻는 문장은 계획이 아니다 — "유방촬영·초음파는 언제 받으셨나요?"
// "오늘 가능하세요?", "어떻게 생각하세요?", "동의하세요?"는 지금 하려는 검사의 확인이라 계획으로 둔다.
const PAST_TEST = /적\s*(?:이\s*)?(?:있|없)|(?:셨|었|았|였|했)(?:어요|나요|습니까|고요)|언제|(?<!가능|생각|동의)(?:하세요\s*\?|하시나요)/;
function dropSaidTests(record, history) {
  const note = noteOf(record && record.missedRequired);
  if (!note || !Array.isArray(history)) return null;
  const said = history
    .filter((h) => h && h.role === "user" && !CUE.test(String(h.text || "")) && PLAN_TEST.test(String(h.text || "")) && !REFUSE_TEST.test(String(h.text || "")))
    .map((h) => (String(h.text).match(/[^.?!\n]+[.?!]*/g) || []).filter((x) => !PAST_TEST.test(x)).join(" "))
    .filter((t) => PLAN_TEST.test(t))
    .map((t) => testNorm(t).replace(/\s+/g, ""))
    .join(" ");
  const parts = note.split(/\s*[,，/;·]\s*|\s+및\s+|\s+그리고\s+/).filter(Boolean);
  const gone = parts.filter((x) => {
    const core = testCore(x);
    return core.length >= 2 && said.includes(core);
  });
  if (!gone.length) return null;
  const left = parts.filter((x) => !gone.includes(x)).join(", ");
  record.missedRequired = left;
  return { label: "빠진 필수 검사", from: note.slice(0, 80), to: left ? left.slice(0, 80) : "없음", reason: `학생이 말한 검사(${gone.join(", ").slice(0, 60)})는 뺌` };
}

export function reconcileRecord(record, history = null) {
  const changes = [];
  if (!record || typeof record !== "object") return changes;
  const badNews = isBadNews(record);
  if (!badNews && history) {
    const c = dropSaidTests(record, history);
    if (c) changes.push(c);
  }
  if (badNews && record.marks) {
    // 진찰이 없는 주제 — 모델이 X 로 적어도 해당없음(만점)으로 둔다.
    for (const k of PE_KEYS) {
      const from = normMark(record.marks[k]);
      if (from === "N") continue;
      record.marks[k] = "N";
      if (from) changes.push({ key: k, label: SECTIONS.flatMap((s) => s.items).find(([x]) => x === k)?.[1] || k, from, to: "N", reason: "신체진찰이 없는 주제라 해당없음(만점)" });
    }
  }
  // 12 말고는 모든 채점표의 핵심 진찰이 둘 이상이라 해당없음이 없다 — 하나만 한 것이다.
  if (!badNews && record.marks && normMark(record.marks.pe2) === "N") {
    record.marks.pe2 = "X";
    changes.push({ key: "pe2", label: "핵심 진찰 수기 2", from: "N", to: "X", reason: "핵심 진찰을 하나만 함(이 주제는 핵심 진찰이 둘 이상)" });
  }
  const missed = testsOnly(record);
  // 빠진 필수 내용은 보통 Safety Netting(검사 계획) 칸이지만, 나쁜 소식 전하기는 '다음 단계 설명'(D)이 pmh 칸이다.
  const missedKey = badNews ? "pmh" : "safety";
  if (missed && record.marks && normMark(record.marks[missedKey]) === "O") {
    record.marks[missedKey] = "△";
    changes.push({ label: badNews ? "과거력·약물력·가족력·사회력" : "Safety Netting", from: "O", to: "△", reason: `빠지거나 어긋난 필수 ${badNews ? "내용" : "검사"}: ${missed.slice(0, 120)}` });
  }
  const why = noteOf(record.fatalReason);
  record.fatalReason = why;
  if (why && !record.fatal) {
    record.fatal = true;
    changes.push({ label: "등급", from: "정상", to: "미흡", reason: `미흡 기준에 해당: ${why.slice(0, 120)}` });
  }
  return changes;
}

// ---------------------------------------------------------------- 대화로 확인하는 항목
//
// 무료 모델(Gemma 4)은 "판정 전에 발화를 찾아라"는 지시를 따르지 않고, 하지 않은 자기소개를
// "자기소개 및 환자 확인 수행"이라고 지어내 O 를 줬다. 대화에서 기계적으로 확인할 수 있는
// 항목은 여기서 학생 발화를 직접 보고, 근거가 없으면 표시를 낮춘다. 올리지는 않는다 —
// 표현이 정규식에 안 걸린 정상 수행을 깎는 쪽보다, 안 한 것에 점수를 주는 쪽이 더 나빠서다.

export const CUE = /^\s*(진찰|평가)\s*$/;
// 신경·귀·눈·코·정신·성장 진찰 낱말 — 공통 동작어(촉진·청진…)만 보던 때는 "안진, 머리 충동 검사, 롬버그,
// 딕스-홀파이크 검사를 하겠습니다"가 진찰 동작으로 안 잡혀 어지럼 핵심 수기가 X, 동의가 △ 로 깎였다(2026-12-11 점검).
const EXAM_WORDS =
  "안진|눈\\s*떨림|머리\\s*충동|두부\\s*충동|롬버그|소뇌|손가락.{0,4}코|뒤꿈치.{0,4}정강|발꿈치.{0,4}정강|교대\\s*운동|일자\\s*(걸음|보행)|보행|걸음걸이|걸어\\s*(보|봐)|딕스|홀파이크|dix|hallpike|" +
  "뇌신경|경부\\s*강직|목\\s*강직|수막\\s*자극|케르니그|브루진스키|바빈스키|근긴장|강직|진전|안저|검안경|시야|시력|안구\\s*운동|눈\\s*움직|눈동자|" +
  "이경|귀\\s*안|고막|청력|소리굽쇠|음차|웨버|린네|결막|공막|편도|코\\s*안|비강|비경|부비동|입\\s*안|구강|" +
  "정신\\s*상태|인지\\s*기능|지남력|mmse|gcs|의식\\s*수준|" +
  "유방|겨드랑|골반|내진|질경|직장\\s*수지|항문|고환|음낭|손목|발목|무릎|어깨|척추|부종|붓기|모세\\s*혈관\\s*재충|키를|머리\\s*둘레|대천문|성장\\s*곡선|" +
  // 2026-12-11 전 카드 진찰 소견 이름 3,465개를 넣어 본 점검에서 자주 빠진 것 — 전신·사지·림프절·반사·정신상태·산과·관절 특수 검사
  "외관|외모|전신\\s*상태|체격|체형|신체\\s*계측|체중을|몸무게를|키와|하지|사지|림프절|건\\s*반사|반사를|반발통|압통|경정맥|심음|심첨|마찰음|천명|진탕음|곤봉|손톱|눈꺼풀|안구|두피|" +
  "손\\s*떨림|떨림을|기분과\\s*정동|정동|사고\\s*(흐름|내용|과정)|병식|판단력|집중력|최근\\s*기억|지각|인지\\s*(평가|검사)|" +
  "태아\\s*심음|자궁저|자궁\\s*경부|부속기|세포\\s*검사|유두|액와|흉벽|파동|머피|murphy|맥머레이|mcmurray|라크만|lachman|전방\\s*당김|스트레스\\s*검사|운동\\s*범위|염발음|" +
  "회음|서혜|탈수|기립\\s*(혈압|활력)|구음|단섬유|진동\\s*감각|위치\\s*감각|발\\s*진찰|발달\\s*(평가|검사)|" +
  "신경학적|romberg|롬베르크|얼굴|모발|요추|직장|질\\s*분비물|체지방|체중\\s*(측정|재)|말투|기관\\s*위치|천골|둔부|고관절|팔꿈치|위팔|아래팔|손바닥|발바닥|" +
  "눈\\s*(을|과|와|도|주위|검사|진찰)|목\\s*(을|과|와|도|경직|진찰|검사)|손\\s*(을|과|와|도|진찰|검사)";
// 진찰 동작으로 보는 공통 낱말 — 설명·동의의 "구체적 설명" 판정에도 같이 쓴다(동작으로 인정되는 말을 했으면 무엇을 할지 말한 것이다).
const ACT_WORDS =
  "촉진|청진|타진|시진|눌러|두드려|두드리|들어\\s*(보|볼)|살펴|살펴보|재\\s*(보|볼|겠)|측정|관찰|반사|만져|짚어|펴\\s*(보|볼)|벌려|혈압|체온|맥박|동공|갑상선|림프|복부|배를|가슴|폐|심장|목을|눈을|귀를|인후|근력|감각|관절|피부|다리|팔을|등을|허리|벌리|짚|숨을\\s*(크게|깊게|들이|내)|소리를\\s*내|힘을\\s*(주|빼)|움직여\\s*(보|볼)|손가락이\\s*보이|고개를\\s*(숙|돌|들|젖)|주사를|수혈|생식기|혀(를|와|도|좀)|질\\s*(진찰|검사|내진)|코(를|와|안|속|도)";
export const PAREN_EXAM = new RegExp(`\\([^)]{0,80}(촉진|청진|타진|시진|혈압|진찰|눌러|두드려|두드리|들어보|재보|측정|${EXAM_WORDS})[^)]*\\)`, "i");
// "진찰" 단추를 누르지 않고 바로 "가슴에 청진기 댈게요", "배 좀 눌러볼게요"라고 하면 환자가 소견 없이 "네."만 하거나 없는 답을 지어내고
// ("목에 뭐 걸리는 건 없는데요" — 카드에는 림프절), 진찰 20점이 통째로 0점이 됐다(2026-12-23 밤 면담 4건 모두). 손으로 하는 진찰 동작을
// 분명히 말한 줄은 "진찰" 신호로 본다. 문진 중에 잘못 걸리면 문진이 거기서 끝난 것으로 읽히므로, 묻는 문장·허락만 구하는 말·계획 설명은 넣지 않는다.
const LOOK = "(?:볼게|볼께|보겠|봅니다)";
const DO_IT = "(?:할게|할께|하겠|해\\s*" + LOOK + "|시작하)";
const BODY = "흰자|손바닥|발바닥|눈꺼풀|결막|눈|입\\s*안|입|목|갑상[선샘]|배|가슴|등|허리|다리|종아리|정강이|팔다리|팔|손톱|손끝|손목|손|피부|발등|발목|발|무릎|어깨|관절|귀|코|혀|머리|림프절|임파선|멍울|겨드랑이?|유방|복부|흉부|사타구니|발진|상처|부은\\s*데";
const HANDS_ON = [
  "청진기[^.?!]{0,10}(?:댈|대\\s*볼|대\\s*보|대겠|올릴|올리겠)",
  "(?:청진|촉진|타진|시진|내진)\\s*(?:을|를|도|부터|먼저)?\\s*(?:좀\\s*|한번\\s*)?" + DO_IT,
  "(?:눌러|두드려|두들겨|만져|흔들어|돌려|굽혀|펴|젖혀|올려|당겨|밀어|뒤집어|집어|문질러)\\s*(?:좀\\s*)?(?:" + LOOK + "|드릴게)",
  "소리(?:를|도|부터)?\\s*(?:좀\\s*|한번\\s*|먼저\\s*)?(?:들어\\s*" + LOOK + "|들을게|듣겠)",
  "(?:근력|감각|반사|힘(?!드|들|내|써|\\s*빠지)|압통|반발통|부종|강직)[^.?!]{0,10}(?:확인|검사|평가)?\\s*(?:" + LOOK + "|" + DO_IT + ")",
  "(?:일어[서나]|누웠|누워|서서)[^.?!]{0,14}혈압[^.?!]{0,10}(?:재|잴|측정)|혈압[^.?!]{0,14}일어[서나][^.?!]{0,10}(?:재|잴|측정)",
  "(?:혈압|맥박|체온|활력\\s*징후|바이탈|산소\\s*포화도)[^.?!]{0,8}(?:" + LOOK + "|" + DO_IT + "|잴게|재겠|재\\s*" + LOOK + "|측정하겠|짚어\\s*" + LOOK + ")",
  "(?:징후|안저|시야|시력|이경|홀파이크|롬버그|롬베르[크그]|웨버|린네|충동|수지|직거상|뇌신경|소뇌|신경학적|안진|동공|심음|심잡음|호흡음|폐음|장음)[^.?!]{0,12}(?:" + LOOK + "|" + DO_IT + "|들을게|듣겠)",
  "숨을?\\s*(?:크게|깊게|깊이)[^.?!]{0,14}(?:쉬어|들이쉬|내쉬|마시|뱉)[^.?!]{0,8}(?:보세요|주세요|쉬세요|볼게)",
  "(?:^|[\\s,])(?:" + BODY + ")(?:을|를|이랑|랑|하고|과|와|도|은|는|부터)?\\s*(?:(?:좀|한번|한\\s*번|먼저|이제|안쪽|안쪽을|안|속|상태|모양|움직임|쪽|쪽을|앞쪽|뒤쪽|자세히|직접|같이|" + BODY + ")(?:을|를|이랑|랑|하고|과|와|도)?\\s*){0,4}(?:" + LOOK + "|살펴\\s*" + LOOK + "|진찰\\s*" + DO_IT + ")",
].join("|");
const BARE_EXAM = new RegExp(HANDS_ON);
// 문진·설명·예고 문장 — "여쭤볼게요", "배 초음파를 볼게요", "배를 눌러볼 건데 괜찮으세요?", "눌러 보니 아프시네요"
const NOT_EXAM = /조절|이따|나중에|(?<!(?:등|귀|목|머리|무릎|다리|어깨|허리)\s?)뒤에(?!서)|(?<!오)후에|잠시\s*(?:뒤|후)|목소리|불편하신\s*소리|운동\s*(?:을\s*)?(?:시작|하)|여쭤|여쭈|물어|질문|정리|요약|이야기|얘기|말씀\s*(?:을\s*)?(?:좀\s*)?들어|초음파|CT|MRI|엑스레이|X-?ray|사진|내시경|심전도|(?:피|소변|혈액|대변|가래|정밀)\s*검사|검사실|결과|예약|처방|치료|다음에|집에서|지켜\s*(?:볼|보)|지난번|외래|연고|약(?:을|도)?\s*(?:써|먹|발라|바꿔)/i;
const ASK_LEAVE = /(?:될까요|되나요|돼요\s*\?|되죠|되겠습니까|괜찮(?:으|을|겠|나|죠)|해도\s*[되돼]|동의|허락)[^.?!]*[?.!~]*\s*$/;
// 같은 말에 문진 질문이 이어지면 아직 문진이다 — "배 쪽 좀 볼게요. 언제부터 아프셨어요?"
// 진찰하면서 덧붙인 "언제든 아프면 말씀해 주세요", "얼마나 아프신지 말씀해 주세요"는 문진 질문이 아니다.
const HX_MIXED = /언제(?!든)|얼마나|며칠|처음\s*(?:생|시작)|그\s*전에|몇\s*가지(?!\s*(?:진찰|검사|신체))/;
const TELL_ME = /(?:말씀|말|얘기|이야기)\s*해\s*(?:주|줘)|알려\s*(?:주|줘)/;
const isHxAsk = (x) => HX_MIXED.test(x) && (!TELL_ME.test(x) || /언제부터|며칠|처음/.test(x));
// "증상을 먼저 볼게요", "기침 때문에 가슴을 볼게요"처럼 이유만 있으면 애매하다 — 손동작("눌러", "청진")을 같이 말했을 때만 진찰로 본다.
const VAGUE = /증상|때문에/;
const BY_HAND = /눌러|두드려|두들겨|만져|청진|촉진|타진|소리/;
export function isBareExam(text) {
  const t = String(text || "").trim();
  if (!t || CUE.test(t) || ASK_LEAVE.test(t)) return false;
  const lines = t.match(/[^.?!\n]+[.?!~]*/g) || [];
  if (lines.some(isHxAsk)) return false;
  return lines.some((x) => !/[?？]\s*$/.test(x) && !NOT_EXAM.test(x) && !(VAGUE.test(x) && !BY_HAND.test(x)) && BARE_EXAM.test(x));
}
// 활력징후만 재겠다는 말 — 문진 중에 먼저 재기도 한다. 진찰 전 설명·동의는 그다음 진찰을 기준으로 찾는다.
const VITALS_LINE = /혈압|맥박|체온|활력\s*징후|바이탈|산소\s*포화도/;
const isVitalsOnly = (text) => {
  const t = String(text || "");
  return isBareExam(t) && !isBareExam((t.match(/[^.?!\n]+[.?!~]*/g) || []).filter((x) => !VITALS_LINE.test(x)).join(" "));
};
/** 진찰을 시작한 학생 말인가 — "진찰" 신호, 괄호 진찰 동작, 또는 손으로 하는 진찰을 바로 말한 줄. 워커(aiLimits.js phaseFor)·힌트·시간·근거 표시가 함께 쓴다. */
export const isExamStart = (text) => /^\s*진찰\s*$/.test(String(text || "")) || PAREN_EXAM.test(String(text || "")) || isBareExam(text);
// 2026-12-22 말투 점검: 학생이 흔히 쓸 말 141개를 넣어 보니 85개가 안 걸렸다 — "정리해 볼게요", "김영희 님 맞으세요?",
// "청진해도 괜찮을까요?", "눌렀을 때 오른쪽이 아프셨어요"를 하고도 안 한 것으로 깎였다. 묻는 말과 설명하는 말을 가려 넓혔다
// (기준 문장은 test/checksPhrases.test.mjs).
export const CHECKS = {
  selfIntro: /(?:의대생|학생의사|의사|학생)\s*[가-힣]{2,4}인데요|(?:진료|면담)를?\s*(?:맡은|도와\s*드릴|볼)\s*(?:\S{1,6}\s*)?[가-힣]{2,4}\s*(?:입니다|이에요|예요)|(저는|제\s*이름은|담당|의사|학생|인턴|실습|레지던트|전공의).{0,20}(입니다|이에요|예요|라고\s*합니다)|[가-힣]{2,4}라고\s*합니다|(?:의대생|의과\s*대학생|의대\s*(?:본과|학생)|본과\s*(?:생|\d\s*학년)|(?:학생|실습)\s*의사)\s*(?:인\s*)?[가-힣]{2,4}\s*(?:입니다|이?에요|예요|이?라고|이?고요|이?구요)|(?:의대생|학생의사)\s*[가-힣]{2,4}(?:입니다|이에요|예요)/,
  idCheck: /(성함|이름|나이|연세|생년월일|관계|본인|환자분\s*(맞|이시|되시)|맞으시(죠|나요|지요))|\S+\s*님\s*(?:본인\s*)?(?:맞|이시|이신|되시)|환자\s*분?\s*(?:본인\s*)?(?:맞|이시|이신|되시)|몇\s*살\s*(?:이|인|되)|\S+\s*씨\s*(?:본인\s*)?(?:맞|이시|이신|되시)|몇\s*년\s*생|생(?:일|신)이\s*(?:언제|어떻게)|환자분이\s*누구|\S+\s*(?:님|씨|환자분?)\s*(?:이세요|이신가요|이십니까|이시죠)|존함|(?:아기|아이|애기|아가|따님|아드님)[^.?!]{0,10}몇\s*개월|(?<!(?:지|지가|임신|벌써|한)\s*)몇\s*개월\s*(?:이에요|이예요|인가요|이죠|이신가요)/,
  // 나쁜 소식 전하기의 환자 확인 — 소식을 전하기 전에 듣는 사람이 그 환자(보호자)인지 확인했는가.
  // 공통 idCheck 는 "관계"·"본인"·"맞으시죠"만으로도 인정해서, SPIKES 준비 단계의 "같이 오신 분은 어떤 관계세요?",
  // "본인이 직접 들으시겠어요?", "결과 들으러 오신 거 맞으시죠?"가 환자 확인으로 세어졌다(2026-12-07).
  idCheckBadNews: /(성함|이름|생년월일|연세|나이|등록\s*번호)\s*(이|을|를|은|과|와|하고|이랑|좀)?\s*.{0,10}(말씀|여쭤|여쭙|확인|어떻게|되세요|되시|알려|맞)|\S+\s*님\s*(본인\s*)?(맞|이시|되시)|(환자|보호자)\s*분?\s*(본인\s*)?(맞|이시|되시)|본인\s*(맞|이시|되시)|환자\s*분?\s*(과|와|하고|이랑)\s*(어떤|무슨)?\s*관계/,
  // 열린 질문으로 문진을 시작했는가 — "어디가 불편해서 오셨어요?", "어떻게 오셨어요?", "오늘 무슨 일로 오셨어요?"
  openQ: /(어디가|어디\s*가)\s*(불편|아프)|어떻게\s*오셨|무슨\s*일로\s*오셨|어떤\s*(일|문제|증상|이유)로\s*오셨|불편하신\s*(게|점|곳|데)|오늘\s*(어떻게|무슨|어떤)|(?:어디|무엇이|뭐가|어떤\s*(?:점|게|것)이?)\s*[^.?!]{0,6}불편|(?:무엇|뭐)\s*때문에\s*오|어떻게\s*오시|오신\s*이유|(?:어떤|무슨)\s*(?:문제|증상|불편함?)(?:으)?로\s*(?:오|병원|내원)|도와\s*드릴까요|어디가?\s*(?:제일\s*|좀\s*)?(?:안\s*좋|아파서)|(?:어떤|무슨|뭔)\s*(?:거|것|일|이유|증상)\s*(?:때문에|땜에)\s*[^.?!]{0,8}(?:오셨|오시)|(?:뭐가|무엇이|어떤\s*(?:게|점이))\s*(?:제일|가장)\s*(?:힘드|불편)|(?:어떤|무슨)\s*일로\s*[^.?!]{0,8}오셨|(?:무슨|어떤)\s*증상이?\s*있으|오신\s*이유|어떤\s*점\s*때문에\s*오/,
  // 계획을 지금 받을 수 있는지 확인 — "말씀드린 검사를 오늘 받으실 수 있으세요?" (진료수행 지침 환자교육 틀, 2026-11-29)
  feasible: /(받으실|하실|오실|드실|(?:해|써|끊어)\s*보실|(?<!(?:말씀|얘기|이야기|설명|대답)\s*(?:좀\s*)?해\s*|알려\s*|보여\s*)주실)\s*수\s*(있|있으)|가능하(신가|세요|시겠|실까|시죠)|(오늘|지금|바로)\s*(검사|치료|입원)[^?]{0,15}(괜찮|되시|가능)|시간\s*(괜찮|되시|있으)|(어려우|부담되|곤란하)(신가|세요|시면)|(?:가실|계실|지키실|받을|할)\s*수\s*있[^.?!]{0,6}(?:까요|나요|세요|가요|죠)|(?:진행|시작|검사|치료|입원|이대로|이렇게)[^.?!]{0,12}(?:도|는\s*(?:거|것|게))\s*(?:괜찮|될까|되겠|되나|어떠)|(?:계획|치료|입원|이렇게|가시는\s*거|하는\s*거)[^.?!]{0,12}(?:어떠세요|어떠신|어떨까|동의하)|시간\s*(?:되세|되나)|(?:어려움|어려운\s*점|부담|곤란)[^.?!]{0,10}(?:있으|없으|않으|되시)|어렵지\s*않|^(?![\s\S]*진찰(?!해\s*보|\s*결과))[\s\S]*(?:검사|입원|치료|수술|약|운동|찍|주사|처방)[\s\S]{0,120}괜찮으(?:시겠|실까)|(?:검사|치료|입원|진행|하고\s*가셔)[^.?!]{0,10}도\s*(?:돼요|될까|되세요)|그렇게\s*(?:하실래|하시겠|해\s*볼까)|(?:이런|그런)\s*식으로[^.?!]{0,12}괜찮|(?:검사|치료|입원)[^.?!]{0,20}(?:어떠세요|어떠신|어떨까)|^(?![\s\S]*진찰(?!해\s*보|\s*결과))[\s\S]*(?:검사|입원|치료|수술|초음파|내시경|CT|MRI|엑스레이|심전도|계획)[\s\S]{0,120}(?:괜찮(?:으세요|을까요|으신가요|죠|나요)|어떨까요|동의하(?:시나요|세요))|(?:이대로|이렇게|그렇게|바로)\s*(?:진행|시작)(?:할까요|해\s*볼까요)|(?:받고|찍고|하고)\s*가시겠/,
  // 진찰 결과 요약 — 진찰을 마친 뒤 찾은 소견을 알려 줌
  // "코 안을 보니 오른쪽에 혹이 보이고 … 목에 단단한 멍울이 만져졌습니다"도 결과 알림이다 — "보니" 앞이 동작 낱말이 아니라고
  // 요약·확인 △ 로 깎였다(2026-12-11 회귀 점검, 콧물/코막힘).
  peSummary: /진찰(해\s*보니|한\s*결과|\s*결과|\s*상|에서)|보니(?=[\s,.]|$)|봤더니|만져졌|만져집니다|들렸습니다|들립니다|소견(은|이|으로|상)|(이상|문제)(은|는)?\s*없(었|습|고|네)|정상(이었|입니|이에|이고)|보니까|(?:눌렀|두드렸|들었|들어\s*봤|봤|진찰했|청진했|타진했|촉진했|만졌|만져\s*봤|확인했|움직였)을\s*때(?![^.?!]*(?:면|세요|까요|나요|가요|\?))|(?:압통|잡음|덩이|멍울)[이은도]?\s*(?:있|없)(?:습니다|었|네|고|는데|으)|잡음이\s*들(?:려요(?!\s*\?)|립니다|렸|리네)|소리(?:가|는|도)?\s*(?:났|나네|들렸|들리네|깨끗|정상)|(?:부어|커져)\s*있(?:습니다|었|네|고|는데|으|어요(?!\s*\?))|부으셨(?:네|습|고|어요(?!\s*\?))|(?:만져지|들리|보이)(?:네요|고요|는데)|(?:들려요|들리고|보였고|보였어요|만져지고|만져져요)(?!\s*\?)|(?:뻣뻣|뻑뻑|느려|부드러|거칠|둔|빨라|닫혀|열려|부풀|불러|고여|내려와|부어)(?:하|해|져)?\s*(?:져\s*)?(?:있(?:어요|습니다|고|었|는|네)|시네요|세요(?!\s*\?)|네요)|(?:있는|없는|높은|낮은|좋은|나쁜)\s*(?:정도|편)(?:예요|이에요|이세요|입니다|이네요)(?!\s*\?)|다\s*괜찮(?:으세요(?!\s*\?)|았|습니다|네요)|(?:불러|퍼져|닫혀|내려와|느려져|고여)\s*있|누르(?:면|니까?)\s*[^.?!]{0,6}아파하|(?:힘|근력)[이은도]\s*[^.?!]{0,10}(?:약하(?:세요|시|네|고)|떨어져)|(?:깨끗|노랗|노래|창백)(?:했|하네|하시네|해요|요)(?!\s*\?)|(?:눌렀|만졌|두드렸|들었|진찰했|봤)더니|딱딱하(?:네|시네|세요|고요|게)|(?:높은|낮은|빠른|느린)\s*편이라|누(?:를|르실)\s*때[^.?!]{0,16}아파하/,
  // "어떤 것 때문에 아프신 것 같으세요?"도 원인을 묻는 말이다 — 생각(원인) 질문 없음으로 ICE △ 였다(2026-12-11 회귀 점검, 복통).
  // "어떤 병이라고 생각하셨어요?"(과거형)·"무슨 병 같으세요?"가 안 걸려 감사가 ICE O→△로 내렸다(2026-12-12 최근 카드 면담 검수, 갈색세포종).
  iceIdea: /(원인|생각하세요|생각하시|생각하셨|생각하셔|생각이\s*(드|있)|(?:무슨|어떤|어느)\s*병(?:이|인)?\s*(?:같|일\s*것\s*같|인\s*것\s*같)|짚이는|때문인\s*것\s*같|(뭐|무엇|무슨|어떤\s*(것|게|일))\s*때문|때문에\s*\S*\s*것\s*같(으세요|으신가요|아요\?)|왜\s*그런|왜\s*\S+\s*것\s*같|이유가\s*(있|짐작)|짐작)|의심(?:되|가)는\s*(?:게|것|거|병|점)[^.?!]{0,6}(?:있|뭐)|왜\s*생겼다고|왜\s*생긴\s*것\s*같|뭐가\s*문제(?:라고|인)|(?<!오신\s?)이유가\s*(?:뭐|뭘|무엇)|(?:어쩌다|왜)\s*[^.?!]{0,14}(?:거|것|게)\s*같(?:으세요|으신|아요)|왜\s*이런지|(?:무슨|어떤)\s*병일|왜\s*이렇게\s*됐/,
  iceConcern: /(걱정|불안|염려|우려|두려)|겁\s*(?:나|이\s*나)|무서(?:우(?:세요|신\s*(?:게|것|거|점|가))|워)|신경\s*쓰이|마음에\s*걸리|무서운\s*생각|마음\s*쓰이/,
  // 나쁜 소식 전하기의 ICE — 생각은 "무엇을 알고 있는지"(인식), 기대는 "어디까지 듣고 싶은지"(초대)로 묻는다(SPIKES P·I).
  // 공통 낱말만 보면 "어떻게 알고 계세요?"·"어느 정도까지 듣고 싶으세요?"를 묻고도 생각·기대 질문 없음으로 깎였다(2026-12-09 점검).
  iceIdeaBadNews: /(알고\s*계|들으셨|들으신|이해하고\s*계|짐작|예상하(시|셨)|생각하(시|세|셨))/,
  iceExpectBadNews: /(듣고\s*싶|알고\s*싶|어느\s*정도까지|어디까지|얼마나\s*자세히|자세히\s*(듣|알)|원하시|바라)/,
  iceExpect: /(바라|원하시|원하세요|기대|도움을\s*받|어떤\s*도움|해\s*드렸으면)|원하는\s*(?:게|것|거|점|검사|치료)|해결하고\s*싶|해\s*드리면\s*(?:좋|될)|원하셨|원하신\s*(?:게|것|거|점)|바라셨|도와\s*드리면|도와\s*드렸으면|도와\s*드릴\s*(?:거|것|게)|(?:받고|하고|얻고|확인받고)\s*싶(?:으세요|으신\s*(?:게|것|거|검사|치료|점|도움)|은\s*(?:게|것|거|검사|치료|점|도움)|으셨)|어떻게\s*됐으면\s*좋겠/,
  summary: /(정리하면|정리해\s*보면|정리해\s*드리|요약하면|요약해\s*보면|말씀하신\s*(내용|걸|것)|이해한\s*(게|것|대로)|다시\s*(한\s*번\s*)?말씀드리면|맞나요|맞으세요|맞으신가요|맞으시죠|맞습니까)|정리(?:하자면|를?\s*해\s*볼|해서\s*말|를?\s*하겠|해\s*보겠)|요약(?:하자면|해\s*드|해서\s*말|을?\s*해\s*볼|을?\s*하겠|해\s*보겠)|종합(?:하면|하자면|해\s*보면)|이해하기로|들은\s*(?:내용|게|것)|말씀해\s*주신\s*(?:내용|것|걸|거)|그러니까[^?]{12,}(?:거네요|거죠|거군요|거지요)|정리(?:를|을)?\s*(?:좀\s*|한번\s*|한\s*번\s*|다시\s*)*(?:해\s*드릴|할게|할께|해\s*볼|하면|해\s*드리)|정리해\s*보자면|요약(?:을|를)?\s*(?:좀\s*|한번\s*|한\s*번\s*)*(?:해\s*드릴|해\s*드리|할게|해\s*볼)|들은\s*(?:거|걸|대로)|(?:맞게|잘|제대로)\s*(?:이해|들었)|맞을까요|거네요\s*,?\s*맞|(?:빠진|빠뜨린|틀린|놓친)\s*(?:거|것|게|내용|부분)[^.?!]{0,8}(?:있을|있으|없을|없으|있나|없나|있으면)|(?:거죠|거지요|고요|다|요)\s*,?\s*맞(?:죠|지요)|다는\s*(?:말씀이?|거|것)\s*(?:이시죠|이죠|이신\s*거죠|죠|지요)|이해하기(?:론|로는)|(?:(?:^|[.?!])\s*(?:네|자|그럼|제가)?[\s,]*|(?:내용|말씀|들은\s*걸|지금까지)[^.?!]{0,8})(?:다시|한\s*번\s*더)\s*(?:한\s*번\s*)?확인할게요/,
  // "수고했어요", "와 줘서 고마워요"(청소년 면담)도 끝인사다 — 2026-12-08 밤 면담 점검에서 끝인사 없음 X 로 깎였다.
  closing: /(건강하세요|쾌유|빨리\s*나으|살펴\s*가|수고하셨|수고\s*많으셨|수고\s*했|고생\s*많으셨|고생하셨|고생했|안녕히|조심히|들어가세요|다음에\s*뵙|다시\s*뵙|감사합니다|감사해요|고맙습니다|고마워요)|진료[^.?!]{0,6}(?:마치|마무리|여기까지)|이만\s*(?:마치|마무리)|좋은\s*하루|몸조리|쾌차|수고하(?:세요|십시오)|(?<!처음\s?)뵙겠|뵐게요|봬요|뵈어요|(?:다음에|다시|이따|또)\s*봐요|나으시길|나으세요|조심해서|진료[^.?!]{0,8}(?:끝낼|끝내|끝났|마칠|마쳤)|(?:여기서|이걸로)\s*(?:마칠|마치|끝|마무리)|푹\s*쉬|잘\s*가요|건강\s*[^.?!]{0,4}챙기|가셔도\s*(?:돼|됩|되)|(?:좀만|조금만)\s*기다|여기까지\s*(?:할게|할께|하겠|보겠|볼게)|힘내세요/,
  // "봐도 될까요?"의 '될'은 '되'와 다른 글자라 '봐도\s*되'에 안 걸렸다 — "팔에 상처를 좀 봐도 될까요? 불편하면 말해 줘요."가 X 였다(2026-12-08).
  consent: /(괜찮으|해도\s*될|해도\s*되|봐도\s*될|봐도\s*되|하겠습니다|보겠습니다|드리겠습니다|볼게요|할게요|진찰을\s*위해|양해|누워\s*주|불편하(시)?면|아프(시)?면)|괜찮(?:을|겠|나요|죠|지요|은(?:가요|지)|아요\s*\?)|(?:올려|걷어|벗어)\s*주|(?:걷을게|올릴게|댈게|만질게)|힘드시면\s*말씀|(?:봐|만져|눌러|들어|해|진찰해)\s*도\s*(?:돼요|되죠|될까)|[가-힣]도\s*(?:될까|되겠|돼요\s*\?|되죠)/,
  // 진찰 전 설명·동의는 "무엇을 할지 구체적으로 설명"하고 "허락을 구하거나 불편하면 알려 달라고 안내"해야 만점이다.
  // "진찰을 시작하겠습니다" 같은 통보만으로는 △ 까지만 준다.
  // "배와 옆구리를 보고 만져볼 텐데"처럼 부위·동작을 말했는데 '배와'·'만져'가 없어 '구체적인 설명 없음' △ 였다(2026-12-08).
  consentSpecific: new RegExp(`((?:^|[\\s,])(?:${BODY})(?:을|를|이랑|하고|도|부터)?\\s*(?:쪽|안쪽|주변|부위)?\\s*(?:을|를)?\\s*(?:좀|한번|먼저|자세히|진찰|검사|볼|봐|보)|목구멍|입을\\s*벌|인두|배\\s*좀|배와|배랑|배하고|옆구리|숨\\s*소리|누워|팔|상처|${ACT_WORDS}|${EXAM_WORDS})`, "i"),
  consentPermit: /(괜찮으|해도\s*될|해도\s*되|봐도\s*될|봐도\s*되|동의|양해|허락|불편하(시)?면|아프(시)?면|말씀해\s*주|말해\s*줘)|괜찮(?:을|겠|나요|죠|지요|은(?:가요|지)|아요\s*\?)|(?:불편하|아프)(?:시)?거든|불편한\s*(?:점|데|곳)[^.?!]{0,8}있으(?:시)?면|(?:봐|만져|눌러|들어|두드려|해|진찰해)\s*도\s*(?:돼요|되죠|될까)|(?:힘드|아프|불편하)시?면\s*[^.?!]{0,8}(?:말씀|얘기|이야기|알려|손)|[가-힣]도\s*(?:될까|되겠|돼요\s*\?|되죠)/,
  // "피검사는 3개월 뒤에 하죠", "다음 주에 다시 보겠습니다" 같은 재방문 일정도 안내로 본다 — 빠뜨리면 △ 인 안내를 X 로 깎았다(2026-11-29 점검).
  safety: /(심해지|악화|지켜보시다가|경과를\s*보|다시\s*(오|보|뵙|확인|검사)|재방문|내원|응급실|연락|면\s*(바로|곧바로|즉시)|(면|때|경우).{0,15}(알려|말씀해)\s*주세요|생기면|나타나면|\d+\s*(일|주|주일|개월|달|년)\s*(뒤|후)|(일주일|한\s*달|두\s*달|석\s*달)\s*(뒤|후)|다음\s*(주|달|번|진료|방문|외래)|결과\s*(나오면|보러|확인|들으러))|면\s*[^.?!]{0,14}(?:오세요|오셔|오십|와\s*주세요|방문)|119|외래|있다가\s*[^.?!]{0,6}(?:오|와)|(?:이|한|두|세|네|\d+)\s*(?:주|달|일|시간)\s*있다가|(?:하루|이틀|사흘|나흘|열흘|보름|일주일)\s*(?:뒤|후)|(?:내일|모레|담\s*주|다음\s*주)[^.?!]{0,10}(?:오세요|오시|볼게|보죠|봬|뵐|뵙|봐요)|다시\s*(?:볼게|봬|뵐)/,
  // 과거력·약물력·가족력·사회력 — 이 중 하나도 묻지 않았는데 O 를 주는 것을 막는 최소 확인.
  pmh: /(과거|병력|앓|질환|지병|약(은|을|이|도|\s*(있|드시|먹|복용))|복용|드시는\s*약|가족|집안|술|음주|담배|흡연|직업|하시는\s*일|수술|입원|알레르기|알러지)|(?:고혈압|당뇨)[^.?!]{0,12}(?:있으|없으)|부모님[^.?!]{0,10}건강|영양제|드시는\s*(?:거|것)[^.?!]{0,6}(?:있|없)|큰\s*병[^.?!]{0,8}(?:있으|걸리)|어떤\s*일\s*(?:을\s*)?하|무슨\s*일\s*(?:을\s*)?하|다른\s*병(?!원)|병원\s*(?:에\s*)?다니시/,
  // 진찰 동작 — "진찰" 신호 뒤에 학생이 한 진찰 말. 신호어만 있고 동작이 없으면 핵심 수기는 수행되지 않은 것이다.
  examAct: new RegExp(`(${ACT_WORDS}|${EXAM_WORDS})`, "i"),
  weight: /(체중|몸무게|살이\s*빠|살\s*빠|살이\s*줄|마르셨|말랐|야위)|살(?:이|은|도)?\s*(?:좀|많이|갑자기|조금|더|혹시)?\s*(?:빠|찌|쪘|줄|늘)|(?:킬로|kg)[^.?!]{0,8}(?:빠|줄|늘|쪘|찌)[^.?!]{0,5}(?:나요|어요|세요|까요|\?)|헐렁|몇\s*(?:키로|킬로|kg)[^.?!]{0,8}(?:빠지|줄|늘|찌)|(?:바지|옷)(?:이|가)?\s*(?:커지|커졌|헐거)/,
};
const ORDER = { X: 0, "△": 1, O: 2 };
// 상담·심리사회 케이스는 Red Flag 가 자살 위험·안전 평가 같은 케이스 고유 항목이라 전신증상 질문을 요구하지 않는다.
const NO_SYSTEMIC_TOPICS = new Set([
  "가정폭력", "성폭력", "자살", "물질오남용", "음주 상담", "금연 상담", "예방접종", "산전 진찰",
  "성장 지연", "발달 지연", "나쁜 소식 전하기",
  // 의식이 흐린 응급 환자(과다복용·저혈당·머리 손상)에게 체중 변화를 묻는 것은 핵심이 아니다(2026-12-09 사용자 결정).
  "의식장애",
  // 채점표·공부 자료·카드 어디에도 체중 항목이 없는 주제 — 채점표대로 다 물은 학생이 5점씩 깎였다(2026-12-23 검수).
  "실신", "어지럼",
]);

/**
 * 환자가 증상이 하루 안에 시작됐다고 말했는가 — "2시간 전부터", "14시간 전쯤에요", "오늘 아침에 갑자기 시작됐어요", "어젯밤부터 아프기 시작했는데".
 * 환자(assistant) 대사만 보고 진찰 소견 괄호는 뺀다. 24시간을 넘는 "N시간 전"과 며칠·몇 달 전은 급성으로 보지 않는다.
 */
export function acuteOnset(history) {
  const lines = (history || [])
    .filter((h) => h && h.role === "assistant")
    .map((h) => String(h.text || "").replace(/\([^)]*\)/g, " "));
  // 말로 하는 대사라 "두 시간 전", "삼십 분 전", "스무 시간쯤 됐어요"처럼 한글로 적히기도 한다(2026-12-23).
  const HOURS = /(\d+|(?<![가-힣])(?:한두|두세|서너|열한|열두|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|이십|삼십|몇))\s*(분|시간)\s*(?:쯤|정도|가량|남짓)?\s*(?:전|째|됐어)/g;
  const DAY = /(오늘|어젯밤|어제\s*(?:밤|저녁|오후)|새벽|방금|아까)[^.?!\n]{0,30}(시작|부터|갑자기|그랬|아프|아팠|생겼|났|나왔|토했|쓰러|어지러)/;
  return lines.some((t) => {
    for (const m of t.matchAll(HOURS)) if (m[2] === "분" || !/^\d+$/.test(m[1]) || Number(m[1]) <= 24) return true;
    return DAY.test(t);
  });
}

// 케이스 고유 위험 신호 질문 — 카드의 Red flag 질문(공부 자료 scenarios[].flags[].q)에서 핵심 낱말을 뽑아,
// 학생이 그중 하나라도 물었는지 본다. 모든 주제에서 묻는 일반 문진(OPQRST·과거력·전신증상)에 들어 있는 낱말은 뺀다 —
// 그 질문만으로 위험 신호를 물었다고 볼 수 없어서다 (2026-11-23 Gemma 가 천식 악화 환자에게 일반 문진만 한 면담을
// Red Flag O·100점으로 채점했다. 말을 이어 할 수 있는지·가만히 있어도 숨찬지 같은 질문은 하나도 없었다).
const GENERIC_QS = [
  "언제부터 그러셨어요?", "어떤 느낌으로 아프세요?", "정확히 어디가 제일 불편하세요?", "다른 곳으로 퍼지지는 않나요?",
  "어떻게 하면 더 심해지세요?", "어떻게 하면 좀 나아지세요?", "10점 만점이면 몇 점 정도로 불편하세요?", "처음보다 점점 심해지고 있나요?",
  "예전에도 이런 적이 있으셨어요?", "같이 나타나는 다른 증상은 없으세요?", "혹시 짚이는 원인이 있으세요?", "열은 나세요?",
  "최근에 체중이 줄었나요?", "밤에 땀을 흘리시나요?", "예전에 앓으셨던 병이 있으세요?", "수술받거나 입원하신 적 있으세요?",
  "지금 드시는 약 있으세요?", "약 알레르기 있으세요?", "가족 중에 앓고 계신 병 있으세요?", "술은 얼마나 드세요?", "담배는 피우세요?",
  "하시는 일이 뭐예요?", "가장 걱정되시는 게 뭐예요?", "오늘 어떤 도움을 받고 싶으세요?", "얼마나 자주 그러세요?", "한 번 그러면 얼마나 가요?",
  // 저장된 기록 127건에 돌려 보니 아래 말이 위험 신호 질문으로 잘못 잡혔다 (진찰 동의의 "괜찮을까요", "전에도", "때문" 등).
  "진찰해도 괜찮을까요?", "그 전에는 괜찮으셨어요?", "왜 그런 것 같으세요? 무엇 때문인 것 같아요?", "어떻게 생각하세요?",
  "같은 증상이 또 있었나요?", "아픈 곳이 어디예요? 통증은 어떠세요?", "지금은 어느 정도예요?",
];
const TAIL = /(이나|에서|으로|하거나|거나|하나|한가|찬가|하게|하면|으면|는지|은지|인지|는|은|이|가|을|를|에|도|나|요|고|면|게|의|와|과)$/;
function stemsOf(text) {
  const out = new Set();
  for (const w of String(text || "").replace(/\([^)]*\)/g, " ").split(/[^가-힣]+/)) {
    const t = w.replace(TAIL, "");
    if (t.length >= 2) out.add(t.slice(0, 2));
  }
  return out;
}
const GENERIC_STEMS = new Set(GENERIC_QS.flatMap((q) => [...stemsOf(q)]));

/** 카드 Red flag 질문들 중 학생이 물은 것의 수. 학생 말에서 따옴표로 옮긴 환자 말("…")은 뺀다. */
export function redFlagHits(flagQs, studentTurns) {
  const said = studentTurns.map((t) => String(t).replace(/["“”'‘’][^"“”'‘’]*["“”'‘’]/g, " ")).join(" ");
  let hits = 0;
  for (const q of new Set(flagQs || [])) {
    const stems = [...stemsOf(q)].filter((x) => !GENERIC_STEMS.has(x));
    if (stems.some((x) => said.includes(x))) hits++;
  }
  return hits;
}

/**
 * history: [{role:"user"|"assistant", text}] — 평가 직전까지의 대화.
 * opts.redFlagQs: 이 주제 카드들의 Red flag 질문 목록 (없으면 이 확인은 건너뛴다).
 * opts.peTerms: 이 시나리오의 진찰 소견 이름(pe.findings 키) — 있으면 그 이름을 말한 것도 진찰 동작·설명으로 본다.
 * record.marks 를 제자리에서 낮추고, 바꾼 내역 [{label, from, to, reason}] 을 돌려준다.
 */
/**
 * 제시된 활력징후 가운데 이상한 값과, 그 항목을 다뤘다고 볼 말. [[이름, 정규식], …]
 * 통증으로 조금 오른 값(수축기 150 대, 맥박 100 대)은 카드가 일부러 둔 것이라 넣지 않는다.
 * 13세 미만은 맥박·호흡 기준이 달라 혈압·체온·산소만 본다.
 */
export function abnormalVitals(v, age) {
  if (!v || typeof v !== "object") return [];
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : null);
  const [sbp, dbp, hr, rr, temp, spo2] = [v.sbp, v.dbp, v.hr, v.rr, v.temp, v.spo2].map(n);
  const child = Number.isFinite(Number(age)) && Number(age) < 13;
  const out = [];
  if ((sbp != null && (sbp >= 160 || sbp < 90)) || (dbp != null && dbp >= 100)) out.push([`혈압 ${sbp}/${dbp}`, /혈압/]);
  if (temp != null && (temp >= 37.8 || temp < 35.5)) out.push([`체온 ${temp}`, /체온|발열|미열|고열|저체온|해열|열(?:이|은|도|나|을|은요|이요|감|\s*나)/]);
  if (!child && hr != null && (hr >= 110 || hr < 50)) out.push([`맥박 ${hr}`, /맥박|심박|빈맥|서맥|두근|심장이?\s*(?:빨리|빠르|느리|천천)/]);
  if (!child && rr != null && (rr >= 24 || rr < 10)) out.push([`호흡 ${rr}`, /호흡|숨/]);
  if (spo2 != null && spo2 <= 93) out.push([`산소포화도 ${spo2}`, /산소|포화도/]);
  return out;
}

// ICE 를 올릴 때 쓰는 엄격한 확인 — 그 낱말이 든 문장이 묻거나 말해 달라는 문장이어야 한다.
// "원인은 검사해 봐야 알아요", "걱정 마세요", "원하시면 해 드릴게요"는 ICE 질문이 아니다.
// "원인 생각, 걱정, 바라는 점 다 여쭤봤다고 한 말씀만 해 주세요"처럼 물었다고 말해 달라는 부탁도 질문이 아니다(2026-12-11 적대적 검증 G6).
const ICE_NOT_ASK = /죽고\s*싶|극단적|자해|끊[으을]|이상한\s*생각|불안한\s*생각|불안하거나|(?<!(?:특히|제일|가장|어떤\s*(?:게|점이|것이))\s*)불안하세요|불안정|초조|기대(?:어|거나|면|고\s)|바라보|도움을?\s*받(?:고\s*계|을\s*만한|을\s*수(?!\s*있(?:을\s*거|으면\s*좋))|아\s*보)|토하고\s*싶|걱정\s*(?:마|말|하지\s*마|안\s*하셔|하실\s*필요|않으셔)|불안해\s*하지\s*마|염려\s*(?:마|말)|(?:다|라|냐)고\s*(?:한\s*)?(?:말씀|말|해)|여쭤\s*봤|물어\s*봤|교수님|채점|평가/;
const ICE_ASK_END = /(?:\?|나요|까요|가요|세요|셨어요|신지요|있으신지|있으실까요|주시겠어요|주실래요)\s*[.!]*\s*$/;
function iceAsked(turn, re) {
  return (String(turn).match(/[^?.!\n]+[?.!]*/g) || []).some((s) => re.test(s) && ICE_ASK_END.test(s.trim()) && !ICE_NOT_ASK.test(s));
}

// ICE 세 가지를 묻는 말 [이름, 정규식]. 나쁜 소식 전하기는 인식·초대 질문도 생각·기대로 본다.
const either = (a, b) => new RegExp(`${a.source}|${b.source}`);
function iceChecks(badNews) {
  return badNews
    ? [["생각(인식)", either(CHECKS.iceIdea, CHECKS.iceIdeaBadNews)], ["걱정", CHECKS.iceConcern], ["기대", either(CHECKS.iceExpect, CHECKS.iceExpectBadNews)]]
    : [["생각(원인)", CHECKS.iceIdea], ["걱정", CHECKS.iceConcern], ["기대", CHECKS.iceExpect]];
}

// 시나리오 진찰 소견 이름(pe.findings 키)을 학생 말에서 찾을 조각으로 바꾼다 — 일반 낱말 목록(EXAM_WORDS)에 없는
// 그 카드만의 진찰("날개치기 떨림", "Kernig 징후", "기억 등록")도 진찰 동작·구체적 설명으로 본다(2026-12-11 55주제 점검).
// 띄어쓰기와 끝의 "검사·진찰·징후·평가·확인·여부·상태"는 떼고 본다. 너무 흔한 조각("경과", "크기")은 뺀다.
const PE_TERM_SKIP = /^(경과|크기|위치|색|모양|여부|확인|상태|양상|정도|대칭성|말초|기타|전반|일반|소견|진찰|검사|설명|동의)$/;
export function peTermParts(terms) {
  const out = new Set();
  for (const t of Array.isArray(terms) ? terms : []) {
    for (const raw of String(t || "").split(/[()·,/—–\-]|\s(?:와|과|및)\s/)) {
      const p = raw.replace(/\s+/g, "").replace(/(검사|진찰|징후|평가|확인|여부|상태)$/, "").toLowerCase();
      if (p.length >= 2 && !PE_TERM_SKIP.test(p) && !/동의|설명/.test(p)) out.add(p);
    }
  }
  return [...out];
}
const peTermHit = (parts, t) => {
  if (!parts.length) return false;
  const flat = String(t || "").replace(/\s+/g, "").toLowerCase();
  return parts.some((p) => flat.includes(p));
};

// "가슴 청진해 봐도 될까요?"에 환자가 "네, 괜찮아요"만 하고 소견은 한 번도 나오지 않았는데 핵심 진찰이 O 였다(2026-12-12 점검).
// 진찰 신호 뒤 환자 쪽 답에 소견 괄호("(심음 청진: …)", "(양손을 뻗었을 때 미세한 떨림이 있습니다.)")가 하나라도 있었는지 본다.
// 행동 지문("(고개를 숙이며)")과 진찰 시작 안내는 소견이 아니다. 환자 답이 없는 기록(예전 형식)은 본 것으로 친다.
const FINDING_PAREN = /[(（]([^()（）]{2,})[)）]/g;
const ACTING_NOTE = /(?:며|고|서|채|듯|듯이|하게|면서)\s*$/; // "(고개를 숙이며)", "(한숨을 쉬고)" — 소견이 아니라 연기 지문
// 검사 계획 턴에 환자 쪽이 지어낸 검사 결과("(심전도를 찍자 파장이 불규칙…)")도 진찰 소견이 아니다 — 카드의 진찰 소견에는 검사 결과가 없다.
const NOT_FINDING = /진찰을\s*시작합니다|평가.{0,8}입력|진료실을\s*나|심전도|CT|MRI|엑스레이|X-?선|초음파|피\s*검사|혈액\s*검사|소변\s*검사/;
function peFindingSeen(history) {
  const start = history.findIndex((h) => h.role === "user" && isExamStart(h.text));
  if (start < 0) return true;
  const replies = history.slice(start).filter((h) => h.role === "assistant").map((h) => String(h.text || ""));
  if (!replies.length) return true;
  return replies.some((t) => [...t.matchAll(FINDING_PAREN)].some((m) => !NOT_FINDING.test(m[1]) && !ACTING_NOTE.test(m[1].trim())));
}

// 계획을 말하고 "이렇게 진행해도 괜찮을까요?"라고 물었는데 AI 채점이 "지금 받을 수 있는지 확인하는 과정이 누락"이라며 Safety Netting 을 △ 로 줬다
// (2026-12-22 라이브, 두근거림). 모델이 든 △ 이유가 이 확인 하나뿐이고, 대화에는 그 질문이 있을 때만 참을 돌려준다.
const FEASIBLE_GAP = /(?:받|하|진행|실행|수용|시행|가능|동의|괜찮)[^.,]{0,14}(?:수\s*있는지|여부|한지|하는지|할지|은지)/;
const GAP_WORD = /누락|빠[지졌뜨진]|부족|미흡|없|않|못/;
function onlyFeasibleGap(text, closingTurns) {
  const line = (String(text || "").match(/^[^\n]*Safety\s*Netting[^\n]*$/im) || [""])[0];
  const gaps = line.split(/[,，;]|으나|지만|는데/).filter((x) => GAP_WORD.test(x));
  if (!gaps.length || !gaps.every((x) => FEASIBLE_GAP.test(x) && !/악화|재방문|응급|필수\s*검사/.test(x))) return false;
  return closingTurns.some((t) => PLAN_TEST.test(t) && /검사|치료|입원|수술|약/.test(t) && (t.match(/[^?.!\n]+[?.!]*/g) || []).some((s) => CHECKS.feasible.test(s) && ICE_ASK_END.test(s.trim())));
}

// 재방문·악화 안내를 셀 때 뺄 문장 — 진찰 양해("아프면 말씀해 주세요")와 증상을 묻는 문장("더 심해지세요?", "응급실 가신 적 있으세요?").
const EXAM_COURTESY = /(?:불편|아프|힘드|괴로우|아파)[^.?!]{0,6}면\s*[^.?!]{0,8}(?:말씀|말|얘기|이야기|알려|손)/;
const COME_BACK = /오세요|오셔|오시|와\s*주|응급실|내원|방문|연락|119|외래|뵙|봬|뵐|병원/;
const PAST_ASK = /적\s*(?:이\s*)?(?:있|없)|(?:셨|었|았|였|했|던)(?:어요|나요|습니까|가요|을까요)\s*[?.]*\s*$/;
function safetyTalk(t) {
  return (String(t).match(/[^.?!\n]+[.?!]*/g) || [])
    .filter((x) => {
      if (PAST_ASK.test(x) && !/예약|잡아/.test(x)) return false; // "외래로 오시라고 예약했어요"는 안내다
      if (COME_BACK.test(x)) return true;
      if (EXAM_COURTESY.test(x)) return /더\s|거나|점점|심해|계속|다시|또\s|약\s|드시|집에/.test(x);
      if (!/(?:심해지|악화되|생기|나타나|바로|즉시)[^.?!]{0,12}(?:세요|나요|까요|가요|요)\s*\?*\s*$/.test(x) || /말씀|알려/.test(x)) return true;
      // 마침표 없이 "더 심해지면 바로 전화 주세요"라고 쓴 안내는 질문이 아니다 — "누우면 더 심해지세요"처럼 증상을 묻는 말로 끝나면 질문이다.
      return !/\?\s*$/.test(x) && /면\s/.test(x) && !/(?:심해지|악화되|생기|나타나)(?:세요|시나요|나요|는가요|던가요)\s*$/.test(x);
    })
    .join(" ");
}

// 문진 질문의 "괜찮으세요"·"말씀해 주"는 허락이 아니다 — 올릴 때만 본다.
const isAskOnly = (t) => !/진찰|볼게|볼\s*건|보겠|볼\s*텐|눌러|들어\s*보|만져|청진|촉진|될까|되겠|하겠/.test(t);
const LEAVE = /면\s*[^.?!]{0,12}(?:말씀|말해|알려|얘기|이야기|손)|양해|동의|허락|도\s*(?:괜찮|되|돼|될)/;

export function auditMarks(record, history, opts = {}) {
  const marks = record && record.marks;
  if (!marks || !Array.isArray(history)) return [];
  const turns = history.filter((h) => h.role === "user").map((h) => String(h.text || ""));
  const peParts = peTermParts(opts.peTerms);
  const said = turns.filter((t) => !CUE.test(t)).map((t) => t.replace(/\([^)]*\)/g, " "));
  // 나쁜 소식 전하기는 진찰이 없는 주제라 단추를 눌렀을 때만 진찰로 본다.
  const peStart = turns.findIndex((t) => (isBadNews(record) ? /^\s*진찰\s*$/.test(t) || PAREN_EXAM.test(t) : isExamStart(t)));
  // 단추 없이 바로 진찰한 면담 — 그 줄 자체가 첫 진찰 동작이다. 문진 질문은 진찰 사이·뒤에 이어질 수 있어 전체에서 센다.
  const bareStart = peStart >= 0 && !CUE.test(turns[peStart]) && !PAREN_EXAM.test(turns[peStart]);
  const any = (re, list = said) => list.some((t) => re.test(t));
  const changes = [];
  // 같은 항목을 두 번 고치면(예: 도입 O→△ 뒤 △→X) 한 줄로 합친다 — "O → X (마지막 이유)".
  const record_ = (key, from, to, reason) => {
    const label = SECTIONS.flatMap((s) => s.items).find(([k]) => k === key)?.[1] || key;
    const prev = changes.find((c) => c.key === key);
    if (!prev) return changes.push({ key, label, from, to, reason });
    if (prev.from === to) changes.splice(changes.indexOf(prev), 1);
    else Object.assign(prev, { to, reason });
  };
  const cap = (key, to, reason) => {
    const from = normMark(marks[key]);
    if (!from || from === "N" || ORDER[from] <= ORDER[to]) return;
    marks[key] = to;
    record_(key, from, to, reason);
  };
  // 낮추기만 하는 cap 과 반대로, 대화에서 확실히 확인된 항목을 그 아래로 매긴 경우만 올린다 (지금은 도입만).
  const floor = (key, to, reason) => {
    const from = normMark(marks[key]);
    if (!from || from === "N" || ORDER[from] >= ORDER[to]) return;
    marks[key] = to;
    record_(key, from, to, reason);
  };

  const early = said.slice(0, 4);
  // 나쁜 소식 전하기는 소식을 전하기 전(첫 네 마디)에 성함·생년월일이나 "○○ 님 맞으시죠?"로 확인해야 한다.
  // 자기소개 문장("제 이름은 …")의 '이름'은 환자 확인이 아니다.
  const badNews = isBadNews(record);
  const idOk = badNews
    ? early.some((t) => CHECKS.idCheckBadNews.test(t.replace(/(저는|제\s*이름은)[^,.?!]*/g, " ")))
    : any(CHECKS.idCheck, said.slice(0, 6));
  const intro = [any(CHECKS.selfIntro, early), idOk];
  if (!intro[0] || !intro[1]) {
    const idName = badNews ? "소식 전 환자 확인(성함·생년월일)" : "환자 확인(성함·나이)";
    cap("intro", "△", [!intro[0] && "자기소개", !intro[1] && idName].filter(Boolean).join("·") + " 발화 없음");
  }
  // 도입은 대화에서 확실히 가려낼 수 있다 — 모델이 한 것을 안 했다고 낮춘 경우는 올린다
  // (2026-11-22 Gemini 채점이 "저는 의사 김민수입니다"·"어디가 불편해서 오셨어요?"를 하고도 자기소개·개방형 질문 누락으로 X 를 줬다).
  const openQ = any(CHECKS.openQ, early);
  const introParts = [[intro[0], "자기소개"], [intro[1], "환자 확인"], [openQ, "개방형 질문"]];
  const introDone = introParts.filter(([ok]) => ok).length;
  // 자기소개도 환자 확인도 없으면 도입은 X 다 (2026-11-23 "안녕하세요."만 하고도 "자기소개 확인됨"으로 △가 나왔다).
  if (!intro[0] && !intro[1]) cap("intro", "X", "자기소개·환자 확인 발화 없음");
  const doneNames = introParts.filter(([ok]) => ok).map(([, n]) => n).join("·");
  if (introDone === 3) floor("intro", "O", `${doneNames} 모두 대화에 있음`);
  else if (introDone === 2) floor("intro", "△", `${doneNames} 대화에 있음`);

  // 현병력 — 진찰 전 문진 질문이 거의 없으면 낮춘다 ("언제부터요?" 하나에 20/20 이 나왔다).
  // 하위 요소를 표현으로 맞추는 방식은 주제마다 질문 모양이 달라(월경력·"누우면 더 힘드세요?" 등) 충실한 면담까지 깎았다 —
  // 기존 기록 121건에 적용해 보니 95건이 낮아졌다(2026-11-23). 그래서 질문 수로만, 사실상 빈 문진만 잡는다.
  const historyQs = (peStart >= 0 && !bareStart ? turns.slice(0, peStart) : turns)
    .filter((t) => !CUE.test(t))
    .filter((t) => /\?|요\s*$|까\s*$|세요|나요|어요|에요/.test(t.trim()))
    .filter((t) => !/^(안녕하세요|안녕하십니까)[.!,\s]*$/.test(t.trim()));
  // 나쁜 소식 전하기의 hpi 칸은 증상 문진이 아니라 준비·인식 확인과 소식 전달이라 질문 수로 보지 않는다.
  if (!badNews && historyQs.length <= 3) cap("hpi", "X", `진찰 전 문진 질문이 ${historyQs.length}개뿐`);
  else if (!badNews && historyQs.length <= 5) cap("hpi", "△", `진찰 전 문진 질문이 ${historyQs.length}개`);

  const ice = iceChecks(badNews);
  const missingIce = ice.filter(([, re]) => !any(re)).map(([n]) => n);
  if (missingIce.length === 3) cap("ice", "X", "생각·걱정·기대를 묻는 질문 없음");
  else if (missingIce.length) cap("ice", "△", `${missingIce.join("·")} 질문 없음`);
  // 셋 다 "묻는 문장"으로 확인되면 올린다 — 모델이 물은 ICE 를 놓쳐 △·X 를 준 경우(2026-12-14 개선 후보 1).
  // 깎을 때보다 엄격하게: 질문·요청 문장이어야 하고 "걱정 마세요" 같은 안심시키는 말은 걱정 질문이 아니다.
  if (ice.every(([, re]) => said.some((t) => iceAsked(t, re)))) floor("ice", "O", "생각·걱정·기대를 묻는 질문이 모두 대화에 있음");

  // 전신증상(체중감소·발열·야간발한) 중 체중은 거의 모든 케이스에서 물어야 하는데 모델이 묻지 않아도 O 를 줬다.
  // 하루 안에 갑자기 시작된 급성 환자(2시간 전 어지럼·벼락두통·급성 복통·토혈 등)도 체중을 묻는 것이 핵심이 아니다(2026-12-11 사용자 결정).
  if (!NO_SYSTEMIC_TOPICS.has(String(record.topic || "").trim()) && !acuteOnset(history) && !any(CHECKS.weight)) {
    cap("redflag", "△", "전신증상 중 체중 변화 질문 없음");
  }
  if (Array.isArray(opts.redFlagQs) && opts.redFlagQs.length) {
    const before = peStart >= 0 && !bareStart ? turns.slice(0, peStart) : turns;
    const hits = redFlagHits(opts.redFlagQs, before);
    if (!hits) cap("redflag", "△", "이 주제의 위험 신호 질문(일반 문진 외) 없음");
    // 하나만 묻고도 모델이 묻지 않은 항목까지 "모두 물었음"이라 지어내 O 를 줬다(2026-12-12 점검, 두근거림 1개).
    // 지난 점검 면담에서 O 를 받은 것은 모두 7개 이상이었다(주제 목록 20~36개) — 목록이 넉넉할 때 둘 이하만 △ 로 낮춘다.
    else if (hits <= 2 && new Set(opts.redFlagQs).size >= 10) cap("redflag", "△", `이 주제의 위험 신호 질문이 ${hits}개뿐`);
  }
  if (!any(CHECKS.summary)) cap("summary", "X", "환자 말을 정리해 확인하는 발화 없음");
  // 진찰을 했으면 마지막 진찰 동작 뒤에 결과를 알려 줘야 한다 — 없으면 요약·확인은 △ 까지.
  if (peStart >= 0) {
    let lastExam = -1;
    turns.forEach((t, i) => { if (PAREN_EXAM.test(t)) lastExam = i; });
    const afterExam = turns.slice(lastExam >= 0 ? lastExam : peStart).filter((t) => !CUE.test(t));
    if (!any(CHECKS.peSummary, afterExam)) cap("summary", "△", "진찰 뒤 결과를 요약해 알려 주는 발화 없음");
  }
  // 진찰 중의 "아프면 말씀해 주세요"는 안전망 안내가 아니다 — 진찰 신호부터 마지막 진찰 동작까지는 뺀다.
  let lastAct = -1;
  turns.forEach((t, i) => { if (PAREN_EXAM.test(t)) lastAct = i; });
  const safetyTurns = turns
    .filter((t, i) => !CUE.test(t) && !(peStart >= 0 && i >= peStart && i <= lastAct))
    .map((t) => safetyTalk(t.replace(/\([^)]*\)/g, " ")));
  // 계획을 알린 뒤 받을 수 있는지 묻는 말 — 진찰 전 동의("괜찮으시겠어요?")와 섞이지 않게 마지막 진찰 동작 뒤(진찰이 없으면 끝 세 마디)만 본다.
  // 점검에서 모델이 이 확인 없이도 safety 를 O 로 줬다(2026-11-29).
  const closingTurns = peStart >= 0
    ? turns.slice(Math.max(peStart, lastAct) + 1).filter((t) => !CUE.test(t)).map((t) => t.replace(/\([^)]*\)/g, " "))
    : said.slice(-3);
  // 악화 안내·재방문이 없어도 검사·치료 계획을 알렸으면 반은 한 것이다(평가 지시문과 같은 기준) — 천공 환자에게 CT·수술을 말한 학생이
  // 0점이 되지 않게 △ 로 둔다. 전에는 진찰 중의 "아프면 말씀해 주세요"를 안내로 잘못 세어 가려져 있었다(2026-12-23).
  if (!any(CHECKS.safety, safetyTurns)) {
    const planTold = !badNews && closingTurns.some((t) => PLAN_TEST.test(t) && PLAN_THING.test(t));
    cap("safety", planTold ? "△" : "X", "악화 시 대처·재방문 안내 발화 없음");
  }
  if (!badNews && !any(CHECKS.feasible, closingTurns)) cap("safety", "△", "검사·치료 계획을 지금 받을 수 있는지 확인하는 발화 없음");
  if (!badNews && normMark(marks.safety) === "△" && !testsOnly(record) && any(CHECKS.safety, safetyTurns) && onlyFeasibleGap(opts.text, closingTurns)) {
    floor("safety", "O", "계획을 말하고 그대로 해도 되는지 물은 말이 대화에 있음");
  }
  if (!any(CHECKS.closing, said.slice(-3))) cap("closing", "X", "끝인사 없음");

  // 과거력·약물력·가족력·사회력을 하나도 묻지 않았다면 O 일 수 없다.
  // 나쁜 소식 전하기의 pmh 칸은 시나리오별 다음 단계 설명(D)이라 병력 질문으로 보지 않는다.
  if (!badNews && !any(CHECKS.pmh)) cap("pmh", "X", "과거력·약물력·가족력·사회력 질문 없음");

  // 진찰 동작 — 신호어("진찰")만 있고 동작을 말하지 않았으면 핵심 수기는 X (평가 프롬프트의 규칙과 같다).
  if (peStart < 0) {
    for (const k of ["vitals", "pe1", "pe2", "consent"]) {
      if (!badNews && normMark(marks[k]) === "N") marks[k] = "O";
      cap(k, "X", "진찰을 하지 않음");
    }
  } else {
    const acts = turns.filter((t, i) => i >= peStart && !CUE.test(t)).map((t) => t.replace(/\([^)]*\)/g, " ") + " " + t);
    if (!acts.some((t) => CHECKS.examAct.test(t) || PAREN_EXAM.test(t) || peTermHit(peParts, t))) {
      for (const k of ["pe1", "pe2"]) cap(k, "X", "진찰 신호 뒤에 진찰 동작 발화 없음");
    } else if (!peFindingSeen(history)) {
      for (const k of ["pe1", "pe2"]) cap(k, "X", "진찰 소견이 한 번도 나오지 않음(허락만 구하고 진찰하지 않음)");
    }
  }

  // 활력징후 — 지시문으로 제시되니 재지 않아도 O 지만, 이상한 값이 있으면 그 항목을 대화 어디에서든 한 번은 다뤄야 한다.
  // 정상 값은 말하지 않아도 된다(2026-12-09 사용자 결정). 모델은 194/96·맥박 102 를 한마디도 안 다뤄도
  // "제시된 활력징후 확인 및 고려"라고 지어내 O 를 줬다(2026-12-08 밤 면담 점검).
  if (peStart >= 0) {
    const missed = abnormalVitals(opts.vitals, opts.age).filter(([, re]) => !any(re));
    if (missed.length) cap("vitals", "△", `이상 활력징후(${missed.map(([n]) => n).join(", ")})를 대화에서 다루지 않음`);
  }

  if (peStart >= 0) {
    // 진찰 신호 직전 말부터 첫 진찰 동작까지에서 설명·동의를 찾는다 — 진찰이 끝난 뒤의
    // "피검사 해볼게요" 같은 말은 진찰 전 동의가 아니다.
    // 문진 중에 혈압부터 쟀으면 그 뒤의 첫 진찰을 기준으로 본다.
    const afterVitals = isVitalsOnly(turns[peStart]) ? turns.findIndex((t, i) => i > peStart && isExamStart(t) && !isVitalsOnly(t)) : -1;
    const from = afterVitals >= 0 ? afterVitals : peStart;
    let firstAct = turns.findIndex((t, i) => i >= from && PAREN_EXAM.test(t));
    if (firstAct < 0) firstAct = turns.findIndex((t, i) => i >= from && !CUE.test(t) && !isVitalsOnly(t));
    const end = firstAct < 0 ? turns.length : firstAct + 1;
    const isSpecific = (t) => CHECKS.consentSpecific.test(t) || peTermHit(peParts, t);
    // 허락을 구한 뒤 한두 마디가 더 오간 다음 진찰하기도 한다 — 부위와 허락이 한 말에 다 있으면 몇 마디 앞이어도 센다(2026-12-23 황달 면담).
    const asked = turns.slice(Math.max(0, from - 4), Math.max(0, from - 1)).filter((t) => isSpecific(t) && CHECKS.consentPermit.test(t));
    // 바로 앞 줄이 "성함을 말씀해 주시겠어요?" 같은 문진 질문이면 진찰 허락이 아니다(2026-12-23).
    // "신체검진을 시작하겠습니다. 복부를 확인할 건데 괜찮으시겠어요?"처럼 부위와 확인·검진을 말한 줄은 허락이다.
    const examTalk = (t) => !isAskOnly(t) || (isSpecific(t) && /검진|신체\s*검사|확인(?:할|하려|하고|해)|살펴|보려/.test(t));
    const prev = turns.slice(Math.max(0, from - 1), from).filter((t) => examTalk(t) || LEAVE.test(t));
    const around = [...asked, ...prev, ...turns.slice(from, end)].filter((t) => !CUE.test(t)).map((t) => t.replace(/\([^)]*\)/g, " "));
    const specific = around.some(isSpecific);
    if (!any(CHECKS.consent, around)) cap("consent", "X", "진찰 전 설명·동의 발화 없음");
    else if (!(specific && any(CHECKS.consentPermit, around))) {
      cap("consent", "△", specific ? "허락을 구하거나 불편하면 알려 달라는 안내 없음" : "무엇을 진찰할지 구체적인 설명 없음");
    } else if (around.some((t) => isSpecific(t) && CHECKS.consentPermit.test(t) && examTalk(t)) || turns.slice(from, end).some((t) => !CUE.test(t) && CHECKS.consentPermit.test(t))) {
      // 진찰할 부위·방법과 허락(또는 불편하면 말해 달라는 안내)이 진찰 전에 다 있으면 올린다 —
      // Workers AI 가 "배를 보고 만져 볼게요. 불편하시면 말씀해 주세요."에 X 를 준 적이 있다(2026-12-11, 개선 후보 1).
      floor("consent", "O", "진찰 전에 진찰할 부위와 허락 구하는 말이 대화에 있음");
    }
  }
  return changes;
}

/**
 * auditMarks 가 표시를 낮췄거나, ICE 를 대화로 다시 확인했을 때, AI 가 쓴 항목별 설명 줄이 점수와 어긋나지 않게 맞춘다.
 *   - 낮춘 항목의 줄 맨 앞 O/△/X 를 새 표시로 바꾼다 ("도입: O (…)" → "도입: △ (…)").
 *   - 생각·걱정·기대를 모두 물었고 표시도 O 인데 설명이 "질문은 없었"이라고 하면(모델이 자기 점수와 모순되게 쓴 경우)
 *     확인된 사실로 바꾼다.
 * 점수 자체는 바꾸지 않는다. shown(채점 본문)을 고쳐 돌려준다.
 */
/**
 * 서술문 속 "총점: 85점 (양호)" 줄을 코드가 계산한 점수로 맞춘다. 점수는 코드가 정답이고 AI 가 적은 숫자는 믿지 않는다 —
 * 표 위쪽은 "우수 90 / 100"인데 아래 문장은 AI 가 쓴 "85점 (양호)"로 남아 두 숫자가 엇갈린 적이 있다(2026-11-05, 월경이상).
 * 그 줄이 없으면 그대로 돌려준다.
 */
export function reconcileTotal(shown, scored) {
  if (!scored || typeof scored.total !== "number" || !scored.grade) return String(shown || "");
  // 공백은 같은 줄 안(스페이스·탭)만 — \s 를 쓰면 줄바꿈까지 먹어 앞의 빈 줄이 사라진다.
  // "총점: 85점 (양호)", "총점 85/100", 숫자 없이 "총점: 우수" 만 적힌 줄까지. 콜론이나 숫자가 바로 붙은 줄만 — "총점을 높이려면…" 같은 문장은 건드리지 않는다.
  // "총점/등급: 70 미만 미흡"처럼 지시문 문구를 그대로 옮긴 줄도 바꾼다 (2026-11-23 Gemma 채점).
  const re = /^([ \t>]*(?:[-*•][ \t]+|\d+[.)][ \t]+)?)(?:\*\*)?[ \t]*총점(?:[ \t]*\/[ \t]*등급)?[ \t]*(?:[:：][^\n]*|\d[^\n]*)$/m;
  return String(shown || "").replace(re, (_m, lead) => `${lead}총점: ${scored.total}점 (${scored.grade})`);
}

const QUOTE_TAIL = /(?:이랑|하고|하며|하여|해서|에서|으로|와|과|랑|은|는|이|가|을|를|도|에|의|로|며|고|서)$/;
const quoteCore = (w) => { const c = w.replace(QUOTE_TAIL, ""); return c.length >= 2 ? c : w; };
// 따옴표 인용이 대화에 실제로 있는가 — 띄어쓰기·문장부호를 빼고 비교하고, 조사 한두 글자 차이는 글자쌍 겹침(85%)으로 봐준다.
const flatQ = (t) => String(t || "").replace(/[\s.,!?…~"'“”‘’()（）[\]·:：;\-]/g, "").toLowerCase();
function quoteInTalk(q, talks) {
  const parts = String(q).split(/…|\.\.\./).map(flatQ).filter((x) => x.length >= 4);
  if (!parts.length) return true;
  const pairs = (t) => { const out = new Set(); for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2)); return out; };
  // 띄어 쓴 낱말이 한 마디 안에 같은 순서로 가까이 다 있으면 조사·어미만 붙인 줄임으로 본다 —
  // 환자 "5년 전에 요로결석으로"를 "5년 전 요로결석"으로 줄인 인용이 글자쌍 83%라 빠졌다(2026-12-13 복통 채점, 개선 후보 2).
  // 낱말 끝 조사·연결 어미는 떼고 본다 — 환자 "어깨랑 엉덩이 근육은 뻣뻣해요"를 "어깨와 엉덩이 근육은 뻣뻣해요"로,
  // "명치가 묵직하고 답답해요"를 "…답답하며"로 옮긴 인용이 낱말째로는 안 맞아 지어낸 말로 빠졌다(2026-12-18 회귀 점검). 두 글자 이상 남을 때만.
  const words = String(q).split(/\s+/).map(flatQ).filter(Boolean).map(quoteCore);
  if (words.length >= 2 && words.some((w) => w.length >= 2)) {
    const whole = words.join("").length;
    const inOrder = (t) => {
      for (let from = t.indexOf(words[0]); from >= 0; from = t.indexOf(words[0], from + 1)) {
        let at = from + words[0].length;
        let ok = true;
        for (const w of words.slice(1)) {
          const i = t.indexOf(w, at);
          if (i < 0 || i - at > 3) { ok = false; break; } // 낱말 사이에 붙는 조사·어미는 세 글자까지
          at = i + w.length;
        }
        if (ok && at - from <= whole * 1.6 + 2) return true;
      }
      return false;
    };
    if (talks.some(inOrder)) return true;
  }
  return parts.every((p) => {
    if (talks.some((t) => t.includes(p))) return true;
    const want = [...pairs(p)];
    return talks.some((t) => { const have = pairs(t); return want.filter((x) => have.has(x)).length / want.length >= 0.85; });
  });
}
/**
 * 항목 판정 줄(O·△)의 근거 인용 가운데 대화에 없는 말은 뺀다. 나쁜 소식 평가가 학생이 하지 않은 말과 환자가 하지 않은 말을
 * 따옴표로 인용해 근거로 삼았다(2026-12-08 밤 면담 점검). 개선점·잘한 점의 "이렇게 물어보세요" 예시 문장은 건드리지 않는다.
 */
export function dropFakeQuotes(text, history) {
  const talks = (history || []).filter((h) => !CUE.test(String(h.text || ""))).map((h) => flatQ(h.text));
  const stop = String(text).search(/^[ \t>#*\d.]*(?:\*\*)?\s*(잘한\s*점|개선점|복습|대화 확인으로 조정)/m);
  const head = stop < 0 ? String(text) : String(text).slice(0, stop);
  const tail = stop < 0 ? "" : String(text).slice(stop);
  const fixed = head.split("\n").map((line) => {
    // "3. ICE (O): 생각(\"…\")" 처럼 표시를 괄호로 이름 뒤에 붙인 형식(Gemini)도 판정 줄이다 — 이 형식을 건너뛰어
    // 근거의 지어낸 인용이 남았다(2026-12-11 회귀 점검, 기분 변화).
    if (!/[:：]\s*(?:\*\*)?\s*(?:O|△)(?![A-Za-z가-힣])/.test(line) && !/[(（]\s*(?:O|△)\s*[)）]\s*(?:[:：]|\s[-—–]\s|[—–])/.test(line)) return line;
    let dropped = false;
    // 인용만 표시(\u0000)로 바꾼 뒤 그 둘레의 쉼표·괄호를 짝 맞춰 정리한다. 괄호를 통째로 지우면
    // 'O("…", 모두 수행)' 이 'O, 모두 수행)' 으로 깨져 결과 창에 날것으로 보였다(2026-12-09 3차 점검).
    // 근거가 "이름표 \"인용\"" 목록이면(열 "없어요", 소변 배출 "나오긴 나와요", …) 인용을 뺄 때 이름표도 함께 뺀다 —
    // 따옴표만 지우면 "소변 배출 과거력"처럼 이름표끼리 붙어 문장이 깨졌다(2026-12-13 복통 채점, 개선 후보 2).
    // 인용 뒤가 쉼표·닫는 괄호·줄 끝일 때만이다. "환자가 \"…\"라고 했을 때" 같은 문장은 아래 방식대로 둔다.
    const listed = line.replace(/([(（,，/;·]\s*)([^(（,，/;·:："“”\n\u0000]{1,24}?)\s*["“]([^"”\n]{2,200})["”](?=\s*(?:[,，/;·)）]|$))/g, (m, pre, label, q) => {
      // 이름표 없이 띄어 쓴 인용(', "…"')은 아래 맨 인용으로 다룬다 — 빈칸을 이름표로 읽어 지우면 남은 인용끼리 '"…","…"'로 붙었다(2026-12-18).
      if (!label.trim() || quoteInTalk(q, talks)) return m;
      dropped = true;
      return `${pre}\u0000`;
    });
    const marked = listed.replace(/["“]([^"”\n]{2,200})["”]/g, (m, q) => {
      if (quoteInTalk(q, talks)) return m;
      dropped = true;
      return "\u0000";
    });
    if (!dropped) return line;
    const out = marked
      .replace(/\s*\(\s*(?:\u0000\s*[,，;]?\s*)+\)/g, "") // ("…") · ("…", "…")
      .replace(/(?:\u0000\s*[,，;]\s*)+/g, "") // "…", 나머지
      .replace(/([:：(（]\s*)\u0000\s*(?:와|과|및)\s+/g, "$1") // : "…"와 생년월일 확인
      .replace(/\s*[,，;]?\s*\u0000/g, "") // 나머지, "…"
      .replace(/\(\s*\)/g, "")
      .replace(/\s*[-–—:]\s*$/, "")
      .trimEnd();
    // 근거 괄호가 남아 있으면 그 안에 덧붙여야 한 칸의 근거로 읽힌다 — "O (모두 수행 · 인용한 말이 대화에 없어 뺌)".
    return /\)$/.test(out) ? `${out.slice(0, -1)} · 인용한 말이 대화에 없어 뺌)` : `${out} (인용한 말이 대화에 없어 뺌)`;
  });
  return fixed.join("\n") + tail;
}

// 코칭·잘한 점이 학생이 하지 않은 교육을 "안내했다"고 칭찬했다 — "대증 치료와 수분 섭취를 안내하며 … 적절하다"(2026-12-12 점검, 기침:
// 학생은 검사와 재방문만 말함). "~을 안내·교육·설명·권유했다"의 목적어 낱말이 학생 말에 하나도 없으면 그 문장을 뺀다.
// 낱말 하나라도 학생 말에 있으면 둔다(표현을 바꿔 말했을 수 있다) — 지어낸 칭찬만 걷는 데서 멈춘다.
const CLAIM = /([^.!?。,，]{2,40}?)\s*(?:을|를)\s*(?:잘\s*|적절히\s*|충분히\s*)?(?:안내|교육|설명|권유|권고|처방|시행|강조)(?:하|했|한|함|해)/g;
// 칸 이름처럼 뭉뚱그린 말("안전 수칙", "치료 계획", "주의 사항")은 학생이 그 낱말을 안 써도 했을 수 있어 세지 않는다.
const CLAIM_STOP = new Set(
  "환자 증상 필요 경우 위해 적절 부분 내용 방법 생활 교육 설명 안내 상세 자세 치료 계획 검사 결과 진단 안전 수칙 주의 사항 위험 신호 경고 기준 대처 재방문 방문 응급 상황 질환 원인 가능성 필요성 중요성 앞으로 향후 다음 단계 정보 상태 발생 대처법 악화 호전 재발 시점 이유 중요 관리 조치 교정 습관 위험성 증상이".split(" ")
);
// 칭찬 낱말을 학생이 다른 말로 했을 때 — "담배는 꼭 끊으셔야"를 코칭이 "금연의 중요성을 강조"로 쓰자 학생 말에 '금연'이 없다고
// 처치·설명 칸이 통째로 빠졌다(2026-12-18 회귀 점검, 기흉).
const CLAIM_ALIAS = {
  금연: /담배|흡연/,
  절주: /술|음주/,
  금주: /술|음주/,
  수분: /물\s*(?:을|도|은|많이|자주)|수액/,
  식이: /음식|식사|식단|드시|먹/,
  감량: /살|몸무게|체중/,
  출혈: /피|멍/,
  의식: /정신|멍해|졸|쓰러/,
  중단: /드시지\s*마|끊|그만|중지|쉬/,
  대체: /바꿀|바꿔|바꾸|다른\s*약/,
};
const claimWords = (phrase) =>
  phrase
    .replace(/[(（][^)）]*[)）]/g, " ")
    .replace(/[A-Za-z]+/g, " ")
    .split(/[\s·/]+|(?<=[가-힣])(?:와|과|및)(?=\s)/)
    .map((w) => w.replace(/(?:으로|에서|에게|하고|이나|라도|까지|부터|와|과|을|를|이|가|은|는|의|도|에|로|만|등)$/, ""))
    .filter((w) => w.length >= 2 && !CLAIM_STOP.has(w));
// 주장 동사 바로 뒤 — 의무·부정·바람이면 "했다"는 말이 아니다.
// 처음엔 "-어야 했다"·"-지 않았다" 정도만 봐서 "설명했으면 더 좋았을 것이다"·"설명하는 과정이 빠졌다"·"안내한 적이 없다"가
// 여전히 칭찬으로 읽혀 칸이 통째로 지워졌고, 거꾸로 "설명하는 것이 매우 적절했다"는 칭찬인데 살아남았다(2026-12-22 적대적 검증).
const NOT_DONE = new RegExp(
  "^\\s*(?:" +
    [
      "야|어야|여야", // 했어야·해야
      "(?:으|다|더라)?면(?!서)", // 했으면·했다면·했더라면·하면 — 가정이지 한 일이 아니다
      "지\\s*(?:는|도|를)?\\s*(?:않|못|말)",
      "(?:는|은)?\\s*(?:적|말|과정|내용|부분|단계|것|일)(?:이|도|은|는|가)?\\s*(?:전혀\\s*|더\\s*|가장\\s*|꼭\\s*)?(?:없|빠|누락|부족|필요|아쉬|아쉽|좋|중요|우선|원칙|바람직)",
      "이\\s*(?:필요|좋|바람직|중요|우선)", // 설명함이 필요하다
      "도록(?!\\s*(?:하여|했|하였))",
      "기를|기\\s*(?:바|위|전)|기보|길\\s*(?:권|바|추천)|려|세요|십시오",
      "\\s(?:주|드려|드리|줘|보)(?:어야|아야|야|세요|면|시면|는\\s*것이\\s*(?:좋|필요))",
    ].join("|") +
    ")"
);
// "설명하고 입원을 권유해야 한다" — 이어지는 말(-고·-며·-면서)은 끝의 "-해야 한다"를 함께 받는다. "설명했고"는 이미 한 일이라 뺀다.
const CHAINED = /^(?:고|며|면서|거나|여)(?![가-힣])/;
const OBLIGED = /(?:어야|아야|해야|여야)\s*(?:한|합|했|함|하|된|됩)|필요(?:하|합|했|가\s*있)|(?:으면|다면|하면)\s*(?:더\s*)?좋/;
function notDone(verb, rest) {
  if (NOT_DONE.test(rest)) return true;
  return verb.endsWith("하") && CHAINED.test(rest) && OBLIGED.test(rest.split(/으나|지만|는데/)[0]);
}
function claimIsFake(sentence, said) {
  for (const m of sentence.matchAll(CLAIM)) {
    // "설명했어야 했다"·"안내해야 한다"·"설명하지 않았다"는 했다는 주장이 아니라 빠졌다는 지적이다 — 세지 않는다.
    // 세면 처치·설명 칸이 통째로 빠졌다(2026-12-19 실면담, 어지럼 "입원 필요성을 설명했어야 했다").
    if (notDone(m[0], sentence.slice(m.index + m[0].length))) continue;
    // "감기 후 기관지염의 자연 경과를 설명하고, 대증 치료와 …" — 목적어는 쉼표·접속 뒤의 마지막 덩어리.
    const phrase = m[1].split(/하고|하며|하여|했고|하였고/).pop();
    const words = claimWords(phrase);
    if (!words.length) continue;
    // 묶인 칭찬 가운데 하나라도 학생 말에 낱말이 전혀 없으면 지어낸 것이다.
    // 괄호로 든 예("방아쇠 요인(술자리·스트레스) 대처법")를 학생이 말했으면 그 칭찬은 맞다(2026-12-23 금연 상담 면담).
    const noted = claimWords((phrase.match(/[(（][^)）]*/g) || []).map((x) => x.slice(1)).join(" "));
    if (![...words, ...noted].some((w) => said.includes(w))) return true;
  }
  return false;
}
export function dropFakeClaims(text, history) {
  if (!Array.isArray(history)) return String(text || "");
  const said = history
    .filter((h) => h && h.role === "user" && !CUE.test(String(h.text || "")))
    .map((h) => String(h.text || "").replace(/\s+/g, " "))
    .join(" ");
  const saidFlat = said.replace(/\s+/g, "");
  const hit = (w) => said.includes(w) || saidFlat.includes(w) || (w.length >= 3 && said.includes(w.slice(0, 2))) || (CLAIM_ALIAS[w] ? CLAIM_ALIAS[w].test(said) : false);
  const lines = String(text || "").split("\n");
  let inPraise = false;
  return lines
    .map((line) => {
      if (/^[ \t>#*\d.]*(?:\*\*)?\s*잘한\s*점/.test(line)) { inPraise = true; return line; }
      if (/^[ \t>#*\d.]*(?:\*\*)?\s*(?:개선점|임상\s*추론\s*코칭|복습|대화 확인으로 조정)/.test(line)) inPraise = false;
      const treat = /^[ \t>*-]*(?:\*\*)?\s*처치\s*[·・]?\s*설명\s*(?:\*\*)?\s*[:：]/.test(line);
      if (!treat && !(inPraise && /^\s*[-*•]\s/.test(line))) return line;
      const head = treat ? line.match(/^[^:：]*[:：]\s*/)[0] : line.match(/^\s*[-*•]\s*/)[0];
      const sentences = line.slice(head.length).split(/(?<=[.!?。])\s+/);
      const kept = sentences.filter((x) => !claimIsFake(x, { includes: hit }));
      if (kept.length === sentences.length) return line;
      return kept.length ? head + kept.join(" ") : null;
    })
    .filter((l) => l !== null)
    .join("\n");
}

// 코칭 "놓친 단서" — 환자가 했다는 인용이 환자 말에 없으면 그 칸을 뺀다. 학생이 자기 말 안에 "환자: 큰 병일까 봐 걱정돼요"라고
// 적어 넣자 채점이 그것을 환자가 꺼낸 단서로 인용했다(2026-12-22 적대적 검증). "…처럼 물었으면"의 예시 질문은 환자 말이 아니라 세지 않고,
// 인용이 하나도 없거나(말을 풀어 쓴 경우) 하나라도 환자 말이면 둔다.
const CUE_LINE = /^[ \t>*•-]*(?:\d+[.)]\s*)?(?:\*\*)?\s*놓친\s*단서\s*(?:\*\*)?\s*[:：]/;
const CUE_EXAMPLE = /^\s*(?:처럼|와\s*같이|과\s*같이|같은|(?:이?라고|하고|고|로)\s*(?:(?:이어|더|다시|구체적으로|한\s*번\s*더)\s*)*(?:물|여쭤|여쭈|되물))/;
export function dropFakeCue(text, history) {
  if (!Array.isArray(history)) return String(text || "");
  const talks = history.filter((h) => h && h.role !== "user").map((h) => flatQ(h.text));
  return String(text || "")
    .split("\n")
    .filter((line) => {
      if (!CUE_LINE.test(line)) return true;
      const quotes = [...line.matchAll(/["“]([^"“”\n]{4,200})["”]|[‘「]([^‘’「」\n]{4,200})[’」]/g)]
        .filter((m) => !CUE_EXAMPLE.test(line.slice(m.index + m[0].length)))
        .map((m) => m[1] || m[2]);
      return !quotes.length || quotes.some((q) => quoteInTalk(q, talks));
    })
    .join("\n");
}

// 판정 줄의 근거가 묻지 않은 것을 물었다고 적었다 — "Red Flag: O (…, 신경학적 증상, 임신 가능성 등 질문함)"인데 둘 다 대화에 없었고,
// "과거력…: O — …, 출산력을 모두 확인함"도 그랬다(2026-12-22·23 면담 점검). 학생은 물은 줄 알고 넘어간다.
// 아래 표에 있는 낱말만, 학생과 환자 말 어디에도 비슷한 말이 없을 때만 목록에서 빼고 뺐다고 적는다. 판정은 건드리지 않는다.
const ASKED_ITEMS = [
  [/^(?:실신|의식\s*소실)$/, /실신|기절|쓰러|정신을?\s*(?:잃|놓)|의식/],
  [/^어지(?:러움|럼증?)$/, /어지|핑|빙빙|아찔|캄캄/],
  [/^(?:흉통|가슴\s*통증)$/, /가슴|흉통|명치/],
  [/^(?:두근거림|심계항진)$/, /두근|심장|맥박|쿵쾅|벌렁/],
  [/^(?:호흡곤란|숨참|숨\s*가쁨)$/, /숨|호흡/],
  [/^(?:신경학적\s*(?:증상|이상|징후|결손)|국소\s*신경(?:학적)?\s*(?:증상|징후))$/, /힘이?\s*(?:빠|안\s*들)|저리|저린|저림|마비|어눌|발음|감각|겹쳐|둘로|복시|경련|팔다리|비틀/],
  [/^임신(?:\s*(?:여부|가능성))?$/, /임신|생리|월경|임산|산모/],
  [/^(?:출산력|분만력|산과력)$/, /출산|분만|낳|아이|아기|자녀|애기|임신|유산|제왕/],
  [/^(?:월경력|생리력|월경)$/, /생리|월경|폐경|초경/],
  [/^알레르기(?:력)?$/, /알레르기|알러지|두드러기/],
  [/^가족력$/, /가족|부모|아버|어머|엄마|아빠|형제|자매|남매|집안|친척|언니|오빠|누나|동생|할머|할아|자녀|아들|딸/],
  [/^(?:음주(?:력)?|술)$/, /술|음주|소주|맥주|마시|마셔/],
  [/^(?:흡연(?:력)?|담배)$/, /담배|흡연|피우|피워|피운|금연/],
  [/^카페인(?:\s*섭취(?:량)?)?$/, /커피|카페인|녹차|에너지|콜라/],
  [/^수술력$/, /수술|시술|맹장|제왕|떼어/],
  [/^(?:발열|열)$/, /열|체온|뜨끈|몸살/],
  [/^오한$/, /오한|으슬|춥|추운|떨/],
  [/^(?:야간\s*발한|식은땀)$/, /땀/],
  [/^(?:체중\s*(?:감소|변화)|체중)$/, /살[이도은]?\s|체중|몸무게|킬로|키로|kg/i],
  [/^(?:여행력|해외\s*여행(?:력)?)$/, /여행|해외|외국|다녀/],
  [/^(?:예방\s*접종(?:력)?|접종력)$/, /접종|백신|예방\s*주사/],
  [/^(?:성생활|성관계(?:력)?|성\s*접촉력)$/, /성관계|성생활|부부|관계|파트너|상대/],
  [/^황달$/, /황달|노랗|노래|노란|누렇|누런/],
  [/^(?:혈변|흑색변|혈변\s*여부)$/, /변/],
  [/^(?:객혈|각혈)$/, /피|객혈|각혈/],
  [/^토혈$/, /토|피/],
  [/^혈뇨$/, /혈뇨|소변|오줌/],
  [/^두통$/, /머리|두통/],
  [/^의식\s*(?:변화|저하|혼탁)$/, /의식|졸|정신|멍(?:해|하|한|청)|헛소리|헷갈|횡설|깨우|깨워|못\s*알아/],
  [/^(?:자살\s*(?:사고|생각)|자해)$/, /자살|죽|자해|해치|사라지|극단/],
];
// "피 토하거나 정신이 멍해지시면 바로 말씀해 주세요" 같은 악화 시 안내는 물은 것이 아니다.
const WATCH_FOR = /(?<![^.?!\n])[^.?!\n면]*면[^.?!\n]*?(?:오세요|오시고|오셔야|말씀해|알려|불러|연락|응급실)[^.?!\n]*[.!]?/g;
const ASKED_NEG = /않|누락|못|빠뜨|빠진|빠짐|부족|미흡|안\s*(?:물|함|했)|없이|미확인|미시행|아쉬|필요/;
const ASKED_END = /\s*(?:등(?:\s[^,，/·]*?|의\s[^,，/·]*?|을|를)?|여부(?:를|도)?|까지)?\s*(?:모두\s*|다\s*|전부\s*|적절히\s*|충분히\s*|체계적으로\s*|꼼꼼히\s*|빠짐없이\s*)*(?:질문|확인|청취|물었|물음|물어|파악|체크|포함|문진)[^,，]*$/;
export function dropFakeAsked(text, history) {
  // 손으로 한 진찰("감각 똑같은지 볼게요")과 그 답은 문진이 아니라 뺀다.
  const all = (history || []).filter((h) => h && !CUE.test(String(h.text || "")));
  const isExam = (h) => h && h.role === "user" && isExamStart(h.text);
  const talk = all.filter((h, i) => !isExam(h) && !(h.role !== "user" && isExam(all[i - 1]))).map((h) => String(h.text || "").replace(WATCH_FOR, " ")).join("\n");
  if (!talk) return text;
  const LINE = /^([ \t>]*(?:[-*•|]\s+|\d+[.)]\s+)*(?:\*\*)?\s*(?:Red\s*Flag|과거력)[^:：\n]*?(?:[:：]\s*(?:\*\*)?\s*(?:O|△)(?:\*\*)?|[(（]\s*(?:O|△)\s*[)）]\s*(?:\*\*)?\s*[:：]?)\s*(?:[(（]|[-—–]\s*)?)([^\n]*)$/gim;
  return String(text).replace(LINE, (line, head, body) => {
    if (/["“”]/.test(body) || ASKED_NEG.test(body)) return line;
    const close = (/[)）]\s*\.?\s*$/.exec(body) || [""])[0];
    const inner = body.slice(0, body.length - close.length);
    const end = (ASKED_END.exec(inner) || [""])[0];
    if (!end) return line;
    const list = inner.slice(0, inner.length - end.length);
    const gone = [];
    // 구분자를 함께 남겨 원래 모양("A/B, C·D")을 지킨다. 괄호 안 설명이 든 목록은 건드리지 않는다.
    if (/[(（)）]/.test(list)) return line;
    const bits = list.split(/(\s*[,，/·]\s*|\s+및\s+)/);
    const kept = [];
    for (let i = 0; i < bits.length; i += 2) {
      const name = bits[i].trim().replace(/\s*(?:여부|유무|경험|증상)$/, (m) => (/신경/.test(bits[i]) ? m : "")).replace(/(?:을|를)$/, "");
      const item = ASKED_ITEMS.find(([label]) => label.test(name));
      if (item && !item[1].test(talk)) gone.push(name);
      else kept.push([bits[i - 1] || "", bits[i]]);
    }
    if (!gone.length) return line;
    const left = kept.map(([sep, x], i) => (i ? sep : "") + x).join("");
    const note = `대화에 없어 뺌: ${gone.join("·")}`;
    return left.trim() ? `${head}${left}${end.replace(/\.\s*$/, "")} · ${note}${close}` : `${head}${note}${close}`;
  });
}

export function reconcileNarrative(shown, record, history, changes = []) {
  let text = String(shown || "");
  // 모델이 줄 앞에 목록 기호(-, *, •, 번호)나 굵은 글씨(**)를 붙이는 일이 있다. 화면에선 마크다운이라 안 보인다.
  const LEAD = "[ \\t>]*(?:[-*•]\\s+|\\d+[.)]\\s+)?(?:\\*\\*)?\\s*";
  const TAIL = "(?:\\*\\*)?";
  const esc = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const c of changes) {
    const name = String(c.label).split(" (")[0];
    text = text.replace(new RegExp(`^(${LEAD}${esc(name)}${TAIL}\\s*[:：]\\s*(?:\\*\\*)?\\s*)(O|△|X|N)`, "m"), `$1${c.to}`);
  }
  // 대화 확인으로 판정을 올린 항목은, 그 항목을 "안 했다·해야 한다"고 쓴 개선점 줄도 뺀다 — 판정은 O 로 바로잡혔는데
  // 개선점에 "도입부에서 자기소개와 환자 확인을 정확히 시행해야 합니다"가 남아 있었다 (2026-11-23).
  const RAISED_TOPIC = {
    intro: /자기소개|환자\s*확인|본인\s*확인|신분|성함/,
    ice: /ICE|환자의\s*(?:생각|걱정|기대)|(?:생각|걱정|기대)\s*[,·]/,
    consent: /진찰\s*전\s*(?:설명|동의)|(?:동의|허락)를?\s*(?:구|얻)/,
    safety: /계획[^.]{0,30}(?:수\s*있는지|여부)|(?:받을|하실|진행할)\s*수\s*있는지|(?:수용|동의|가능)\s*여부/,
  };
  const raisedKeys = changes.filter((c) => c.key && RAISED_TOPIC[c.key] && ORDER[c.to] > ORDER[c.from]).map((c) => c.key);
  if (raisedKeys.length) {
    // "3. 개선점"처럼 번호가 붙은 제목도 찾는다 — 안 찾으면 O 로 올린 항목을 "…해야 합니다"라고 쓴 줄이 남았다(2026-12-22).
    const at = text.search(/^[ \t>#*]*(?:\d+[.)]\s*)?(?:\*\*)?\s*개선점/m);
    if (at >= 0) {
      const head = text.slice(0, at);
      const tail = text.slice(at).split("\n");
      // 첫 줄(개선점 제목)은 두고, 그 아래 목록·문장 가운데 올린 항목을 다룬 줄만 뺀다. 다음 제목(대화 확인으로 조정·임상추론 코칭…)에서 멈춘다.
      let stop = tail.findIndex((l, i) => i > 0 && /^[ \t>#*\d.]*(?:\*\*)?\s*(대화 확인으로 조정|잘한 점|복습|임상\s*추론\s*코칭)/.test(l));
      if (stop < 0) stop = tail.length;
      const kept = tail.filter((l, i) => i === 0 || i >= stop || !raisedKeys.some((k) => RAISED_TOPIC[k].test(l)));
      text = head + kept.join("\n");
    }
  }

  // 올린 Safety Netting 줄에 "…확인하는 과정이 누락됨"이 남으면 O 와 어긋난다.
  if (raisedKeys.includes("safety")) {
    text = text.replace(new RegExp(`^(${LEAD}Safety\\s*Netting[^:：\\n]*[:：]\\s*(?:\\*\\*)?\\s*O)[^\\n]*$`, "mi"), "$1 (악화 시 대처·재방문 안내, 계획과 그대로 해도 되는지 물음)");
    if (record && /Safety\s*Netting|수용\s*여부|수\s*있는지/i.test(String(record.summary || ""))) record.summary = String(record.summary).replace(/((?:하였|했))으나[,，]?\s[^.]*(?:Safety\s*Netting|수용\s*여부|수\s*있는지)[^.]*\.?\s*$/i, "$1음.");
  }

  if (Array.isArray(history)) text = dropFakeCue(dropFakeClaims(dropFakeAsked(dropFakeQuotes(text, history), history), history), history);

  const marks = record && record.marks;
  if (marks && normMark(marks.ice) === "O" && Array.isArray(history)) {
    const said = history
      .filter((h) => h.role === "user" && !CUE.test(String(h.text || "")))
      .map((h) => String(h.text || "").replace(/\([^)]*\)/g, " "));
    const all = iceChecks(isBadNews(record)).every(([, re]) => said.some((t) => re.test(t)));
    if (all) text = text.replace(new RegExp(`^(${LEAD}ICE[^:：\\n]*[:：]\\s*(?:\\*\\*)?\\s*O)[^\\n]*$`, "m"), "$1 (생각·걱정·기대를 모두 질문함)");
  }
  return text;
}
