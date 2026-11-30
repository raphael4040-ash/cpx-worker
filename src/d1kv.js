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
 * 옮기기: 예전 KV 에 남은 값(계정별 저장 키·사용자 한도·일별 요약 등)은 관리자가 /interview/ai/migrate 를 한 번 불러
 * 복사한다(migrateFromKV). 복사가 끝났다는 표시(MIGRATED_KEY)가 생기기 전에는, D1 에 없는 키를 예전 KV 에서 읽어 온다 —
 * 배포와 복사 사이에 저장된 키가 안 보이는 일이 없게.
 *
 * 런타임 의존이 없어서 test/d1kv.test.mjs 가 가짜 D1 로 그대로 검증한다.
 */

export const MIGRATED_KEY = "__d1:migrated";
const SCHEMA = "CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)";
const MAX_CHAR = "\u{10FFFF}"; // 접두사 범위의 위쪽 끝 — 어떤 키 글자보다 크다

const nowSec = () => Math.floor(Date.now() / 1000);

export class D1KV {
  /**
   * @param db     D1 바인딩
   * @param legacy 옮기기 전 값을 읽어 올 예전 KV (없어도 된다)
   */
  constructor(db, legacy = null) {
    this.db = db;
    this.legacy = legacy;
    this._ready = null;
    this._migrated = false;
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

  /** 옮기기가 끝났는지 — 끝났으면 예전 KV 를 더 보지 않는다. 한 번 확인되면 isolate 가 기억한다. */
  async _done() {
    if (this._migrated || !this.legacy) return true;
    if ((await this._row(MIGRATED_KEY)) != null) this._migrated = true;
    return this._migrated;
  }

  async get(key, opts) {
    const type = typeof opts === "string" ? opts : opts?.type;
    let value = await this._row(key);
    if (value == null && !(await this._done())) {
      try {
        value = await this.legacy.get(key);
      } catch {
        value = null;
      }
    }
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

  async delete(key) {
    await this.ready();
    await this.db.prepare("DELETE FROM kv WHERE key = ?").bind(key).run();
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

/**
 * 예전 KV 의 모든 키를 D1 으로 복사한다. 이미 D1 에 있는 키는 덮지 않는다(배포 뒤 새로 쓴 값이 이긴다).
 * KV 읽기만 하므로 KV 쓰기 한도와 무관하다. 끝나면 MIGRATED_KEY 를 남긴다.
 */
export async function migrateFromKV(store, kv) {
  await store.ready();
  let copied = 0;
  let seen = 0;
  let cursor;
  const now = nowSec();
  do {
    const page = await kv.list({ cursor });
    const stmts = [];
    for (const k of page.keys) {
      seen++;
      if (k.expiration && k.expiration <= now) continue;
      const value = await kv.get(k.name);
      if (value == null) continue;
      stmts.push(
        store.db
          .prepare("INSERT INTO kv (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING")
          .bind(k.name, value, k.expiration || null)
      );
    }
    for (let i = 0; i < stmts.length; i += 50) {
      const res = await store.db.batch(stmts.slice(i, i + 50));
      for (const r of res || []) copied += r?.meta?.changes ?? 0;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  await store.put(MIGRATED_KEY, new Date().toISOString());
  store._migrated = true;
  return { seen, copied };
}

/** 면담 코드가 쓸 저장소. D1 바인딩(DB)이 있으면 D1, 없으면 예전 KV. isolate 마다 하나를 재사용한다. */
let cached = null;
export function storeFor(env) {
  if (!env.DB) return env.RATE_LIMIT_KV || null;
  if (!cached || cached.db !== env.DB) cached = new D1KV(env.DB, env.RATE_LIMIT_KV || null);
  return cached;
}
