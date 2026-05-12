'use strict';

const http = require('node:http');
const { createRateLimiter } = require('../../src');

const limiter = createRateLimiter({
  limit: 20,
  windowMs: 60_000,
  keyGenerator: ({ req }) => req.socket.remoteAddress || 'unknown'
});

const server = http.createServer(async (req, res) => {
  try {
    const result = await limiter.check({ req });

    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAt.getTime() / 1000)));

    if (!result.allowed) {
      res.statusCode = 429;
      res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
      res.end('Too many requests\n');
      return;
    }

    res.end('OK\n');
  } catch (error) {
    res.statusCode = 500;
    res.end(`${error.message}\n`);
  }
});

server.listen(3000, () => {
  console.log('Plain Node example listening on http://localhost:3000');
});
