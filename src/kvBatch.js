/**
 * 카운터 올리기와 면담별 사용량 쓰기 시점.
 *
 * 예전(KV 시절)에는 무료 KV 쓰기 한도(하루 1,000회) 때문에 카운터를 워커 메모리에 모았다가 한 번에 썼다. 그래서 워커가
 * 내려가거나 요청이 몰리면 몫이 빠졌다. 저장소를 D1 으로 옮긴 뒤(2026-11-30, d1kv.js)에는 D1 의 incr(SQL 한 번)로 바로
 * 더한다 — 빠지는 몫이 없다. 면담별 사용량(JSON 한 덩어리)은 관리자 화면용이라 지금처럼 몇 턴마다 쓴다.
 */

export const USAGE_FLUSH_TURNS = 5; // 면담별 사용량은 몇 턴마다 쓴다 (첫 턴·평가 턴은 바로)

/** 카운터를 delta 만큼 올린다(store.incr). ttl 은 처음 만들 때의 수명(초). 새 값을 돌려준다. */
export async function addCounter(store, key, delta, { ttl = 2 * 86400 } = {}) {
  if (!delta) return null;
  return store.incr(key, delta, { expirationTtl: ttl });
}

const usageCache = new Map(); // 면담별 사용량 키 → 최신 객체 (이 인스턴스가 본 것)

/** 면담별 사용량을 언제 쓸지 — 첫 턴(관리자 화면에 면담이 보이게), 평가 턴, 그리고 몇 턴마다. */
export function shouldFlushUsage(u, phase) {
  const turns = (u.modelTurns || 0) + (u.localTurns || 0);
  return turns === 1 || phase === "eval" || turns % USAGE_FLUSH_TURNS === 0;
}

export function cachedUsage(key) {
  return usageCache.get(key) || null;
}

export function rememberUsage(key, u) {
  usageCache.set(key, u);
  // 오래된 면담은 잊는다 — 인스턴스 메모리를 키우지 않게.
  if (usageCache.size > 500) usageCache.delete(usageCache.keys().next().value);
}

/** 테스트용 — 기억한 사용량을 비운다. */
export function _resetBatch() {
  usageCache.clear();
}
