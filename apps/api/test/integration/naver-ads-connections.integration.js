// Local PostgreSQL locks and encryption; NAVER is replaced with a read-only fixture.
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Not } = require('typeorm');
const { ConfigService } = require('@nestjs/config');
const ds = require('../../src/database/data-source').default;
const { User } = require('../../src/users/entities/user.entity');
const { Workspace } = require('../../src/database/entities/workspace.entity');
const { AdAccount, AdPlatformConnection } = require('../../src/database/entities/advertising.entity');
const { AdPlatform, AdAccountStatus, AdPlatformConnectionStatus, EntitlementResource } = require('../../src/database/entities/enums');
const { NaverAdsService } = require('../../src/naver-ads/naver-ads.service');
const { NaverAdsCredentialsService } = require('../../src/naver-ads/auth/credentials.service');

let user;
let workspace;
async function run() {
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(ds.options.host), 'Local PostgreSQL only');
  await ds.initialize();
  const suffix = randomUUID();
  user = await ds.getRepository(User).save({ email: `naver-lock-${suffix}@example.test` });
  workspace = await ds.getRepository(Workspace).save({ name: 'Offline NAVER fixture', slug: `naver-lock-${suffix}`, defaultCurrency: 'KRW', createdById: user.id });
  const workspaceId = workspace.id;
  const connections = ds.getRepository(AdPlatformConnection);
  const accounts = ds.getRepository(AdAccount);
  const google = await connections.save({ workspaceId, platform: AdPlatform.GOOGLE_ADS, createdById: user.id, status: AdPlatformConnectionStatus.ACTIVE, accessTokenCiphertext: 'offline-not-a-token', scopes: [] });
  await accounts.save({ workspaceId, connectionId: google.id, platform: AdPlatform.GOOGLE_ADS, externalAccountId: '1111111111', name: 'Offline Google', currency: 'KRW', timezone: 'Asia/Seoul', status: AdAccountStatus.ACTIVE });
  const entitlement = {
    check: async (id, resource, quantity, manager) => {
      assert.equal(id, workspaceId);
      assert.equal(resource, EntitlementResource.AD_ACCOUNTS);
      if (manager) assert.ok(manager.queryRunner.isTransactionActive);
      const repo = manager ?? ds.manager;
      const count = await repo.count(AdAccount, { where: { workspaceId, status: Not(AdAccountStatus.DISCONNECTED) } });
      return { projectedUsage: count + quantity };
    },
    assertCanConsume: async (...args) => {
      const result = await entitlement.check(...args);
      if (result.projectedUsage > 2) throw Object.assign(new Error('Fixture quota'), { code: 'ENTITLEMENT_LIMIT_EXCEEDED' });
      return result;
    },
  };
  const vault = new NaverAdsCredentialsService(new ConfigService({ NAVER_ADS_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64') }));
  const api = { campaigns: async () => [], metrics: async () => new Map() };
  const service = new NaverAdsService(ds, entitlement, api, vault, accounts, connections);
  const input = { customerId: '222222', name: 'Offline NAVER', apiKey: 'fixture-license', secretKey: 'fixture-secret' };
  const results = await Promise.all(Array.from({ length: 12 }, () => service.register(workspaceId, user.id, input)));
  assert.equal(new Set(results.map(row => row.id)).size, 1, 'Retries must reuse the account');
  assert.equal(new Set(results.map(row => row.connectionId)).size, 1, 'Retries must reuse the credential bundle');
  assert.equal(await accounts.countBy({ workspaceId }), 2);
  assert.equal(await connections.countBy({ workspaceId, platform: AdPlatform.NAVER_ADS }), 1);
  const overflow = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => service.register(workspaceId, user.id, { ...input, customerId: String(300000 + i) })));
  assert.ok(overflow.every(result => result.status === 'rejected' && result.reason.code === 'ENTITLEMENT_LIMIT_EXCEEDED'));
  assert.equal(await connections.countBy({ workspaceId, platform: AdPlatform.NAVER_ADS }), 1, 'Quota errors must leave no orphan credential records');
  const rotated = await service.register(workspaceId, user.id, { ...input, secretKey: 'rotated-fixture-secret' });
  assert.equal(rotated.id, results[0].id);
  const encrypted = await connections.createQueryBuilder('connection').addSelect('connection.accessTokenCiphertext').where('connection.id = :id', { id: rotated.connectionId }).getOneOrFail();
  assert.equal(encrypted.accessTokenCiphertext.includes('fixture-secret'), false);
  assert.equal(vault.decrypt(workspaceId, input.customerId, encrypted.accessTokenCiphertext).secretKey, 'rotated-fixture-secret');
  assert.throws(() => vault.decrypt('9223372036854775806', input.customerId, encrypted.accessTokenCiphertext));
  assert.equal((await service.report(workspaceId, { accountId: rotated.id })).campaigns.length, 0);
  await assert.rejects(service.report('9223372036854775806', { accountId: rotated.id }), error => error.status === 404);
  assert.equal(JSON.stringify(await service.listAccounts(workspaceId)).includes('fixture-secret'), false);
  console.log('PASS NAVER: PostgreSQL 12-way connection idempotency, shared quota locks, encryption, rotation, tenant isolation, safe responses');
}

run().catch(() => { console.error('FAIL NAVER local database integration (details suppressed to protect environment values)'); process.exitCode = 1; }).finally(async () => {
  if (!ds.isInitialized) return;
  if (workspace) await ds.getRepository(Workspace).delete({ id: workspace.id });
  if (user) await ds.getRepository(User).delete({ id: user.id });
  await ds.destroy();
});
