// ESM consumers import the package by name; this fails if package.json "exports" only offers "require".
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRateLimiter, RedisStore, MemoryStore, expressRateLimit } from 'portable-rate-limit';

test('package can be imported from an ES module', async () => {
  assert.equal(typeof createRateLimiter, 'function');
  assert.equal(typeof RedisStore, 'function');
  assert.equal(typeof MemoryStore, 'function');
  assert.equal(typeof expressRateLimit, 'function');
  const result = await createRateLimiter({ limit: 1, windowMs: 1_000 }).check({ key: 'esm' });
  assert.equal(result.allowed, true);
});
