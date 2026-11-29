/**
 * 면담 사용량의 날짜별 요약.
 *
 * 면담 한 회의 사용량(`ai:usage:<UTC 날짜>:<세션>`)은 3일 뒤 지워진다. 추이를 보려고 하루가 끝나면
 * 그날 것을 모아 요약 하나(`ai:daily:<날짜>`)와 목록용 짧은 줄(`ai:daily:index`)만 남긴다.
 * 매일 예약 실행(wrangler.toml [triggers], worker.js scheduled)이 어제 것을 만든다 — KV 쓰기는 하루 2~4번.
 * AI 를 부르지 않으므로 면담 한도(뉴런)는 쓰지 않는다.
 *
 * 런타임 의존이 없어서 test/usageDaily.test.mjs 가 그대로 import 한다.
 */

export const DAILY_PREFIX = "ai:daily:";
export const DAILY_INDEX = "ai:daily:index";
export const DAILY_TTL_SEC = 400 * 86400; // 1년 남짓 보관
const INDEX_MAX = 400;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isDay = (d) => typeof d === "string" && DAY_RE.test(d);
export const utcDayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** 면담 기록 목록 → 그날 요약. 계정별·주제별 합계를 함께 담는다(면담 1건씩의 기록은 담지 않는다). */
export function summarize(day, sessions) {
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const s = { day, sessions: 0, modelTurns: 0, localTurns: 0, neurons: 0, tokensIn: 0, tokensOut: 0, gemini: 0, openrouter: 0, users: {}, topics: {} };
  for (const u of sessions || []) {
    if (!u) continue;
    s.sessions += 1;
    s.modelTurns += n(u.modelTurns);
    s.localTurns += n(u.localTurns);
    s.neurons += n(u.neurons);
    s.tokensIn += n(u.tokensIn);
    s.tokensOut += n(u.tokensOut);
    if (u.backend === "gemini") s.gemini += 1;
    if (u.backend === "openrouter") s.openrouter += 1;
    const a = (s.users[u.uid || ""] = s.users[u.uid || ""] || { sessions: 0, neurons: 0, tokensIn: 0, tokensOut: 0, gemini: 0, openrouter: 0 });
    a.sessions += 1;
    a.neurons += n(u.neurons);
    a.tokensIn += n(u.tokensIn);
    a.tokensOut += n(u.tokensOut);
    if (u.backend === "gemini") a.gemini += 1;
    if (u.backend === "openrouter") a.openrouter += 1;
    if (u.topic) s.topics[u.topic] = (s.topics[u.topic] || 0) + 1;
  }
  return s;
}

/** 목록에 쓰는 짧은 줄. */
export function compact(sum) {
  const { day, sessions, neurons, tokensIn, tokensOut, gemini, openrouter, modelTurns } = sum;
  return { day, sessions, neurons, tokensIn, tokensOut, gemini, openrouter, modelTurns, users: Object.keys(sum.users || {}).length };
}

/** 목록에 그날 줄을 넣거나 바꾼다(최신 날짜가 위). */
export function upsertIndex(index, row) {
  const rest = (Array.isArray(index) ? index : []).filter((r) => r && r.day !== row.day);
  return [row, ...rest].sort((a, b) => b.day.localeCompare(a.day)).slice(0, INDEX_MAX);
}

/** 그날 남아 있는 면담 기록(최근 3일만 남는다). */
export async function readSessions(kv, day) {
  const out = [];
  let cursor;
  do {
    const page = await kv.list({ prefix: `ai:usage:${day}:`, cursor });
    for (const k of page.keys) {
      const v = await kv.get(k.name, "json");
      if (v) out.push(v);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  out.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  return out;
}

export async function readIndex(kv) {
  try {
    const v = await kv.get(DAILY_INDEX, "json");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 그날 요약을 만들어 저장한다. 기록이 하나도 없는 날도 0 으로 남긴다(면담이 없던 날도 추이에 보이게). */
export async function buildDaily(kv, day, index = null) {
  const sum = summarize(day, await readSessions(kv, day));
  await kv.put(DAILY_PREFIX + day, JSON.stringify(sum), { expirationTtl: DAILY_TTL_SEC });
  const next = upsertIndex(index || (await readIndex(kv)), compact(sum));
  await kv.put(DAILY_INDEX, JSON.stringify(next));
  return { sum, index: next };
}

/**
 * 끝난 날 가운데 아직 요약이 없는 날을 만든다. 기록이 남아 있는 어제·그제만 본다.
 * 예약 실행과 관리자 화면(목록을 열 때 — 배포 직후 첫 실행 전에도 보이게) 양쪽에서 부른다.
 * 이미 있는 날은 다시 쓰지 않는다 — KV 쓰기를 아낀다.
 */
export async function rollupMissing(kv, now = Date.now()) {
  let index = await readIndex(kv);
  const built = [];
  for (const back of [2, 1]) {
    const day = utcDayOf(now - back * 86400000);
    if (index.some((r) => r.day === day)) continue;
    index = (await buildDaily(kv, day, index)).index;
    built.push(day);
  }
  return { index, built };
}

/** 그날 요약 — 저장된 것이 있으면 그것, 없으면(오늘·아직 안 만든 날) 남은 기록으로 바로 계산한다. */
export async function daySummary(kv, day) {
  const sessions = await readSessions(kv, day);
  let sum = null;
  try {
    sum = await kv.get(DAILY_PREFIX + day, "json");
  } catch {
    /* 없으면 아래에서 계산 */
  }
  if (!sum || sessions.length > (sum.sessions || 0)) sum = summarize(day, sessions);
  return { summary: sum, sessions };
}
