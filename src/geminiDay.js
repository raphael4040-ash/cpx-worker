/**
 * Gemini 무료 하루 한도의 "하루" — 구글은 태평양 시간 자정에 초기화한다(한국 시간 오후 5시, 서머타임이면 오후 4시).
 *
 * 예전에는 우리 표시(ai:gem:dead·req·sessions)를 UTC 날짜로 나눴다. 그래서 오후에 한도가 차면 구글은 오후 5시에
 * 풀렸는데도 다음 날 오전 9시(UTC 자정)까지 Gemini 를 닫아 두었고, 밤에 차면 오전 9시에 표시만 풀렸다가 첫 면담이
 * 다시 429 를 받아 그다음 날 오전 9시까지 닫혔다(2026-12-23).
 */
const LA = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });

/** 태평양 시간 날짜 "YYYY-MM-DD". */
export function geminiDay(now = Date.now()) {
  const p = Object.fromEntries(LA.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** 다음 태평양 자정(ISO). 자정은 UTC 7시(서머타임)나 8시라, 정시마다 날짜가 바뀌는지 본다. */
export function nextGeminiResetIso(now = Date.now()) {
  const today = geminiDay(now);
  let t = Math.floor(now / 3600000) * 3600000 + 3600000;
  while (geminiDay(t) === today) t += 3600000;
  return new Date(t).toISOString();
}

/**
 * 하루 한도 429 를 받았을 때 "다 씀" 표시를 둘 시간(초). 날짜가 바뀌면 키가 달라져 저절로 풀린다.
 * 다만 구글 초기화가 자정보다 몇 분 늦으면 새 날의 표시가 하루 종일 남으므로, 초기화 뒤 한 시간 안에는 15분만 둔다.
 */
export function deadTtlSec(now = Date.now()) {
  return geminiDay(now - 3600000) !== geminiDay(now) ? 15 * 60 : 2 * 86400;
}
