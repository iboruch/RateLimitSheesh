'use strict';

const DEFAULT_LIMIT = 60;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MESSAGE = 'Too many requests, please try again later.';
const REDIS_STORE_PREFIX = 'portable-rate-limit:';

const REDIS_CONSUME_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local windowMs = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local ttlMs = tonumber(ARGV[5])

local tokens = limit
local updatedAt = now
local raw = redis.call('GET', key)

if raw then
  local ok, bucket = pcall(cjson.decode, raw)

  if ok and bucket and tonumber(bucket.expiresAt) and tonumber(bucket.expiresAt) > now then
    tokens = tonumber(bucket.tokens) or limit
    updatedAt = tonumber(bucket.updatedAt) or now
  end
end

local refillPerMs = limit / windowMs
local elapsedMs = math.max(0, now - updatedAt)
tokens = math.min(limit, tokens + elapsedMs * refillPerMs)

local allowed = tokens >= cost
local retryAfterMs = 0

if allowed then
  tokens = tokens - cost
else
  retryAfterMs = math.ceil((cost - tokens) / refillPerMs)
end

local resetAt = now + math.ceil((limit - tokens) / refillPerMs)
local expiresAt = now + ttlMs

redis.call('SET', key, cjson.encode({
  tokens = tokens,
  updatedAt = now,
  expiresAt = expiresAt
}), 'PX', ttlMs)

return {
  allowed and 1 or 0,
  tostring(tokens),
  tostring(retryAfterMs),
  tostring(resetAt),
  tostring(expiresAt)
}
`;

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

  async consume(key, { cost, limit, windowMs, now }) {
    const bucket = consumeBucket(this.buckets.get(key), { cost, limit, windowMs, now });

    this.buckets.set(key, bucket.bucket);
    return bucket.result;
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

class RedisStore {
  constructor({ client, prefix = REDIS_STORE_PREFIX, now = Date.now } = {}) {
    if (!client) {
      throw new TypeError('RedisStore requires a Redis client');
    }

    this.client = client;
    this.prefix = prefix;
    this.now = now;
  }

  async get(key) {
    const raw = await this.client.get(this.redisKey(key));

    if (!raw) {
      return undefined;
    }

    return JSON.parse(raw);
  }

  async set(key, bucket) {
    const ttlMs = Math.max(1, bucket.expiresAt - this.now());
    await this.callSet(this.redisKey(key), JSON.stringify(bucket), ttlMs);
  }

  async delete(key) {
    await this.client.del(this.redisKey(key));
  }

  async consume(key, { cost, limit, windowMs, now }) {
    const ttlMs = windowMs + Math.ceil(windowMs * 0.1);
    const response = await this.callEval(REDIS_CONSUME_SCRIPT, [this.redisKey(key)], [
      String(now),
      String(limit),
      String(windowMs),
      String(cost),
      String(ttlMs)
    ]);

    const [allowed, tokens, retryAfterMs, resetAtMs, expiresAt] = response;

    return {
      allowed: Number(allowed) === 1,
      tokens: Number(tokens),
      remaining: Math.max(0, Math.floor(Number(tokens))),
      retryAfterMs: Number(retryAfterMs),
      resetAt: new Date(Number(resetAtMs)),
      bucket: {
        tokens: Number(tokens),
        updatedAt: now,
        expiresAt: Number(expiresAt)
      }
    };
  }

  redisKey(key) {
    return `${this.prefix}${key}`;
  }

  async callSet(key, value, ttlMs) {
    if (isPositionalClient(this.client)) {
      await this.client.set(key, value, 'PX', ttlMs);
      return;
    }

    try {
      await this.client.set(key, value, { PX: ttlMs });
    } catch (error) {
      if (!isUnsupportedCommandShape(error)) {
        throw error;
      }

      await this.client.set(key, value, 'PX', ttlMs);
    }
  }

  async callEval(script, keys, args) {
    if (isPositionalClient(this.client)) {
      return this.client.eval(script, keys.length, ...keys, ...args);
    }

    try {
      return await this.client.eval(script, { keys, arguments: args });
    } catch (error) {
      if (!isUnsupportedCommandShape(error)) {
        throw error;
      }

      return this.client.eval(script, keys.length, ...keys, ...args);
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

    if (cost > limit) {
      // Such a request can never be allowed; a 429 with a Retry-After would send the client into an endless retry loop.
      throw new RangeError(`cost (${cost}) exceeds limit (${limit}); this request could never be allowed`);
    }
    const key = await keyGenerator(input);
    const checkedAt = now();

    const consumed = typeof store.consume === 'function'
      ? await store.consume(key, { cost, limit, windowMs, now: checkedAt })
      : await consumeWithStore(store, key, { cost, limit, windowMs, now: checkedAt });

    const result = {
      ...consumed,
      key,
      limit,
      remaining: consumed.remaining
    };

    if (!result.allowed && onLimit) {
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

async function consumeWithStore(store, key, options) {
  const existing = await store.get(key);
  const consumed = consumeBucket(existing, options);

  await store.set(key, consumed.bucket);
  return consumed.result;
}

function consumeBucket(existing, { cost, limit, windowMs, now }) {
  const refillPerMs = limit / windowMs;
  const bucket = normalizeBucket(existing, limit, now, windowMs);
  const elapsedMs = Math.max(0, now - bucket.updatedAt);
  const tokens = Math.min(limit, bucket.tokens + elapsedMs * refillPerMs);
  const allowed = tokens >= cost;
  const nextTokens = allowed ? tokens - cost : tokens;
  const retryAfterMs = allowed ? 0 : Math.ceil((cost - tokens) / refillPerMs);
  const resetAtMs = now + Math.ceil((limit - nextTokens) / refillPerMs);
  const nextBucket = {
    tokens: nextTokens,
    updatedAt: now,
    expiresAt: now + windowMs + Math.ceil(windowMs * 0.1)
  };

  return {
    bucket: nextBucket,
    result: {
      allowed,
      tokens: nextTokens,
      remaining: Math.max(0, Math.floor(nextTokens)),
      resetAt: new Date(resetAtMs),
      retryAfterMs,
      bucket: nextBucket
    }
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

/**
 * ioredis (and clients modelled on it) take positional arguments: eval(script, numKeys, ...keys, ...args)
 * and set(key, value, 'PX', ttl). node-redis v4+ takes option objects. Passing an options object to ioredis
 * does not throw a TypeError; Redis itself rejects it ("ERR value is not an integer"), so detect up front.
 */
function isPositionalClient(client) {
  return typeof client.defineCommand === 'function' ||
    (typeof client.evalsha === 'function' && typeof client.isOpen === 'undefined' && typeof client.sendCommand !== 'function');
}

function isUnsupportedCommandShape(error) {
  return error instanceof TypeError ||
    error?.message?.includes('Invalid argument') ||
    error?.message?.includes('ERR wrong number of arguments') ||
    error?.message?.includes('ERR value is not an integer') ||
    error?.message?.includes('ERR syntax error');
}

module.exports = {
  MemoryStore,
  RedisStore,
  createRateLimiter,
  expressRateLimit
};
