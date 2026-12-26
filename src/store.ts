import { Redis } from "ioredis";

/** The small slice of storage the gateway needs. Redis in production, memory in tests and local use. */
export interface Store {
  /** Increment a counter that expires after ttlSeconds (set on first increment). Returns the new value. */
  incrWindow(key: string, ttlSeconds: number): Promise<number>;
  /** Add `by` to a field of a hash. Returns the new field value. */
  hincr(key: string, field: string, by: number, ttlSeconds?: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, number>>;
  /** Push to the front of a capped list. */
  pushLog(key: string, value: string, max: number): Promise<void>;
  /** Newest first. */
  tailLog(key: string, n: number): Promise<string[]>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export class MemoryStore implements Store {
  private counters = new Map<string, { value: number; expiresAt: number }>();
  private hashes = new Map<string, Map<string, number>>();
  private logs = new Map<string, string[]>();

  constructor(private now: () => number = Date.now) {}

  async incrWindow(key: string, ttlSeconds: number) {
    const hit = this.counters.get(key);
    if (hit && hit.expiresAt > this.now()) {
      hit.value += 1;
      return hit.value;
    }
    this.counters.set(key, { value: 1, expiresAt: this.now() + ttlSeconds * 1000 });
    return 1;
  }

  async hincr(key: string, field: string, by: number) {
    const h = this.hashes.get(key) ?? new Map<string, number>();
    const next = (h.get(field) ?? 0) + by;
    h.set(field, next);
    this.hashes.set(key, h);
    return next;
  }

  async hgetall(key: string) {
    return Object.fromEntries(this.hashes.get(key) ?? []);
  }

  async pushLog(key: string, value: string, max: number) {
    const list = this.logs.get(key) ?? [];
    list.unshift(value);
    if (list.length > max) list.length = max;
    this.logs.set(key, list);
  }

  async tailLog(key: string, n: number) {
    return (this.logs.get(key) ?? []).slice(0, n);
  }

  async ping() {
    return true;
  }

  async close() {}
}

export class RedisStore implements Store {
  private redis: Redis;

  constructor(url: string, private prefix = "gw:") {
    this.redis = new Redis(url, { maxRetriesPerRequest: 2, enableOfflineQueue: false });
    this.redis.on("error", () => {
      /* surfaced per call; fail closed in the guard */
    });
  }

  private k(key: string) {
    return this.prefix + key;
  }

  async incrWindow(key: string, ttlSeconds: number) {
    const k = this.k(key);
    const n = await this.redis.incr(k);
    if (n === 1) await this.redis.expire(k, ttlSeconds);
    return n;
  }

  async hincr(key: string, field: string, by: number, ttlSeconds?: number) {
    const k = this.k(key);
    const n = await this.redis.hincrby(k, field, by);
    if (ttlSeconds) await this.redis.expire(k, ttlSeconds);
    return n;
  }

  async hgetall(key: string) {
    const raw = await this.redis.hgetall(this.k(key));
    return Object.fromEntries(Object.entries(raw).map(([f, v]) => [f, Number(v)]));
  }

  async pushLog(key: string, value: string, max: number) {
    const k = this.k(key);
    await this.redis.multi().lpush(k, value).ltrim(k, 0, max - 1).exec();
  }

  async tailLog(key: string, n: number) {
    return this.redis.lrange(this.k(key), 0, n - 1);
  }

  async ping() {
    try {
      return (await this.redis.ping()) === "PONG";
    } catch {
      return false;
    }
  }

  async close() {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}
