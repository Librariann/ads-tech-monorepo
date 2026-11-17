// Real local PostgreSQL; Google writes are replaced with an in-memory provider.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const ds = require('../dist/database/data-source').default;
const entities = Object.fromEntries(
  require('../dist/database/entities').databaseEntities.map((entity) => [
    entity.name,
    entity,
  ]),
);
const {
  GoogleAdsAccountCreation,
} = require('../dist/database/entities/google-ads-account-creation.entity');
const {
  CurrentSubscriptionService,
} = require('../dist/billing/current-subscription.service');
const { EntitlementService } = require('../dist/billing/entitlement.service');
const {
  GoogleAdsAccountCreationService,
} = require('../dist/google-ads/google-ads-account-creation.service');
const {
  GoogleAdsConnectionsService,
} = require('../dist/google-ads/google-ads-connections.service');
const {
  GoogleAdsAccountProviderService,
} = require('../dist/google-ads/google-ads-account-provider.service');
const {
  GoogleAdsHttpError,
} = require('../dist/google-ads/google-ads-http.service');

let fixture;
async function run() {
  await ds.initialize();
  const email = `ads-creation-test-${randomUUID()}@example.test`;
  const response = await fetch('http://localhost:8000/auth/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: randomUUID() }),
  });
  assert.equal(response.status, 201, 'Local signup must succeed');
  const user = await ds.getRepository(entities.User).findOneByOrFail({ email });
  const member = await ds
    .getRepository(entities.WorkspaceMember)
    .findOneByOrFail({ userId: user.id });
  fixture = { userId: user.id, workspaceId: member.workspaceId };
  const { workspaceId, userId } = fixture;
  const repo = (entity) => ds.getRepository(entity);
  const entitlement = new EntitlementService(
    new CurrentSubscriptionService(repo(entities.Subscription)),
    repo(entities.PlanEntitlement),
    repo(entities.WorkspaceMember),
    repo(entities.AdAccount),
    repo(entities.UsageEvent),
    repo(GoogleAdsAccountCreation),
  );
  let createCalls = 0;
  let invitationCalls = 0;
  let uncertain = false;
  const classifier = new GoogleAdsAccountProviderService({}, {}, {});
  const provider = {
    prepare: async () => ({}),
    managerContext: async () => ({}),
    classify: (error) => classifier.classify(error),
    create: async () => {
      createCalls++;
      if (uncertain) throw new Error('Simulated lost response');
      return '1234567890';
    },
    invite: async () => {
      invitationCalls++;
      if (invitationCalls === 1) {
        throw new GoogleAdsHttpError(400, {});
      }
    },
  };
  const service = new GoogleAdsAccountCreationService(
    ds,
    entitlement,
    provider,
    repo(GoogleAdsAccountCreation),
  );
  const input = {
    requestId: randomUUID(),
    name: 'Fixture account',
    currencyCode: 'KRW',
    timeZone: 'Asia/Seoul',
    invitationEmail: email,
    invitationConsent: true,
  };
  const results = await Promise.all(
    Array.from({ length: 5 }, () => service.create(workspaceId, userId, input)),
  );
  assert.equal(new Set(results.map((row) => row.id)).size, 1);
  assert.equal(
    createCalls,
    1,
    'Concurrent replay created more than one account',
  );
  const created = await repo(GoogleAdsAccountCreation).findOneByOrFail({
    workspaceId,
  });
  assert.equal(created.status, 'created');
  assert.equal(created.invitationStatus, 'failed');
  await service.retryInvitation(workspaceId, created.id, {
    invitationConsent: true,
  });
  assert.equal(createCalls, 1);
  assert.equal(invitationCalls, 2);
  await assert.rejects(
    service.create(workspaceId, userId, { ...input, name: 'Different' }),
    (error) => error.getStatus() === 409,
  );

  const connection = await repo(entities.AdPlatformConnection).save({
    workspaceId,
    createdById: userId,
    platform: 'google_ads',
    status: 'active',
    scopes: [],
    accessTokenCiphertext: 'fixture-only-not-a-token',
  });
  const candidate = {
    customerId: '1234567890',
    name: 'Fixture',
    currencyCode: 'KRW',
    timeZone: 'Asia/Seoul',
    manager: false,
    status: 'ENABLED',
  };
  const accounts = new GoogleAdsConnectionsService(
    ds,
    entitlement,
    {
      listAccessibleAccounts: async () => [candidate],
    },
    repo(entities.AdPlatformConnection),
    repo(entities.AdAccount),
  );
  const before = await entitlement.check(workspaceId, 'ad_accounts');
  const registered = await accounts.registerAccount(workspaceId, {
    connectionId: connection.id,
    customerId: candidate.customerId,
  });
  const after = await entitlement.check(workspaceId, 'ad_accounts');
  assert.equal(
    before.currentUsage,
    after.currentUsage,
    'Reservation was double counted',
  );
  assert.equal(
    (await repo(GoogleAdsAccountCreation).findOneByOrFail({ id: created.id }))
      .status,
    'connected',
  );

  await repo(entities.AdAccount).update(registered.id, {
    status: 'disconnected',
  });
  uncertain = true;
  const unknown = await service.create(workspaceId, userId, {
    ...input,
    requestId: randomUUID(),
  });
  assert.equal(unknown.status, 'unknown');
  await service.create(workspaceId, userId, {
    ...input,
    requestId: unknown.requestId,
  });
  assert.equal(createCalls, 2, 'Unknown result was retried');
  await assert.rejects(
    service.create(workspaceId, userId, { ...input, requestId: randomUUID() }),
    (error) => error.getStatus() === 409,
  );
  assert.equal(
    (await entitlement.check(workspaceId, 'ad_accounts')).currentUsage,
    1,
  );
  console.log(
    JSON.stringify({
      concurrentRequests: 5,
      createCalls,
      invitationCalls,
      reservationConversion: 'passed',
      uncertainReplay: 'blocked',
      googleWrites: 0,
    }),
  );
}

async function cleanup() {
  if (fixture)
    await ds.transaction(async (manager) => {
      for (const table of [
        'google_ads_account_creations',
        'ad_accounts',
        'ad_platform_connections',
        'audit_logs',
        'billing_transactions',
        'billing_payment_attempts',
        'subscriptions',
        'business_profiles',
        'workspace_members',
      ]) {
        await manager.query(`delete from ${table} where workspace_id = $1`, [
          fixture.workspaceId,
        ]);
      }
      await manager.delete(entities.Workspace, fixture.workspaceId);
      await manager.delete(entities.User, fixture.userId);
    });
  if (ds.isInitialized) await ds.destroy();
}
run()
  .finally(cleanup)
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
