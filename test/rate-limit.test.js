'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createRateLimiter, expressRateLimit, MemoryStore, RedisStore } = require('../src');

test('allows requests until the bucket is empty', async () => {
  let time = 0;
  const limiter = createRateLimiter({
    limit: 2,
    windowMs: 1_000,
    now: () => time,
    store: new MemoryStore({ cleanupIntervalMs: 0, now: () => time })
  });

  assert.equal((await limiter.check({ key: 'user-1' })).allowed, true);
  assert.equal((await limiter.check({ key: 'user-1' })).allowed, true);

  const blocked = await limiter.check({ key: 'user-1' });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterMs, 500);
});

test('refills tokens over time', async () => {
  let time = 0;
  const limiter = createRateLimiter({
    limit: 2,
    windowMs: 1_000,
    now: () => time,
    store: new MemoryStore({ cleanupIntervalMs: 0, now: () => time })
  });

  await limiter.check({ key: 'user-1' });
  await limiter.check({ key: 'user-1' });

  time = 500;
  assert.equal((await limiter.check({ key: 'user-1' })).allowed, true);
});

test('keeps independent buckets per key', async () => {
  const limiter = createRateLimiter({ limit: 1, windowMs: 1_000 });

  assert.equal((await limiter.check({ key: 'a' })).allowed, true);
  assert.equal((await limiter.check({ key: 'a' })).allowed, false);
  assert.equal((await limiter.check({ key: 'b' })).allowed, true);
});

test('can skip selected inputs', async () => {
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 1_000,
    skip: ({ key }) => key === 'admin'
  });

  assert.equal((await limiter.check({ key: 'admin' })).skipped, true);
  assert.equal((await limiter.check({ key: 'admin' })).allowed, true);
});

test('charges custom request costs', async () => {
  const limiter = createRateLimiter({
    limit: 5,
    windowMs: 1_000,
    store: new MemoryStore({ cleanupIntervalMs: 0 })
  });

  const first = await limiter.check({ key: 'bulk', cost: 3 });
  const second = await limiter.check({ key: 'bulk', cost: 3 });

  assert.equal(first.allowed, true);
  assert.equal(first.remaining, 2);
  assert.equal(second.allowed, false);
});

test('calls onLimit when a request is blocked', async () => {
  let calls = 0;
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 1_000,
    onLimit(input, result) {
      calls += 1;
      assert.equal(input.key, 'user-1');
      assert.equal(result.allowed, false);
    }
  });

  await limiter.check({ key: 'user-1' });
  await limiter.check({ key: 'user-1' });

  assert.equal(calls, 1);
});

test('uses an atomic consume method when the store provides one', async () => {
  const calls = [];
  const store = {
    async get() {
      throw new Error('get should not be called');
    },
    async set() {
      throw new Error('set should not be called');
    },
    async consume(key, options) {
      calls.push({ key, options });
      return {
        allowed: true,
        tokens: 4,
        remaining: 4,
        resetAt: new Date(options.now + 100),
        retryAfterMs: 0
      };
    }
  };
  const limiter = createRateLimiter({
    limit: 5,
    windowMs: 1_000,
    now: () => 10,
    store
  });

  const result = await limiter.check({ key: 'shared' });

  assert.equal(result.allowed, true);
  assert.equal(result.key, 'shared');
  assert.deepEqual(calls, [{
    key: 'shared',
    options: {
      cost: 1,
      limit: 5,
      windowMs: 1_000,
      now: 10
    }
  }]);
});

test('sets middleware headers and blocks over-limit requests', async () => {
  const middleware = expressRateLimit({
    limit: 1,
    windowMs: 1_000,
    keyGenerator: () => 'ip:127.0.0.1'
  });
  const req = {};
  const first = createResponse();
  const second = createResponse();
  let nextCalls = 0;

  await middleware(req, first, () => {
    nextCalls += 1;
  });
  await middleware(req, second, (error) => {
    if (error) {
      throw error;
    }
  });

  assert.equal(nextCalls, 1);
  assert.equal(first.headers['x-ratelimit-limit'], '1');
  assert.equal(first.headers['x-ratelimit-remaining'], '0');
  assert.equal(second.statusCode, 429);
  assert.equal(second.headers['retry-after'], '1');
  assert.match(second.body, /Too many requests/);
});

test('RedisStore consumes buckets through an atomic eval call', async () => {
  const calls = [];
  const client = {
    async get() {
      return null;
    },
    async set() {},
    async del() {},
    async eval(script, options) {
      calls.push({ script, options });
      return [1, '2', '0', '600', '1100'];
    }
  };
  const store = new RedisStore({ client, prefix: 'rl:' });

  const result = await store.consume('user-1', {
    cost: 1,
    limit: 3,
    windowMs: 1_000,
    now: 100
  });

  assert.equal(result.allowed, true);
  assert.equal(result.remaining, 2);
  assert.equal(result.resetAt.getTime(), 600);
  assert.equal(calls.length, 1);
  assert.match(calls[0].script, /redis\.call\('SET'/);
  assert.deepEqual(calls[0].options, {
    keys: ['rl:user-1'],
    arguments: ['100', '3', '1000', '1', '1100']
  });
});

test('RedisStore supports ioredis-style eval arguments', async () => {
  const calls = [];
  const client = {
    async get() {
      return null;
    },
    async set() {},
    async del() {},
    async eval(script, optionsOrNumKeys, ...args) {
      calls.push([script, optionsOrNumKeys, ...args]);

      if (typeof optionsOrNumKeys === 'object') {
        throw new TypeError('Invalid argument type');
      }

      return [0, '0', '500', '1000', '1100'];
    }
  };
  const store = new RedisStore({ client });

  const result = await store.consume('limited', {
    cost: 1,
    limit: 2,
    windowMs: 1_000,
    now: 100
  });

  assert.equal(result.allowed, false);
  assert.equal(result.retryAfterMs, 500);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1], 1);
  assert.equal(calls[1][2], 'portable-rate-limit:limited');
});

function createResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(chunk) {
      this.body += chunk || '';
    }
  };
}
