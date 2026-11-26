'use strict';

// Runs against a real Redis when REDIS_URL is set (CI starts one); skipped otherwise.
const assert = require('node:assert/strict');
const test = require('node:test');
const { createRateLimiter, RedisStore } = require('../src');

const url = process.env.REDIS_URL;

async function clients() {
  const { createClient } = require('redis');
  const IORedis = require('ioredis');
  const nodeRedis = createClient({ url });
  await nodeRedis.connect();
  const ioredis = new IORedis(url);
  return {
    list: [['node-redis', nodeRedis], ['ioredis', ioredis]],
    async close() {
      await nodeRedis.quit();
      ioredis.disconnect();
    }
  };
}

test('RedisStore against a real Redis with node-redis and ioredis', { skip: !url && 'REDIS_URL not set' }, async (t) => {
  const c = await clients();
  try {
    for (const [name, client] of c.list) {
      await t.test(`${name}: limits, then stays atomic under concurrency`, async () => {
        const prefix = `prl-test:${name}:${Date.now()}:`;
        const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, store: new RedisStore({ client, prefix }) });
        const sequential = [];
        for (let i = 0; i < 3; i++) sequential.push((await limiter.check({ key: 'seq' })).allowed);
        assert.deepEqual(sequential, [true, true, false]);

        const burst = createRateLimiter({ limit: 10, windowMs: 60_000, store: new RedisStore({ client, prefix }) });
        const results = await Promise.all(Array.from({ length: 50 }, () => burst.check({ key: 'burst' })));
        assert.equal(results.filter((r) => r.allowed).length, 10);
      });

      await t.test(`${name}: set and get round-trip with TTL`, async () => {
        const store = new RedisStore({ client, prefix: `prl-test:${name}:rt:${Date.now()}:` });
        const bucket = { tokens: 3, updatedAt: Date.now(), expiresAt: Date.now() + 5_000 };
        await store.set('k', bucket);
        assert.deepEqual(await store.get('k'), bucket);
      });
    }
  } finally {
    await c.close();
  }
});
