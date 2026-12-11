// 速率限制（Stage 5）：按客户端 + 分组做固定窗口计数，超限返回 429。
// 单进程内存实现；多实例部署需替换为共享存储。
export class RateLimiter {
  constructor({ now = () => Date.now(), windowMs = 60_000, limits = {} } = {}) {
    this.now = now;
    this.windowMs = windowMs;
    this.limits = { login: 10, write: 120, ...limits };
    this.buckets = new Map();
  }

  _bucket(key, group) {
    const now = this.now();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      const fresh = { count: 0, resetAt: now + this.windowMs, group };
      this.buckets.set(key, fresh);
      return fresh;
    }
    return bucket;
  }

  check(key, group) {
    const limit = this.limits[group];
    if (!Number.isFinite(limit)) return { allowed: true };
    const bucket = this._bucket(key, group);
    if (bucket.count >= limit) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - this.now()) / 1000)) };
    }
    bucket.count += 1;
    return { allowed: true, remaining: limit - bucket.count };
  }

  // 供测试与运维清理过期桶
  purge() {
    const now = this.now();
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}
