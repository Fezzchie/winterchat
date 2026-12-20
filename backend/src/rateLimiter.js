export class TokenBucketRateLimiter {
  constructor({ capacity, refillIntervalMs, now = Date.now }) {
    if (!Number.isInteger(capacity) || capacity < 1
      || !Number.isInteger(refillIntervalMs) || refillIntervalMs < 1) {
      throw new TypeError('capacity and refillIntervalMs must be positive integers');
    }
    this.capacity = capacity;
    this.refillIntervalMs = refillIntervalMs;
    this.now = now;
    this.buckets = new Map();
  }

  consume(key) {
    const time = this.now();
    const bucket = this.buckets.get(key) ?? { tokens: this.capacity, updatedAt: time };
    const replenished = Math.floor((time - bucket.updatedAt) / this.refillIntervalMs);
    bucket.tokens = Math.min(this.capacity, bucket.tokens + replenished);
    if (replenished > 0) bucket.updatedAt += replenished * this.refillIntervalMs;
    if (bucket.tokens < 1) {
      this.buckets.set(key, bucket);
      return false;
    }
    bucket.tokens -= 1;
    this.buckets.set(key, bucket);
    if (this.buckets.size > 10000) this.prune(time);
    return true;
  }

  prune(now = this.now()) {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.updatedAt > this.refillIntervalMs * this.capacity * 2) {
        this.buckets.delete(key);
      }
    }
    if (this.buckets.size > 10000) {
      const excess = this.buckets.size - 10000;
      for (const key of this.buckets.keys()) {
        this.buckets.delete(key);
        if (this.buckets.size <= 10000 || excess <= 0) break;
      }
    }
  }
}
