/**
 * 워커 공통 방어 — CORS 허용 목록과 IP 요청 제한. 런타임 의존(KV·fetch)이 없어서
 * test/guards.test.mjs 가 그대로 import 해 검증한다.
 */

// 웹 기록판이 서비스되는 주소(Firebase Hosting)와 로컬 개발 서버(.claude/launch.json 의 8123).
// 옛 GitHub Pages 주소(cpx-practice.github.io, raphael4040-ash.github.io)는 이전 안내만 남아 2026-11-30 뺐다.
// 바꾸려면 wrangler.toml 의 ALLOWED_ORIGINS(쉼표로 구분)에 적는다.
const DEFAULT_ORIGINS = [
  "https://cpxpert.web.app",
  "https://cpxpert.firebaseapp.com",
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
 * IP 당 요청 제한. KV 를 쓰지 않는다 — 예전 방식(KV 카운터)은 허용된 요청마다 KV 에 써서, 로그인 없이 부를 수 있는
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
