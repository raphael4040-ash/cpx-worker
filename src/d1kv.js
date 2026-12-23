/**
 * D1 위의 KV 흉내 — 면담 세션·카운터·사용량을 Workers KV 대신 D1(SQLite)에 둔다.
 *
 * 왜: 무료 KV 는 하루 쓰기 1,000회가 한도인데 면담 한 번에 약 8회를 쓴다(kvBatch.js 로 줄인 뒤). 사이트 전체가 하루
 * 120회쯤 면담하면 한도에 닿아, 그날 남은 시간 동안 모든 면담 시작이 실패한다(2026-11-21 실제로 멈췄다). 무료 D1 은
 * 하루 쓰기 10만 행이라 여유가 100배쯤 된다.
 *
 * 어떻게: 지금 코드가 쓰는 KV 메서드(get·put·delete·list)를 그대로 흉내 내서, 면담 코드는 저장소 객체만 바꿔 끼운다.
 * 테이블 하나(kv: key·value·expires_at)이고, 만료는 읽을 때 걸러내고 매일 예약 실행에서 지운다(purgeExpired).
 *
 * 카운터는 incr 로 한 번에 더한다(SQL 하나라 동시 요청에도 빠지지 않는다). 예전 KV 는 "읽고 더해 쓰기"를 한 번에 못 해서
 * 워커 메모리에 모았다가 썼고, 워커가 내려가거나 요청이 몰리면 몫이 빠졌다(kvBatch.js 의 옛 방식).
 *
 * 옮기기(2026-11-30): 예전 KV 값 45개를 D1 으로 복사한 뒤 KV 읽기·연결을 걷어 냈다. 옮기기 코드는 git 기록(4d051d3)에 있다.
 *
 * 런타임 의존이 없어서 test/d1kv.test.mjs 가 가짜 D1 로 그대로 검증한다.
 */

const SCHEMA = "CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)";
const MAX_CHAR = "\u{10FFFF}"; // 접두사 범위의 위쪽 끝 — 어떤 키 글자보다 크다

const nowSec = () => Math.floor(Date.now() / 1000);

export class D1KV {
  /** @param db D1 바인딩 */
  constructor(db) {
    this.db = db;
    this._ready = null;
  }

  /** 테이블을 만든다(이미 있으면 그대로). isolate 마다 한 번. */
  ready() {
    if (!this._ready) {
      this._ready = this.db
        .prepare(SCHEMA)
        .run()
        .catch((e) => {
          this._ready = null;
          throw e;
        });
    }
    return this._ready;
  }

  async _row(key) {
    await this.ready();
    const row = await this.db.prepare("SELECT value, expires_at FROM kv WHERE key = ?").bind(key).first();
    if (!row) return null;
    if (row.expires_at != null && row.expires_at <= nowSec()) return null;
    return row.value;
  }

  async get(key, opts) {
    const type = typeof opts === "string" ? opts : opts?.type;
    const value = await this._row(key);
    if (value == null) return null;
    if (type === "json") {
      try {
        return JSON.parse(value);
      } catch {
        return null;
      }
    }
    return value;
  }

  async put(key, value, opts = {}) {
    await this.ready();
    let exp = null;
    if (opts.expiration) exp = Math.floor(Number(opts.expiration));
    else if (opts.expirationTtl) exp = nowSec() + Math.floor(Number(opts.expirationTtl));
    await this.db
      .prepare(
        "INSERT INTO kv (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at"
      )
      .bind(key, typeof value === "string" ? value : String(value), exp)
      .run();
  }

  /**
   * 정수 카운터를 delta 만큼 올리고 새 값을 돌려준다. 없거나 만료된 키는 0 에서 시작한다. 만료 시각은 처음 만들 때만 정한다 —
   * 하루 카운터가 올릴 때마다 뒤로 밀리지 않게.
   */
  async incr(key, delta = 1, opts = {}) {
    await this.ready();
    const now = nowSec();
    let exp = null;
    if (opts.expiration) exp = Math.floor(Number(opts.expiration));
    else if (opts.expirationTtl) exp = now + Math.floor(Number(opts.expirationTtl));
    const d = Math.trunc(Number(delta) || 0);
    const row = await this.db
      .prepare(
        "INSERT INTO kv (key, value, expires_at) VALUES (?1, CAST(CAST(?2 AS INTEGER) AS TEXT), ?3) " +
          "ON CONFLICT(key) DO UPDATE SET " +
          "value = CASE WHEN kv.expires_at IS NOT NULL AND kv.expires_at <= ?4 THEN CAST(CAST(?2 AS INTEGER) AS TEXT) " +
          "ELSE CAST(CAST(kv.value AS INTEGER) + CAST(?2 AS INTEGER) AS TEXT) END, " +
          "expires_at = CASE WHEN kv.expires_at IS NOT NULL AND kv.expires_at <= ?4 THEN ?3 ELSE kv.expires_at END " +
          "RETURNING value"
      )
      .bind(key, d, exp, now)
      .first();
    return parseInt(row?.value ?? "0", 10) || 0;
  }

  async delete(key) {
    await this.ready();
    await this.db.prepare("DELETE FROM kv WHERE key = ?").bind(key).run();
  }

  /** 접두사(from 이상 to 이하)의 키와 값을 쿼리 한 번으로 — 무료 D1 은 워커 실행 한 번에 쿼리 50개까지다. */
  async entries({ prefix = "", from = prefix, to = prefix + MAX_CHAR } = {}) {
    await this.ready();
    const { results } = await this.db
      .prepare("SELECT key, value FROM kv WHERE key >= ? AND key <= ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY key")
      .bind(from, to, nowSec())
      .all();
    return (results || []).map((r) => [r.key, r.value]);
  }

  /** KV list 와 같은 모양: {keys:[{name, expiration?}], list_complete, cursor}. cursor 는 마지막 키 이름이다. */
  async list({ prefix = "", cursor, limit = 1000 } = {}) {
    await this.ready();
    const n = Math.max(1, Math.min(1000, limit));
    const after = cursor || "";
    const { results } = await this.db
      .prepare(
        "SELECT key, expires_at FROM kv WHERE key >= ? AND key < ? AND key > ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY key LIMIT ?"
      )
      .bind(prefix, prefix + MAX_CHAR, after, nowSec(), n + 1)
      .all();
    const rows = results || [];
    const page = rows.slice(0, n);
    const keys = page.map((r) => (r.expires_at != null ? { name: r.key, expiration: r.expires_at } : { name: r.key }));
    const complete = rows.length <= n;
    return complete ? { keys, list_complete: true } : { keys, list_complete: false, cursor: page[page.length - 1].key };
  }
}

/** 만료된 행을 지운다(매일 예약 실행). 지운 행 수를 돌려준다. */
export async function purgeExpired(store) {
  await store.ready();
  const r = await store.db.prepare("DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?").bind(nowSec()).run();
  return r?.meta?.changes ?? 0;
}

/** 면담 코드가 쓸 저장소(D1 바인딩 DB). 없으면 null — 호출부가 ai_not_configured 로 답한다. isolate 마다 하나를 재사용한다. */
let cached = null;
export function storeFor(env) {
  if (!env.DB) return null;
  if (!cached || cached.db !== env.DB) cached = new D1KV(env.DB);
  return cached;
}
