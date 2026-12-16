// Real local Redis, with isolated one-time keys; no provider calls.
require('ts-node/register/transpile-only');
require('dotenv').config({ path: '.env.dev' });
const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const { RedisService } = require('../../src/redis/redis.service');
const { MetaAdsStateService } = require('../../src/meta-ads/auth/state.service');

let redis;
const keys = [];
async function run() {
  const url = process.env.REDIS_URL || 'redis://localhost:6379';
  assert.ok(['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname), 'Local Redis only');
  redis = new RedisService(new ConfigService({ REDIS_URL: url }));
  const states = new MetaAdsStateService(redis);
  const payload = { userId: '9007199254740993', workspaceId: '9007199254740994' };
  const state = await states.create(payload);
  const key = `meta-ads:oauth-state:${state}`;
  keys.push(key);
  assert.match(state, /^[A-Za-z0-9_-]{43}$/);
  const ttl = await redis.client.ttl(key);
  assert.ok(ttl > 590 && ttl <= 600);
  const consumed = await Promise.allSettled(Array.from({ length: 12 }, () => states.consume(state)));
  assert.equal(consumed.filter(result => result.status === 'fulfilled').length, 1);
  assert.deepEqual(consumed.find(result => result.status === 'fulfilled').value, payload);
  assert.ok(consumed.filter(result => result.status === 'rejected').every(result => result.reason.getStatus() === 401));
  assert.equal(await redis.client.exists(key), 0);
  const expired = await states.create(payload);
  const expiredKey = `meta-ads:oauth-state:${expired}`;
  keys.push(expiredKey);
  await redis.client.expire(expiredKey, 0);
  await assert.rejects(states.consume(expired), error => error.getStatus() === 401);
  console.log('PASS Meta OAuth state: 10-minute TTL, 12-way atomic single-use, replay and expiry rejection');
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (!redis) return;
  if (redis.client.status === 'ready' && keys.length) await redis.client.del(...keys);
  await redis.onApplicationShutdown();
});
