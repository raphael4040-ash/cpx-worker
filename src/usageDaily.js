/**
 * 면담 사용량의 날짜별 요약.
 *
 * 면담 한 회의 사용량(`ai:usage:<UTC 날짜>:<세션>`)은 3일 뒤 지워진다. 추이를 보려고 하루가 끝나면
 * 그날 것을 모아 요약 하나(`ai:daily:<날짜>`, 면담 1건씩의 짧은 목록 포함)와 목록용 짧은 줄(`ai:daily:index`)을 남긴다.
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

/** 면담 기록 목록 → 그날 요약. 계정별·주제별 합계와 면담 1건씩의 짧은 목록(list)을 함께 담는다 — 원본은 3일 뒤 지워진다. */
export function summarize(day, sessions) {
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const s = { day, sessions: 0, modelTurns: 0, localTurns: 0, neurons: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, gemini: 0, openrouter: 0, users: {}, topics: {}, list: [] };
  for (const u of sessions || []) {
    if (!u) continue;
    s.sessions += 1;
    s.modelTurns += n(u.modelTurns);
    s.localTurns += n(u.localTurns);
    s.neurons += n(u.neurons);
    s.tokensIn += n(u.tokensIn);
    s.tokensOut += n(u.tokensOut);
    s.costUsd += n(u.costUsd);
    if (u.backend === "gemini") s.gemini += 1;
    if (u.backend === "openrouter") s.openrouter += 1;
    const a = (s.users[u.uid || ""] = s.users[u.uid || ""] || { sessions: 0, neurons: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, gemini: 0, openrouter: 0 });
    a.sessions += 1;
    a.neurons += n(u.neurons);
    a.tokensIn += n(u.tokensIn);
    a.tokensOut += n(u.tokensOut);
    a.costUsd += n(u.costUsd);
    if (u.backend === "gemini") a.gemini += 1;
    if (u.backend === "openrouter") a.openrouter += 1;
    if (u.topic) s.topics[u.topic] = (s.topics[u.topic] || 0) + 1;
    // 화면의 면담 목록에 쓰는 칸만 남긴다(단계별 내역 byPhase 는 뺀다).
    s.list.push({ startedAt: u.startedAt || "", uid: u.uid || "", topic: u.topic || "", backend: u.backend || "workers", neurons: n(u.neurons), tokensIn: n(u.tokensIn), tokensOut: n(u.tokensOut), costUsd: n(u.costUsd), modelTurns: n(u.modelTurns), localTurns: n(u.localTurns) });
  }
  // 충전금 합계(달러)는 더하기 오차를 지운다.
  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  s.costUsd = r6(s.costUsd);
  for (const a of Object.values(s.users)) a.costUsd = r6(a.costUsd);
  return s;
}

/** 목록에 쓰는 짧은 줄. */
export function compact(sum) {
  const { day, sessions, neurons, tokensIn, tokensOut, gemini, openrouter, modelTurns } = sum;
  const costUsd = typeof sum.costUsd === "number" ? sum.costUsd : 0;
  return { day, sessions, neurons, tokensIn, tokensOut, costUsd, gemini, openrouter, modelTurns, users: Object.keys(sum.users || {}).length };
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
  // 원본이 지워진 날은 요약에 넣어 둔 목록을 쓴다.
  const list = sessions.length ? sessions : Array.isArray(sum.list) ? sum.list : [];
  const { list: _omit, ...rest } = sum;
  return { summary: rest, sessions: list };
}
