'use strict';

const { createClient } = require('redis');
const { createRateLimiter, RedisStore } = require('../src');

async function main() {
  const redis = createClient({
    url: process.env.REDIS_URL || 'redis://localhost:6379'
  });

  await redis.connect();

  const limiter = createRateLimiter({
    limit: 100,
    windowMs: 60_000,
    store: new RedisStore({ client: redis })
  });

  const result = await limiter.check({ key: 'api-key:demo' });

  console.log({
    allowed: result.allowed,
    remaining: result.remaining,
    retryAfterMs: result.retryAfterMs
  });

  await redis.quit();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
