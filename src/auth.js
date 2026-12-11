/**
 * 브라우저가 보낸 Firebase ID token 으로 본인 확인을 한다. 런타임 의존이 전역 fetch 하나뿐이라
 * test/auth.test.mjs 가 fetch 를 바꿔 끼워 그대로 검증한다.
 *
 * 토큰의 uid 로 Firestore users/{uid} 를 그 토큰으로 읽어보면, 위조 토큰은 Firestore 가
 * 401/403 으로 거부하므로 서명 검증 라이브러리 없이도 진짜인지 가려진다.
 * 기록판과 같은 승인제(config/app.requireApproval)를 따른다.
 *
 * 2026-12-03 점검: 예전에는 401/403 일 때만 막아서, Firestore 가 5xx·429 처럼 토큰을 판정하지 못한 응답을 내면
 * 위조 토큰이 그대로 통과했다(관리자 uid 사칭, /ai/keys 로 남의 키 읽기). 이제 토큰이 받아들여졌다는 응답
 * (200, 문서가 없으면 404)일 때만 통과시키고, 그 밖에는 503 auth_unavailable 로 막는다.
 */
export async function authenticate(request, cfg) {
  const auth = request.headers.get("Authorization") || "";
  const idToken = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!idToken) return { error: "login_required", status: 401 };

  let uid = "";
  let expMs = 0;
  let emailOk = false;
  try {
    const payload = JSON.parse(b64urlDecode(idToken.split(".")[1] || ""));
    uid = payload.user_id || payload.sub || "";
    expMs = (Number(payload.exp) || 0) * 1000;
    // Firebase ID token 에는 aud(프로젝트 id)가 항상 있다. 없거나 다르면 이 프로젝트의 토큰이 아니다.
    if (payload.aud !== cfg.projectId) return { error: "bad_token", status: 401 };
    // 메일 인증을 마쳤거나 구글로 로그인한 계정인가. 토큰 서명은 아래 Firestore 읽기로 확인되니 이 칸도 믿을 수 있다.
    emailOk = payload.email_verified === true || payload.firebase?.sign_in_provider === "google.com";
  } catch {
    return { error: "bad_token", status: 401 };
  }
  if (typeof uid !== "string" || !uid) return { error: "bad_token", status: 401 };

  // 같은 토큰으로 방금 확인한 결과는 잠깐 다시 쓴다 — 예전에는 대화 한 턴마다 Firestore 를 1~2번 읽어 턴마다 늦어졌다.
  // 토큰 만료 전까지, 길어야 AUTH_CACHE_MS 동안만. 관리자가 승인·AI 면담 끄기를 바꾸면 그만큼 늦게 반영된다.
  const now = Date.now();
  const hit = AUTH_CACHE.get(idToken);
  if (hit && hit.until > now) return hit.result;

  const base = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/(default)/documents`;
  const headers = { Authorization: `Bearer ${idToken}` };
  let res;
  try {
    res = await fetch(`${base}/users/${encodeURIComponent(uid)}`, { headers });
  } catch {
    return UNAVAILABLE;
  }
  if (res.status === 401 || res.status === 403) return { error: "bad_token", status: 401 };
  // 200(문서 있음)·404(아직 문서가 없는 새 계정)만 토큰이 받아들여졌다는 뜻이다. 나머지는 판정 불가 — 막는다.
  if (!res.ok && res.status !== 404) return UNAVAILABLE;

  let approved = false;
  // 관리자가 계정 목록에서 "AI 면담 끄기"를 한 계정(aiInterview === false). 사이트는 면담 탭을 숨기기만 하므로
  // 여기서도 막아야 한다 — 예전에는 끈 계정도 개발자 도구로 /ai/start 를 불러 무료 한도를 쓸 수 있었다(2026-11-30 점검).
  let aiOff = false;
  let legacy = false;
  if (res.ok) {
    let fields;
    try {
      const docJson = await res.json();
      fields = docJson?.fields;
      // 메일 인증 요구 전에 만든 계정(users 문서 생성 시각, 서버가 정하는 값)은 그대로 둔다(2026-12-11 사용자 결정).
      legacy = typeof docJson?.createTime === "string" && Date.parse(docJson.createTime) < EMAIL_VERIFY_FROM;
    } catch {
      return UNAVAILABLE;
    }
    approved = fields?.approved?.booleanValue === true;
    aiOff = fields?.aiInterview?.booleanValue === false;
  }
  if (uid !== cfg.ownerUid && !approved) {
    let required;
    try {
      const conf = await fetch(`${base}/config/app`, { headers });
      if (conf.ok) required = (await conf.json())?.fields?.requireApproval?.booleanValue === true;
      else if (conf.status === 404) required = false; // 설정 문서가 없으면 승인제가 꺼진 것
      else return UNAVAILABLE; // 승인제 여부를 모르면 통과시키지 않는다
    } catch {
      return UNAVAILABLE;
    }
    if (required) return { error: "not_approved", status: 403 };
  }
  // verified — AI 면담을 열어 줄 계정: 관리자, 관리자가 승인한 계정(approved), 메일 인증·구글 로그인 계정.
  // 승인제가 꺼진 채 이메일 가입이 열려 있어 가짜 메일 계정을 끝없이 만들어 계정당 AI 한도를 우회할 수 있었다(2026-12-11 적대적 검증 3차, 사용자 결정).
  const result = { uid, aiOff: aiOff && uid !== cfg.ownerUid, verified: uid === cfg.ownerUid || approved || emailOk || legacy };
  const until = Math.min(now + AUTH_CACHE_MS, expMs || now);
  if (until > now) {
    if (AUTH_CACHE.size >= AUTH_CACHE_MAX) {
      for (const [k, v] of AUTH_CACHE) if (v.until <= now) AUTH_CACHE.delete(k);
      if (AUTH_CACHE.size >= AUTH_CACHE_MAX) AUTH_CACHE.delete(AUTH_CACHE.keys().next().value);
    }
    AUTH_CACHE.set(idToken, { result, until });
  }
  return result;
}

// 이 시각(2026-12-12 00:00 KST) 뒤에 만든 이메일 가입 계정부터 메일 인증을 받는다. 그 전 계정은 인증 없이 그대로 쓴다.
export const EMAIL_VERIFY_FROM = Date.parse("2026-12-11T15:00:00Z");

const UNAVAILABLE = Object.freeze({ error: "auth_unavailable", status: 503 });

// 로그인 확인 결과 기억(isolate 메모리). 성공한 결과만 둔다.
const AUTH_CACHE = new Map();
const AUTH_CACHE_MS = 2 * 60 * 1000;
const AUTH_CACHE_MAX = 500;

export function _authCacheReset() {
  AUTH_CACHE.clear();
}

function b64urlDecode(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}
