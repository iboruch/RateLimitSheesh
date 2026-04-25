'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createRateLimiter, MemoryStore } = require('../src');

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
