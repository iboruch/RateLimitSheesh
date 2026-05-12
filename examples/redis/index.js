'use strict';

const express = require('express');
const { createClient } = require('redis');
const { RedisStore, expressRateLimit } = require('../../src');

async function main() {
  const redis = createClient({
    url: process.env.REDIS_URL || 'redis://localhost:6379'
  });

  redis.on('error', (error) => {
    console.error('Redis error:', error);
  });

  await redis.connect();

  const app = express();

  app.use(expressRateLimit({
    limit: 100,
    windowMs: 15 * 60 * 1000,
    store: new RedisStore({ client: redis }),
    keyGenerator: ({ req }) => req.ip
  }));

  app.get('/', (req, res) => {
    res.json({ ok: true });
  });

  app.listen(3000, () => {
    console.log('Redis-backed Express example listening on http://localhost:3000');
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
