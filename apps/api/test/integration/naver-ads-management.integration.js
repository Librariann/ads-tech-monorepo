// Local PostgreSQL journal/locking verification. No real NAVER API calls are made.
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { ConfigService } = require('@nestjs/config');
const ds = require('../../src/database/data-source').default;
const { User } = require('../../src/users/entities/user.entity');
const { Workspace, WorkspaceMember } = require('../../src/database/entities/workspace.entity');
const { AdAccount, AdPlatformConnection } = require('../../src/database/entities/advertising.entity');
const { NaverAdsOperation } = require('../../src/database/entities/naver-ads-operation.entity');
const { AdPlatform, AdAccountStatus, AdPlatformConnectionStatus, WorkspaceRole, WorkspaceMemberStatus } = require('../../src/database/entities/enums');
const { NaverAdsCredentialsService } = require('../../src/naver-ads/auth/credentials.service');
const { NaverAdsManagementService } = require('../../src/naver-ads/management/management.service');
const { NaverManagementApiError } = require('../../src/naver-ads/management/api.service');
const { ActiveSubscriptionRequiredException } = require('../../src/billing/entitlement-errors');
const { AddNaverAdsOperations1793793600000 } = require('../../src/database/migrations/1793793600000-AddNaverAdsOperations');
let user, workspace;
async function run() {
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(ds.options.host), 'Local PostgreSQL only');
  await ds.initialize();
  const [{ present }] = await ds.query("SELECT to_regclass('public.naver_ads_operations') IS NOT NULL AS present");
  if (!present) {
    const runner = ds.createQueryRunner();
    try { await new AddNaverAdsOperations1793793600000().up(runner); } finally { await runner.release(); }
  }
  const suffix = randomUUID();
  user = await ds.getRepository(User).save({ email: `naver-management-${suffix}@example.test` });
  workspace = await ds.getRepository(Workspace).save({ name: 'Offline NAVER management fixture', slug: `naver-management-${suffix}`, defaultCurrency: 'KRW', createdById: user.id });
  const membership = await ds.getRepository(WorkspaceMember).save({ workspaceId: workspace.id, userId: user.id, role: WorkspaceRole.OWNER, status: WorkspaceMemberStatus.ACTIVE });
  const vault = new NaverAdsCredentialsService(new ConfigService({ NAVER_ADS_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64') }));
  const creds = { customerId: '3333333', apiKey: 'fixture-license', secretKey: 'fixture-secret' };
  const connection = await ds.getRepository(AdPlatformConnection).save({ workspaceId: workspace.id, platform: AdPlatform.NAVER_ADS, externalUserId: creds.customerId,
    createdById: user.id, status: AdPlatformConnectionStatus.ACTIVE, accessTokenCiphertext: vault.encrypt(workspace.id, creds), scopes: [] });
  const account = await ds.getRepository(AdAccount).save({ workspaceId: workspace.id, connectionId: connection.id, platform: AdPlatform.NAVER_ADS,
    externalAccountId: creds.customerId, name: 'Offline advertiser', currency: 'KRW', timezone: 'Asia/Seoul', status: AdAccountStatus.ACTIVE });
  let writes = 0;
  let mode = 'success';
  const api = { execute: async (credentials, action, payload) => {
    assert.deepEqual(credentials, creds); writes++;
    if (mode === 'unknown') throw new Error('Fixture transport loss');
    if (mode === 'rejected') throw new NaverManagementApiError('NAVER_ADS_PAUSED_REQUIRED', true);
    return { campaign: { id: 'cmp-fixture', name: payload.name, dailyBudget: payload.dailyBudget, status: 'PAUSED', userLock: true, campaignType: 'WEB_SITE' } };
  } };
  let subscribed = true;
  const entitlement = { check: async (_wid, _resource, _quantity, manager) => {
    assert.ok(manager.queryRunner.isTransactionActive);
    if (!subscribed) throw new ActiveSubscriptionRequiredException();
  } };
  const service = new NaverAdsManagementService(ds, entitlement, vault, api, ds.getRepository(AdAccount), ds.getRepository(AdPlatformConnection), ds.getRepository(NaverAdsOperation));
  const input = { requestId: randomUUID(), accountId: account.id, action: 'create_campaign', payload: { name: 'Offline campaign', dailyBudget: '1000' } };
  const result = await Promise.all(Array.from({ length: 12 }, () => service.execute(workspace.id, user.id, input)));
  assert.equal(writes, 1, '12 concurrent identical requests must cause exactly one provider write');
  assert.equal(new Set(result.map(row => row.requestId)).size, 1);
  assert.equal((await service.getOperation(workspace.id, input.requestId)).status, 'succeeded');
  await assert.rejects(service.execute(workspace.id, user.id, { ...input, payload: { ...input.payload, dailyBudget: '2000' } }), error => error.status === 409);
  assert.equal(writes, 1);
  await assert.rejects(service.getOperation('9223372036854775806', input.requestId), error => error.status === 404);
  await ds.getRepository(WorkspaceMember).update({ id: membership.id }, { role: WorkspaceRole.VIEWER });
  await assert.rejects(service.execute(workspace.id, user.id, { ...input, requestId: randomUUID() }), error => error.status === 403);
  assert.equal(writes, 1);
  await ds.getRepository(WorkspaceMember).update({ id: membership.id }, { role: WorkspaceRole.OWNER });
  subscribed = false;
  const denied = await service.execute(workspace.id, user.id, { ...input, requestId: randomUUID() });
  assert.equal(denied.status, 'failed'); assert.equal(denied.errorCode, 'ACTIVE_SUBSCRIPTION_REQUIRED');
  assert.equal(writes, 1, 'Subscription failure must be durable and must not dispatch a provider write');
  subscribed = true;
  const journal = ds.getRepository(NaverAdsOperation);
  const brokenFinalization = new NaverAdsManagementService(ds, entitlement, vault, api, ds.getRepository(AdAccount), ds.getRepository(AdPlatformConnection), {
    findOne: journal.findOne.bind(journal), update: async () => { throw new Error('Fixture finalization outage'); },
  });
  const lostFinalizationInput = { ...input, requestId: randomUUID() };
  const beforeFinalization = writes;
  await assert.rejects(brokenFinalization.execute(workspace.id, user.id, lostFinalizationInput), error => error.status === 503);
  assert.equal((await service.execute(workspace.id, user.id, lostFinalizationInput)).status, 'pending');
  assert.equal(writes, beforeFinalization + 1, 'A lost DB finalization must not repeat a remote write');
  // This is an isolated offline fixture, not a production unknown-operation reset endpoint.
  await journal.update({ requestId: lostFinalizationInput.requestId }, { status: 'failed' });
  mode = 'rejected';
  const rejected = await service.execute(workspace.id, user.id, { ...input, requestId: randomUUID() });
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.errorCode, 'NAVER_ADS_PAUSED_REQUIRED');
  mode = 'unknown';
  const unknownInput = { ...input, requestId: randomUUID() };
  const unknown = await service.execute(workspace.id, user.id, unknownInput);
  assert.equal(unknown.status, 'unknown');
  const afterUnknown = writes;
  assert.equal((await service.execute(workspace.id, user.id, unknownInput)).status, 'unknown');
  await assert.rejects(service.execute(workspace.id, user.id, { ...input, requestId: randomUUID() }), error => error.status === 409);
  assert.equal((await service.pending(workspace.id, account.id)).requestId, unknownInput.requestId);
  assert.equal(writes, afterUnknown, 'Unknown outcomes must never be automatically repeated, even with a new key');
  const pendingRow = ds.getRepository(NaverAdsOperation).create({ workspaceId: workspace.id, accountId: account.id, userId: user.id,
    requestId: randomUUID(), requestHash: 'a'.repeat(64), action: 'create_campaign', status: 'pending', result: null, errorCode: null });
  await assert.rejects(ds.getRepository(NaverAdsOperation).save(pendingRow), error => error.code === '23505');
  await ds.getRepository(NaverAdsOperation).update({ requestId: unknownInput.requestId }, { status: 'failed' });
  const stuck = await ds.getRepository(NaverAdsOperation).save(pendingRow);
  await ds.query("UPDATE naver_ads_operations SET updated_at=now()-interval '10 minutes' WHERE id=$1", [stuck.id]);
  assert.equal((await service.getOperation(workspace.id, stuck.requestId)).status, 'unknown', 'Stale in-flight requests become unknown, never re-executed');
  assert.equal(JSON.stringify(await service.getOperation(workspace.id, input.requestId)).includes('fixture-secret'), false);
  console.log('PASS NAVER management: PostgreSQL 12-way exactly-once dispatch, payload conflict, actor/tenant isolation, definite/unknown handling, unresolved unique index, stale recovery');
}
run().catch(error => { console.error(JSON.stringify({ failed: true, name: error.name, code: error.code || error.status || 'unknown', message: error.name === 'AssertionError' ? error.message : undefined })); process.exitCode = 1; }).finally(async () => {
  if (!ds.isInitialized) return;
  if (workspace) {
    await ds.getRepository(NaverAdsOperation).delete({ workspaceId: workspace.id });
    await ds.getRepository(Workspace).delete({ id: workspace.id });
  }
  if (user) await ds.getRepository(User).delete({ id: user.id });
  await ds.destroy();
});
