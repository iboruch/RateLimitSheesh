'use strict';

const DEFAULT_LIMIT = 60;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MESSAGE = 'Too many requests, please try again later.';

class MemoryStore {
  constructor({ cleanupIntervalMs = 60_000, now = Date.now } = {}) {
    this.buckets = new Map();
    this.now = now;

    if (cleanupIntervalMs > 0) {
      this.cleanupTimer = setInterval(() => this.cleanup(), cleanupIntervalMs);
      if (typeof this.cleanupTimer.unref === 'function') {
        this.cleanupTimer.unref();
      }
    }
  }

  async get(key) {
    return this.buckets.get(key);
  }

  async set(key, bucket) {
    this.buckets.set(key, bucket);
  }

  async delete(key) {
    this.buckets.delete(key);
  }

  cleanup() {
    const now = this.now();

    for (const [key, bucket] of this.buckets.entries()) {
      if (bucket.expiresAt <= now) {
        this.buckets.delete(key);
      }
    }
  }

  close() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
  }
}

function createRateLimiter(options = {}) {
  const limit = positiveNumber(options.limit, DEFAULT_LIMIT, 'limit');
  const windowMs = positiveNumber(options.windowMs, DEFAULT_WINDOW_MS, 'windowMs');
  const store = options.store || new MemoryStore();
  const keyGenerator = options.keyGenerator || defaultKeyGenerator;
  const skip = options.skip || (() => false);
  const onLimit = options.onLimit;
  const now = options.now || Date.now;

  async function check(input = {}) {
    if (await skip(input)) {
      return {
        allowed: true,
        skipped: true,
        limit,
        remaining: limit,
        resetAt: new Date(now() + windowMs),
        retryAfterMs: 0
      };
    }

    const cost = positiveNumber(input.cost, 1, 'cost');
    const key = await keyGenerator(input);
    const checkedAt = now();
    const refillPerMs = limit / windowMs;
    const existing = await store.get(key);
    const bucket = normalizeBucket(existing, limit, checkedAt, windowMs);
    const elapsedMs = Math.max(0, checkedAt - bucket.updatedAt);
    const tokens = Math.min(limit, bucket.tokens + elapsedMs * refillPerMs);
    const allowed = tokens >= cost;
    const nextTokens = allowed ? tokens - cost : tokens;
    const retryAfterMs = allowed ? 0 : Math.ceil((cost - tokens) / refillPerMs);
    const resetAtMs = checkedAt + Math.ceil((limit - nextTokens) / refillPerMs);

    await store.set(key, {
      tokens: nextTokens,
      updatedAt: checkedAt,
      expiresAt: checkedAt + windowMs + Math.ceil(windowMs * 0.1)
    });

    const result = {
      allowed,
      key,
      limit,
      remaining: Math.max(0, Math.floor(nextTokens)),
      resetAt: new Date(resetAtMs),
      retryAfterMs
    };

    if (!allowed && onLimit) {
      await onLimit(input, result);
    }

    return result;
  }

  return {
    check,
    middleware: (middlewareOptions = {}) => expressRateLimit({
      ...options,
      ...middlewareOptions,
      store,
      keyGenerator,
      skip,
      now
    })
  };
}

function expressRateLimit(options = {}) {
  const limiter = options.check ? options : createRateLimiter(options);
  const statusCode = options.statusCode || 429;
  const message = options.message || DEFAULT_MESSAGE;
  const headers = options.headers !== false;

  return async function rateLimitMiddleware(req, res, next) {
    try {
      const result = await limiter.check({ req, res });

      if (headers) {
        setRateLimitHeaders(res, result);
      }

      if (result.allowed) {
        next();
        return;
      }

      if (typeof options.handler === 'function') {
        options.handler(req, res, next, result);
        return;
      }

      res.statusCode = statusCode;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({
        error: message,
        retryAfterMs: result.retryAfterMs
      }));
    } catch (error) {
      next(error);
    }
  };
}

function setRateLimitHeaders(res, result) {
  res.setHeader('X-RateLimit-Limit', String(result.limit));
  res.setHeader('X-RateLimit-Remaining', String(result.remaining));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAt.getTime() / 1000)));

  if (!result.allowed) {
    res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
  }
}

function defaultKeyGenerator(input = {}) {
  const req = input.req;

  if (!req) {
    return input.key || 'global';
  }

  return req.ip ||
    req.socket?.remoteAddress ||
    req.connection?.remoteAddress ||
    req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() ||
    'unknown';
}

function normalizeBucket(bucket, limit, checkedAt, windowMs) {
  if (!bucket || bucket.expiresAt <= checkedAt) {
    return {
      tokens: limit,
      updatedAt: checkedAt,
      expiresAt: checkedAt + windowMs
    };
  }

  return bucket;
}

function positiveNumber(value, fallback, name) {
  const number = value === undefined ? fallback : Number(value);

  if (!Number.isFinite(number) || number <= 0) {
    throw new TypeError(`${name} must be a positive number`);
  }

  return number;
}

module.exports = {
  MemoryStore,
  createRateLimiter,
  expressRateLimit
};
