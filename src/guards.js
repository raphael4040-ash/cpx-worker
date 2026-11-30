/**
 * 워커 공통 방어 — CORS 허용 목록과 IP 레이트리밋. 런타임 의존(KV·fetch)이 없어서
 * test/guards.test.mjs 가 그대로 import 해 검증한다.
 */

// 웹 기록판이 서비스되는 주소. 새 주소와, 이미 공유된 링크용 옛 주소, 로컬 개발 서버(.claude/launch.json 의 8123).
// 바꾸려면 wrangler.toml 의 ALLOWED_ORIGINS(쉼표로 구분)에 적는다.
const DEFAULT_ORIGINS = [
  "https://cpxpert.web.app",
  "https://cpxpert.firebaseapp.com",
  "https://cpx-practice.github.io",
  "https://raphael4040-ash.github.io",
  "http://localhost:8123",
  "http://127.0.0.1:8123",
];

export function allowedOrigins(env) {
  const raw = env && env.ALLOWED_ORIGINS;
  if (!raw) return DEFAULT_ORIGINS;
  const list = String(raw).split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_ORIGINS;
}

/**
 * 이 요청에 붙일 CORS 헤더. 허용 목록에 있는 Origin 만 그대로 되돌려 준다 — 그 외 사이트의 스크립트는
 * 브라우저가 응답을 읽지 못한다. Origin 헤더가 없는 호출(플러그인 훅의 curl 등)은 CORS 와 상관없이 그대로 통한다.
 */
export function corsFor(request, env) {
  const headers = {
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
  const origin = request.headers.get("Origin");
  if (origin && allowedOrigins(env).includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

/**
 * IP 당 창 하나에 요청 수를 센다. KV 가 없거나 IP 를 못 얻거나 KV 가 실패하면 통과시킨다(가용성 우선).
 * prefix 로 경로별 카운터를 나눈다 — 면담 시작(iv)과 AI 면담 시작(aiStart)이 서로 한도를 갉아먹지 않게.
 */
export async function checkRateLimit(kv, ip, { prefix = "iv", max = 20, windowSec = 600 } = {}) {
  if (!kv || !ip) return true;
  const key = `${prefix}:${ip}`;
  // 값은 "횟수:창이 끝나는 시각(초)". 예전처럼 put 마다 expirationTtl 을 다시 주면 요청이 10분 안쪽
  // 간격으로 이어지는 동안 창이 끝없이 밀려서, 누적 횟수가 한도에 닿으면 계속 막힌다. 창 끝을 고정한다.
  const now = Math.floor(Date.now() / 1000);
  let count = 0;
  let resetAt = now + windowSec;
  try {
    const raw = await kv.get(key);
    if (raw) {
      const [c, r] = String(raw).split(":");
      const end = parseInt(r, 10);
      if (!end || end > now) {
        count = parseInt(c, 10) || 0;
        if (end) resetAt = end;
      }
    }
  } catch {
    return true; // KV 읽기 실패로 정상 사용자를 막지 않는다
  }
  if (count >= max) return false;
  try {
    await kv.put(key, `${count + 1}:${resetAt}`, { expiration: Math.max(resetAt, now + 60) });
  } catch {
    /* 카운트 저장에 실패해도 이번 요청은 이미 허용됐다 */
  }
  return true;
}

/**
 * 워커 프로세스(isolate) 메모리에서 IP 당 요청 수를 센다. KV 를 쓰지 않는다. 한 isolate 안에서만 세므로 여러 서버에 흩어진
 * 요청은 다 막지 못하지만, 한 곳에서 몰아치는 반복 호출은 막는다. 메모리가 커지지 않게 항목 수를 제한한다.
 */
const MEM = new Map();
const MEM_MAX_KEYS = 5000;
export function memAllow(ip, { prefix = "iv", max = 20, windowSec = 600 } = {}, now = Date.now()) {
  if (!ip) return true;
  const key = `${prefix}:${ip}`;
  let e = MEM.get(key);
  if (!e || e.end <= now) {
    if (!e && MEM.size >= MEM_MAX_KEYS) {
      for (const [k, v] of MEM) if (v.end <= now) MEM.delete(k);
      if (MEM.size >= MEM_MAX_KEYS) MEM.delete(MEM.keys().next().value);
    }
    e = { count: 0, end: now + windowSec * 1000 };
    MEM.set(key, e);
  }
  if (e.count >= max) return false;
  e.count++;
  return true;
}
export function _memReset() {
  MEM.clear();
}

/**
 * IP 당 요청 제한. KV 를 쓰지 않는다 — 예전 checkRateLimit 은 허용된 요청마다 KV 에 써서, 로그인 없이 부를 수 있는
 * 경로(/interview/start, /ai/keys)를 IP 하나로 반복 호출하면 하루 KV 쓰기 1,000회를 다 써 사이트가 멈출 수 있었다
 * (2026-11-30 점검). 두 겹으로 센다:
 *   1. Cloudflare Rate Limiting 바인딩(wrangler.toml [[ratelimits]]) — 배포 직후 시험에서 90여 번을 불러도 한 번도
 *      막지 않았다(위치별 대략 계산이라 그런 듯). 막는다고 답하면 따른다.
 *   2. isolate 메모리 카운터(memAllow, 예전 KV 방식과 같은 10분 창·횟수).
 * 바인딩이 실패하면 메모리 카운터만 본다(가용성 우선).
 */
export async function allowRequest(binding, ip, memOpts) {
  if (!ip) return true;
  if (binding) {
    try {
      const { success } = await binding.limit({ key: ip });
      if (success === false) return false;
    } catch {
      /* 바인딩 오류로 정상 사용자를 막지 않는다 */
    }
  }
  return memAllow(ip, memOpts);
}
