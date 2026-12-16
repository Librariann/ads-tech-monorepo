// Real local PostgreSQL row locks; no requests to Meta or Google.
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Not } = require('typeorm');
const ds = require('../../src/database/data-source').default;
const { User } = require('../../src/users/entities/user.entity');
const { Workspace } = require('../../src/database/entities/workspace.entity');
const { AdAccount, AdPlatformConnection } = require('../../src/database/entities/advertising.entity');
const { AdPlatform, AdAccountStatus, AdPlatformConnectionStatus, EntitlementResource } = require('../../src/database/entities/enums');
const { MetaAdsConnectionsService } = require('../../src/meta-ads/accounts/connections.service');

let user;
let workspace;
async function run() {
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(ds.options.host), 'Local PostgreSQL only');
  await ds.initialize();
  const suffix = randomUUID();
  user = await ds.getRepository(User).save({ email: `meta-lock-${suffix}@example.test` });
  workspace = await ds.getRepository(Workspace).save({ name: 'Offline Meta integration fixture', slug: `meta-lock-${suffix}`, defaultCurrency: 'KRW', createdById: user.id });
  const workspaceId = workspace.id;
  const connections = ds.getRepository(AdPlatformConnection);
  const accounts = ds.getRepository(AdAccount);
  const connect = platform => connections.save({ workspaceId, platform, createdById: user.id, status: AdPlatformConnectionStatus.ACTIVE, accessTokenCiphertext: 'offline-not-a-token', scopes: ['ads_read'] });
  const google = await connect(AdPlatform.GOOGLE_ADS);
  const meta = await connect(AdPlatform.META_ADS);
  const nextMeta = await connect(AdPlatform.META_ADS);
  await accounts.save({ workspaceId, connectionId: google.id, platform: AdPlatform.GOOGLE_ADS, externalAccountId: '1111111111', name: 'Offline Google', currency: 'KRW', timezone: 'Asia/Seoul', status: AdAccountStatus.ACTIVE });
  let checks = 0;
  const entitlement = {
    check: async (id, resource, quantity, manager) => {
      checks++;
      assert.equal(id, workspaceId);
      assert.equal(resource, EntitlementResource.AD_ACCOUNTS);
      assert.ok(manager.queryRunner.isTransactionActive);
      const currentUsage = await manager.count(AdAccount, { where: { workspaceId, status: Not(AdAccountStatus.DISCONNECTED) } });
      return { projectedUsage: currentUsage + quantity };
    },
    assertCanConsume: async (...args) => {
      const result = await entitlement.check(...args);
      if (result.projectedUsage > 2) {
        const error = new Error('Fixture shared media account limit');
        error.code = 'ENTITLEMENT_LIMIT_EXCEEDED';
        throw error;
      }
      return result;
    },
  };
  const oauth = { withAccessToken: async (id, connectionId, work) => {
    const connection = await connections.findOneBy({ id: connectionId, workspaceId: id, platform: AdPlatform.META_ADS, status: AdPlatformConnectionStatus.ACTIVE });
    if (!connection) { const error = new Error('Tenant mismatch'); error.status = 404; throw error; }
    return work('offline-token');
  } };
  const graph = { getAccount: async (_token, id) => ({ externalAccountId: id, name: `Offline Meta ${id}`, currency: 'KRW', timezone: 'Asia/Seoul', accountStatus: 1 }) };
  const service = new MetaAdsConnectionsService(ds, entitlement, graph, oauth, connections, accounts);
  const input = { connectionId: meta.id, externalAccountId: '2222222222' };
  const results = await Promise.all(Array.from({ length: 12 }, () => service.register(workspaceId, input)));
  assert.equal(new Set(results.map(row => row.id)).size, 1, 'Concurrent identical connects must reuse one row');
  assert.equal(await accounts.countBy({ workspaceId }), 2, 'One shared Google slot and one Meta slot');
  const overflow = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => service.register(workspaceId, { ...input, externalAccountId: String(3000000000 + i) })));
  assert.ok(overflow.every(result => result.status === 'rejected' && result.reason.code === 'ENTITLEMENT_LIMIT_EXCEEDED'));
  assert.equal(await accounts.countBy({ workspaceId }), 2, 'Parallel new accounts cannot bypass the shared media limit');
  const rebound = await service.register(workspaceId, { ...input, connectionId: nextMeta.id });
  assert.equal(rebound.id, results[0].id, 'Reconnect preserves the registered account ID');
  assert.equal(rebound.connectionId, nextMeta.id);
  assert.equal(await accounts.countBy({ workspaceId }), 2);
  await assert.rejects(service.register(workspaceId, { ...input, connectionId: google.id }), error => error.status === 404);
  await assert.rejects(service.register('9223372036854775806', input), error => error.status === 404);
  await accounts.update({ id: rebound.id }, { status: AdAccountStatus.DISCONNECTED });
  await service.register(workspaceId, { ...input, externalAccountId: '4444444444' });
  await assert.rejects(service.register(workspaceId, input), error => error.code === 'ENTITLEMENT_LIMIT_EXCEEDED');
  assert.equal((await accounts.findOneByOrFail({ id: rebound.id })).status, AdAccountStatus.DISCONNECTED);
  assert.ok(checks >= 27);
  const listed = await service.listConnections(workspaceId);
  assert.equal(JSON.stringify(listed).includes('offline-not-a-token'), false);
  assert.equal(listed.length, 2, 'Meta list never includes Google connections');
  console.log('PASS Meta registration: 12-way idempotency, shared-media quota locks, reconnect, tenant isolation, encrypted-field response isolation');
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (!ds.isInitialized) return;
  if (workspace) await ds.getRepository(Workspace).delete({ id: workspace.id });
  if (user) await ds.getRepository(User).delete({ id: user.id });
  await ds.destroy();
});
